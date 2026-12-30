"""Offline regression for the production LoRA failure and related conditions."""
import json
import os
from unittest.mock import patch

import pytest

from adjudicate import relevant
from experiment_scope import permits

QUESTION="在 r = 4 的检查点压缩示例里，作者只适配了哪两个投影矩阵？"
RIGHT="With r = 4 and only the query and value projection matrices being adapted, the checkpoint size is reduced."
WRONG="To our surprise, a rank as small as one suffices for adapting both Wq and Wv."


@pytest.mark.parametrize("q,good,bad",[
    (QUESTION,RIGHT,WRONG),
    ("r=4","rank of 4","r=40"),
    ("r = 4","r=4.0","r=4.5"),
    ("r=4","r = 4","not r=4"),
    ("学习率=0.001","learning rate of 1e-3","learning rate of 1e-4"),
    ("dropout=10%","dropout is 0.1","dropout is 10"),
    ("GPT-3 175B","GPT-3 175B","GPT-3 13B"),
    ("GPT-3","GPT-3 model","GPT-3.5 model"),
    ("base 模型","base model","big model"),
    ("WMT14 英法 BLEU","WMT 2014 English-to-French BLEU","WMT 2014 English-to-German BLEU"),
    ("WMT14 BLEU","WMT 2014 BLEU","WMT 2016 BLEU"),
    ("CIFAR-10 准确率","CIFAR10 accuracy","CIFAR100 accuracy"),
    ("MNLI 准确率","On MNLI accuracy was 90%","On MNLI F1 was 90%"),
])
def test_condition(q,good,bad):
    assert relevant(q,good)
    assert not relevant(q,bad)


def test_matrix_wrong_experiment():
    import test_comparison_contract
    from comparison_contract import parse_matrix
    fixture=test_comparison_contract.ComparisonContractTest()
    fixture.setUp()
    fixture.pool["E1"]["quote"]="At r=4 we used 117 million parameters. At r=1 we used 16 million parameters."
    for value,expected in [("117 million parameters","evidence_found"),("16 million parameters","needs_review")]:
        raw=json.dumps({"cells":[fixture.cell(value=value,condition="")]})
        matrix=parse_matrix(raw,fixture.scope,fixture.pool,["参数规模"],question="r=4")
        assert matrix["cells"][0]["status"]==expected


@pytest.mark.parametrize("correct",[False,True])
def test_recheck_excludes_other_rank(monkeypatch,correct):
    import test_dual_api
    case=test_dual_api.DualApi()
    calls=[]
    async def reply(name,prompt,**kw):
        calls.append(name)
        if kw:
            quote,key=(RIGHT,"E2") if correct else (WRONG,"E1")
            return json.dumps(dict(answers=[dict(issue="0",id=key,quote=quote)])),{}
        return json.dumps(dict(claims=[dict(topic="answer",statement=WRONG,quote=WRONG,
                                            evidence_id="E1",page=10)])),{}
    try:
        case.setUp()
        case.body["question"]=QUESTION
        monkeypatch.setenv("HJ_RECHECK","1")
        with patch("dual_review.complete",reply),patch("cloud_study._extract",
                return_value=[dict(page=10,quote=WRONG),dict(page=5,quote=RIGHT)]):
            answer=case.ask().text.split("【结论】")[1].split("【局限】")[0]
        assert WRONG not in answer and len(calls)==4
        assert (RIGHT in answer)==correct
        assert ("暂无可采纳" in answer)!=correct
    finally:
        case.doCleanups()


@pytest.mark.skipif(not os.getenv("HJ_RERANK_DIR") or not os.getenv("HJ_EMBED_DIR"),reason="local weights required")
def test_real_lora_ranking():
    from cloud_study import _extract
    from test_legacy_rag_bridge import _find_papers_dir
    from paper_retrieval import single
    chunks=_extract(_find_papers_dir()/"2106.09685v2.pdf")
    hits,mode=single(chunks,QUESTION)
    print(mode,[(c["page"],"query and value" in c["quote"]) for c in hits])
    assert mode=="section_rrf_normal_rerank_applied"
    assert hits[0]["page"]==5 and "query and value" in hits[0]["quote"]
    assert permits(QUESTION, hits[0]["quote"], value="query and value")


def test_no_paraphrase_switch():
    from experiment_scope import claim_matches
    assert not claim_matches("在 MNLI 上的准确率？",dict(quote="On MNLI accuracy was good.",statement="SST-2 准确率很高。"))
    assert not permits("r=4","For r=4 dataset A was used. Dataset B reached 99%.",
                       value="99%",condition="dataset A")


def test_old_bleu_and_model_size():
    assert relevant("英法翻译报告的 BLEU 是多少？","On the English-to-French task, BLEU was 41.0.")
    assert relevant("base 模型的 dropout 概率？","For the base model, we use a rate of Pdrop = 0.1.")
    assert not relevant("base 模型的 d_model 是多少？","The dimension is dmodel = 512.")


def test_contrast_is_not_the_requested_task():
    q="WMT 2014 英德翻译任务中，Transformer 在摘要报告的 BLEU 达到多少？请区分英法结果。"
    assert relevant(q,"Our model achieves 28.4 BLEU on the WMT 2014 English-\nto-German translation task.")
    assert not relevant(q,"On WMT 2014 English-to-French we report a BLEU score of 41.8.")
    assert relevant("比较英德和英法 BLEU","English-to-French BLEU score of 41.8")
    assert not relevant("英法 BLEU","English-to-German BLEU score of 28.4")
