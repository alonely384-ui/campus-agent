"""Offline E5 acceptance. HJ_EMBED_DIR selects the separately installed weights."""
import json
import os
from time import perf_counter
from unittest.mock import patch

import pytest

from cloud_study import _extract
from legacy_rag_bridge import HybridIndex, chunks_from_dicts
from paper_retrieval import Paper


def test_single_document_uses_passage_prefix_and_query_uses_original_text():
    class Encoder:
        def embed_passages(self, texts):
            assert texts == ["battery"]
            return [[1,0]]
        def embed_query(self, texts):
            assert texts == ["续航"]
            return [[1,0]]
    index=HybridIndex(chunks_from_dicts([dict(page=1,quote="battery")]),dense_embedder=Encoder())
    out=index.query("续航 expansion", use_dense=True, require_term_overlap=False,semantic_query="续航")
    assert out.meta["retrieval_mode"]=="normal" and out.hits[0].channels==("dense",)


def test_damaged_model_and_manual_disable(tmp_path,monkeypatch):
    monkeypatch.setenv("HJ_EMBED_DIR",str(tmp_path))
    (tmp_path/"model_quantized.onnx").write_bytes(b"broken")
    chunks=[dict(page=1,quote="battery capacity")]
    for flag,mode in [(False,"ablation_no_dense"),(True,"degraded_dense_failed")]:
        paper=Paper(chunks,use_dense=flag)
        assert paper.rank("battery")==chunks
        assert paper.mode==mode


@pytest.mark.skipif(not os.getenv("HJ_EMBED_DIR"),reason="local E5 assets not configured")
def test_real_cross_language_api(monkeypatch):
    monkeypatch.delenv("HJ_RERANK_DIR",raising=False)
    import test_dual_api
    from test_legacy_rag_bridge import _find_papers_dir
    from local_e5 import _load
    from paper_retrieval import single
    chunks=_extract(_find_papers_dir()/"2106.09685v2.pdf")
    questions=[("这种做法可以节省多少显存？","350GB"),
               ("部署之后会不会让推理变慢？","no additional inference latency"),
               ("可学习的权重数量减少了几倍？","10,000 times")]
    for q,witness in questions:
        assert not Paper(chunks,use_dense=False).rank(q)
        start=perf_counter()
        items,mode=single(chunks,q)
        assert mode=="section_rrf_normal",mode
        rank=next(i for i,c in enumerate(items,1) if witness in c["quote"])
        print(q,rank,round(perf_counter()-start,3))
    model=_load(os.environ["HJ_EMBED_DIR"])
    assert len(model.cache)>0
    count=len(model.cache)
    case=test_dual_api.DualApi()
    try:
        # Fixture uploads are unrelated to the repeated-query cache check.
        with patch("retrieval_runtime.schedule"):
            case.setUp()
        case.body["question"]=questions[0][0]
        with patch("cloud_study._extract",return_value=chunks):
            response=case.ask()
        assert "section_rrf_normal" in response.text and "event: done" in response.text,response.text[-300:]
        assert len(case.calls)==2
        for name,prompt in case.calls:
            assert any("350GB" in item["text"] for item in json.loads(prompt)["evidence"])
        assert len(model.cache)==count
    finally:
        case.doCleanups()
