"""Offline endpoint regression. All outbound transport is replaced before analysis."""
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pymupdf
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import insight_service
from insight_stages import checkpoint,validate_part


def sample_reply(data):
    ev=data["selected_excerpts"]
    if "overview" in data["output_schema"]:
        ids=[ev[0]["id"]]
        return dict(overview=dict(problem="实验条件",problem_evidence_ids=ids,terms=[],routes=[],
                    consensus=[],disagreements=[],limits=[]),review=dict(title="离线结构测试",
                    sections=[dict(heading=h,text="实验条件",evidence_ids=ids) for h in
                       ["研究背景","技术历程","技术路线","代表工作","比较争议","局限","作者未来方向"]]))
    plans,rows=[],[]
    for d in data["documents"]:
        doc=d["document_id"]
        e=next(x for x in ev if x["document_id"]==doc)
        ids=[e["id"]]
        plans.append(dict(document_id=doc,reason="核对原文",focus=[
            dict(question="方法是什么？",page=e["page"],evidence_ids=ids)]))
        rows.append(dict(document_id=doc,goal="研究目标",method="方法",dataset="未报告",
                        hardware="未报告",metrics="未报告",result="未报告",cost="未报告",
                        limitations="未报告",evidence_ids=ids))
    return dict(reading_plan=plans,evolution=[],comparison=dict(rows=rows))


class FakeTransport:
    def __init__(self):
        self.calls=[]
        self.sizes=[]
        self.cut=False

    def send(self, request):
        assert request.url.host=="offline.invalid"
        body=json.loads(request.content)
        assert body["max_tokens"]==6500
        data=json.loads(body["messages"][1]["content"])
        self.calls.append([d["document_id"] for d in data["documents"]])
        self.sizes.append(len(request.content))
        text=json.dumps(sample_reply(data),ensure_ascii=False)
        choice=dict(message=dict(content=text),finish_reason="length" if self.cut else "stop")
        return httpx.Response(200,json=dict(choices=[choice],usage={"total_tokens":17}),request=request)


def offline_client(tmp_path,monkeypatch,files):
    manifest=tmp_path/"public.json"
    manifest.write_text(json.dumps({str(i):dict(path=str(f.resolve()),filename=f.name,title=f.stem)
                                    for i,f in enumerate(files)}),"utf8")
    for k,v in dict(HJ_PUBLIC_FILES=str(manifest),HJ_STORAGE=str(tmp_path),LLM_BASE_URL="https://offline.invalid",
                    LLM_MODEL="offline",LLM_API_KEY="fixture").items():
        monkeypatch.setenv(k,v)
    fake=FakeTransport()
    monkeypatch.setattr(httpx.HTTPTransport,"handle_request",lambda self,request:fake.send(request))
    app=FastAPI()
    origin="http://testserver"
    svc=SimpleNamespace(principal_for_token=lambda token:SimpleNamespace(user_id=7,is_guest=False))
    insight_service.install_insight(app,svc,origin)
    client=TestClient(app,headers={"origin":origin,"x-workspace":hashlib.sha256(b"v3-write:test").hexdigest()})
    client.cookies.set("hj3_sid","test")
    body=dict(project_id="offline",goal="方法和实验条件",staged=True,
              document_ids=["public/"+str(i) for i in range(len(files))])
    return client,fake,body


def test_resume_and_cache(tmp_path,monkeypatch):
    files=[]
    for i in range(9):
        f=tmp_path/f"d{i}.pdf"
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((50,60),f"Experiment method and results. Sample {i}.")
            pdf.set_metadata({"subject":"offline test "*40})
            pdf.save(f)
        files.append(f)
    c,fake,body=offline_client(tmp_path,monkeypatch,files)
    def send(**change):
        return c.post("/insight/analyze",json={**body,**change})
    first=send().json()
    assert first.get("papers")==4, str(first)[:270]
    body["resume_key"]=first["task_key"]
    assert send(goal="changed").status_code==409
    assert checkpoint(tmp_path/"ins12-reports.sqlite3",9,body["resume_key"])=={}
    fake.cut=True
    assert send().status_code==502
    fake.cut=False
    assert send().json()["papers"]==8
    assert send().json()["papers"]==9
    fake.cut=True
    assert send().status_code==502
    fake.cut=False
    report=send().json()
    assert len(report["reading_plan"])==len(report["comparison"]["rows"])==9
    assert report["usage"]["total_tokens"]==4*17
    assert send().json()["cached"]
    assert [len(r) for r in fake.calls]==[4,4,4,1,9,9]
    assert fake.calls[1]==fake.calls[2] and fake.calls[0]!=fake.calls[1]
    assert checkpoint(tmp_path/"ins12-reports.sqlite3",7,body["resume_key"])=={}


def test_cross_document_rejected():
    docs=[dict(document_id="a"),dict(document_id="b")]
    ev=[dict(id=n,document_id=n,page=1) for n in ("a","b")]
    raw=sample_reply(dict(documents=docs,selected_excerpts=ev,output_schema={}))
    raw["comparison"]["rows"][0]["evidence_ids"]=["b"]
    with pytest.raises(ValueError):
        validate_part(raw,docs,ev)


def test_page_and_expiry(tmp_path):
    import sqlite3
    docs=[dict(document_id="a")]
    ev=[dict(id="key",document_id="a",page=7)]
    raw=sample_reply(dict(documents=docs,selected_excerpts=ev,output_schema={}))
    target=raw["reading_plan"][0]["focus"][0]
    target["page"]=99
    validate_part(raw,docs,ev)
    assert target["page"]==7
    path=tmp_path/"reports.sqlite3"
    checkpoint(path,1,"task",0,raw)
    with sqlite3.connect(path) as db:
        db.execute("UPDATE insight_parts SET created=0")
    assert not checkpoint(path,1,"task")


def test_twenty_papers_six_requests(tmp_path,monkeypatch):
    files=[]
    for i in range(20):
        f=tmp_path/f"paper{i}.pdf"
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((30,70),f"Research methods and results for sample {i}.")
            pdf.set_metadata({"subject":"local offline paper "*40})
            pdf.save(f)
        files.append(f)
    c,fake,body=offline_client(tmp_path,monkeypatch,files)
    for n in range(5):
        data=c.post("/insight/analyze",json=body).json()
        assert data["papers"]==4*(n+1)
        body["resume_key"]=data["task_key"]
    report=c.post("/insight/analyze",json=body).json()
    assert [len(g) for g in fake.calls]==[4,4,4,4,4,20]
    assert len(report["reading_plan"])==len(report["comparison"]["rows"])==20
    assert len(report["review"]["sections"])==7
    assert len(report["stages"]["call_ids"])==6
