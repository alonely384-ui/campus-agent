"""V4 独立适配层：复用旧项目已跑通的混合检索内核。

来源：旧项目 app/rag/pipeline.py 中的哈希向量（crc32 + IDF）、BM25、
三路加权 RRF 融合、通道失效权重回正、按来源限流与参考文献降权。
评分公式与旧实现逐行一致，便于用同一批输入对照旧单测；本模块不引入
Chroma 集合、磁盘索引文件、app.config.settings、删除封条、重排模型
或任何站点路由，也不修改旧算法本身。

V4 侧的证据契约沿用 multi_scope._chunks 的 1200 字窗口与 1050 步长
（source_id = f"{document_id}:p{page}:{offset}"），返回的 document_id、
page、quote、source 可原样回填当前文件与页码，并直接通过
SelectionGuard._evidence_map 的白名单校验。

保守默认：重排始终关闭（rerank_status="disabled"），Dense 通道默认关闭
（retrieval_mode="ablation_no_dense"）。Dense 由注入的 embedder 启用，
缺失或失败时按旧逻辑降级为 degraded_dense_failed 并按存活通道权重回正，
全程不下载模型、不发起网络请求。
"""
from __future__ import annotations

import math
import os
import re
import zlib
from collections import Counter
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Callable, Hashable, Iterable, Mapping, Sequence

# ---------------------------------------------------------------------------
# 旧实现常量与词法规则（app/rag/pipeline.py）
# ---------------------------------------------------------------------------

DIM = 1024

# 中文 2-gram / 英文词 / 英文词二元组
_CJK_RUN = re.compile(r"[\u4e00-\u9fff]+")
_WORD = re.compile(r"[a-z0-9]+")

_EN_STOPWORDS = {
    "the", "a", "an", "of", "and", "to", "in", "is", "are", "was", "were",
    "for", "on", "with", "by", "as", "that", "this", "it", "we", "our",
    "from", "be", "at", "or", "which", "can", "have", "has", "had", "not",
    "but", "their", "they", "them", "all", "these", "those", "than", "then",
    "so", "if", "such", "using", "used", "use", "also", "more", "may",
    "one", "two", "each", "other", "into", "about", "over", "when", "where",
    "who", "what", "how", "why", "many", "much", "does", "did",
    "do", "paper", "please", "tell", "me", "according",
}

# 论文里的希腊字母先换成英文名，否则 _WORD 会丢掉 β1 这类特征。
_GREEK = str.maketrans({
    "β": "beta", "α": "alpha", "γ": "gamma", "δ": "delta",
    "λ": "lambda", "μ": "mu", "σ": "sigma", "η": "eta",
    "θ": "theta", "π": "pi", "ε": "epsilon", "ϵ": "epsilon",
})

_BM25_K1 = 1.2
_BM25_B = 0.6

W_DENSE_DEFAULT = 2.0
W_HASH_DEFAULT = 0.5
W_BM25_DEFAULT = 1.0
RRF_K_DEFAULT = 60
CITATION_PENALTY_DEFAULT = 0.6
RECALL_DEPTH_DEFAULT = 50
MAX_PER_SOURCE = 2

# V4 证据窗口（与 multi_scope._chunks 保持一致）
WINDOW_CHARS = 1200
WINDOW_STRIDE = 1050

# 参考文献条目识别（旧实现原文）
_CITATION_RE = re.compile(
    r"\bet al\.|\barXiv:\s*\d{4}\.\d{4}|https?://|doi:|Proceedings of|NeurIPS|ICLR|ICML"
    r"|EMNLP|NAACL|ACL|CVPR|ICCV|AAAI|Advances in Neural",
    re.IGNORECASE,
)


def _env_float(name: str, default: float, env: Mapping[str, str] | None = None) -> float:
    raw = (os.environ if env is None else env).get(name)
    if raw is None or str(raw).strip() == "":
        return float(default)
    try:
        return float(raw)
    except (TypeError, ValueError):
        return float(default)


def _env_int(name: str, default: int, env: Mapping[str, str] | None = None) -> int:
    raw = (os.environ if env is None else env).get(name)
    if raw is None or str(raw).strip() == "":
        return int(default)
    try:
        return int(raw)
    except (TypeError, ValueError):
        return int(default)


def configured_weights(env: Mapping[str, str] | None = None) -> dict[str, float]:
    """与旧实现相同的三路基础权重，支持 RAG_W_* 环境变量覆盖与消融。"""
    return {
        "dense": max(0.0, _env_float("RAG_W_DENSE", W_DENSE_DEFAULT, env)),
        "bm25": max(0.0, _env_float("RAG_W_BM25", W_BM25_DEFAULT, env)),
        "hash": max(0.0, _env_float("RAG_W_HASH", W_HASH_DEFAULT, env)),
    }


def effective_rrf_k(env: Mapping[str, str] | None = None) -> int:
    return _env_int("RAG_RRF_K", RRF_K_DEFAULT, env)


def effective_citation_penalty(env: Mapping[str, str] | None = None) -> float:
    return _env_float("RAG_CITATION_PENALTY", CITATION_PENALTY_DEFAULT, env)


def effective_recall_depth(env: Mapping[str, str] | None = None) -> int:
    return max(1, _env_int("RAG_RECALL_DEPTH", RECALL_DEPTH_DEFAULT, env))


# ---------------------------------------------------------------------------
# 词法、哈希向量与 BM25（公式逐行沿用旧实现）
# ---------------------------------------------------------------------------

def stem(word: str) -> str:
    """旧实现 _stem：极简词形还原（training/trained→train，gpus→gpu）。"""
    if len(word) <= 3:
        return word
    for suffix in ("ations", "ation", "ings", "ing", "ers", "er", "ies", "es", "ed", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            base = word[: -len(suffix)]
            if suffix in ("ies", "es") and base.endswith("i"):
                base = base[:-1] + "y"
            return base
    return word


@lru_cache(maxsize=512)
def _tokenize_cached(text: str) -> tuple[tuple[str, float], ...]:
    lowered = text.lower().translate(_GREEK)
    features: list[tuple[str, float]] = []

    for run in _CJK_RUN.findall(lowered):
        grams = [run[i: i + 2] for i in range(len(run) - 1)] or [run]
        features.extend((f"c:{g}", 1.0) for g in grams)

    words = [
        stem(w)
        for w in _WORD.findall(lowered)
        if len(w) >= 2 and w not in _EN_STOPWORDS
    ]
    features.extend((f"w:{w}", 1.0) for w in words)
    features.extend((f"b:{a}_{b}", 0.5) for a, b in zip(words, words[1:], strict=False))
    return tuple(features)


def tokens(text: str) -> list[tuple[str, float]]:
    """旧实现 _tokens：c: 中文 2-gram、w: 英文词、b: 英文相邻词（权重 0.5）。

    结果按文本缓存（512 条上限）并返回新的 list，调用方修改返回值不影响缓存。
    """
    return list(_tokenize_cached(text))


def compute_idf(tokenized_documents: Sequence[Sequence[tuple[str, float]]]) -> dict[str, float]:
    """旧实现 _save_idf：log((N+1)/(df+1)) + 1。"""
    df: dict[str, int] = {}
    for document_tokens in tokenized_documents:
        for name in {name for name, _ in document_tokens}:
            df[name] = df.get(name, 0) + 1
    total = len(tokenized_documents)
    return {name: math.log((total + 1) / (count + 1)) + 1.0 for name, count in df.items()}


def embed_tokens(
    document_tokens: Sequence[tuple[str, float]], idf: Mapping[str, float] | None = None
) -> list[float]:
    """旧实现 embed：crc32 落格 + 次线性 TF + IDF，L2 归一化。"""
    table = idf or {}
    vec = [0.0] * DIM
    for name, weight in document_tokens:
        tf = 1.0 + math.log(weight)
        vec[zlib.crc32(name.encode("utf-8")) % DIM] += tf * table.get(name, 1.0)
    length = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / length for v in vec]


def embed(text: str, idf: Mapping[str, float] | None = None) -> list[float]:
    """便捷入口：与旧 pipeline.embed 同公式，idf 缺省时权重全为 1。"""
    return embed_tokens(tokens(text), idf)


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=False))


def build_bm25(tokenized_documents: Sequence[Sequence[tuple[str, float]]]) -> dict:
    """旧实现 _build_bm25：term -> [[doc_index, tf], ...] 与块长度表。"""
    postings: dict[str, list[list[int]]] = {}
    lens: list[int] = []
    for index, document_tokens in enumerate(tokenized_documents):
        counts = Counter(name for name, _ in document_tokens)
        lens.append(sum(counts.values()) or 1)
        for term, tf in counts.items():
            postings.setdefault(term, []).append([index, tf])
    avg = (sum(lens) / len(lens)) if lens else 1.0
    return {"avg_len": avg, "lens": lens, "postings": postings}


def bm25_rank(
    index: Mapping, question_tokens: Sequence[tuple[str, float]], top_n: int
) -> list[int]:
    """旧实现 _bm25_ids 的打分与排序，返回块下标序列。"""
    postings = index["postings"]
    lens = index["lens"]
    n = len(lens)
    avg = index["avg_len"] or 1.0
    scores: dict[int, float] = {}
    for term in {name for name, _ in question_tokens}:
        entries = postings.get(term)
        if not entries:
            continue
        df = len(entries)
        idf = math.log(1 + (n - df + 0.5) / (df + 0.5))
        for doc_index, tf in entries:
            denom = tf + _BM25_K1 * (1 - _BM25_B + _BM25_B * lens[doc_index] / avg)
            scores[doc_index] = scores.get(doc_index, 0.0) + idf * tf * (_BM25_K1 + 1) / denom
    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)[:top_n]
    return [doc_index for doc_index, _ in ranked]


# ---------------------------------------------------------------------------
# 融合、权重回正、限流（公式与旧实现一致）
# ---------------------------------------------------------------------------

def channel_mode_and_weights(
    configured: Mapping[str, float], use_dense: bool, failed_channels: Sequence[str]
) -> tuple[str, dict[str, float]]:
    """旧实现 _compute_channel_mode_and_weights：区分消融、故障降级与零分母。"""
    requested = ["bm25", "hash"] + (["dense"] if use_dense else [])
    surviving = [name for name in requested if name not in failed_channels]

    if not failed_channels:
        if not use_dense:
            return "ablation_no_dense", {
                "dense": 0.0,
                "bm25": float(configured["bm25"]),
                "hash": float(configured["hash"]),
            }
        return "normal", {name: float(value) for name, value in configured.items()}

    mode = "degraded_dense_failed" if list(failed_channels) == ["dense"] else "degraded_channel_failed"
    effective = {"dense": 0.0, "bm25": 0.0, "hash": 0.0}
    target_total = sum(float(configured[name]) for name in requested)
    surviving_sum = sum(float(configured[name]) for name in surviving)
    if surviving_sum > 0.0 and target_total > 0.0:
        scale = target_total / surviving_sum
        for name in surviving:
            effective[name] = float(configured[name]) * scale
    return mode, effective


def fuse_rankings(
    dense_ids: Sequence[Hashable],
    hash_ids: Sequence[Hashable],
    bm25_ids: Sequence[Hashable],
    top_k: int,
    *,
    weights: Mapping[str, float] | None = None,
    rrf_k: int | None = None,
) -> tuple[list[Hashable], dict[Hashable, float], dict[Hashable, list[str]]]:
    """旧实现 _fuse_ids：加权 RRF。

    传入显式 weights 时严格按调用方有效权重（区分主动消融与故障降级）；
    省略 weights 时保留旧四参默认行为（dense 缺席时 hash 接管 dense 权重）。
    """
    if weights is None:
        dense_w = W_DENSE_DEFAULT if dense_ids else 0.0
        hash_w = W_HASH_DEFAULT if dense_ids else W_DENSE_DEFAULT
        bm25_w = W_BM25_DEFAULT
    else:
        dense_w = float(weights.get("dense", 0.0))
        hash_w = float(weights.get("hash", 0.0))
        bm25_w = float(weights.get("bm25", 0.0))

    k_const = effective_rrf_k() if rrf_k is None else int(rrf_k)
    fused: dict[Hashable, float] = {}
    channels: dict[Hashable, list[str]] = {}

    def _add(cid: Hashable, weight: float, rank: int, channel: str) -> None:
        if weight > 0.0:
            fused[cid] = fused.get(cid, 0.0) + weight / (k_const + rank + 1)
        elif cid not in fused:
            fused[cid] = 0.0
        channels.setdefault(cid, []).append(channel)

    for rank, cid in enumerate(dense_ids):
        _add(cid, dense_w, rank, "dense")
    for rank, cid in enumerate(hash_ids):
        _add(cid, hash_w, rank, "hash")
    for rank, cid in enumerate(bm25_ids):
        _add(cid, bm25_w, rank, "bm25")

    order = sorted(fused, key=lambda key: fused[key], reverse=True)[:top_k]
    return order, fused, channels


def diversify_by_source(
    items: Sequence,
    top_k: int,
    source_of: Callable[[object], str],
    *,
    single_source: bool = False,
    max_per_source: int = MAX_PER_SOURCE,
) -> list:
    """旧实现 _diversify_by_source：同一来源最多 max_per_source 条，不足时回补。"""
    if single_source or len(items) <= top_k:
        return list(items)

    picked: list = []
    overflow: list = []
    per_source: dict[str, int] = {}
    for item in items:
        source = source_of(item)
        if per_source.get(source, 0) < max_per_source:
            per_source[source] = per_source.get(source, 0) + 1
            picked.append(item)
        else:
            overflow.append(item)
        if len(picked) >= top_k:
            break

    if len(picked) < top_k:
        picked.extend(overflow[: top_k - len(picked)])
    return picked


def looks_like_citation(text: str) -> bool:
    """旧实现 _looks_like_citation：短块 + 多个引用格式特征判为参考文献条目。"""
    if len(text) > 700:
        return False
    return len(_CITATION_RE.findall(text)) >= 2


# ---------------------------------------------------------------------------
# V4 证据窗口与检索索引
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class BridgeChunk:
    """一条 V4 证据窗口，字段与 multi_scope 的 chunk 字典一一对应。"""

    index: int
    document_id: str
    source: str
    page: int | None
    source_id: str
    quote: str
    chunk_id: int | None = None
    version_hash: str = ""
    offset: int | None = None


@dataclass(frozen=True)
class BridgeHit:
    rank: int
    chunk: BridgeChunk
    score: float
    channels: tuple[str, ...]


@dataclass
class HybridResult:
    hits: list[BridgeHit] = field(default_factory=list)
    meta: dict = field(default_factory=dict)


class DenseUnavailable(RuntimeError):
    """Dense 通道不可用（embedder 缺失或返回非法向量），用于触发权重回正。"""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def v4_windows_from_pages(
    document_id: str,
    title: str,
    pages: Sequence[str],
    *,
    version_hash: str = "",
) -> list[BridgeChunk]:
    """按 multi_scope._chunks 的规则从页文本生成窗口（供测试与离线索引使用）。"""
    chunks: list[BridgeChunk] = []
    for page_no, text in enumerate(pages, 1):
        for offset in range(0, len(text), WINDOW_STRIDE):
            quote = text[offset: offset + WINDOW_CHARS].strip()
            if not quote:
                continue
            chunks.append(BridgeChunk(
                index=len(chunks), document_id=document_id, source=title, page=page_no,
                source_id=f"{document_id}:p{page_no}:{offset}", quote=quote,
                version_hash=version_hash, offset=offset,
            ))
    return chunks


def chunks_from_dicts(
    chunks: Iterable[Mapping], *, document_id: str = "", source: str = ""
) -> list[BridgeChunk]:
    """把 cloud_study._extract / multi_scope._chunks 产出的字典包装成 BridgeChunk。"""
    result: list[BridgeChunk] = []
    for index, chunk in enumerate(chunks):
        page = chunk.get("page")
        if isinstance(page, bool) or not isinstance(page, int):
            page = None
        quote = chunk.get("quote") or ""
        source_id = chunk.get("source_id") or f"{document_id or 'doc'}:p{page}:{index}"
        offset = None
        tail = source_id.rsplit(":", 1)[-1]
        if tail.isdigit():
            offset = int(tail)
        result.append(BridgeChunk(
            index=index,
            document_id=str(chunk.get("document_id") or document_id),
            source=str(chunk.get("title") or source or document_id),
            page=page, source_id=str(source_id), quote=str(quote),
            chunk_id=chunk.get("chunk_id"), version_hash=str(chunk.get("version_hash") or ""),
            offset=offset,
        ))
    return result


@dataclass
class _Scored:
    index: int
    score: float
    channels: tuple[str, ...]


def _embed_texts(embedder, texts: Sequence[str], *, query=False) -> Sequence[Sequence[float]]:
    function = getattr(embedder, "embed_query" if query else "embed_passages", None)
    if function is None:
        function = getattr(embedder, "embed", embedder)
    return function(list(texts))


def _normalise_vectors(vectors, expected: int) -> list[list[float]]:
    if not isinstance(vectors, (list, tuple)) or len(vectors) != expected:
        raise DenseUnavailable("dense_embedding_invalid")
    result: list[list[float]] = []
    dimension: int | None = None
    for vector in vectors:
        if not isinstance(vector, (list, tuple)) or not vector:
            raise DenseUnavailable("dense_embedding_invalid")
        if dimension is None:
            dimension = len(vector)
        elif len(vector) != dimension:
            raise DenseUnavailable("dense_embedding_invalid")
        try:
            numbers = [float(value) for value in vector]
        except (TypeError, ValueError) as exc:
            raise DenseUnavailable("dense_embedding_invalid") from exc
        if not all(math.isfinite(value) for value in numbers):
            raise DenseUnavailable("dense_embedding_invalid")
        norm = math.sqrt(sum(value * value for value in numbers))
        result.append([value / norm for value in numbers] if norm > 0 else numbers)
    return result


class HybridIndex:
    """一次构建、多次查询的内存索引；只包含调用方给定的证据窗口。"""

    def __init__(
        self,
        chunks: Sequence[BridgeChunk],
        *,
        dense_embedder=None,
        weights: Mapping[str, float] | None = None,
        rrf_k: int | None = None,
        citation_penalty: float | None = None,
        recall_depth: int | None = None,
    ):
        self.chunks = list(chunks)
        self._tokenized = [tokens(chunk.quote) for chunk in self.chunks]
        self._idf = compute_idf(self._tokenized)
        self._bm25 = build_bm25(self._tokenized)
        self._hash_vectors = [embed_tokens(document, self._idf) for document in self._tokenized]
        self._term_sets = [{name for name, _ in document} for document in self._tokenized]
        self._dense_embedder = dense_embedder
        self._dense_vectors: list[list[float]] | None = None
        self._dense_owner = None
        self.weights = dict(weights) if weights is not None else configured_weights()
        self.rrf_k = effective_rrf_k() if rrf_k is None else int(rrf_k)
        self.citation_penalty = (
            effective_citation_penalty() if citation_penalty is None else float(citation_penalty)
        )
        self.recall_depth = effective_recall_depth() if recall_depth is None else int(recall_depth)

    # -- 元数据（与旧 _build_retrieval_meta 字段对齐，另加 V4 观测字段） ----
    def _meta(
        self,
        *,
        mode: str,
        configured: Mapping[str, float],
        effective: Mapping[str, float],
        use_dense: bool,
        failed: Sequence[str],
        errors: Mapping[str, str],
        candidates_count: int,
        match_status: str,
        document_id: str | None,
    ) -> dict:
        return {
            "source": document_id,
            "dense_requested": bool(use_dense),
            "retrieval_mode": mode,
            "degraded": mode.startswith("degraded_"),
            "configured_weights": {name: float(value) for name, value in configured.items()},
            "effective_weights": {name: float(value) for name, value in effective.items()},
            "failed_channels": list(failed),
            "channel_errors": dict(errors),
            "rerank_requested": False,
            "rerank_status": "disabled",
            "rerank_reason_code": "rerank_disabled",
            "rerank_reason": "配置关闭重排",
            "rerank_pool_size": 0,
            "score_type": "rrf",
            "candidates_count": int(candidates_count),
            "match_status": match_status,
            "index_chunks": len(self.chunks),
            "window_chars": WINDOW_CHARS,
            "window_stride": WINDOW_STRIDE,
        }

    def _dense_vectors_for(self, embedder) -> list[list[float]]:
        if self._dense_vectors is None or self._dense_owner is not embedder:
            raw = _embed_texts(embedder, [chunk.quote for chunk in self.chunks])
            self._dense_vectors = _normalise_vectors(raw, len(self.chunks))
            self._dense_owner = embedder
        return self._dense_vectors

    def query(
        self,
        question: str,
        top_k: int = 6,
        *,
        use_dense: bool = False,
        dense_embedder=None,
        document_id: str | None = None,
        max_per_page: int | None = None,
        max_per_source: int = MAX_PER_SOURCE,
        candidate_pool: int | None = None,
        require_term_overlap: bool = True,
        semantic_query: str | None = None,
    ) -> HybridResult:
        top_k = max(1, int(top_k))
        configured = dict(self.weights)
        candidates = [
            index for index, chunk in enumerate(self.chunks)
            if document_id is None or chunk.document_id == document_id
        ]
        question_tokens = tokens(question)
        question_terms = {name for name, _ in question_tokens}
        candidate_terms: set[str] = set()
        for index in candidates:
            candidate_terms |= self._term_sets[index]
        matched_terms = question_terms & candidate_terms

        if not candidates:
            mode, effective = channel_mode_and_weights(configured, False, [])
            return HybridResult(hits=[], meta=self._meta(
                mode=mode, configured=configured, effective=effective, use_dense=use_dense,
                failed=[], errors={}, candidates_count=0, match_status="empty_index",
                document_id=document_id,
            ))
        if require_term_overlap and not matched_terms:
            mode, effective = channel_mode_and_weights(configured, False, [])
            return HybridResult(hits=[], meta=self._meta(
                mode=mode, configured=configured, effective=effective, use_dense=use_dense,
                failed=[], errors={}, candidates_count=0, match_status="no_term_overlap",
                document_id=document_id,
            ))

        pool_depth = min(
            len(candidates),
            max(top_k, int(candidate_pool) if candidate_pool is not None else top_k * 3),
        )
        recall_n = min(max(top_k * 3, self.recall_depth, pool_depth), len(candidates))

        # 通道一：哈希向量（旧 pipeline.embed 的余弦）
        query_vector = embed_tokens(question_tokens, self._idf)
        hash_scores = sorted(
            ((_dot(query_vector, self._hash_vectors[index]), index) for index in candidates),
            key=lambda pair: (-pair[0], pair[1]),
        )
        hash_ids = [index for _, index in hash_scores[:recall_n]]

        # 通道二：Dense（可选；缺失或失败按旧逻辑降级）
        failed_channels: list[str] = []
        channel_errors: dict[str, str] = {}
        dense_ids: list[int] = []
        if use_dense:
            try:
                embedder = dense_embedder if dense_embedder is not None else self._dense_embedder
                if embedder is None:
                    raise DenseUnavailable("dense_embedder_unavailable")
                document_vectors = self._dense_vectors_for(embedder)
                query_dense = _normalise_vectors(_embed_texts(embedder, [semantic_query or question], query=True), 1)[0]
                if document_vectors and len(query_dense) != len(document_vectors[0]):
                    raise DenseUnavailable("dense_dimension_mismatch")
                dense_scores = sorted(
                    ((_dot(query_dense, document_vectors[index]), index) for index in candidates),
                    key=lambda pair: (-pair[0], pair[1]),
                )
                dense_ids = [index for _, index in dense_scores[:recall_n]]
            except DenseUnavailable as exc:
                failed_channels.append("dense")
                channel_errors["dense"] = exc.code
            except Exception as exc:  # noqa: BLE001 - Dense 故障不能打崩主检索
                failed_channels.append("dense")
                channel_errors["dense"] = type(exc).__name__

        if dense_ids and not matched_terms:
            # Cross-language queries may have no shared tokens. Zero-score lexical
            # ties must not boost the first pages over actual semantic matches.
            hash_ids = []

        # 通道三：BM25
        bm25_all = bm25_rank(self._bm25, question_tokens, len(self.chunks))
        candidate_set = set(candidates)
        bm25_ids = [index for index in bm25_all if index in candidate_set][:recall_n] if matched_terms else []

        mode, effective = channel_mode_and_weights(configured, use_dense, failed_channels)
        order, fused, channels = fuse_rankings(
            dense_ids, hash_ids, bm25_ids, pool_depth, weights=effective, rrf_k=self.rrf_k,
        )
        if not order:
            return HybridResult(hits=[], meta=self._meta(
                mode=mode, configured=configured, effective=effective, use_dense=use_dense,
                failed=failed_channels, errors=channel_errors, candidates_count=0,
                match_status="empty_candidates", document_id=document_id,
            ))

        out = [_Scored(index, fused[index], tuple(channels.get(index, ()))) for index in order]
        multiple_sources = len({self.chunks[index].document_id for index in candidates}) > 1
        single_source = (not multiple_sources) or document_id is not None

        ranked_pool = diversify_by_source(
            out, top_k, lambda item: self.chunks[item.index].document_id,
            single_source=single_source, max_per_source=max_per_source,
        )

        penalised: list[_Scored] = []
        for item in ranked_pool:
            score, item_channels = item.score, item.channels
            if looks_like_citation(self.chunks[item.index].quote):
                score = score * self.citation_penalty
                item_channels = (*item_channels, "citation")
            penalised.append(_Scored(item.index, score, item_channels))
        penalised.sort(key=lambda item: item.score, reverse=True)

        picked: list[_Scored] = []
        overflow: list[_Scored] = []
        per_source: dict[str, int] = {}
        per_page: dict[int, int] = {}
        for item in penalised:
            chunk = self.chunks[item.index]
            if max_per_page and chunk.page is not None and per_page.get(chunk.page, 0) >= max_per_page:
                continue
            if not single_source and per_source.get(chunk.document_id, 0) >= max_per_source:
                overflow.append(item)
                continue
            picked.append(item)
            per_source[chunk.document_id] = per_source.get(chunk.document_id, 0) + 1
            if chunk.page is not None:
                per_page[chunk.page] = per_page.get(chunk.page, 0) + 1
            if len(picked) >= top_k:
                break
        if len(picked) < top_k:
            for item in overflow:
                chunk = self.chunks[item.index]
                if max_per_page and chunk.page is not None and per_page.get(chunk.page, 0) >= max_per_page:
                    continue
                picked.append(item)
                if chunk.page is not None:
                    per_page[chunk.page] = per_page.get(chunk.page, 0) + 1
                if len(picked) >= top_k:
                    break

        hits = [
            BridgeHit(rank=position + 1, chunk=self.chunks[item.index], score=item.score,
                      channels=item.channels)
            for position, item in enumerate(picked)
        ]
        return HybridResult(hits=hits, meta=self._meta(
            mode=mode, configured=configured, effective=effective, use_dense=use_dense,
            failed=failed_channels, errors=channel_errors, candidates_count=len(hits),
            match_status="matched", document_id=document_id,
        ))


def retrieve_hybrid(
    chunks: Sequence[BridgeChunk] | Sequence[Mapping],
    question: str,
    top_k: int = 6,
    **kwargs,
) -> HybridResult:
    """一次性入口：从 V4 窗口或 chunk 字典建索引并查询。"""
    if chunks and isinstance(chunks[0], Mapping):
        bridge_chunks = chunks_from_dicts(chunks)
    else:
        bridge_chunks = list(chunks)
    index_kwargs = {
        name: kwargs.pop(name)
        for name in ("dense_embedder", "weights", "rrf_k", "citation_penalty", "recall_depth")
        if name in kwargs
    }
    return HybridIndex(bridge_chunks, **index_kwargs).query(question, top_k, **kwargs)