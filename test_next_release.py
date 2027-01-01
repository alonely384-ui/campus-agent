from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
import json
import pytest
import pymupdf
from fastapi import FastAPI
from fastapi.testclient import TestClient
import test_multi_scope
from test_multi_scope import ORIGIN
from legacy_graph import install_legacy_graph
from legacy_reader import _ocr_span, _exact_span
import test_public_study


def pdf(text):
    with pymupdf.open() as doc:
        doc.new_page().insert_text((50,50),text)
        return doc.tobytes()


@pytest.fixture
def users():
    f=test_multi_scope.MultipleScopeTest()
    f.setUp()
    try:
        yield f
    finally:
        f.doCleanups()


def test_dedup_owner_version_and_race(users):
    raw=pdf("Transformer. This source belongs to a single account.")
    def upload(token=None, content=raw, version="v7"):
        r=users.client.post("/documents/upload",content=content,headers={
            **users.headers(token),"content-type":"application/pdf","x-filename":"1706.03762"+version+".pdf"})
        assert r.status_code==201
        return r.json()
    with ThreadPoolExecutor(3) as pool:
        rows=list(pool.map(lambda _:upload(),range(3)))
    assert len({r["id"] for r in rows})==1
    assert sum(r["duplicate"] for r in rows)==2
    other=upload(users.bob)
    assert other["id"]!=rows[0]["id"] and not other["related"]
    newer=upload(content=pdf("An earlier source with a different text."),version="v1")
    assert newer["related"][0]["id"]==rows[0]["id"]
    assert newer["id"]!=rows[0]["id"]


def test_unique_ocr_and_native():
    words=[[0,0,60,10,"Transformer"],[65,0,96,10,"models"]]
    assert len(_ocr_span(words,"Transformer models"))==2
    assert not _ocr_span(words*2,"Transformer models")
    with pymupdf.open(stream=pdf("Before Transformer models. After."),filetype="pdf") as d:
        rect=_exact_span(d[0],"Transformer models")[0]
        assert rect[0]>50 and rect[2]<d[0].get_text("words")[-1][0]
        assert not _exact_span(d[0],"absent phrase is different")


def test_graph_endpoint(users):
    app=FastAPI()
    install_legacy_graph(app,users.svc,ORIGIN,{})
    files=[("files",("source.pdf",pdf("Source paper\nReferences\n[1] Study of Attention Architecture. arXiv:1706.03762"))),
           ("files",("1706.03762.pdf",pdf("Study of Attention Architecture")))]
    with TestClient(app) as client:
        assert client.post("/graph/local/upload",headers=users.headers(users.guest),files=files).status_code==403
        data=client.post("/graph/local/upload",headers=users.headers(),files=files).json()
        assert len(data["edges"])==1
        edge=data["edges"][0]
        assert edge["reference_page"]==1 and "1706.03762" in edge["reference_title"]
        assert data["nodes"][1]["pagerank"]>data["nodes"][0]["pagerank"]


def test_scoped_plan(users):
    a=users.upload("We propose a new efficient attention algorithm called FlashAttention for the Transformer.")
    b=users.upload("We show that Pre-LN enables more stable training of deep Transformer models.")
    def ask(ids):
        return users.client.post("/study/selection/research",headers=users.headers(),json={"document_ids":ids})
    assert ask([a,users.other_owner]).status_code==404
    rows=[json.loads(s) for s in ask([a,b]).text.splitlines()]
    assert len(rows)<=5 and rows[-1]["model_calls"]==0
    assert {r["document_id"] for r in rows[-1]["findings"]}=={a,b}
    c=users.upload("We show that Pre-LN does not improve training stability in Transformer models.")
    pair=json.loads(ask([b,c]).text.splitlines()[-1])
    assert pair["comparison"][0]["mixed"]
    refs=users.upload("References\nWe show that Pre-LN does not improve training stability in Transformer models.")
    assert json.loads(ask([b,refs]).text.splitlines()[-1])["status"]=="insufficient"
    assert json.loads(ask(users.selected).text.splitlines()[-1])["status"]=="insufficient"
    with patch("research_plan.extract",side_effect=RuntimeError()):
        assert "图谱不可用" in ask([a,b]).text


@pytest.mark.parametrize("outcome",["ok","invalid","page","timeout","broken"])
def test_native_single_without_old_service(outcome):
    f=test_public_study.LibraryTest()
    f.setUp()
    urls=[]
    class Model:
        def __init__(self,*a,**kw):pass
        async def __aenter__(self):return self
        async def __aexit__(self,*args):pass
        def stream(self,method,url,**kwargs):
            urls.append(url)
            if outcome=="timeout":raise TimeoutError()
            return self
        def raise_for_status(self):pass
        async def aiter_lines(self):
            yield "data: "+json.dumps({"choices":[{"delta":{"content":"Photon flux "+("[E99]" if outcome=="invalid" else "[E1] PDF 第999页" if outcome=="page" else "[E1]")},"finish_reason":"stop"}]})
            if outcome!="broken":yield "data: [DONE]"
    try:
        with patch.dict("os.environ",LLM_BASE_URL="https://example.invalid",LLM_MODEL="demo",LLM_API_KEY="mock"), \
             patch("httpx.AsyncClient",Model),patch("provincial.card_for",return_value={"source":"x"}):
            r=f.client.post("/study/ask",json={"document_id":f.ids[0],"question":"photon flux"})
            assert r.status_code==200 and len(urls)==1 and "8000" not in urls[0]
            assert "X-Study-Trace" in r.headers
            assert ("event: done" in r.text)==(outcome=="ok")
            assert ("event: error" in r.text)==(outcome!="ok")
            assert "[E99]" not in r.text
    finally:
        f.doCleanups()

def test_versions_owner_and_page_boundaries(users):
    def send(version, value):
        data=pdf(f"The final experiment retained {value} validation examples.")
        return users.client.post("/documents/upload",content=data,headers={
            **users.headers(),"content-type":"application/pdf","x-filename":"1706.03762"+version+".pdf"
        }).json()["id"]
    older=send("v1",75)
    current=send("v7",81)
    url=f"/documents/{current}/versions?compare={older}"
    response=users.client.get(url,headers=users.headers())
    assert response.status_code==200
    pair=response.json()["diff"]["pairs"][0]
    assert pair["before_page"]==pair["after_page"]==1
    assert "75" in pair["before"] and "81" in pair["after"]
    assert users.client.get(url,headers=users.headers(users.bob)).status_code==404
    assert users.client.get(f"/documents/{current}/versions?compare={users.other_owner}",
                            headers=users.headers()).status_code==404

def test_planner_is_opt_in_and_bounded(users,monkeypatch):
    for key in ("LLM_MODEL","LLM_BASE_URL","LLM_API_KEY"):
        monkeypatch.setenv(key,"offline-test")
    ids=[users.upload("We propose a new encoder for language. Future work will study latency."),
         users.upload("We use a small decoder for language. Future work will study scaling.")]
    def ask(**more):
        r=users.client.post("/study/selection/research",headers=users.headers(),json=dict(
            document_ids=ids,question="比较两篇论文的方法和局限",**more))
        return [json.loads(line) for line in r.text.splitlines()]
    with patch('research_planner.complete',return_value=('{"tools":["methods","limits"]}',{})) as model:
        assert ask()[-1]["model_calls"]==0
        model.assert_not_called()
        steps=ask(model_planning=True)
        assert len(steps[-1]["findings"])==4 and steps[-1]["model_calls"]==1
        assert model.await_count==1
        assert "encoder" not in model.call_args.args[1]
    for response in ['{"tools":["shell"]}', '{"tools":["graph"],"path":"x"}','bad response']:
        with patch('research_planner.complete',return_value=(response,{})):
            steps=ask(model_planning=True)
            assert "采用本地规划" in steps[0]["step"] and steps[-1]["model_calls"]==1
    with patch('research_planner.complete') as model:
        r=users.client.post("/study/selection/research",headers=users.headers(),json=dict(
            document_ids=[ids[0],users.other_owner],question="比较两篇的方法",model_planning=True))
        assert r.status_code==404
        model.assert_not_called()
