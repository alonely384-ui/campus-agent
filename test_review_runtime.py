"""Offline contract checks. No external provider or web requests."""
import asyncio
import json
import os
import sqlite3
from unittest.mock import patch

import pytest
from fastapi import HTTPException

import adjudicate
import retrieval_runtime as runtime
from test_dual_followup import group, ask


def test_wrong_quantity():
    assert not adjudicate.relevant("实验的学习率是多少？","The optimizer is Adam.")
    assert not adjudicate.relevant("训练显存降低了吗？","8 NVIDIA P100 GPUs.")
    assert not adjudicate.relevant("测试集有多少图片？","The validation set contains 137 images.")
    assert adjudicate.relevant("学习率是多少？","Our learning rate is 0.01.")


@pytest.mark.parametrize("limit,other,ok",[(2,"42 units",True),(2,"7 units",False),(1,"42 units",False)])
def test_strict_review(monkeypatch,limit,other,ok):
    monkeypatch.setenv("HJ_RECHECK","1")
    class Store:
        def reserve(self,*args):
            if len(reserved)>=limit:
                raise HTTPException(429)
            reserved.append(len(reserved))
            return reserved[-1]
        def finish(self,key,*args):
            finished.append(key)
    reserved,finished=[],[]
    async def respond(name,prompt,**kwargs):
        quote="42 units" if name=="DeepSeek" else other
        return json.dumps({"answers":[dict(issue="0",id="E2",quote=quote)]}),{}
    with patch("dual_review.complete",respond):
        result,n=asyncio.run(adjudicate.review(Store(),"u","d","flux",
            {"0":{"sources":{"E2":"42 units and 7 units."}}},True))
    assert bool(result)==ok
    assert n==limit and sorted(finished)==reserved


def test_matrix_recheck(group,monkeypatch):
    import dual_review
    monkeypatch.setenv("HJ_RECHECK","1")
    old=dual_review.complete
    async def reply(name,prompt,**kw):
        if kw.get("rules")!=adjudicate.RULES:
            return await old(name,prompt,**kw)
        task=json.loads(prompt)["issues"]["0"]
        key,text=next(iter(task["sources"].items()))
        return json.dumps(dict(answers=[dict(issue="0",id=key,quote=text)])),{}
    with patch("dual_review.complete",reply):
        events=ask(group,comparison=True,comparison_format="matrix",comparison_preset="architecture")
    assert events[-1][0]=="done",events
    matrix=next(d for e,d in events if e=="matrix")
    assert matrix["review_calls"]==2
    assert any(c["reason"]=="dual_rechecked" for c in matrix["cells"])
    assert len(group.ledger())==4 and len(group.history().json()["history"])==1


def test_broken_rerank(monkeypatch,tmp_path):
    monkeypatch.setenv("HJ_RERANK_DIR",str(tmp_path))
    assert runtime.rerank("GPU",[],[2,1])==([2,1],"fallback")


@pytest.mark.skipif(not os.getenv("HJ_EMBED_DIR"),reason="E5 assets required")
def test_upload_prewarm_and_restart(tmp_path,monkeypatch):
    import local_e5
    import test_multi_study
    case=test_multi_study.MultiStudyTest()
    folder=os.environ["HJ_EMBED_DIR"]
    try:
        with patch("retrieval_runtime.schedule"):
            case.setUp()
        text="Unique precomputation sentinel 5836."
        case.upload(text)
        runtime._work.submit(lambda:None).result(timeout=30)
        db=case.root/"e5-v1.sqlite3"
        assert db.is_file() and text.encode() not in db.read_bytes()
        with sqlite3.connect(db) as conn:
            assert conn.execute("SELECT count(*) FROM vectors").fetchone()==(1,)
        local_e5._load.cache_clear()
        with patch.object(local_e5.E5,"_batch",side_effect=AssertionError("cache miss")):
            assert len(local_e5.encode(folder,[text],query=False)[0])==384
    finally:
        case.doCleanups()


@pytest.mark.skipif(not os.getenv("HJ_RERANK_DIR"),reason="MiniLM assets required")
def test_actual_reranker():
    chunks=[dict(quote=s) for s in ("parameters","training","GPU memory","inference")]
    order,status=runtime.rerank("GPU memory",chunks,[0,1,2,3])
    assert status=="applied" and order[0]==0 and order.index(2)<2 and sorted(order)==list(range(4))

@pytest.mark.parametrize("agree",[False,True])
def test_single_conflict_recheck(monkeypatch,agree):
    import test_dual_api
    case=test_dual_api.DualApi()
    calls=[]
    async def reply(name,prompt,**kw):
        calls.append(name)
        if kw.get("rules")==adjudicate.RULES:
            quote="Flux is 42." if agree or name=="DeepSeek" else "Flux is 17."
            return json.dumps(dict(answers=[dict(issue="0",id="E1",quote=quote)])),{}
        value="42" if name=="DeepSeek" else "17"
        text="Flux is "+value+"."
        return json.dumps(dict(claims=[dict(topic="answer",statement=text,evidence_id="E1",
            quote=text,page=1,value=value)])),{}
    try:
        case.setUp()
        monkeypatch.setenv("HJ_RECHECK","1")
        with patch("dual_review.complete",reply),patch("cloud_study._extract",
                return_value=[dict(page=1,quote="Flux is 42. Flux is 17.")]):
            result=case.ask().text
        assert len(calls)==4 and "event: done" in result,result
        assert ("暂无可采纳" in result)==(not agree)
        assert ("复审原文" in result)==agree
    finally:
        case.doCleanups()


@pytest.mark.parametrize("value",["4000","0.1","-0.5","2.5e-4"])
def test_numeric_sentence_boundary(value):
    from deep_review import _extract_numbers
    from decimal import Decimal
    assert _extract_numbers("setting = "+value+". Next.")==[Decimal(value)]
    assert _extract_numbers("setting = "+value+".")==[Decimal(value)]
    assert not _extract_numbers("version 1.2.3")


def test_focus_and_units():
    from deep_review import _comparable_value
    assert _comparable_value("10,000 times")==_comparable_value("10000倍")
    assert _comparable_value("10%")!=_comparable_value("10")
    assert adjudicate.relevant("dropout 概率","Pdrop = 0.2.")
    assert not adjudicate.relevant("d_model 是多少","base 6 512 2048")
    assert not adjudicate.relevant("英法 BLEU","English to German")
    assert adjudicate.relevant("学习率和优化器","The optimizer is SGD.",single_focus=True)


def test_duplicate_topic_cannot_promote_disputed_value(monkeypatch):
    import test_dual_api
    case=test_dual_api.DualApi()
    chunks=[dict(page=i,quote=f"The reported score is {v}.") for i,v in enumerate(("21.8","21.0"),1)]
    async def reply(name,prompt,**kw):
        if kw:
            return '{"answers":[]}',{}
        n=1 if name=="DeepSeek" else 2
        quote=chunks[n-1]["quote"]
        row=dict(topic="answer",evidence_id=f"E{n}",page=n,quote=quote,
                 statement=quote,value=("21.8" if n==1 else "21.0"))
        return json.dumps(dict(claims=[row,dict(row,topic="result")] if n==2 else [row])),{}
    try:
        case.setUp()
        case.body["question"]="报告的分数是多少？"
        monkeypatch.setenv("HJ_RECHECK","1")
        with patch("dual_review.complete",reply),patch("cloud_study._extract",return_value=chunks):
            result=case.ask().text
        conclusion,notes=result.split("【结论】")[1].split("【局限】")
        assert all(v not in conclusion and v in notes for v in ["21.0","21.8"])
    finally:
        case.doCleanups()
