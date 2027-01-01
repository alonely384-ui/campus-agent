from types import SimpleNamespace
from unittest.mock import patch
import json
import pytest

import test_dual_api
from review_precision import precision_pair

Q="Double Quantization 平均每个参数节省多少 bits？"
A="Double Quantization, a method that quantizes the quantization constants, saving an average of about 0.37 bits per parameter (approximately 3 GB for a 65B model)."
B="On average, for a blocksize of 64, this quantization reduces the memory footprint per parameter from 32/64 = 0.5 bits, to 8/64 + 32/(64 · 256) = 0.127 bits, a reduction of 0.373 bits per parameter."


def pair(a,b,question=Q,source="one"):
    return precision_pair(question,[SimpleNamespace(
        primary_claim=SimpleNamespace(quote=a,source="one",stance="affirm"),
        secondary_claim=SimpleNamespace(quote=b,source=source,stance="affirm"))])


def test_rounding_only_when_explicit():
    assert pair(A,B) and pair(B,A)
    assert not pair(A.replace("about ",""),B)
    assert not pair(A,B.replace("0.373","0.375"))
    assert not pair(A,B.replace("bits","bytes"))
    assert not pair(A,B.replace("per parameter","per token"))
    assert not pair(A,B,source="two")
    assert not pair(A,B,question="平均每个参数节省多少字节？")
    assert not pair(A,"This is not "+B)
    assert not pair(A,B+B)


def test_rounding_route(monkeypatch):
    f=test_dual_api.DualApi()
    f.setUp()
    try:
        monkeypatch.setenv("HJ_RECHECK","1")
        calls=[]
        async def reply(name,prompt,**kwargs):
            calls.append(name)
            i=1 if name=="DeepSeek" else 2
            quote=[A,B][i-1]
            return json.dumps({"claims":[dict(topic="answer",evidence_id=f"E{i}",page=i,statement=quote,
                                               quote=quote,value=["0.37","0.373"][i-1])]}),{}
        f.body["question"]=Q
        with patch("dual_review.complete",reply),patch("cloud_study._extract",return_value=[dict(page=1,quote=A),dict(page=2,quote=B)]):
            response=f.ask()
        assert len(calls)==2 and "舍入后相符" in response.text
        assert "暂无可采纳" not in response.text and "[E1]" in response.text and "[E2]" in response.text
    finally:
        f.doCleanups()


def test_grouped_citations():
    from cloud_study import checked_references
    pool=[dict(id="E1",page=3),dict(id="E2",page=7)]
    assert checked_references("数据[E1, E2]",pool)==("数据[E1][E2]（PDF 第 3、7 页）","")
    assert checked_references("数据[E1]（PDF 第 3 页）",pool)[1]==""
    for bad in ["[E1] [PDF第7页]","[E2] [E1-E4]","[E1,E4]","[E2]【E1】","[E1] [E?]","第3页[E2]","无引文"]:
        assert checked_references(bad,pool)[1]



def test_excluded_metric():
    from adjudicate import relevant
    assert relevant("逐篇报告验证集样本数量，不要答准确率。","The validation set contains 321 records.")
    assert not relevant("验证集准确率是多少？","The validation set contains 321 records.")
