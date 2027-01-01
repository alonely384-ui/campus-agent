import json
import os
import re
from unittest.mock import patch

import pytest

import test_dual_api
import test_multi_study


def test_single_context_and_switch():
    case=test_dual_api.DualApi()
    try:
        case.setUp()
        case.ask()
        case.body.update(question="那它呢？",history=[dict(question="injected",answer="invalid")])
        assert "event: done" in case.ask().text
        prompt=json.loads(case.calls[-1][1])
        assert prompt["history"][0]["question"]=="photon flux"
        assert "[E1]" not in prompt["history"][0]["answer"]
        assert "injected" not in str(prompt)
        rows=case.client.get("/study/documents").json()["documents"]
        case.body["document_id"]=next(r["document_id"] for r in rows if r["document_id"]!=case.body["document_id"])
        assert "event: done" in case.ask().text
        assert not json.loads(case.calls[-1][1])["history"]
    finally:
        case.doCleanups()


@pytest.fixture
def group():
    case=test_multi_study.MultiStudyTest()
    case.setUp()
    case.behavior=""
    async def respond(name,prompt,*,rules,budget):
        case.calls.append((name,prompt))
        if case.behavior=="both_fail" or (case.behavior=="timeout" and name=="Gemini"):
            raise TimeoutError()
        rows=re.findall(r"\[(E\d+)\] 文档([a-f0-9]{32})《[^》]*》PDF第(\d+)页\n(.*?)(?=\n\n\[E|\n\n问题\n|$)",prompt,re.S)
        assert rows
        claims,cells=[],[]
        for alias,doc,page,text in rows:
            quote=text.split(".")[0]+"."
            num=re.search(r"\d+",quote).group()
            wrong=case.behavior=="wrong"
            claims.append(dict(document_id=case.unselected if wrong else doc,topic="answer",statement=quote,
                        evidence_id=alias,page=int(page),quote=quote,value=num))
            if case.behavior=="bad_page" and name=="Gemini" and doc==case.selected[0]:
                claims[-1]["page"]+=1
            value=quote if name=="DeepSeek" or doc!=case.selected[0] else num
            cells.append(dict(document_id=doc,dimension="架构组成",status="evidence_found",value=value,
                              condition="",evidence=[dict(id=alias)]))
        return json.dumps(dict(cells=cells) if "cells" in rules else dict(claims=claims)),{}
    try:
        with patch.dict(os.environ,test_dual_api.ENV),patch("dual_review.complete",respond):
            yield case
    finally:
        case.doCleanups()


def ask(group,**params):
    resp=group.ask(dual_review=True,**params)
    assert resp.status_code==200,resp.text
    return test_multi_study.decode_events(resp.text)


def test_multi_and_followup(group):
    events=ask(group)
    assert events[-1][0]=="done" and not events[-1][1]["partial"],events
    assert len(group.calls)==2 and group.calls[0][1]==group.calls[1][1]
    assert "UNSELECTED_SENTINEL" not in group.calls[0][1]
    row,=group.history().json()["history"]
    assert {e["document_id"] for e in row["evidence"]}==set(group.selected)
    assert len(group.ledger())==2
    events=ask(group,question="第二篇呢？")
    assert events[0][1]["history_turns_used"]==1
    assert events[-1][0]=="done",events
    items=next(d["items"] for e,d in events if e=="evidence")
    assert {i["document_id"] for i in items}=={group.selected[1]}
    assert ask(group,ids=group.selected[:2])[0][1]["history_turns_used"]==0


def test_bad_binding(group):
    group.behavior="wrong"
    assert ask(group)[-1][0]=="error"
    assert not group.history().json()["history"]


def test_multi_timeout(group):
    group.behavior="timeout"
    assert "仅 DeepSeek" in ask(group)[-1][1]["review_status"]


def test_matrix_disagreement(group):
    events=ask(group,comparison=True,comparison_format="matrix",comparison_preset="architecture")
    assert events[-1][0]=="done",events
    matrix=next(d for e,d in events if e=="matrix")
    assert len(matrix["cells"])==9
    assert sum(c["status"]=="evidence_found" for c in matrix["cells"])==2
    assert any(c["reason"]=="dual_disagreement" and not c["value"] for c in matrix["cells"])
    assert group.history().json()["history"][0]["matrix"]==matrix


def test_wrong_owner_and_quota(group):
    assert group.ask(ids=[group.selected[0],group.foreign],dual_review=True).status_code==404
    group.store.PERSONAL_DAILY=1
    assert ask(group)[-1][0]=="error"
    assert not group.calls and not group.ledger()


def test_eight_documents_two_calls(group):
    ids=group.selected+[group.upload(f"Photon flux is {i} units.") for i in range(45,50)]
    result=ask(group,ids=ids)
    assert result[-1][0]=="done" and not result[-1][1]["partial"]
    assert len(group.calls)==2
    assert len(group.history(ids).json()["history"][0]["evidence"])==8


@pytest.mark.parametrize("comparison",[True,False])
def test_both_fail_no_history(group,comparison):
    group.behavior="both_fail"
    result=ask(group,comparison=comparison)
    assert result[-1][0]=="error"
    assert len(group.ledger())==2 and all(row[0]=="failed" for row in group.ledger())
    assert not group.history().json()["history"]


def test_exact_name_alias_only():
    from multi_dual import merge_tables
    def table(value,condition=""):
        return dict(partial=False,cells=[dict(status="evidence_found",document_id="doc",dimension="方法名称",
            value=value,condition=condition,evidence=[dict(quote="Low-Rank Adaptation, or LoRA")])])
    assert not merge_tables([table("Low-Rank Adaptation, or LoRA"),table("LoRA")])["partial"]
    assert merge_tables([table("Low-Rank Adaptation, or LoRA"),table("LoRA","base")])["partial"]
    assert merge_tables([table("LoRA"),table("QLoRA")])["partial"]


@pytest.mark.parametrize("identical", [True,False])
def test_delete_and_reupload_isolates_history(group,identical):
    import sqlite3
    from cloud_study import install_cloud_study
    install_cloud_study(group.app,group.svc,test_multi_study.ORIGIN)
    old,other=group.selected[:2]
    path=group.root/"reader2-pdfs"/(old+".pdf")
    raw=path.read_bytes()
    def history(key):
        return group.client.get("/study/history/"+key,headers=group.headers())
    def single(key):
        async def respond(name,prompt):
            data=json.loads(prompt)
            assert not data["history"]
            e=data["evidence"][0]
            quote=e["text"].split(".")[0]+"."
            return json.dumps({"claims":[dict(topic="answer",statement=quote,quote=quote,
                evidence_id=e["id"],page=e["page"])]}),{}
        with patch("dual_review.complete",respond):
            return group.client.post("/study/ask",headers=group.headers(),json=dict(
                document_id=key,question="Photon flux?",dual_review=True))
    assert "flux is 42" in single(old).text
    assert ask(group,ids=[other,old])[-1][0]=="done"
    assert len(history(old).json()["history"])==1
    path.unlink()
    assert history(old).status_code==404
    with sqlite3.connect(group.root/"reader2-documents.sqlite3") as db:
        assert db.execute("DELETE FROM reader2_documents WHERE id=?",(old,)).rowcount==1
    new=group.upload(raw=raw) if identical else group.upload("Photon flux is 97 units.")
    assert old!=new
    assert single(old).status_code==404
    assert group.ask(ids=[other,old],dual_review=True).status_code==404
    assert group.history(ids=[other,old]).status_code==404
    assert not history(new).json()["history"]
    assert not group.history(ids=[other,new]).json()["history"]
    expected="flux is 42" if identical else "flux is 97"
    assert expected in single(new).text
    assert ask(group,ids=[other,new])[-1][0]=="done"
    row,=group.history(ids=[other,new]).json()["history"]
    assert expected in row["answer"]
    assert {e["document_id"] for e in row["evidence"]}=={other,new}


def test_explicit_excluded_document(group):
    events=ask(group,question="只看第一篇，报告了什么？不得借用第二篇的数据。")
    assert events[-1][0]=="done"
    items=next(d["items"] for e,d in events if e=="evidence")
    assert {i["document_id"] for i in items}=={group.selected[0]}


def test_only_count_bound_page_per_paper(group):
    group.behavior="bad_page"
    events=ask(group)
    done=events[-1][1]
    assert done["partial"] and "缺少双路" in done["review_status"]
    assert done["located_by_document"][group.selected[0]]==["DeepSeek"]
    assert done["located_by_document"][group.selected[1]]==["DeepSeek","Gemini"]
    assert "原文定位：DeepSeek）" in next(d["text"] for k,d in events if k=="delta")
