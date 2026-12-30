import os
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from cloud_study import _text_overlap_retrieve
from dual_review import revisit
from paper_retrieval import Paper, compare_pool, single
import test_legacy_rag_bridge


def test_fulltext_covers_last_page_and_keeps_page_ids():
    chunks = [dict(page=i,quote=f"Training conditions {i}") for i in range(1,13)]
    assert len(_text_overlap_retrieve(chunks,"training")[0]) == 6
    items,mode = single(chunks,"训练")
    assert mode=="short_fulltext" and items[-1]==dict(chunks[-1],id="E12")


def test_section_recall_and_reference_penalty():
    chunks = [dict(page=i,quote="attention "*105) for i in range(1,55)]
    chunks += [dict(page=55,quote="6.1 Ablation Study\nThe score decreased."),
               dict(page=56,quote="References\nAblation study of attention")]
    items,mode = single(chunks,"attention 消融")
    assert "section_rrf" in mode
    assert 55 in [i["page"] for i in items] and items[0]["page"]!=56


def test_dense_failure_cannot_invent_match():
    with patch.dict(os.environ,HJ_EMBED_DIR="nonexistent-test-model"):
        paper=Paper([dict(page=1,quote="attention mechanisms")])
        assert not paper.rank("unrelatedzz")
        assert paper.mode=="degraded_dense_failed"


def test_compare_dimensions_and_aliases():
    pool={}
    for doc in ("a","b"):
        for i,w in enumerate(["intro","optimizer","accuracy"]):
            pool[f"E{len(pool)+1}"]=dict(page=i+1,quote=w,title=doc,document_id=doc)
    selected=compare_pool(pool,"compare",["优化器","准确率"],620)
    assert set(selected)=={"E2","E3","E5","E6"}
    assert all(pool[k] is v for k,v in selected.items())


def test_conflict_finds_new_page_without_overwriting_original_ids():
    evidence=[dict(page=1,id="E1",quote="8 attention heads"),dict(page=2,id="E2",quote="16 attention heads")]
    cf=SimpleNamespace(primary_claim=SimpleNamespace(evidence_id="E1",value="8"),
                       secondary_claim=SimpleNamespace(evidence_id="E2",value="16"))
    chunks=evidence+[dict(page=3,quote="Base uses 8 attention heads."),dict(page=4,quote="128 attention heads")]
    extra,note=revisit(chunks,evidence,[cf],"attention heads")
    assert extra==[dict(chunks[2],id="E3")] and "E3" in note


def test_fixture_ranks():
    Fixtures = test_legacy_rag_bridge.FixedQuestionComparisonTests
    Fixtures.setUpClass()
    if Fixtures.papers is None:
        pytest.skip("PDF fixtures absent")
    ranks=[]
    for filename,question,witness,_ in Fixtures.SPECS:
        chunks=Fixtures()._chunks("a",filename)
        def rank(items):
            return next((i for i,c in enumerate(items,1) if witness.lower() in c["quote"].lower()),99)
        ranks.append((rank(_text_overlap_retrieve(chunks,question)[0]),rank(Paper(chunks).rank(question,10))))
    print("old vs new exact witness ranks",ranks)
    assert all(new<=old for old,new in ranks)


def test_large_comparison_preserves_both_papers():
    import test_multi_study as multi
    case=multi.MultiStudyTest()
    try:
        case.setUp()
        folder=test_legacy_rag_bridge._find_papers_dir()
        if not folder or not (folder/"2005.14165v4.pdf").exists():
            pytest.skip("PDF fixtures absent")
        ids=[case.upload(raw=(folder/name).read_bytes(),filename=name)
             for name in ("1706.03762v7.pdf","2005.14165v4.pdf")]
        with case.mock_provider():
            response=case.ask(ids=ids,question="比较硬件和模型参数规模",comparison=True,comparison_format="markdown")
            assert response.status_code==200,response.text[:200]
            events=multi.decode_events(response.text)
            assert events[-1][0]=="done",events[-1]
            assert events[0][1]["retrieval_mode"]=="per_paper"
            assert events[0][1]["prompt_bytes"]<=300000
            print("comparison bytes",events[0][1]["prompt_bytes"])
            assert len(case.calls)==1
    finally:
        case.doCleanups()


def test_disagreement_stream_and_history():
    import json
    import test_dual_api
    case=test_dual_api.DualApi()
    try:
        case.setUp()
        chunks=[dict(page=1,quote="Photon flux is 8 units."),dict(page=2,quote="Photon flux is 16 units.")]
        chunks.extend(dict(page=i,quote="Photon flux measurement. "+"sample "*150) for i in range(3,55))
        chunks.append(dict(page=55,quote="The calibration value is 8 units."))
        calls=[]
        async def respond(name,prompt):
            calls.append(name)
            number="8" if name=="DeepSeek" else "16"
            item=next(i for i in json.loads(prompt)["evidence"] if "is "+number+" units" in i["text"])
            claim=dict(topic="answer",statement=item["text"],value=number,quote=item["text"],
                       page=item["page"],evidence_id=item["id"])
            return json.dumps({"claims":[claim]}),{}
        with patch("cloud_study._extract",return_value=chunks),patch("dual_review.complete",respond):
            response=case.ask()
        assert len(calls)==2 and "分歧" in response.text,response.text[-450:]
        row=case.client.get("/study/history/"+case.body["document_id"]).json()["history"][0]
        assert "E11" in row["answer"] and row["evidence"][-1]["page"]==55,row["answer"]
    finally:
        case.doCleanups()


def test_large_matrix_binds_each_source():
    import pymupdf
    case=test_legacy_rag_bridge.MultiComparisonOptimizationTests()
    try:
        case.setUp()
        ids=[]
        for value in (42,43,44):
            with pymupdf.open() as pdf:
                for _ in range(110):
                    page=pdf.new_page()
                    page.insert_text((40,40),f"Photon flux is {value} units. Architecture training LayerNorm.\n"+
                                     ("Training objective and experimental setup. "*2+"\n")*14)
                response=case.client.post("/documents/upload",content=pdf.tobytes(),
                    headers=dict(case.headers(),**{"content-type":"application/pdf","x-filename":"paper.pdf"}))
                ids.append(response.json()["id"])
        with case.mock_provider():
            response=case.client.post("/study/ask-multiple",headers=case.headers(),json={
                "document_ids":ids,"comparison":True,"comparison_format":"matrix",
                "comparison_preset":"architecture","question":"对比架构"})
        events=test_legacy_rag_bridge._decode_sse(response.text)
        assert events[0][1]["retrieval_mode"]=="per_paper" and events[-1][0]=="done",response.text[-350:]
        matrix=next(d for event,d in events if event=="matrix")
        assert len(matrix["cells"])==9
        found=[c for c in matrix["cells"] if c["status"]=="evidence_found"]
        assert {c["document_id"] for c in found}==set(ids)
        assert all(c["evidence"][0]["document_id"]==c["document_id"] for c in found)
    finally:
        case.doCleanups()
