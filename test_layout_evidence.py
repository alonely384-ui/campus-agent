from pathlib import Path
import json
from unittest.mock import patch
import pytest
import pymupdf
from cloud_study import _extract
import test_dual_api
import layout_evidence as le

PDF=Path(__file__).parent/"examples/1706.03762v7.pdf"
BLEU="英法翻译报告的 BLEU 是多少？"


@pytest.mark.parametrize("model,field,value",[
    ("base","d_model",512),("big","d_model",1024),("base","d_ff",2048),
    ("big","d_ff",4096),("base","多头注意力有几个头",8),("big","注意力头数",16)])
def test_row_column(model,field,value):
    result=le.table(PDF,model+" 模型的 "+field+"？")
    assert result[1].endswith(f"为 {value}。")
    assert all(page==9 and any(c["page"]==page and text in c["quote"] for c in _extract(PDF))
               for page,text in result[3])


def test_refuse_ambiguous_and_missing(tmp_path):
    for q in ["base和big的d_model是多少","base的d_model和d_ff是多少","base模型的多头注意力为什么更快？","base模型多头注意力的复杂度是什么？"]:
        assert not le.request(q)
    with pymupdf.open(PDF) as d:
        d.select([8,8])
        d.save(tmp_path/"twice.pdf")
    assert le.table(tmp_path/"twice.pdf","base模型的 d_model 是多少") is None
    for q in ["摘要中英法BLEU是多少","英德翻译BLEU多少","英法BLEU最高值","英法BLEU在2017年是多少"]:
        assert le.discrepancy(_extract(PDF),q) is None


@pytest.mark.parametrize("dual",[False,True])
@pytest.mark.parametrize("q,expected",[("base 模型的 d_model 是多少？",["512","第 9 页"]),
                                      ("base 模型多头注意力有几个头？",["为 8。"]),
                                      (BLEU,["41.8","41.0","第 1 页","第 8 页"])])
def test_authenticated_route(q,expected,dual):
    case=test_dual_api.DualApi()
    case.setUp()
    try:
        case.body.update(question=q,dual_review=dual)
        async def empty(name,prompt):
            case.calls.append(name)
            return '{"claims":[]}',{}
        with patch("public_study.checked",return_value=PDF),patch("dual_review.complete",empty):
            r=case.ask()
        assert "event: done" in r.text,r.text[-350:]
        data=[json.loads(s[6:]) for s in r.text.splitlines() if s.startswith("data: ")]
        msg=next(v["text"] for v in data if "text" in v)
        assert all(x in msg for x in expected)
        assert len(case.calls)==(2 if dual else 0)
        assert len(data[-1]["anchors"])==2
        from legacy_reader import _exact_span
        by_id={e["id"]:e for frame in data for e in frame.get("items",[]) if "page" in e}
        with pymupdf.open(PDF) as doc:
            for key,quotes in data[-1]["anchors"].items():
                assert _exact_span(doc[by_id[key]["page"]-1],quotes[0])
        assert "不代表模型达成一致" in msg if dual else "双模型" not in msg
        history=case.client.get("/study/history/"+case.body["document_id"])
        assert expected[0] in history.text
    finally:
        case.doCleanups()
