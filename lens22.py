"""D22 five-lens reading analysis with quick/deep scope and verified evidence.

Default operation is offline and deterministic.  An AI selector may be injected
explicitly (``set_ai_selector`` or the module-level ``ai_select`` attribute);
it can only return sentence/evidence ids and short titles/notes.  Quotes,
pages and evidence ids are always re-verified against the locally extracted
PDF text.  Model notes/summaries are kept in a separate ``inferences`` list and
are explicitly marked as unverified inference rather than original evidence.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import inspect
import logging
import re
import threading
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

QUICK_STEPS = 4
DEEP_STEPS = 6
MAX_CANDIDATES = 80
_CACHE_LIMIT = 64
_SENTENCE_CACHE_LIMIT = 32

_CACHE: OrderedDict[tuple, dict[str, Any]] = OrderedDict()
_LATEST_BY_BASE: OrderedDict[tuple, tuple[tuple, dict[str, Any]]] = OrderedDict()
_SENTENCE_CACHE: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()
_CACHE_LOCK = threading.RLock()

MODE_ALIASES = {
    "contribution": "contribution",
    "innovation": "contribution",
    "贡献": "contribution",
    "创新": "contribution",
    "速读": "contribution",
    "quick": "contribution",
    "method": "method",
    "方法": "method",
    "experiment": "experiment",
    "实验": "experiment",
    "critique": "critique",
    "review": "critique",
    "reproduce": "critique",
    "批判": "critique",
    "审稿": "critique",
    "复现": "critique",
    "custom": "custom",
    "自定义": "custom",
}
MODE_LABELS = {
    "contribution": "贡献",
    "method": "方法",
    "experiment": "实验",
    "critique": "批判",
    "custom": "自定义",
}
DEPTH_ALIASES = {
    "quick": "quick",
    "fast": "quick",
    "current": "quick",
    "快速": "quick",
    "当前": "quick",
    "deep": "deep",
    "full": "deep",
    "detail": "deep",
    "深度": "deep",
    "全文": "deep",
}
DEPTH_LABELS = {"quick": "快速（当前页优先）", "deep": "深度（全文档案与导航）"}
MODE_KEYWORDS = {
    "contribution": (
        "propose", "novel", "introduce", "contribution", "we present", "we develop",
        "advance", "improve", "outperform", "key idea", "innovation", "new method",
        "贡献", "创新", "提出", "改进", "提升", "新方法", "本文",
    ),
    "method": (
        "method", "approach", "architecture", "algorithm", "model", "module", "framework",
        "layer", "attention", "encoder", "decoder", "objective", "loss", "function",
        "design", "pipeline", "mechanism", "representation", "formula", "equation",
        "方法", "架构", "算法", "模型", "模块", "框架", "层", "注意力", "目标", "损失", "公式",
    ),
    "experiment": (
        "experiment", "dataset", "benchmark", "evaluation", "result", "compare", "baseline",
        "ablation", "accuracy", "f1", "bleu", "metric", "performance", "outperform", "table",
        "corpus", "test set", "validation", "实验", "数据集", "基准", "评测", "结果", "对比",
        "基线", "消融", "准确率", "指标", "表现",
    ),
    "critique": (
        "limitation", "future work", "remain", "open question", "cannot", "fail", "drawback",
        "constraint", "expensive", "assume", "assumption", "generalize", "robustness",
        "weakness", "unresolved", "not yet", "risk", "cost", "局限", "不足", "未来工作",
        "待解决", "尚待", "无法", "不能", "假设", "泛化", "鲁棒", "边界", "后续工作", "风险",
    ),
}
_ABBREV_TAIL_RE = re.compile(
    r"(?:\b(?:e\.g|i\.e|et al|vs|fig|figs|eq|eqs|dr|mr|mrs|ms|prof|no|sec|tab|cf|approx|vol|pp)\.)$",
    re.I,
)
_SENTENCE_CUE_RE = re.compile(r"\b(?:we|our|this paper|results?|show|propose|present|demonstrate|outperform)\b", re.I)
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_ASCII_TOKEN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{1,}")
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


_PATH_RESOLVER: Any = None


def set_path_resolver(resolver: Any) -> None:
    global _PATH_RESOLVER
    _PATH_RESOLVER = resolver


def safe_paper_path(filename: str, owner_key: str = "") -> Path | None:
    if callable(_PATH_RESOLVER):
        try:
            return _PATH_RESOLVER(filename, str(owner_key or ""))
        except TypeError:
            return _PATH_RESOLVER(filename)
    return None


def page_texts(path: Path) -> Mapping[int, str]:
    import pymupdf

    out: dict[int, str] = {}
    with pymupdf.open(path) as doc:
        for index, page in enumerate(doc, 1):
            text = page.get_text("text").strip()
            if text:
                out[index] = text
    return out


def reader_meta(filename: str) -> dict[str, Any] | None:
    return None


async def _offline_ai_selector(_payload: dict[str, Any]) -> None:
    return None


ai_select: Any = _offline_ai_selector
_UNSET = object()


def set_ai_selector(selector: Any) -> Any:
    """Inject an async/sync selector for tests or an explicitly configured route."""
    global ai_select
    previous = ai_select
    ai_select = selector
    return previous


def clear_cache() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()
        _LATEST_BY_BASE.clear()
        _SENTENCE_CACHE.clear()


def cache_stats() -> dict[str, int]:
    with _CACHE_LOCK:
        return {"entries": len(_CACHE), "latest_bases": len(_LATEST_BY_BASE), "sentence_versions": len(_SENTENCE_CACHE)}


def normalize_mode(mode: Any) -> str:
    key = str(mode or "").strip().lower()
    raw = str(mode or "").strip()
    return MODE_ALIASES.get(raw, MODE_ALIASES.get(key, ""))


def normalize_depth(depth: Any) -> str:
    key = str(depth or "").strip().lower()
    raw = str(depth or "").strip()
    return DEPTH_ALIASES.get(raw, DEPTH_ALIASES.get(key, ""))


def normalize_text(text: Any) -> str:
    value = "" if text is None else str(text)
    value = _CONTROL_RE.sub("", value)
    value = re.sub(r"-\s*\n\s*(?=[a-z])", "-", value)
    value = re.sub(r"\s+", " ", value)
    return value.strip()


def _looks_like_sentence_start(part: str) -> bool:
    if not part:
        return False
    ch = part[0]
    return ch.isupper() or ch.isdigit() or ch in "[(\"'" or bool(_CJK_RE.match(ch))


def _valid_sentence(sentence: str) -> bool:
    if not sentence:
        return False
    cjk = len(_CJK_RE.findall(sentence))
    letters = sum(ch.isalpha() for ch in sentence)
    alnum = sum(ch.isalnum() or ch.isspace() for ch in sentence)
    if cjk >= 12 and len(sentence) >= 20 and alnum / max(1, len(sentence)) >= 0.55:
        return True
    return len(sentence) >= 35 and letters >= 15 and alnum / max(1, len(sentence)) >= 0.55


def split_sentences(text: str) -> list[str]:
    norm = normalize_text(text)
    if not norm:
        return []
    raw_parts = re.split(r"(?<=[.!?。！？])\s+", norm)
    merged: list[str] = []
    for part in raw_parts:
        part = part.strip()
        if not part:
            continue
        if merged and (_ABBREV_TAIL_RE.search(merged[-1]) or not _looks_like_sentence_start(part)):
            merged[-1] = merged[-1] + " " + part
        else:
            merged.append(part)
    return [sentence for sentence in merged if _valid_sentence(sentence)]


def enumerate_sentences(pages: Mapping[int | str, str]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []

    def page_sort_key(item: tuple[Any, Any]) -> int:
        try:
            return int(item[0])
        except (TypeError, ValueError):
            return 10**9

    for raw_page, raw_text in sorted(pages.items(), key=page_sort_key):
        try:
            page = int(raw_page)
        except (TypeError, ValueError):
            continue
        if page < 1:
            continue
        for sentence in split_sentences(str(raw_text or "")):
            out.append({"id": len(out) + 1, "evidence_id": f"E{len(out) + 1}", "page": page, "text": sentence})
    return out


def _keyword_hit(keyword: str, haystack: str) -> bool:
    kw = normalize_text(keyword).casefold()
    if not kw:
        return False
    if kw.isascii():
        return re.search(r"(?<![a-z0-9])" + re.escape(kw) + r"(?![a-z0-9])", haystack) is not None
    return kw in haystack


def query_terms(query: str) -> list[str]:
    text = normalize_text(query).casefold()
    if not text:
        return []
    terms: list[str] = []
    for token in _ASCII_TOKEN_RE.findall(text):
        low = token.casefold()
        if len(low) >= 2 and low not in {"the", "and", "for", "with", "from", "that", "this", "into"}:
            terms.append(low)
    for run in re.findall(r"[\u4e00-\u9fff]+", text):
        if len(run) >= 2:
            terms.append(run)
        if len(run) >= 4:
            terms.extend(run[i:i + 2] for i in range(0, len(run) - 1, 2))
    return list(dict.fromkeys(terms))

def score_sentences(
    sentences: Sequence[Mapping[str, Any]],
    mode: str,
    query: str = "",
    *,
    depth: str = "quick",
    current_page: int | None = None,
) -> list[dict[str, Any]]:
    canonical = normalize_mode(mode) or "contribution"
    canonical_depth = normalize_depth(depth) or "quick"
    query_text = normalize_text(query)
    terms = query_terms(query_text)
    rows = [s for s in sentences if isinstance(s, Mapping) and s.get("id") and s.get("text")]
    pages = [int(s.get("page") or 0) for s in rows]
    max_page = max(pages, default=1) or 1
    keyword_mode = "contribution" if canonical == "custom" and not query_text else canonical
    scored: list[dict[str, Any]] = []
    for row in rows:
        text = normalize_text(row.get("text"))
        hay = text.casefold()
        page = int(row.get("page") or 0)
        score = 0.4
        length = len(text)
        if 50 <= length <= 420:
            score += 0.25
        elif length < 25 or length > 1200:
            score -= 0.2
        frac = ((page - 1) / max(1, max_page - 1)) if max_page > 1 else 0.0
        if canonical in {"contribution", "method"}:
            score += 0.25 * (1.0 - frac)
        elif canonical == "experiment":
            score += 0.2 * (1.0 - abs(frac - 0.5) * 2.0)
        elif canonical == "critique":
            score += 0.3 * frac
        hits: list[str] = []
        for keyword in MODE_KEYWORDS.get(keyword_mode, ()):
            if _keyword_hit(keyword, hay):
                score += 2.0 if len(keyword) >= 4 else 1.2
                hits.append(keyword)
        if query_text:
            for term in terms:
                if _keyword_hit(term, hay):
                    score += 2.6 if canonical == "custom" else 1.6
                    hits.append(term)
            if query_text.casefold() in hay:
                score += 3.2 if canonical == "custom" else 2.0
        if _SENTENCE_CUE_RE.search(text):
            score += 0.35
        if text.endswith("?"):
            score += 0.1
        if re.match(r"^\s*(?:\[\d+\]|\d+\.\s+)", text):
            score -= 0.5
        if sum(token[0].isdigit() for token in text.split()) >= 12 and not hits and len(text.split()) > 24:
            continue
        if sum(token[0].isdigit() for token in text.split()) >= 12:
            score -= 20
        if canonical_depth == "quick" and current_page is not None:
            score += 5.0 if page == int(current_page) else -0.5
        elif current_page is not None and page == int(current_page):
            score += 0.15
        scored.append(
            {
                "id": int(row["id"]),
                "evidence_id": str(row.get("evidence_id") or f"E{int(row['id'])}"),
                "page": page,
                "text": text,
                "score": round(max(0.0, score), 4),
                "hits": list(dict.fromkeys(hits)),
            }
        )
    scored.sort(key=lambda item: (-item["score"], item["page"], item["id"]))
    return scored


def _select_deep(scored: Sequence[Mapping[str, Any]], limit: int) -> list[dict[str, Any]]:
    if limit <= 0 or not scored:
        return []
    selected: list[dict[str, Any]] = []
    seen: set[int] = set()
    best_page: dict[int, Mapping[str, Any]] = {}
    for item in scored:
        best_page.setdefault(int(item["page"]), item)
    for item in sorted(best_page.values(), key=lambda row: (-row["score"], row["page"], row["id"])):
        if len(selected) >= limit:
            break
        selected.append(dict(item))
        seen.add(int(item["id"]))
    for item in scored:
        if len(selected) >= limit:
            break
        if int(item["id"]) not in seen:
            selected.append(dict(item))
            seen.add(int(item["id"]))
    selected.sort(key=lambda item: (item["page"], item["id"]))
    return selected[:limit]


def select_evidence(
    sentences: Sequence[Mapping[str, Any]],
    mode: str,
    query: str = "",
    *,
    depth: str = "quick",
    current_page: int | None = None,
    limit: int | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    canonical_depth = normalize_depth(depth) or "quick"
    cap = int(limit) if limit is not None else (QUICK_STEPS if canonical_depth == "quick" else DEEP_STEPS)
    scored = score_sentences(sentences, mode, query, depth=canonical_depth, current_page=current_page)
    if not scored:
        return [], {"scope_used": "empty", "degraded": True, "errors": ["no_sentences"]}
    if canonical_depth == "quick":
        page_no = int(current_page or 1)
        on_page = [row for row in scored if int(row["page"]) == page_no]
        if on_page:
            return on_page[:cap], {"scope_used": "current_page", "degraded": False, "errors": []}
        return scored[:cap], {
            "scope_used": "full_fallback",
            "degraded": True,
            "errors": ["current_page_no_evidence"],
        }
    return _select_deep(scored, cap), {"scope_used": "full_archive", "degraded": False, "errors": []}


def _parse_evidence_id(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    text = str(value or "").strip()
    if text.isdigit():
        return int(text)
    match = re.fullmatch(r"(?:E|S|ev)[:\-_]?(\d+)", text, re.I)
    return int(match.group(1)) if match else None


def _clean_model_text(value: Any, max_len: int) -> str:
    return normalize_text(value)[:max_len]


def parse_ai_selection(raw: Any, allowed_ids: Sequence[int]) -> list[dict[str, Any]]:
    """Parse only allowed evidence ids; any invented id is discarded."""
    if raw is None:
        return []
    allowed = {int(x) for x in allowed_ids if not isinstance(x, bool)}
    rows: list[Any] = []
    if isinstance(raw, Mapping):
        for key in ("steps", "selections", "sentences", "sentence_ids", "evidence_ids", "selected", "ids"):
            value = raw.get(key)
            if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
                rows = list(value)
                break
        if not rows and ("id" in raw or "evidence_id" in raw):
            rows = [raw]
    elif isinstance(raw, Sequence) and not isinstance(raw, (str, bytes)):
        rows = list(raw)
    out: list[dict[str, Any]] = []
    seen: set[int] = set()
    for row in rows:
        selected_id: int | None = None
        title = ""
        note = ""
        if isinstance(row, Mapping):
            selected_id = _parse_evidence_id(row.get("evidence_id"))
            if selected_id is None:
                selected_id = _parse_evidence_id(row.get("id", row.get("sentence_id", row.get("sentenceId"))))
            title = _clean_model_text(row.get("title"), 80)
            note = _clean_model_text(row.get("note", row.get("reason")), 300)
        else:
            selected_id = _parse_evidence_id(row)
        if selected_id is None or selected_id in seen or selected_id not in allowed:
            continue
        seen.add(selected_id)
        out.append({"id": selected_id, "title": title, "note": note})
    return out


def verify_evidence_item(
    item: Mapping[str, Any],
    sentences_by_id: Mapping[int, Mapping[str, Any]],
    pages: Mapping[int | str, str],
) -> dict[str, Any] | None:
    """Verify id/page/quote against extracted local PDF text; return None on mismatch."""
    try:
        sid = _parse_evidence_id(item.get("evidence_id"))
        if sid is None:
            sid = _parse_evidence_id(item.get("id", item.get("sentence_id")))
    except Exception:
        sid = None
    if sid is None or sid not in sentences_by_id:
        return None
    sentence = sentences_by_id[sid]
    page = int(sentence.get("page") or 0)
    page_text = normalize_text(pages.get(page, pages.get(str(page), "")))
    local_quote = normalize_text(sentence.get("text"))
    if page < 1 or not local_quote or local_quote not in page_text:
        return None
    raw_page = item.get("page")
    if raw_page is not None:
        try:
            if int(raw_page) != page:
                return None
        except (TypeError, ValueError):
            return None
    raw_quote = item.get("quote", item.get("text"))
    if raw_quote is not None:
        normalized_quote = normalize_text(raw_quote)
        if normalized_quote != local_quote:
            return None
    return {
        "id": sid,
        "evidence_id": str(item.get("evidence_id") or sentence.get("evidence_id") or f"E{sid}"),
        "page": page,
        "quote": local_quote,
        "sentence": dict(sentence),
        "verified": True,
        "verification": {
            "evidence_id_valid": True,
            "quote_in_page": True,
            "page_matches": True,
        },
    }

def _sentence_label(text: str, mode: str, query: str) -> str:
    hay = text.casefold()

    def has(*words: str) -> bool:
        return any(_keyword_hit(word, hay) for word in words)

    if mode == "contribution":
        if has("propose", "novel", "introduce", "contribution", "贡献", "提出"):
            return "核心贡献声明"
        if has("improve", "outperform", "advance", "提升", "改进"):
            return "效果/增量声明"
        return "贡献线索"
    if mode == "method":
        if has("architecture", "framework", "module", "attention", "架构", "框架", "模块", "注意力"):
            return "架构与模块"
        if has("objective", "loss", "equation", "formula", "目标", "损失", "公式"):
            return "目标与公式"
        if has("pipeline", "input", "output", "流程", "输入", "输出"):
            return "数据流与流程"
        return "方法设计细节"
    if mode == "experiment":
        if has("dataset", "benchmark", "corpus", "数据集", "基准", "语料"):
            return "数据集与评测设置"
        if has("ablation", "消融"):
            return "消融分析"
        if has("result", "compare", "baseline", "accuracy", "结果", "对比", "基线", "指标"):
            return "结果与基线对比"
        return "实验证据"
    if mode == "critique":
        if has("limitation", "constraint", "weakness", "cannot", "fail", "局限", "不足", "边界", "无法", "不能"):
            return "局限与失败边界"
        if has("future", "remain", "open question", "未来工作", "待解决", "后续工作"):
            return "后续工作与待验证"
        if has("assume", "assumption", "generalize", "robustness", "假设", "泛化", "鲁棒"):
            return "假设与泛化边界"
        return "批判核查线索"
    focus = normalize_text(query)[:24]
    return f"与「{focus}」相关" if focus else "自定义关注线索"


def _default_note(sentence: Mapping[str, Any], mode: str, query: str) -> str:
    page = int(sentence.get("page") or 0)
    focus = normalize_text(query)[:40]
    if mode == "custom" and focus:
        return f"围绕「{focus}」在第 {page} 页命中的原文句子；请核对上下文。"
    return f"{MODE_LABELS.get(mode, mode)}透镜在第 {page} 页命中的原文句子；请核对上下文。"


def _build_steps(
    selected: Sequence[Mapping[str, Any]],
    mode: str,
    query: str,
    *,
    filename: str,
    ai_items: Mapping[int, Mapping[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    ai_items = ai_items or {}
    steps: list[dict[str, Any]] = []
    for item in selected:
        sid = int(item["id"])
        page = int(item["page"])
        quote = normalize_text(item["quote"])
        ai_item = ai_items.get(sid) or {}
        steps.append(
            {
                "id": sid,
                "evidence_id": str(item.get("evidence_id") or f"E{sid}"),
                "title": _sentence_label(quote, mode, query),
                "note": _default_note(item, mode, query),
                "page": page,
                "quote": quote,
                "kind": "evidence",
                "inference": False,
                "verified": True,
                "verification": dict(
                    item.get("verification")
                    or {"evidence_id_valid": True, "quote_in_page": True, "page_matches": True}
                ),
                "source": {"filename": filename, "page": page, "sentence_id": sid},
                "score": float(item.get("score") or 0.0),
                "model_title": str(ai_item.get("title") or ""),
                "model_note": str(ai_item.get("note") or ""),
            }
        )
    return steps


def _inferences_from_ai(
    raw: Any, ai_items: Sequence[Mapping[str, Any]], verified_ids: Sequence[int]
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    verified = [int(x) for x in verified_ids]
    for idx, item in enumerate(ai_items, 1):
        text = str(item.get("note") or item.get("title") or "").strip()
        if not text:
            continue
        out.append(
            {
                "id": f"I{idx}",
                "kind": "inference",
                "inference": True,
                "verified": False,
                "basis_ids": [int(item["id"])],
                "text": text[:400],
                "warning": "模型概括/推断，不是原文逐字事实；请核对所引证据",
            }
        )
    summary = ""
    if isinstance(raw, Mapping):
        summary = str(raw.get("summary") or raw.get("inference") or "").strip()
    if summary and verified:
        out.append(
            {
                "id": f"I{len(out) + 1}",
                "kind": "inference",
                "inference": True,
                "verified": False,
                "basis_ids": verified,
                "text": summary[:500],
                "warning": "模型综合解读，不是原文逐字事实；请核对所引证据",
            }
        )
    return out


def _ai_cache_key(selector: Any) -> str:
    if selector is None or selector is _offline_ai_selector:
        return "offline"
    func = selector
    parts = [
        getattr(func, "__module__", ""),
        getattr(func, "__qualname__", getattr(func, "__name__", repr(func))),
    ]
    try:
        parts.append(str(id(func)))
    except Exception:
        pass
    return ":".join(parts)


def _cache_get(key: tuple) -> dict[str, Any] | None:
    with _CACHE_LOCK:
        result = _CACHE.get(key)
        if result is None:
            return None
        _CACHE.move_to_end(key)
        return copy.deepcopy(result)


def _cache_put(key: tuple, base_key: tuple, result: dict[str, Any]) -> None:
    with _CACHE_LOCK:
        snapshot = copy.deepcopy(result)
        _CACHE[key] = snapshot
        _CACHE.move_to_end(key)
        while len(_CACHE) > _CACHE_LIMIT:
            _CACHE.popitem(last=False)
        _LATEST_BY_BASE[base_key] = (key, snapshot)
        _LATEST_BY_BASE.move_to_end(base_key)
        while len(_LATEST_BY_BASE) > _CACHE_LIMIT:
            _LATEST_BY_BASE.popitem(last=False)


def _latest_get(base_key: tuple) -> tuple[tuple, dict[str, Any]] | None:
    with _CACHE_LOCK:
        entry = _LATEST_BY_BASE.get(base_key)
        if entry is None:
            return None
        key, result = entry
        return key, copy.deepcopy(result)


def _file_version(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _get_sentences(path: Path, version: str) -> dict[str, Any]:
    key = (str(path.resolve()), version)
    with _CACHE_LOCK:
        cached = _SENTENCE_CACHE.get(key)
        if cached is not None:
            _SENTENCE_CACHE.move_to_end(key)
            return copy.deepcopy(cached)
    raw_pages = page_texts(path) or {}
    pages: dict[int, str] = {}
    if isinstance(raw_pages, Mapping):
        for raw_page, text in sorted(raw_pages.items(), key=lambda kv: str(kv[0])):
            try:
                page = int(raw_page)
            except (TypeError, ValueError):
                continue
            if page >= 1:
                pages[page] = normalize_text(text)
    sentences = enumerate_sentences(pages)
    data = {"pages": pages, "sentences": sentences}
    with _CACHE_LOCK:
        _SENTENCE_CACHE[key] = copy.deepcopy(data)
        _SENTENCE_CACHE.move_to_end(key)
        while len(_SENTENCE_CACHE) > _SENTENCE_CACHE_LIMIT:
            _SENTENCE_CACHE.popitem(last=False)
    return data


def _navigation(filename: str, pages: Mapping[int, str], depth: str) -> list[dict[str, Any]]:
    if depth != "deep":
        return []
    meta: Mapping[str, Any] | None = None
    try:
        raw = reader_meta(filename)
        if isinstance(raw, Mapping):
            meta = raw
    except Exception:
        meta = None
    sections: list[dict[str, Any]] = []
    if meta:
        for rec in meta.get("sections") or []:
            if not isinstance(rec, Mapping):
                continue
            title = str(rec.get("title") or "").strip()
            if not title:
                continue
            try:
                page = int(rec.get("page") or 0)
            except (TypeError, ValueError):
                page = 0
            if page >= 1:
                sections.append(
                    {
                        "number": str(rec.get("number") or ""),
                        "title": title,
                        "level": int(rec.get("level") or 1),
                        "page": page,
                    }
                )
        for rec in meta.get("appendix") or []:
            if not isinstance(rec, Mapping):
                continue
            title = str(rec.get("title") or "").strip()
            try:
                page = int(rec.get("page") or 0)
            except (TypeError, ValueError):
                page = 0
            if title and page >= 1:
                sections.append({"number": str(rec.get("number") or ""), "title": title, "level": 1, "page": page})
    if not sections:
        sections = [{"number": "", "title": f"第 {page} 页", "level": 1, "page": page} for page in sorted(pages)]
    return sections


def _archive_payload(
    filename: str,
    version: str,
    pages: Mapping[int, str],
    sentences: Sequence[Mapping[str, Any]],
    depth: str,
    current_page: int,
) -> dict[str, Any]:
    counts: dict[int, int] = {}
    for row in sentences:
        page = int(row.get("page") or 0)
        counts[page] = counts.get(page, 0) + 1
    page_rows = [
        {"page": page, "sentence_count": counts.get(page, 0), "char_count": len(pages.get(page, ""))}
        for page in sorted(pages)
    ]
    if depth == "deep":
        return {
            "filename": filename,
            "version": version,
            "scope": "full",
            "total_pages": len(pages),
            "total_sentences": len(sentences),
            "pages": page_rows,
        }
    row = next((item for item in page_rows if item["page"] == current_page), None)
    return {
        "filename": filename,
        "version": version,
        "scope": "current_page",
        "total_pages": len(pages),
        "total_sentences": len(sentences),
        "current_page": current_page,
        "pages": [row] if row else [],
    }


def _error_result(
    filename: Any, mode: Any, code: str, message: str, *, depth: Any = "quick"
) -> dict[str, Any]:
    return {
        "steps": [],
        "inferences": [],
        "mode": normalize_mode(mode) or str(mode or ""),
        "mode_label": MODE_LABELS.get(normalize_mode(mode), ""),
        "depth": normalize_depth(depth) or str(depth or ""),
        "filename": str(filename or ""),
        "isDemo": False,
        "sourceLabel": "",
        "summary": "",
        "degraded": True,
        "ai_used": False,
        "errors": [code],
        "error": {"code": code, "message": message},
        "message": message,
        "cached": False,
        "stale": False,
        "needs_reanalysis": False,
        "archive": {},
        "navigation": [],
    }


def _copy_cached(
    result: Mapping[str, Any],
    *,
    stale: bool,
    cached_model_key: str,
    requested_model_key: str,
) -> dict[str, Any]:
    out = copy.deepcopy(dict(result))
    out["cached"] = True
    out["stale"] = bool(stale)
    out["needs_reanalysis"] = bool(stale)
    out["cached_model_key"] = cached_model_key
    out["requested_model_key"] = requested_model_key
    return out

async def analyze(
    filename: str,
    mode: str,
    query: str = "",
    depth: str = "quick",
    page: int | None = None,
    *,
    owner_key: str = "",
    model_key: str | None = None,
    reanalyze: bool = False,
    cached_only: bool = False,
    limit: int | None = None,
    selector: Any = _UNSET,
) -> dict[str, Any]:
    """Analyze one PDF with one of five lenses.

    ``depth='quick'`` prioritizes the requested ``page`` and only falls back to
    the rest of the PDF when that page has no usable sentence. ``depth='deep'``
    scans the full document and returns archive/navigation metadata.
    """
    canonical = normalize_mode(mode)
    if not canonical:
        return _error_result(
            filename, mode, "invalid_mode", "mode 必须是 contribution/method/experiment/critique/custom", depth=depth
        )
    depth_key = normalize_depth(depth)
    if not depth_key:
        return _error_result(filename, canonical, "invalid_depth", "depth 必须是 quick 或 deep", depth=depth)
    if not isinstance(filename, str) or not filename.strip() or filename != filename.strip():
        return _error_result(filename, canonical, "invalid_filename", "filename 必须是非空 PDF 文件名", depth=depth_key)
    if Path(filename).name != filename or "/" in filename or "\\" in filename or not filename.lower().endswith(".pdf"):
        return _error_result(filename, canonical, "invalid_filename", "filename 必须是单个 .pdf 文件名", depth=depth_key)
    if query is None:
        query = ""
    if not isinstance(query, str) or len(query) > 300:
        return _error_result(filename, canonical, "invalid_query", "query 必须是不超过 300 字符的字符串", depth=depth_key)
    query_text = normalize_text(query)
    try:
        current_page = int(page) if page is not None else 1
    except (TypeError, ValueError):
        return _error_result(filename, canonical, "invalid_page", "page 必须是正整数", depth=depth_key)
    if current_page < 1:
        return _error_result(filename, canonical, "invalid_page", "page 必须是正整数", depth=depth_key)
    if limit is not None:
        try:
            cap = max(1, int(limit))
        except (TypeError, ValueError):
            return _error_result(filename, canonical, "invalid_limit", "limit 必须是正整数", depth=depth_key)
    else:
        cap = QUICK_STEPS if depth_key == "quick" else DEEP_STEPS

    path = safe_paper_path(filename, str(owner_key or ""))
    if path is None:
        return _error_result(filename, canonical, "paper_not_found", "论文不在当前文献库中或路径不合法", depth=depth_key)
    try:
        version = await asyncio.to_thread(_file_version, path)
    except OSError:
        return _error_result(filename, canonical, "paper_unreadable", "论文文件无法读取", depth=depth_key)

    selector = ai_select if selector is _UNSET else selector
    effective_model_key = str(model_key) if model_key else _ai_cache_key(selector)
    base_key = (str(owner_key or ""), filename, version, canonical, query_text, depth_key, current_page)
    full_key = (base_key, effective_model_key)

    if not reanalyze:
        exact = _cache_get(full_key)
        if exact is not None:
            return _copy_cached(
                exact,
                stale=False,
                cached_model_key=effective_model_key,
                requested_model_key=effective_model_key,
            )
        latest = _latest_get(base_key)
        if latest is not None:
            old_key, old_result = latest
            old_model_key = old_key[1]
            if old_model_key != effective_model_key or cached_only:
                return _copy_cached(
                    old_result,
                    stale=old_model_key != effective_model_key,
                    cached_model_key=old_model_key,
                    requested_model_key=effective_model_key,
                )
    if cached_only:
        return _error_result(filename, canonical, "cache_miss", "暂无可用缓存；请显式重新分析", depth=depth_key)

    try:
        data = await asyncio.to_thread(_get_sentences, path, version)
    except Exception as exc:  # noqa: BLE001
        logger.warning("D22 lens extraction failed %s: %s", filename, exc)
        return _error_result(filename, canonical, "extract_failed", "论文原文抽取失败", depth=depth_key)
    pages: dict[int, str] = data.get("pages") or {}
    sentences: list[dict[str, Any]] = data.get("sentences") or []
    if not sentences:
        return _error_result(filename, canonical, "no_text", "未能从 PDF 中抽取到可用的原文句子", depth=depth_key)

    scored = score_sentences(sentences, canonical, query_text, depth=depth_key, current_page=current_page)
    offline_chosen, scope = select_evidence(
        sentences, canonical, query_text, depth=depth_key, current_page=current_page, limit=cap
    )
    chosen = list(offline_chosen)
    errors: list[str] = list(scope.get("errors") or [])
    degraded = bool(scope.get("degraded"))
    scope_used = str(scope.get("scope_used") or "")
    steps: list[dict[str, Any]] = []
    inferences: list[dict[str, Any]] = []
    ai_used = False

    candidates: list[dict[str, Any]]
    if scope_used == "current_page":
        candidates = [row for row in scored if int(row["page"]) == current_page]
    else:
        candidates = list(scored)

    if selector is not None and selector is not _offline_ai_selector and candidates:
        rows = [
            {
                "id": int(row["id"]),
                "evidence_id": str(row["evidence_id"]),
                "page": int(row["page"]),
                "text": row["text"][:800],
            }
            for row in candidates[:MAX_CANDIDATES]
        ]
        allowed_ids = [int(row["id"]) for row in rows]
        payload = {
            "filename": filename,
            "mode": canonical,
            "mode_label": MODE_LABELS[canonical],
            "depth": depth_key,
            "query": query_text,
            "current_page": current_page,
            "scope_used": scope_used,
            "candidates": rows,
        }
        raw_ai: Any = None
        try:
            raw_ai = selector(payload)
            if inspect.isawaitable(raw_ai):
                raw_ai = await raw_ai
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning("D22 lens AI selector failed %s: %s", filename, exc)
            errors.append(f"ai_error:{type(exc).__name__}")
            degraded = True
            raw_ai = None
        ai_items = parse_ai_selection(raw_ai, allowed_ids) if raw_ai is not None else []
        if raw_ai is not None and not ai_items:
            errors.append("ai_selection_invalid")
            degraded = True
        if ai_items:
            by_id = {int(item["id"]): item for item in sentences}
            verified_ai: list[dict[str, Any]] = []
            for ai_item in ai_items:
                verified = verify_evidence_item(
                    {"id": ai_item["id"], "evidence_id": f"E{ai_item['id']}"}, by_id, pages
                )
                if verified is None:
                    errors.append("ai_evidence_unverified")
                    degraded = True
                    continue
                verified["text"] = verified["quote"]
                verified["score"] = next(
                    (float(row["score"]) for row in scored if int(row["id"]) == int(verified["id"])), 0.0
                )
                verified["hits"] = []
                verified_ai.append(verified)
            if verified_ai:
                chosen = verified_ai[:cap]
                verified_ids = {int(item["id"]) for item in verified_ai}
                verified_ai_items = [item for item in ai_items if int(item["id"]) in verified_ids]
                steps = _build_steps(
                    chosen,
                    canonical,
                    query_text,
                    filename=filename,
                    ai_items={int(item["id"]): item for item in verified_ai_items},
                )
                inferences = _inferences_from_ai(raw_ai, verified_ai_items, [int(item["id"]) for item in verified_ai])
                ai_used = True

    if not ai_used:
        by_id = {int(item["id"]): item for item in sentences}
        verified: list[dict[str, Any]] = []
        for item in chosen:
            verified_item = verify_evidence_item(
                {"id": item["id"], "evidence_id": item.get("evidence_id"), "page": item["page"], "quote": item["text"]},
                by_id,
                pages,
            )
            if verified_item is not None:
                verified_item["text"] = verified_item["quote"]
                verified_item["score"] = float(item.get("score") or 0.0)
                verified_item["hits"] = list(item.get("hits") or [])
                verified.append(verified_item)
        if not verified:
            return _error_result(filename, canonical, "no_verifiable_evidence", "没有通过页码与原句核验的证据", depth=depth_key)
        steps = _build_steps(verified, canonical, query_text, filename=filename)
        chosen = verified

    archive = _archive_payload(filename, version, pages, sentences, depth_key, current_page)
    navigation = _navigation(filename, pages, depth_key)
    selected_ids = [int(step["id"]) for step in steps]
    evidence_ids = [str(step["evidence_id"]) for step in steps]
    result = {
        "steps": steps,
        "inferences": inferences,
        "mode": canonical,
        "mode_label": MODE_LABELS[canonical],
        "depth": depth_key,
        "depth_label": DEPTH_LABELS[depth_key],
        "query": query_text,
        "current_page": current_page,
        "scope_used": scope_used,
        "filename": filename,
        "version": version,
        "version_short": version[:12],
        "cached": False,
        "stale": False,
        "needs_reanalysis": False,
        "model_key": effective_model_key,
        "requested_model_key": effective_model_key,
        "ai_used": ai_used,
        "degraded": bool(degraded),
        "errors": list(dict.fromkeys(errors)),
        "isDemo": False,
        "sourceLabel": "PDF 原文证据 · 逐句可核对" + (" · 模型选句已核验" if ai_used else " · 未经模型筛选"),
        "summary": (
            f"五透镜·{MODE_LABELS[canonical]}（{DEPTH_LABELS[depth_key]}）："
            f"从《{filename}》核验 {len(steps)} 条原文证据"
            + (f"，另有 {len(inferences)} 条模型推断已单列。" if inferences else "。")
        ),
        "total_pages": max(pages) if pages else 0,
        "total_sentences": len(sentences),
        "selected_ids": selected_ids,
        "evidence_ids": evidence_ids,
        "page_span": sorted({int(step["page"]) for step in steps}),
        "archive": archive,
        "navigation": navigation,
        "error": None,
    }
    if not any(str(item).startswith("ai_") for item in errors):
        _cache_put(full_key, base_key, result)
    return copy.deepcopy(result)


__all__ = [
    "DEEP_STEPS",
    "DEPTH_LABELS",
    "MODE_LABELS",
    "QUICK_STEPS",
    "ai_select",
    "analyze",
    "cache_stats",
    "clear_cache",
    "enumerate_sentences",
    "normalize_depth",
    "normalize_mode",
    "normalize_text",
    "page_texts",
    "parse_ai_selection",
    "query_terms",
    "reader_meta",
    "safe_paper_path",
    "score_sentences",
    "select_evidence",
    "set_ai_selector",
    "split_sentences",
    "verify_evidence_item",
]