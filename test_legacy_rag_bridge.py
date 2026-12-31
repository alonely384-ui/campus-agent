"""V4 检索证据回归：旧 RAG 内核适配层与 R2 遗留反例。

覆盖：
1. 旧实现口径（移植对照旧 tests/test_retrieval_fallback.py、tests/test_rag_diversity.py
   与旧数值样本）：词法/哈希向量/BM25/RRF/权重回正/来源限流/参考文献降权；
2. 固定问题检索对照：旧 _text_overlap_retrieve 与新的混合 _retrieve 在同一批真实 PDF 上；
3. 引用页码映射：V4 1200/1050 窗口原样回填 document_id/page/quote 并通过 _evidence_map；
4. Dense 关闭、缺失、异常、非法向量四类回退与成功路径；
5. 双账号端到端隔离；
6. 本地耗时观察（东京 2 核 4GB 的代理测量，并非服务器实测）。
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import re
import statistics
import sys
import tempfile
import time
import tracemalloc
import unittest
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True

import httpx
import pymupdf
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import cloud_study
from account18 import AccountService
from evidence_support import citation_text, claim_issues
from legacy_rag_bridge import (
    DIM,
    MAX_PER_SOURCE,
    BridgeChunk,
    HybridIndex,
    bm25_rank,
    build_bm25,
    channel_mode_and_weights,
    chunks_from_dicts,
    configured_weights,
    diversify_by_source,
    effective_rrf_k,
    embed,
    fuse_rankings,
    looks_like_citation,
    stem,
    tokens,
    v4_windows_from_pages,
)
from multi_scope import ScopedDocument, SelectionGuard, SelectionScope, install_selection_guard
from multi_study import (
    MultipleQuestion,
    _checked_block,
    _matrix_max_tokens,
    _resolved_comparison_format,
    install_multi_study,
)
from comparison_contract import parse_matrix, prompt_for, render_answer
from pdf_documents import create_pdf_router

DOC_A = "a" * 32
DOC_B = "b" * 32
_REAL_ASYNC_CLIENT = httpx.AsyncClient
PAPER_NAMES = ("1706.03762v7.pdf", "2106.09685v2.pdf", "2305.14314v1.pdf")


def _find_papers_dir() -> Path | None:
    import os
    custom = os.getenv("HJ_TEST_PAPERS")
    if custom and (Path(custom)/PAPER_NAMES[0]).is_file():
        return Path(custom)
    here = Path(__file__).resolve().parent
    for parent in [here, *here.parents]:
        for candidate in (
            parent / "hengjian-v3" / "demo-data" / "papers",
            parent / "outputs" / "hengjian-v3" / "demo-data" / "papers",
        ):
            if (candidate / PAPER_NAMES[0]).is_file():
                return candidate
    return None


def _find_ins12() -> Path | None:
    here = Path(__file__).resolve().parent
    for parent in [here, *here.parents]:
        for candidate in (parent / "ins12", parent / "v3-ui2" / "ins12"):
            if (candidate / "assigned/demo/numeric-audit-results.json").is_file() and (
                candidate / "review3/three-paper.json"
            ).is_file():
                return candidate
    return None


def _synthetic_pages(document_id: str, filename: str, page_texts: tuple[str, ...], version: str = "v1"):
    windows = v4_windows_from_pages(document_id, filename, page_texts, version_hash=version)
    scope = SelectionScope(1, (ScopedDocument(document_id, filename, version, page_texts),))
    return windows, scope


class FixedEmbedder:
    """测试替身：按文本查表返回向量；failure 非空时直接抛错。"""

    def __init__(self, table: dict[str, list[float]], failure: Exception | None = None):
        self.table = table
        self.failure = failure
        self.calls = 0

    def embed(self, texts):
        self.calls += 1
        if self.failure is not None:
            raise self.failure
        return [self.table[text] for text in texts]


class LegacyCoreParityTests(unittest.TestCase):
    """旧检索内核的公式与行为对照。"""

    def test_tokens_stem_and_hash_embedding_follow_legacy_rules(self):
        self.assertEqual(stem("training"), "train")
        self.assertEqual(stem("trained"), "train")
        self.assertEqual(stem("gpus"), "gpu")
        self.assertEqual(stem("models"), "model")
        self.assertEqual(stem("studies"), "stud")  # 旧实现按 ies 去尾得到 stud
        self.assertEqual(stem("us"), "us")
        self.assertEqual(
            tokens("8 NVIDIA P100 GPUs"),
            [("w:nvidia", 1.0), ("w:p100", 1.0), ("w:gpu", 1.0),
             ("b:nvidia_p100", 0.5), ("b:p100_gpu", 0.5)],
        )
        self.assertEqual(tokens("奖学金"), [("c:奖学", 1.0), ("c:学金", 1.0)])
        self.assertIn("w:beta1", [name for name, _ in tokens("β1 = 0.9")])

        vector = embed("8 NVIDIA P100 GPUs")
        self.assertEqual(len(vector), DIM)
        self.assertEqual(vector, embed("8 NVIDIA P100 GPUs"))
        self.assertAlmostEqual(math.sqrt(sum(value * value for value in vector)), 1.0, places=9)

        import zlib
        plain = embed("gpu layers")
        weighted = embed("gpu layers", {"w:gpu": 4.0})
        names = [name for name, _ in tokens("gpu layers")]
        gpu_index = zlib.crc32(names[0].encode()) % DIM
        layer_index = zlib.crc32(names[1].encode()) % DIM
        self.assertGreater(plain[gpu_index], 0.0)
        self.assertGreater(weighted[layer_index], 0.0)
        self.assertGreater(weighted[gpu_index], plain[gpu_index])

    def test_fuse_rankings_matches_legacy_formula_and_defaults(self):
        order, fused, channels = fuse_rankings([], ["a", "b"], [], top_k=2)
        self.assertEqual(order, ["a", "b"])
        self.assertAlmostEqual(fused["a"], 2.0 / 61)
        self.assertEqual(channels["a"], ["hash"])

        order, fused, channels = fuse_rankings(["a"], ["b"], ["c"], top_k=3)
        self.assertEqual(set(order), {"a", "b", "c"})
        self.assertAlmostEqual(fused["a"], 2.0 / 61)
        self.assertAlmostEqual(fused["c"], 1.0 / 61)
        self.assertEqual(channels["a"], ["dense"])
        self.assertEqual(fuse_rankings([], [], [], 4), ([], {}, {}))

        _, explicit, _ = fuse_rankings(
            [], ["b"], ["c"], 2,
            weights={"dense": 0.0, "hash": 1.0, "bm25": 2.0}, rrf_k=60,
        )
        self.assertAlmostEqual(explicit["b"], 1.0 / 61)
        self.assertAlmostEqual(explicit["c"], 2.0 / 61)

        zero_order, zero_fused, zero_channels = fuse_rankings(
            ["x"], [], [], 1,
            weights={"dense": 0.0, "hash": 0.0, "bm25": 0.0}, rrf_k=60,
        )
        self.assertEqual(zero_order, ["x"])
        self.assertEqual(zero_fused["x"], 0.0)
        self.assertEqual(zero_channels["x"], ["dense"])

    def test_channel_mode_weight_renormalisation(self):
        configured = {"dense": 2.0, "bm25": 1.0, "hash": 0.5}
        self.assertEqual(
            channel_mode_and_weights(configured, False, []),
            ("ablation_no_dense", {"dense": 0.0, "bm25": 1.0, "hash": 0.5}),
        )
        self.assertEqual(channel_mode_and_weights(configured, True, []), ("normal", dict(configured)))

        mode, weights = channel_mode_and_weights(configured, True, ["dense"])
        self.assertEqual(mode, "degraded_dense_failed")
        self.assertAlmostEqual(weights["dense"], 0.0)
        self.assertAlmostEqual(weights["hash"], 0.5 * 3.5 / 1.5)
        self.assertAlmostEqual(weights["bm25"], 1.0 * 3.5 / 1.5)

        mode, weights = channel_mode_and_weights(configured, True, ["hash"])
        self.assertEqual(mode, "degraded_channel_failed")
        self.assertAlmostEqual(weights["hash"], 0.0)
        self.assertAlmostEqual(weights["dense"], 2.0 * 3.5 / 3.0)
        self.assertAlmostEqual(weights["bm25"], 1.0 * 3.5 / 3.0)

        mode, weights = channel_mode_and_weights({"dense": 0.0, "bm25": 0.0, "hash": 0.0}, True, ["dense"])
        self.assertEqual(weights, {"dense": 0.0, "bm25": 0.0, "hash": 0.0})

    def test_environment_overrides_and_clamping(self):
        self.assertEqual(configured_weights({}), {"dense": 2.0, "bm25": 1.0, "hash": 0.5})
        self.assertEqual(
            configured_weights({"RAG_W_DENSE": "3.25", "RAG_W_HASH": "-1", "RAG_W_BM25": "2"}),
            {"dense": 3.25, "bm25": 2.0, "hash": 0.0},
        )
        self.assertEqual(effective_rrf_k({"RAG_RRF_K": "20"}), 20)
        self.assertEqual(effective_rrf_k({}), 60)

    def test_bm25_scores_and_ranking(self):
        texts = ["alpha beta gamma", "alpha alpha delta", "delta epsilon"]
        tokenized = [tokens(text) for text in texts]
        index = build_bm25(tokenized)
        self.assertEqual(bm25_rank(index, tokens("delta"), 3), [2, 1])
        self.assertEqual(bm25_rank(index, tokens("alpha"), 3), [1, 0])
        self.assertEqual(bm25_rank(index, tokens("zebra"), 3), [])

        idf = math.log(1 + (3 - 2 + 0.5) / (2 + 0.5))
        avg = 8 / 3
        expected_short = idf * 1 * 2.2 / (1 + 1.2 * (0.4 + 0.6 * 2 / avg))
        expected_long = idf * 1 * 2.2 / (1 + 1.2 * (0.4 + 0.6 * 3 / avg))
        self.assertGreater(expected_short, expected_long)

    def test_tokens_cache_returns_fresh_lists(self):
        first = tokens("alpha beta")
        first.append(("tamper", 9.0))
        second = tokens("alpha beta")
        self.assertNotIn(("tamper", 9.0), second)
        self.assertEqual(second, [("w:alpha", 1.0), ("w:beta", 1.0), ("b:alpha_beta", 0.5)])

    def test_diversify_by_source_limits_and_backfills(self):
        items = [("hot.pdf", n) for n in range(4)] + [("other-a.pdf", 5), ("other-b.pdf", 6)]
        out = diversify_by_source(items, 4, lambda item: item[0])
        self.assertEqual(len(out), 4)
        self.assertLessEqual(sum(1 for source, _ in out if source == "hot.pdf"), MAX_PER_SOURCE)
        self.assertIn("other-a.pdf", [source for source, _ in out])
        self.assertIn("other-b.pdf", [source for source, _ in out])

        single = [("only.pdf", n) for n in range(5)]
        self.assertEqual(diversify_by_source(single, 4, lambda item: item[0], single_source=True), single)

        backfill = [("only.pdf", n) for n in range(6)]
        out = diversify_by_source(backfill, 4, lambda item: item[0])
        self.assertEqual(len(out), 4)
        self.assertTrue(all(source == "only.pdf" for source, _ in out))

        short = [("a.pdf", 1), ("b.pdf", 2)]
        self.assertEqual(diversify_by_source(short, 4, lambda item: item[0]), short)

class DenseFallbackTests(unittest.TestCase):
    """Dense 关闭、缺失、异常、非法向量与成功路径。"""

    def setUp(self):
        self.texts = [
            "training alpha gamma",
            "training beta delta",
            "training epsilon zeta",
        ]
        self.chunks = [
            BridgeChunk(index=i, document_id=DOC_A, source="paper.pdf", page=i + 1,
                        source_id=f"{DOC_A}:p{i + 1}:0", quote=text)
            for i, text in enumerate(self.texts)
        ]
        self.question = "training overview"
        self.embedder = FixedEmbedder({
            self.question: [1.0, 0.0],
            self.texts[0]: [0.0, 1.0],
            self.texts[1]: [1.0, 0.0],
            self.texts[2]: [0.0, 1.0],
        })

    def test_dense_off_is_default_and_never_calls_embedder(self):
        spy = FixedEmbedder({}, failure=AssertionError("dense embedder must not be called"))
        index = HybridIndex(self.chunks, dense_embedder=spy)
        result = index.query(self.question, 3)
        self.assertEqual(spy.calls, 0)
        self.assertEqual(result.meta["retrieval_mode"], "ablation_no_dense")
        self.assertFalse(result.meta["dense_requested"])
        self.assertFalse(result.meta["degraded"])
        self.assertEqual(result.meta["failed_channels"], [])
        self.assertFalse(result.meta["rerank_requested"])
        self.assertEqual(result.meta["rerank_status"], "disabled")
        self.assertEqual(result.meta["score_type"], "rrf")
        self.assertEqual(result.meta["match_status"], "matched")
        self.assertEqual(result.hits[0].chunk.index, 0)
        self.assertNotIn("dense", result.hits[0].channels)

    def test_dense_missing_degrades_and_keeps_lexical_channels(self):
        index = HybridIndex(self.chunks)
        baseline = index.query(self.question, 3, use_dense=False)
        degraded = index.query(self.question, 3, use_dense=True)
        self.assertEqual(degraded.meta["retrieval_mode"], "degraded_dense_failed")
        self.assertTrue(degraded.meta["degraded"])
        self.assertEqual(degraded.meta["failed_channels"], ["dense"])
        self.assertEqual(degraded.meta["channel_errors"]["dense"], "dense_embedder_unavailable")
        self.assertAlmostEqual(degraded.meta["effective_weights"]["dense"], 0.0)
        self.assertAlmostEqual(degraded.meta["effective_weights"]["hash"], 0.5 * 3.5 / 1.5)
        self.assertAlmostEqual(degraded.meta["effective_weights"]["bm25"], 1.0 * 3.5 / 1.5)
        self.assertEqual([hit.chunk.index for hit in degraded.hits], [hit.chunk.index for hit in baseline.hits])
        self.assertTrue(all("dense" not in hit.channels for hit in degraded.hits))

    def test_dense_runtime_failure_degrades_without_raising(self):
        broken = FixedEmbedder({}, failure=RuntimeError("onnx model missing"))
        index = HybridIndex(self.chunks, dense_embedder=broken)
        result = index.query(self.question, 3, use_dense=True)
        self.assertEqual(result.meta["retrieval_mode"], "degraded_dense_failed")
        self.assertEqual(result.meta["failed_channels"], ["dense"])
        self.assertEqual(result.meta["channel_errors"]["dense"], "RuntimeError")
        self.assertTrue(result.hits)

    def test_dense_invalid_vectors_degrade(self):
        class ShortEmbedder:
            def embed(self, texts):
                return [[1.0, 0.0]]
        result = HybridIndex(self.chunks, dense_embedder=ShortEmbedder()).query(
            self.question, 3, use_dense=True)
        self.assertEqual(result.meta["failed_channels"], ["dense"])
        self.assertEqual(result.meta["channel_errors"]["dense"], "dense_embedding_invalid")

        mismatched = FixedEmbedder({
            self.question: [1.0, 0.0, 0.0],
            self.texts[0]: [1.0, 0.0], self.texts[1]: [1.0, 0.0], self.texts[2]: [1.0, 0.0],
        })
        result = HybridIndex(self.chunks, dense_embedder=mismatched).query(
            self.question, 3, use_dense=True)
        self.assertEqual(result.meta["failed_channels"], ["dense"])
        self.assertEqual(result.meta["channel_errors"]["dense"], "dense_dimension_mismatch")

    def test_dense_success_promotes_semantic_hit_and_caches_vectors(self):
        index = HybridIndex(self.chunks, dense_embedder=self.embedder)
        off = index.query(self.question, 3, use_dense=False)
        on = index.query(self.question, 3, use_dense=True)
        self.assertEqual(off.hits[0].chunk.index, 0)
        self.assertEqual(on.meta["retrieval_mode"], "normal")
        self.assertTrue(on.meta["dense_requested"])
        self.assertEqual(on.meta["failed_channels"], [])
        self.assertEqual(on.hits[0].chunk.index, 1)
        self.assertEqual(on.hits[0].channels[0], "dense")
        calls_after_first = self.embedder.calls
        self.assertEqual(calls_after_first, 2)
        index.query(self.question, 3, use_dense=True)
        self.assertEqual(self.embedder.calls, calls_after_first + 1)

    def test_require_term_overlap_gate(self):
        index = HybridIndex(self.chunks)
        blocked = index.query("zebra quantum widget", 3)
        self.assertEqual(blocked.hits, [])
        self.assertEqual(blocked.meta["match_status"], "no_term_overlap")
        allowed = index.query("zebra quantum widget", 3, require_term_overlap=False)
        self.assertTrue(allowed.hits)

    def test_citation_penalty_demotes_reference_blocks(self):
        texts = [
            "attention mechanism in sequence models",
            "Vaswani et al. Attention is all you need. NeurIPS 2017. arXiv:1706.03762. attention mechanism.",
        ]
        chunks = [
            BridgeChunk(index=i, document_id=DOC_A, source="paper.pdf", page=i + 1,
                        source_id=f"{DOC_A}:p{i + 1}:0", quote=text)
            for i, text in enumerate(texts)
        ]
        plain = HybridIndex(chunks, citation_penalty=1.0).query("attention mechanism vaswani neurips", 2)
        penalised = HybridIndex(chunks, citation_penalty=0.0).query("attention mechanism vaswani neurips", 2)
        self.assertEqual(plain.hits[0].chunk.index, 1)
        self.assertIn("citation", plain.hits[0].channels)
        self.assertEqual(penalised.hits[0].chunk.index, 0)
        self.assertTrue(looks_like_citation(texts[1]))
        self.assertFalse(looks_like_citation(texts[0]))
        self.assertAlmostEqual(penalised.hits[-1].score, 0.0)

class V4WindowAndPageMappingTests(unittest.TestCase):
    """证据窗口、页码、quote 与 SelectionGuard 白名单的对接。"""

    def setUp(self):
        self.pages = (
            "Page one introduction to tokenizer statistics. " * 12,
            "Page two " + ("filler sentence about datasets. " * 30) + " unique_keyword_alpha appears here.",
            "Page three mentions photon_flux_42 only on this page. " * 6,
        )
        self.windows, self.scope = _synthetic_pages(DOC_A, "paper.pdf", self.pages, "vhash")

    def test_windows_match_v4_chunking_contract(self):
        expected = SelectionGuard._chunks(self.scope.documents[0])
        self.assertEqual(
            [(item.page, item.quote, item.source_id) for item in self.windows],
            [(item["page"], item["quote"], item["source_id"]) for item in expected],
        )
        self.assertTrue(all(item.source_id.startswith(DOC_A + ":p") for item in self.windows))
        for item in self.windows:
            offset = int(item.source_id.rsplit(":", 1)[1])
            self.assertEqual(offset % 1050, 0)
            self.assertEqual(item.quote, self.pages[item.page - 1][offset: offset + 1200].strip())

    def test_retrieval_returns_page_quote_and_passes_evidence_map(self):
        index = HybridIndex(self.windows)
        result = index.query("photon_flux_42", 3)
        self.assertTrue(result.hits)
        top = result.hits[0]
        self.assertEqual(top.chunk.page, 3)
        self.assertEqual(top.chunk.document_id, DOC_A)
        self.assertEqual(top.chunk.source, "paper.pdf")
        self.assertEqual(top.chunk.version_hash, "vhash")
        self.assertIn("photon_flux_42", top.chunk.quote)

        guard = SelectionGuard(None, "https://example.invalid", Path(tempfile.gettempdir()))
        item = {
            "id": top.chunk.source_id, "document_id": top.chunk.document_id,
            "page": top.chunk.page, "quote": top.chunk.quote, "version_hash": top.chunk.version_hash,
        }
        mapped = guard._evidence_map(self.scope, [item])
        self.assertIn(top.chunk.source_id, mapped)

        forged_page = dict(item, page=1)
        with self.assertRaises(HTTPException):
            guard._evidence_map(self.scope, [forged_page])
        forged_quote = dict(item, quote=top.chunk.quote + " tampered")
        with self.assertRaises(HTTPException):
            guard._evidence_map(self.scope, [forged_quote])

    def test_chunks_from_dicts_preserves_window_fields(self):
        chunks = SelectionGuard._chunks(self.scope.documents[0])
        wrapped = chunks_from_dicts(chunks, document_id=DOC_A, source="paper.pdf")
        self.assertEqual([item.source_id for item in wrapped], [item["source_id"] for item in chunks])
        self.assertEqual(wrapped[0].page, chunks[0]["page"])
        self.assertEqual(wrapped[0].offset, 0)

    def test_cross_document_index_keeps_document_identity(self):
        windows_b = v4_windows_from_pages(DOC_B, "other.pdf", ("Photon_flux_42 in second paper.",), version_hash="vhash-b")
        index = HybridIndex(self.windows + windows_b)
        result = index.query("photon_flux_42", 6, max_per_source=1)
        self.assertEqual({hit.chunk.document_id for hit in result.hits}, {DOC_A, DOC_B})
        self.assertTrue(all(hit.chunk.page >= 1 for hit in result.hits))


class CloudStudyRetrieveContractTests(unittest.TestCase):
    """cloud_study._retrieve 适配后的返回形状、限额、空命中与回退。"""

    def chunks(self):
        return [
            {"page": 1, "quote": "Photon flux is 42 units. Conditions apply."},
            {"page": 1, "quote": "Photon flux under condition two is 43 units."},
            {"page": 1, "quote": "Photon flux under condition three is 44 units."},
            {"page": 2, "quote": "Photon flux in the second experiment is 45 units."},
        ]

    def test_hybrid_retrieve_contract_and_page_cap(self):
        chunks = self.chunks()
        picked, mode = cloud_study._hybrid_retrieve(chunks, "photon flux units")
        self.assertTrue(mode.startswith("rrf_ablation"), mode)
        self.assertEqual(len(picked), 3)
        self.assertEqual([item["id"] for item in picked], ["E1", "E2", "E3"])
        self.assertTrue(all(set(item) == {"page", "quote", "id"} for item in picked))
        self.assertLessEqual(sum(1 for item in picked if item["page"] == 1), 2)
        self.assertEqual(picked[0]["quote"], chunks[0]["quote"])
        self.assertEqual(picked[-1]["page"], 2)

    def test_no_match_and_overview_fallback_unchanged(self):
        chunks = self.chunks()
        with self.assertRaises(HTTPException) as raised:
            cloud_study._retrieve(chunks, "zebra_quantum_widget")
        self.assertEqual(raised.exception.status_code, 422)
        picked, mode = cloud_study._retrieve(chunks, "请总结这篇论文")
        self.assertEqual(mode, "overview_excerpts")
        self.assertEqual(len(picked), 3)
        self.assertEqual(picked[0]["id"], "E1")

    def test_default_backend_is_text_overlap_and_hybrid_is_opt_in(self):
        chunks = self.chunks()
        with patch.dict(os.environ, {"HJ_RETRIEVAL": ""}):
            picked, mode = cloud_study._retrieve(chunks, "photon flux")
        self.assertEqual(mode, "text_search")
        self.assertEqual(len(picked), 3)
        with patch.dict(os.environ, {"HJ_RETRIEVAL": "hybrid"}):
            picked, mode = cloud_study._retrieve(chunks, "photon flux")
        self.assertTrue(mode.startswith("rrf_"), mode)

    def test_bridge_error_falls_back_to_text_overlap_search(self):
        chunks = self.chunks()
        with patch.dict(os.environ, {"HJ_RETRIEVAL": "hybrid"}), \
                patch("cloud_study.HybridIndex", side_effect=RuntimeError("bridge boom")):
            picked, mode = cloud_study._retrieve(chunks, "photon flux")
        self.assertEqual(mode, "text_search_fallback")
        self.assertEqual(len(picked), 3)
        self.assertEqual(picked[0]["id"], "E1")

class FixedQuestionComparisonTests(unittest.TestCase):
    """固定问题对照：旧词项重叠检索与混合检索在同一批真实 PDF 上。"""

    SPECS = (
        ("1706.03762v7.pdf", "How many parallel attention heads does the Transformer use?",
         "h = 8 parallel attention layers", 5),
        ("1706.03762v7.pdf", "How many GPUs were used for training the big model?", "8 NVIDIA P100 GPUs", 7),
        ("2106.09685v2.pdf", "How much GPU memory does LoRA save during training?", "GPU memory", None),
        ("2305.14314v1.pdf", "What is the largest model size used in QLoRA experiments?", "65B", None),
    )

    @classmethod
    def setUpClass(cls):
        cls.papers = _find_papers_dir()
        cls.pages: dict[str, tuple[str, ...]] = {}
        if cls.papers is not None:
            for name in {spec[0] for spec in cls.SPECS}:
                with pymupdf.open(cls.papers / name) as pdf:
                    cls.pages[name] = tuple(page.get_text("text") for page in pdf)

    def _chunks(self, document_id: str, filename: str):
        pages = self.pages[filename]
        return [
            {"page": page_no, "quote": text[offset: offset + 1200].strip(),
             "source_id": f"{document_id}:p{page_no}:{offset}"}
            for page_no, text in enumerate(pages, 1)
            for offset in range(0, len(text), 1050)
            if text[offset: offset + 1200].strip()
        ]

    def test_fixed_questions_hit_witness_pages(self):
        if self.papers is None:
            self.skipTest("real PDF fixtures not available in this checkout")
        rows = []
        for number, (filename, question, witness, expected_page) in enumerate(self.SPECS, 1):
            document_id = hashlib.md5(filename.encode()).hexdigest()
            chunks = self._chunks(document_id, filename)
            pages = self.pages[filename]
            witness_pages = {index + 1 for index, text in enumerate(pages) if witness.lower() in text.lower()}
            if expected_page is not None:
                self.assertIn(expected_page, witness_pages, witness)

            try:
                old_hits, old_mode = cloud_study._text_overlap_retrieve(chunks, question)
            except HTTPException:
                old_hits, old_mode = [], "422"

            started = time.perf_counter()
            new_hits, new_mode = cloud_study._hybrid_retrieve(chunks, question)
            elapsed_ms = (time.perf_counter() - started) * 1000

            def witness_rank(hits):
                for position, hit in enumerate(hits, 1):
                    if hit["page"] in witness_pages and witness.lower() in hit["quote"].lower():
                        return position
                for position, hit in enumerate(hits, 1):
                    if hit["page"] in witness_pages:
                        return position
                return None

            old_rank, new_rank = witness_rank(old_hits), witness_rank(new_hits)
            self.assertIsNotNone(new_rank, (question, witness, [hit["page"] for hit in new_hits]))
            self.assertTrue(new_mode.startswith("rrf_"), new_mode)
            self.assertLessEqual(len(new_hits), 6)
            for hit in new_hits:
                offset = int(hit["source_id"].rsplit(":", 1)[1])
                self.assertEqual(offset % 1050, 0)
                self.assertEqual(hit["quote"], pages[hit["page"] - 1][offset: offset + 1200].strip())
            rows.append((number, filename, question, sorted(witness_pages), old_mode, old_rank,
                         new_mode, new_rank, round(elapsed_ms, 1)))
        for row in rows:
            print("FIXED_Q", row)
        self.assertTrue(all(row[7] is not None for row in rows))


class AccountIsolationTests(unittest.TestCase):
    """双账号端到端：混合检索不越过选文集与 owner 边界。"""

    ORIGIN = "https://rag-bridge.test"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        environment = patch.dict(os.environ, {"HJ_STORAGE": str(self.root), "HJ_RETRIEVAL": "hybrid"})
        environment.start()
        self.addCleanup(environment.stop)
        self.svc = AccountService(self.root / "accounts.sqlite3")
        for name in ("rag_alice", "rag_bob"):
            self.svc.register(name, "local-test-password-123")
        self.alice = self.svc.login("rag_alice", "local-test-password-123").token
        self.bob = self.svc.login("rag_bob", "local-test-password-123").token
        self.app = FastAPI()
        self.app.include_router(create_pdf_router(self.svc, origin=self.ORIGIN, storage=self.root))
        self.guard = install_selection_guard(self.app, self.svc, self.ORIGIN, self.root)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.selected = [
            self.upload("Photon flux is 42 units. Conditions apply."),
            self.upload("Electron beam is 7 MeV. Calibration notes."),
        ]
        self.unselected = self.upload("UNSELECTED_SENTINEL photon flux is 9999 units.")
        self.foreign = self.upload("OTHER_OWNER_SENTINEL photon flux is 8888 units.", token=self.bob)

    def headers(self, token=None):
        token = self.alice if token is None else token
        return {"cookie": "hj3_sid=" + token, "origin": self.ORIGIN,
                "x-workspace": hashlib.sha256(("v3-write:" + token).encode()).hexdigest()}

    def upload(self, text, token=None):
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), text)
            raw = pdf.tobytes()
        response = self.client.post(
            "/documents/upload", content=raw,
            headers=dict(self.headers(token), **{"content-type": "application/pdf", "x-filename": "same.pdf"}),
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def test_validate_uses_hybrid_retrieval_within_owner_scope_only(self):
        response = self.client.post(
            "/study/selection/validate",
            json={"document_ids": self.selected, "question": "photon flux"},
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual({item["document_id"] for item in body["evidence"]}, {self.selected[0]})
        self.assertTrue(all(item["page"] == 1 for item in body["evidence"]))
        self.assertNotIn("SENTINEL", response.text)
        self.assertNotIn(self.unselected, response.text)
        self.assertNotIn(self.foreign, response.text)
        self.assertEqual([row["status"] for row in body["coverage"]], ["matched", "no_match"])
        self.assertTrue(body["coverage"][0]["retrieval_mode"].startswith("rrf_"))

        other = self.client.post(
            "/study/selection/validate",
            json={"document_ids": [self.selected[0], self.foreign], "question": "photon flux"},
            headers=self.headers(),
        )
        missing = self.client.post(
            "/study/selection/validate",
            json={"document_ids": [self.selected[0], "f" * 32], "question": "photon flux"},
            headers=self.headers(),
        )
        self.assertEqual(other.status_code, 404)
        self.assertEqual(other.json(), missing.json())

        bob = self.client.post(
            "/study/selection/validate",
            json={"document_ids": self.selected, "question": "photon flux"},
            headers=self.headers(self.bob),
        )
        self.assertEqual(bob.status_code, 404)
        self.assertNotIn("SENTINEL", bob.text)

class ExtractCacheTests(unittest.TestCase):
    """PDF 解析缓存：命中、返回副本、文件变更失效、容量上限。"""

    def _make_pdf(self, path: Path, text: str):
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), text)
            path.write_bytes(pdf.tobytes())

    def test_cache_hit_copy_safety_and_invalidation(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / ("a" * 32 + ".pdf")
            self._make_pdf(path, "Photon flux is 42 units. Conditions apply.")
            with patch("cloud_study.pymupdf.open", wraps=pymupdf.open) as spy:
                first = cloud_study._extract(path)
                second = cloud_study._extract(path)
                self.assertEqual(spy.call_count, 1)
            self.assertEqual(first, second)
            self.assertTrue(first)
            first[0]["quote"] = "tampered"
            self.assertNotEqual(cloud_study._extract(path)[0]["quote"], "tampered")

            self._make_pdf(path, "Electron beam is 7 MeV. Calibration notes for detectors.")
            os.utime(path, ns=(1_700_000_000_000_000_000, 1_700_000_000_000_000_000))
            with patch("cloud_study.pymupdf.open", wraps=pymupdf.open) as spy:
                refreshed = cloud_study._extract(path)
                self.assertEqual(spy.call_count, 1)
            self.assertIn("Electron beam", refreshed[0]["quote"])

    def test_cache_is_bounded(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch.object(cloud_study, "_EXTRACT_CACHE_LIMIT", 2):
                cloud_study._EXTRACT_CACHE.clear()
                for index in range(4):
                    path = Path(temp) / (f"{index}" * 32 + ".pdf")
                    self._make_pdf(path, f"Document {index} mentions flux in units.")
                    cloud_study._extract(path)
                self.assertLessEqual(len(cloud_study._EXTRACT_CACHE), 2)
                cloud_study._EXTRACT_CACHE.clear()


class R2CounterexampleRegressionTests(unittest.TestCase):
    """R2 遗留反例在 b2ca211 基线上的复核与本轮修补。"""

    def setUp(self):
        self.quote_a = "The A method uses convolutional layers for image classification."
        self.quote_b = "The B model uses 175 billion parameters."
        self.scope = SelectionScope(1, (
            ScopedDocument(DOC_A, "A.pdf", "h1", (self.quote_a,)),
            ScopedDocument(DOC_B, "B.pdf", "h2", (self.quote_b,)),
        ))
        self.pool = {
            "E1": {"id": DOC_A + ":p1:0", "document_id": DOC_A, "title": "A.pdf", "page": 1,
                   "quote": self.quote_a, "version_hash": "h1"},
            "E2": {"id": DOC_B + ":p1:0", "document_id": DOC_B, "title": "B.pdf", "page": 1,
                   "quote": self.quote_b, "version_hash": "h2"},
        }

    def check(self, text, state=None):
        return _checked_block(text, self.pool, self.scope, state)

    def test_f1_original_probe_strings_stay_rejected(self):
        for wrong in (
            "The A method uses 175 billion parameters [E2].",
            "A.pdf uses 175 billion parameters [E2].",
            "A.pdf 使用175 billion parameters [E1][E2]。",
        ):
            with self.subTest(wrong=wrong):
                with self.assertRaises(ValueError):
                    self.check(wrong)
        self.assertEqual(self.check("The B model uses 175 billion parameters [E2]."), ["E2"])
        self.assertEqual(self.check("B.pdf uses 175 billion parameters [E2]."), ["E2"])

    def test_f1_short_label_residuals_now_rejected(self):
        for wrong in (
            "A method uses 175 billion parameters [E2].",
            "A uses 175 billion parameters [E2].",
            "A 方法使用 175 billion parameters [E2].",
            "A模型使用175 billion parameters [E2]",
            "A的模型使用 175 billion parameters [E2].",
        ):
            with self.subTest(wrong=wrong):
                with self.assertRaises(ValueError):
                    self.check(wrong)

    def test_f1_lowercase_article_and_unnamed_lines_not_false_bound(self):
        self.assertEqual(self.check("a method that uses 175 billion parameters [E2]."), ["E2"])
        self.assertEqual(self.check("该论文使用175 billion parameters [E2]。"), ["E2"])
        self.assertEqual(self.check("Our approach uses 175 billion parameters [E2]."), ["E2"])

    def test_f1_section_heading_binding(self):
        state = {}
        self.check("## A.pdf\nA uses convolutional layers for image classification [E1]", state)
        with self.assertRaises(ValueError):
            self.check("175 billion parameters [E2]", state)
        self.check("## B.pdf\n175 billion parameters [E2]", state)

    def test_f2_base_big_clause_subject_both_directions(self):
        for main, other in (("base", "big"), ("big", "base")):
            source = f"For {main} models, unlike {other} models, we trained for 12 hours."
            self.assertTrue(claim_issues(other + "模型训练12小时", source), (main, other))
            self.assertFalse(claim_issues(main + "模型训练12小时", source), (main, other))
        source = "Unlike big models, base models were trained for 12 hours."
        self.assertTrue(claim_issues("big模型训练12小时", source))
        self.assertFalse(claim_issues("base模型训练12小时", source))
        self.assertTrue(claim_issues("base模型训练12小时", "Both base and big models were trained for 12 hours."))

    def test_f2_cleaner_holds_wrong_condition_and_retains_correct_condition(self):
        from insight_service import _clean_model
        documents = [{"document_id": "d", "title": "Paper"}]
        evidence = [{"id": "E1", "document_id": "d", "page": 7, "quote":
            "For base models, we trained 100,000 steps or 12 hours. For big models, we trained 300,000 steps (3.5 days).",
            "version_hash": "v1"}]
        def clean(text):
            return _clean_model({"overview": {"limits": [{"text": text, "evidence_ids": ["E1"]}]}}, documents, evidence)
        self.assertEqual(len(clean("base模型训练100000步或12小时。")["overview"]["limits"]), 1)
        wrong = clean("base模型训练300000步或3.5天。")
        self.assertEqual(wrong["overview"]["limits"], [])
        self.assertTrue(any(issue.get("unsupported_numbers") for issue in wrong["pending_verification"]))

    def test_f4_same_document_mixed_evidence_condition_needs_review(self):
        from comparison_contract import parse_matrix
        quote_alpha = "Dataset Alpha. Our model uses 117 million parameters."
        quote_beta = "Dataset Beta. Training takes five days."
        scope = SelectionScope(1, (
            ScopedDocument(DOC_A, "A.pdf", "h1", (quote_alpha + "\n" + quote_beta,)),
            ScopedDocument(DOC_B, "B.pdf", "h2", ("unused",)),
        ))
        pool = {
            "E1": {"id": DOC_A + ":p1:0", "document_id": DOC_A, "title": "A.pdf", "page": 1,
                   "quote": quote_alpha, "version_hash": "h1"},
            "E2": {"id": DOC_A + ":p1:1", "document_id": DOC_A, "title": "A.pdf", "page": 1,
                   "quote": quote_beta, "version_hash": "h1"},
        }
        raw = json.dumps({"cells": [{"document_id": DOC_A, "dimension": "参数规模", "status": "evidence_found",
            "value": "117 million parameters", "condition": "Dataset Beta.",
            "evidence": [{"id": "E1", "quote": quote_alpha}, {"id": "E2", "quote": quote_beta}]}]})
        cell = parse_matrix(raw, scope, pool, ["参数规模"])["cells"][0]
        self.assertEqual(cell["status"], "needs_review")
        self.assertEqual(cell["reason"], "condition_not_bound_to_value")
        self.assertEqual((cell["value"], cell["condition"]), ("", ""))

    def test_f5_day_hour_equivalence_remains_open_decision(self):
        issues = claim_issues("训练84小时", "We trained for 3.5 days.")
        self.assertEqual([issue["number"] for issue in issues], ["84"])


class OldNumericFixtureTests(unittest.TestCase):
    """旧数值样本单测（test_evidence_support 在 worktree 层级找不到夹具，这里用同一夹具复跑）。"""

    def test_original_numeric_regression_samples(self):
        ins12 = _find_ins12()
        if ins12 is None:
            self.skipTest("ins12 fixtures not available in this checkout")
        samples = json.loads((ins12 / "assigned/demo/numeric-audit-results.json").read_text("utf8"))["samples"]
        checked = 0
        for sample in samples:
            if sample["expected_fact_support"] is None:
                continue
            checked += 1
            with self.subTest(sample=sample["id"]):
                issues = claim_issues(sample["claim"], sample["quote"],
                                      metadata_text=sample["quote"], years={2017, 2023})
                self.assertEqual(not issues, sample["expected_fact_support"], issues)
        self.assertGreater(checked, 0)

    def test_qlora_split_sentence_in_normal_cleaner(self):
        ins12 = _find_ins12()
        if ins12 is None:
            self.skipTest("ins12 fixtures not available in this checkout")
        from insight_service import _clean_model
        saved = json.loads((ins12 / "review3/three-paper.json").read_text("utf8"))
        report = saved[-1]["report"] if isinstance(saved, list) else saved.get("report", saved)
        item = next(item for item in report["overview"]["limits"] if "QLoRA" in item["text"])
        before = copy.deepcopy(report)
        result = _clean_model({"overview": {"limits": [item]}}, report["documents"], report["evidence"])
        cleaned = result["overview"]["limits"]
        self.assertEqual(len(cleaned), 1)
        extra = [key for key in cleaned[0]["evidence_ids"] if key not in item["evidence_ids"]]
        self.assertTrue(any(":p15:1800" in key for key in extra))
        self.assertEqual(report, before)
        evidence = {row["id"]: row for row in report["evidence"]}
        combined = citation_text(cleaned[0]["evidence_ids"], evidence)
        self.assertIn("can match full 16-bit finetuning performance at 33B and 65B", combined)

class RetrievalTimingObservationTests(unittest.TestCase):
    """本地耗时观察：作为东京 2 核 4GB 的代理测量，并非服务器实测。"""

    def test_timing_observation(self):
        papers = _find_papers_dir()
        if papers is not None:
            documents = []
            for name in PAPER_NAMES:
                document_id = hashlib.md5(name.encode()).hexdigest()
                with pymupdf.open(papers / name) as pdf:
                    pages = tuple(page.get_text("text") for page in pdf)
                documents.append((document_id, name, pages))
            label = "real-three-pdf"
        else:
            base_pages = tuple(
                (f"Section {section}. We trained on 8 NVIDIA P100 GPUs with batch size 1024 and dropout 0.1. " * 40)
                for section in range(1, 21)
            )
            documents = [
                (hashlib.md5(str(index).encode()).hexdigest(), f"synthetic-{index}.pdf", base_pages)
                for index in range(3)
            ]
            label = "synthetic-three-doc"
        windows = []
        for document_id, name, pages in documents:
            windows.extend(v4_windows_from_pages(document_id, name, pages, version_hash="v1"))
        total_chars = sum(len(item.quote) for item in windows)

        from legacy_rag_bridge import _tokenize_cached
        _tokenize_cached.cache_clear()
        started = time.perf_counter()
        index = HybridIndex(windows)
        build_ms = (time.perf_counter() - started) * 1000
        started = time.perf_counter()
        HybridIndex(windows)
        warm_build_ms = (time.perf_counter() - started) * 1000
        tracemalloc.start()
        HybridIndex(windows)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()

        questions = [
            "How many GPUs were used for training?",
            "What is the learning rate schedule?",
            "How large is the model and how many parameters does it have?",
            "What dataset was used for evaluation?",
            "注意力机制怎么计算",
            "What are the limitations of this method?",
            "How much GPU memory is saved?",
            "What is the batch size during fine-tuning?",
        ]
        latencies = []
        for _ in range(3):
            for question in questions:
                started = time.perf_counter()
                index.query(question, 6, use_dense=False, max_per_page=2)
                latencies.append((time.perf_counter() - started) * 1000)
        median_ms = statistics.median(latencies)
        p95_ms = sorted(latencies)[int(len(latencies) * 0.95) - 1]
        print("TIMING_OBSERVATION", json.dumps({
            "corpus": label, "windows": len(windows), "chars": total_chars,
            "build_ms": round(build_ms, 1), "warm_build_ms": round(warm_build_ms, 1),
            "query_median_ms": round(median_ms, 2),
            "query_p95_ms": round(p95_ms, 2), "peak_mb": round(peak / 1_000_000, 1),
            "cpu_count_local": os.cpu_count(), "note": "local host proxy; Tokyo 2c/4GB not measured",
        }, ensure_ascii=False))
        self.assertLess(build_ms, 5000)
        self.assertLess(median_ms, 500)


def _decode_sse(text):
    events = []
    for block in text.split("\n\n"):
        event = next((line[7:] for line in block.splitlines() if line.startswith("event: ")), None)
        data = next((line[6:] for line in block.splitlines() if line.startswith("data: ")), None)
        if event and data:
            events.append((event, json.loads(data)))
    return events


class MultiComparisonOptimizationTests(unittest.TestCase):
    """矩阵动态输出额度、id-only 引用回填、对比格式默认开关。"""

    ORIGIN = "https://multi-opt.test"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        environment = patch.dict(os.environ, {
            "HJ_STORAGE": str(self.root), "LLM_API_KEY": "offline-test-key",
            "LLM_BASE_URL": "https://api.deepseek.com", "LLM_MODEL": "deepseek-chat",
        })
        environment.start()
        self.addCleanup(environment.stop)
        self.svc = AccountService(self.root / "accounts.sqlite3")
        self.svc.register("opt_alice", "offline-test-password-123")
        self.alice = self.svc.login("opt_alice", "offline-test-password-123").token
        self.app = FastAPI()
        self.app.include_router(create_pdf_router(self.svc, origin=self.ORIGIN, storage=self.root))
        self.store = install_multi_study(self.app, self.svc, self.ORIGIN)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.ids = [self.upload(f"Photon flux is {value} units. Conditions apply.") for value in (42, 43, 44)]
        self.calls = []

    def headers(self):
        return {"cookie": "hj3_sid=" + self.alice, "origin": self.ORIGIN,
                "x-workspace": hashlib.sha256(("v3-write:" + self.alice).encode()).hexdigest()}

    def upload(self, text):
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 40), text)
            raw = pdf.tobytes()
        response = self.client.post(
            "/documents/upload", content=raw,
            headers=dict(self.headers(), **{"content-type": "application/pdf", "x-filename": "same.pdf"}),
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def provider(self, request):
        payload = json.loads(request.content)
        self.calls.append(payload)
        prompt = payload["messages"][-1]["content"]
        records = re.findall(
            r"\[(E\d+)\] 文档([a-f0-9]{32})《[^》]*》PDF第(\d+)页\n(.*?)(?=\n\n\[E|\n\n问题\n|$)", prompt, re.S)
        first = {}
        for alias, document_id, page, quote in records:
            first.setdefault(document_id, (alias, page, quote))
        cells = []
        for document_id, (alias, _page, quote) in first.items():
            match = re.search(r"Photon flux is \d+ units\.", quote)
            cells.append({"document_id": document_id, "dimension": "架构组成", "status": "evidence_found",
                          "value": match.group(0), "condition": "", "evidence": [{"id": alias}]})
        answer = json.dumps({"cells": cells})
        stream = "".join(
            "data: " + json.dumps({"choices": [{"delta": {"content": answer[i:i + 13]}, "finish_reason": None}]}) + "\n\n"
            for i in range(0, len(answer), 13)
        )
        stream += "data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}]}) + "\n\n"
        stream += 'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\n'
        stream += "data: [DONE]\n\n"
        return httpx.Response(200, content=stream, headers={"Content-Type": "text/event-stream"})

    def mock_provider(self):
        return patch("multi_study.httpx.AsyncClient", side_effect=lambda **kwargs: _REAL_ASYNC_CLIENT(
            transport=httpx.MockTransport(self.provider), **kwargs))

    def test_matrix_end_to_end_uses_dynamic_budget_and_id_only_refs(self):
        body = {"document_ids": self.ids, "question": "比较三篇论文的架构与训练设置",
                "comparison": True, "comparison_format": "matrix", "comparison_preset": "architecture"}
        with self.mock_provider():
            response = self.client.post("/study/ask-multiple", json=body, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        events = _decode_sse(response.text)
        self.assertEqual(events[-1][0], "done", response.text)
        meta = next(data for event, data in events if event == "meta")
        self.assertEqual(meta["max_tokens"], 1940)
        self.assertEqual(meta["comparison_format"], "matrix")
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.calls[0]["max_tokens"], 1940)
        system = self.calls[0]["messages"][0]["content"]
        self.assertIn('"evidence": [{"id": "E编号"}]', system)
        self.assertIn("服务端会回填", system)
        matrix = next(data for event, data in events if event == "matrix")
        self.assertEqual(len(matrix["cells"]), 9)
        found = [cell for cell in matrix["cells"] if cell["status"] == "evidence_found"]
        self.assertEqual(len(found), 3)
        for cell in found:
            self.assertEqual(len(cell["evidence"]), 1)
            self.assertTrue(cell["evidence"][0]["quote"].startswith("Photon flux is"))
            self.assertEqual(cell["evidence"][0]["document_id"], cell["document_id"])
        self.assertTrue(events[-1][1]["partial"])

    def test_prompt_and_parse_matrix_accept_id_only_references(self):
        text = prompt_for(["参数规模"], [DOC_A])
        self.assertIn("output_schema", text)
        self.assertIn('"evidence": [{"id": "E编号"}]', text)

        scope = SelectionScope(1, (
            ScopedDocument(DOC_A, "A.pdf", "h1", ("Our model uses 117 million parameters. Dataset Alpha.",)),
            ScopedDocument(DOC_B, "B.pdf", "h2", ("The B model uses 175 billion parameters.",)),
        ))
        pool = {
            "E1": {"id": DOC_A + ":p1:0", "document_id": DOC_A, "title": "A.pdf", "page": 1,
                   "quote": "Our model uses 117 million parameters. Dataset Alpha.", "version_hash": "h1"},
            "E2": {"id": DOC_B + ":p1:0", "document_id": DOC_B, "title": "B.pdf", "page": 2,
                   "quote": "The B model uses 175 billion parameters.", "version_hash": "h2"},
        }

        def cell(doc=DOC_A, alias="E1", **overrides):
            item = {"document_id": doc, "dimension": "参数规模", "status": "evidence_found",
                    "value": "117 million parameters", "condition": "", "evidence": [{"id": alias}]}
            item.update(overrides)
            return item

        def parse(cells):
            return parse_matrix(json.dumps({"cells": cells}), scope, pool, ["参数规模"])["cells"][0]

        good = parse([cell()])
        self.assertEqual(good["status"], "evidence_found")
        self.assertEqual(good["evidence"][0]["quote"], pool["E1"]["quote"])
        self.assertEqual(good["evidence"][0]["id"], "E1")
        self.assertEqual(good["evidence"][0]["page"], 1)
        self.assertIn("117 million parameters[E1]", render_answer(parse_matrix(
            json.dumps({"cells": [cell()]}), scope, pool, ["参数规模"])))

        self.assertEqual(parse([cell(value="175 billion parameters")])["status"], "needs_review")
        self.assertEqual(parse([cell(value="9999 million parameters")])["reason"], "value_not_in_quote")
        self.assertEqual(parse([cell(condition="Dataset Beta.")])["reason"], "condition_not_in_quote")
        mixed = parse([cell(evidence=[{"id": "E1"}, {"id": "E1", "quote": "117 million parameters"}])])
        self.assertEqual(mixed["status"], "evidence_found")
        self.assertEqual(len(mixed["evidence"]), 2)

        with self.assertRaises(ValueError):
            parse([cell(evidence=[{"id": "E1"}, {"id": "E2"}])])  # 跨文档引用直接拒绝
        for bad_ref in ([{"quote": "117 million parameters"}], [{"id": "E1", "extra": 1}]):
            with self.assertRaises(ValueError):
                parse([cell(evidence=bad_ref)])
        self.assertEqual(parse([cell(evidence=[{"id": "E1", "quote": 123}])])["status"], "needs_review")

    def test_matrix_max_tokens_budget_scales_with_cells(self):
        self.assertEqual(_matrix_max_tokens(0), 1800)
        self.assertEqual(_matrix_max_tokens(3), 1800)
        self.assertEqual(_matrix_max_tokens(6), 1800)
        self.assertEqual(_matrix_max_tokens(9), 1940)
        self.assertEqual(_matrix_max_tokens(12), 2420)
        self.assertEqual(_matrix_max_tokens(40), 6900)
        self.assertEqual(_matrix_max_tokens(100), 8000)

    def test_comparison_format_switch_and_opt_in(self):
        body = MultipleQuestion(document_ids=[DOC_A, DOC_B], question="比较两篇", comparison=True)
        with patch.dict(os.environ, {"HJ_COMPARISON_FORMAT": ""}):
            self.assertEqual(_resolved_comparison_format(body), "markdown")
        with patch.dict(os.environ, {"HJ_COMPARISON_FORMAT": "matrix"}):
            self.assertEqual(_resolved_comparison_format(body), "matrix")
        plain = MultipleQuestion(document_ids=[DOC_A, DOC_B], question="普通问答")
        with patch.dict(os.environ, {"HJ_COMPARISON_FORMAT": "matrix"}):
            self.assertEqual(_resolved_comparison_format(plain), "markdown")
        explicit = MultipleQuestion(document_ids=[DOC_A, DOC_B], question="比较两篇",
                                    comparison=True, comparison_format="markdown")
        with patch.dict(os.environ, {"HJ_COMPARISON_FORMAT": "matrix"}):
            self.assertEqual(_resolved_comparison_format(explicit), "markdown")


if __name__ == "__main__":
    unittest.main(verbosity=2)