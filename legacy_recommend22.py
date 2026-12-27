"""D22 recommendation bottom layer: scoped recall, outside library ranking,
distinct-topic all-library batches, explainable top five, one-shot injectable
DeepSeek reasons, due subscription backfill, and owner isolation.

No network/model client is created here.  Search and AI calls are explicit
injectables; default build/subscription paths are offline and never call a
paid model.
"""
from __future__ import annotations

import hashlib
import json
import random
import re
import sqlite3
import threading
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

MAX_TOP_REASONS = 5
MAX_TAGS = 2
CACHE_VERSION = "rec22-v1"
AI_PROMPT_VERSION = "rec22-reason-v1"
_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
_EN_TOKEN_RE = re.compile(r"[a-z0-9]+")
_ARXIV_RE = re.compile(r"(?i)(?:arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?")
_DOI_RE = re.compile(r"(?i)10\.\d{4,9}/[^\s\]\)>]+")
_STOP_EN = {
    "the", "and", "for", "with", "from", "that", "this", "into", "using", "based",
    "paper", "study", "novel", "method", "approach", "result", "results", "model",
    "models", "toward", "towards", "via", "are", "was", "were", "have", "has", "its",
    "our", "their", "than", "over", "under", "between", "through", "about",
}
_STOP_ZH = {"的", "了", "和", "与", "在", "是", "及", "或", "为", "中", "对", "进行", "论文", "研究", "方法"}


class Rec22Error(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def clean_owner(owner_key: Any) -> str:
    value = str(owner_key if owner_key is not None else "").strip()
    if not value or len(value) > 200 or any(ord(ch) < 32 for ch in value):
        raise Rec22Error("invalid_owner", "推荐操作必须绑定有效账号标识")
    if value in {"guest", "anonymous"} or value.startswith("guest:"):
        raise Rec22Error("account_required", "推荐缓存与订阅只允许绑定登录账号")
    return value


def parse_time(value: Any = None) -> datetime:
    if value is None:
        return datetime.now(UTC)
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=UTC)
    text = str(value).strip()
    if not text:
        return datetime.now(UTC)
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise Rec22Error("invalid_time", "时间格式无效") from exc
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def iso_time(value: Any = None) -> str:
    return parse_time(value).astimezone(UTC).isoformat(timespec="seconds")


def _clean_space(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _title_key(value: Any) -> str:
    text = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", _clean_space(value).casefold())
    return text[:160]


def _norm_doi(value: Any) -> str:
    text = str(value or "").strip().casefold()
    text = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", text)
    text = re.sub(r"^doi:\s*", "", text)
    return text.rstrip(".,;)")


def _norm_arxiv(value: Any) -> str:
    match = _ARXIV_RE.search(str(value or ""))
    return match.group(1).casefold() if match else ""


def _clean_identifiers(item: Mapping[str, Any]) -> dict[str, str]:
    raw = item.get("identifiers") if isinstance(item.get("identifiers"), Mapping) else {}
    doi = _norm_doi(item.get("doi") or raw.get("doi") or "")
    arxiv_raw = str(item.get("arxiv_id") or raw.get("arxiv_id") or "")
    arxiv = _norm_arxiv(arxiv_raw) or arxiv_raw.strip()
    return {"doi": doi, "arxiv_id": arxiv, "arxiv_base": _norm_arxiv(arxiv)}


def _strip_identifiers(value: Any) -> str:
    text = str(value or "")
    text = re.sub(r"(?i)arxiv:\s*\d{4}\.\d{4,5}(?:v\d+)?", " ", text)
    text = re.sub(r"(?i)\b\d{4}\.\d{4,5}(?:v\d+)?\b", " ", text)
    text = _DOI_RE.sub(" ", text)
    text = re.sub(r"(?i)\b[\w.-]+\.pdf\b", " ", text)
    return _clean_space(text)


def _terms_from_text(value: Any, *, max_terms: int = 32) -> list[str]:
    text = _strip_identifiers(value).casefold()
    if not text:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for token in _EN_TOKEN_RE.findall(text):
        if len(token) < 2 or token in _STOP_EN or token.isdigit():
            continue
        if token not in seen:
            seen.add(token)
            out.append(token)
        if len(out) >= max_terms:
            return out
    for run in _CJK_RE.findall(text):
        if len(run) >= 2 and run not in _STOP_ZH and run not in seen:
            seen.add(run)
            out.append(run)
        if len(run) >= 4:
            for i in range(0, len(run) - 1, 2):
                gram = run[i:i + 2]
                if gram not in _STOP_ZH and gram not in seen:
                    seen.add(gram)
                    out.append(gram)
        if len(out) >= max_terms:
            break
    return out[:max_terms]


def normalise_keywords(values: Iterable[Any] | str | None) -> list[str]:
    if values is None:
        return []
    if isinstance(values, str):
        values = [values]
    out: list[str] = []
    seen: set[str] = set()
    try:
        seq = list(values)
    except TypeError as exc:
        raise Rec22Error("invalid_keywords", "keywords 必须是字符串数组") from exc
    for value in seq:
        text = _clean_space(value)
        if not text or len(text) > 80:
            continue
        key = text.casefold()
        if key not in seen:
            seen.add(key)
            out.append(text)
    return out


def _topic_of_row(row: Mapping[str, Any]) -> str:
    explicit: list[str] = []
    for key in ("topics", "keywords", "categories", "category", "topic"):
        value = row.get(key)
        if isinstance(value, str) and value.strip():
            explicit.append(value.strip())
        elif isinstance(value, (list, tuple)):
            explicit.extend(str(v).strip() for v in value if str(v).strip())
    if explicit:
        return _clean_space(explicit[0]).casefold()
    terms = _terms_from_text(f"{row.get('title') or ''} {row.get('abstract') or ''}", max_terms=4)
    return terms[0] if terms else _title_key(row.get("title") or row.get("paper_id") or "")


def normalise_library(rows: Sequence[Mapping[str, Any]] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for index, raw in enumerate(rows or []):
        if not isinstance(raw, Mapping):
            continue
        nid = str(raw.get("id") or raw.get("paper_id") or raw.get("filename") or f"row-{index}")
        title = _clean_space(raw.get("title"))
        abstract = _clean_space(raw.get("abstract"))
        ids = _clean_identifiers(raw)
        projects = raw.get("projects") if isinstance(raw.get("projects"), (list, tuple, set)) else ([raw.get("projects")] if isinstance(raw.get("projects"), str) and raw.get("projects").strip() else [])
        project_id = str(raw.get("project_id") or "").strip()
        if project_id and project_id not in projects:
            projects = [*projects, project_id]
        topics = normalise_keywords(raw.get("topics") or raw.get("keywords") or raw.get("categories") or [])
        if not topics and raw.get("topic"):
            topics = normalise_keywords([raw.get("topic")])
        out.append(
            {
                "id": nid,
                "paper_id": str(raw.get("paper_id") or nid),
                "filename": str(raw.get("filename") or raw.get("file") or ""),
                "title": title,
                "abstract": abstract,
                "year": _explicit_year(raw.get("year") or raw.get("published")),
                "doi": ids["doi"],
                "arxiv_id": ids["arxiv_id"],
                "arxiv_base": ids["arxiv_base"],
                "authors": list(raw.get("authors") or []),
                "topics": topics,
                "topic": _topic_of_row({**dict(raw), "topics": topics}),
                "projects": [str(x) for x in projects if str(x).strip()],
                "raw_ids": [nid, str(raw.get("paper_id") or nid), str(raw.get("filename") or "")],
            }
        )
    return out


def _explicit_year(value: Any) -> int:
    if value is None or isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return int(value) if 1000 <= int(value) <= 2100 else 0
    text = str(value).strip()
    if _ARXIV_RE.search(text) or _DOI_RE.search(text):
        return 0
    if re.fullmatch(r"(?:19\d{2}|20\d{2}|2100)", text):
        return int(text)
    match = re.match(r"^(19\d{2}|20\d{2}|2100)[-/.]\d{1,2}(?:[-/.]\d{1,2})?$", text)
    return int(match.group(1)) if match else 0


def _library_identity_index(rows: Sequence[Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
    index: dict[str, dict[str, Any]] = {}
    for row in rows:
        keys: list[str] = []
        for value in row.get("raw_ids") or []:
            key = str(value or "").strip().casefold()
            if key:
                keys.append("id:" + key)
        if row.get("arxiv_base"):
            keys.append("arxiv:" + str(row["arxiv_base"]))
        if row.get("doi"):
            keys.append("doi:" + str(row["doi"]))
        if row.get("title"):
            keys.append("title:" + _title_key(row["title"]))
        for key in keys:
            index.setdefault(key, row)
    return index


def candidate_identity_keys(item: Mapping[str, Any]) -> list[str]:
    ids = _clean_identifiers(item)
    keys: list[str] = []
    for field in ("key", "id", "paper_id", "source_id"):
        value = str(item.get(field) or "").strip().casefold()
        if value:
            keys.append("id:" + value)
    if ids["arxiv_base"]:
        keys.append("arxiv:" + ids["arxiv_base"])
    if ids["doi"]:
        keys.append("doi:" + ids["doi"])
    if item.get("title"):
        keys.append("title:" + _title_key(item.get("title")))
    return list(dict.fromkeys(keys))


def _dedupe_candidates(candidates: Sequence[Mapping[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    deduped: list[dict[str, Any]] = []
    lookup: dict[str, dict[str, Any]] = {}
    duplicates = 0
    for raw in candidates or []:
        if not isinstance(raw, Mapping):
            continue
        item = dict(raw)
        item["title"] = _clean_space(item.get("title"))
        if not item["title"]:
            continue
        item["abstract"] = _clean_space(item.get("abstract"))
        item["identifiers"] = _clean_identifiers(item)
        item["key"] = str(item.get("key") or item.get("id") or item["identifiers"]["arxiv_base"] or item["identifiers"]["doi"] or _title_key(item["title"]))
        keys = candidate_identity_keys(item)
        existing = None
        for key in keys:
            if key in lookup:
                existing = lookup[key]
                break
        if existing is not None:
            duplicates += 1
            existing["sources"] = list(dict.fromkeys([*(existing.get("sources") or []), *(item.get("sources") or [])]))
            if len(item["abstract"]) > len(existing.get("abstract") or ""):
                existing["abstract"] = item["abstract"]
            if item["identifiers"]["doi"] and not existing["identifiers"].get("doi"):
                existing["identifiers"]["doi"] = item["identifiers"]["doi"]
            if item["identifiers"]["arxiv_base"] and not existing["identifiers"].get("arxiv_base"):
                existing["identifiers"]["arxiv_base"] = item["identifiers"]["arxiv_base"]
            if item.get("year") and not existing.get("year"):
                existing["year"] = item["year"]
            existing["raw_items"] = [*(existing.get("raw_items") or []), item]
            for key2 in keys:
                lookup.setdefault(key2, existing)
            continue
        item.setdefault("sources", [str(item.get("source") or item.get("provider") or "provider")])
        lookup_for_item = {key: item for key in keys}
        lookup.update(lookup_for_item)
        deduped.append(item)
    return deduped, duplicates

def _term_hit(term: str, haystack: str) -> bool:
    if not term:
        return False
    if _CJK_RE.search(term):
        return term.casefold() in haystack
    return re.search(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", haystack) is not None


def matching_terms(terms: Sequence[str], text: str) -> list[str]:
    hay = _strip_identifiers(text).casefold()
    return [term for term in terms if _term_hit(term, hay)]


def resolve_scope(
    library_rows: Sequence[Mapping[str, Any]],
    *,
    paper_ids: Sequence[str] | None = None,
    project_id: str = "",
    keywords: Sequence[str] | str | None = None,
) -> dict[str, Any]:
    """Resolve IDs only as metadata lookup keys; IDs never enter the query."""
    library = normalise_library(library_rows)
    by_key: dict[str, dict[str, Any]] = {}
    for row in library:
        for key in row["raw_ids"]:
            text = str(key or "").strip().casefold()
            if text:
                by_key["id:" + text] = row
                by_key["file:" + text] = row
        if row["arxiv_base"]:
            by_key["arxiv:" + row["arxiv_base"]] = row
        if row["doi"]:
            by_key["doi:" + row["doi"]] = row
    keywords_clean = normalise_keywords(keywords)
    if isinstance(paper_ids, str):
        paper_ids = [paper_ids]
    requested_ids = [str(x).strip() for x in (paper_ids or []) if str(x).strip()]
    resolved: list[dict[str, Any]] = []
    unresolved: list[str] = []
    if requested_ids:
        seen: set[str] = set()
        for pid in requested_ids:
            key = pid.casefold()
            row = (
                by_key.get("id:" + key)
                or by_key.get("file:" + key)
                or by_key.get("arxiv:" + _norm_arxiv(pid))
                or by_key.get("doi:" + _norm_doi(pid))
            )
            if row is None:
                unresolved.append(pid)
                continue
            rid = str(row["id"])
            if rid not in seen:
                seen.add(rid)
                resolved.append(row)
        mode = "project"
        project_preserved = True
    elif str(project_id or "").strip():
        project_key = str(project_id).strip()
        resolved = [row for row in library if project_key in (row.get("projects") or [])]
        mode = "project"
        project_preserved = True
    elif keywords_clean:
        mode = "keywords"
        project_preserved = False
    else:
        mode = "all_library"
        project_preserved = False

    parts: list[str] = list(keywords_clean)
    for row in resolved:
        if row.get("title"):
            parts.append(_strip_identifiers(row["title"]))
        if row.get("abstract"):
            parts.append(_strip_identifiers(row["abstract"])[:800])
        for topic in row.get("topics") or []:
            parts.append(_strip_identifiers(topic))
    query = _clean_space(_strip_identifiers(" ".join(parts)))[:2400]
    terms = _terms_from_text(" ".join(parts), max_terms=36)
    return {
        "library": library,
        "rows": resolved,
        "unresolved_ids": unresolved,
        "mode": mode,
        "project_preserved": project_preserved,
        "keywords": keywords_clean,
        "query": query,
        "terms": terms,
        "project_id": str(project_id or "").strip(),
    }


def select_distinct_topic_batch(
    rows: Sequence[Mapping[str, Any]], size: int = 5, *, seed: int | None = None, exclude_ids: Iterable[str] | None = None
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Pick a shuffled batch with distinct primary topics (then unique titles)."""
    library = normalise_library(rows)
    excluded = {str(x) for x in (exclude_ids or []) if str(x).strip()}
    pool = [row for row in library if str(row["id"]) not in excluded]
    if not pool:
        pool = list(library)
        excluded = set()
    rng = random.Random(seed) if seed is not None else random.Random()
    buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in pool:
        buckets[row["topic"] or "未分类"].append(row)
    topic_keys = list(buckets)
    rng.shuffle(topic_keys)
    for key in topic_keys:
        rng.shuffle(buckets[key])
    picked: list[dict[str, Any]] = []
    taken_ids: set[str] = set()
    taken_titles: set[str] = set()
    # First pass: one paper per distinct topic.
    for topic in topic_keys:
        for row in buckets[topic]:
            rid = str(row["id"])
            tkey = _title_key(row.get("title"))
            if rid in taken_ids or (tkey and tkey in taken_titles):
                continue
            picked.append(dict(row))
            taken_ids.add(rid)
            if tkey:
                taken_titles.add(tkey)
            break
        if len(picked) >= max(0, int(size)):
            break
    return picked, {
        "seed": seed,
        "pool_size": len(library),
        "eligible": len(pool),
        "topics": [str(row.get("topic") or "未分类") for row in picked],
        "excluded_count": len(excluded),
    }


def classify_candidate(item: Mapping[str, Any], library_index: Mapping[str, Mapping[str, Any]]) -> tuple[str, str]:
    for key in candidate_identity_keys(item):
        row = library_index.get(key)
        if row is not None:
            return "in_library", str(row.get("id") or "")
    return "outside", ""


def _split_reason_sentences(text: str) -> list[str]:
    raw = _clean_space(text)
    if not raw:
        return []
    parts = [p.strip() for p in re.split(r"(?<=[.!?。！？])\s*", raw) if p.strip()]
    return parts or [raw]


def _two_sentence_reason(text: str, fallback_second: str) -> list[str]:
    parts = _split_reason_sentences(text)[:2]
    while len(parts) < 2:
        parts.append(fallback_second)
    return parts


def _abstract_evidence(item: Mapping[str, Any], matched: Sequence[str]) -> str:
    abstract = _clean_space(item.get("abstract"))
    if not abstract:
        return ""
    sentences = [p.strip() for p in re.split(r"(?<=[.!?。！？])\s+", abstract) if p.strip()]
    if not sentences:
        sentences = [abstract]
    best = max(sentences, key=lambda s: (len(matching_terms(matched, s)), -len(s)))
    quote = _clean_space(best)[:360]
    if quote not in abstract:
        quote = abstract[:240]
    return quote if quote in abstract else abstract[:240]


def explain_candidate(item: dict[str, Any], matched: Sequence[str]) -> dict[str, Any]:
    title = _clean_space(item.get("title")) or str(item.get("key") or "")
    abstract = _clean_space(item.get("abstract"))
    title_only = not abstract
    if title_only:
        reason_sentences = [
            f"仅从标题获得线索：{title}。",
            "缺少摘要，暂不能确认方法、实验或结论，请补全摘要后再判断。",
        ]
        evidence = [{"field": "title", "quote": title, "verified": True}] if title else []
        tags = ["仅标题线索"] + ([matched[0]] if matched and matched[0] != "仅标题线索" else [])
        tags = tags[:MAX_TAGS]
        return {
            "title_only": True,
            "folded_clue": True,
            "display_mode": "title_only_clue",
            "evidence_status": "title_only",
            "reason": " ".join(reason_sentences),
            "reason_sentences": reason_sentences,
            "reason_evidence": evidence,
            "tags": tags,
            "reason_source": "metadata_rule",
            "reason_verified": True,
        }
    quote = _abstract_evidence(item, matched)
    focus = "、".join(matched[:2]) if matched else "主题关键词"
    first = f"与当前范围在「{focus}」上相关。"
    quote_sentence = quote if quote.endswith(("。", ".", "!", "?", "！", "？")) else quote + "。"
    reason_sentences = [first, f"摘要依据：{quote_sentence}"]
    tags = [term for term in matched[:2] if term][:MAX_TAGS] or ["主题相关"]
    return {
        "title_only": False,
        "folded_clue": False,
        "display_mode": "card",
        "evidence_status": "abstract",
        "reason": " ".join(reason_sentences),
        "reason_sentences": reason_sentences,
        "reason_evidence": [{"field": "abstract", "quote": quote, "verified": bool(quote)}],
        "tags": tags[:MAX_TAGS],
        "reason_source": "metadata_rule",
        "reason_verified": True,
    }


def score_candidates(
    candidates: Sequence[Mapping[str, Any]],
    *,
    library_rows: Sequence[Mapping[str, Any]],
    scope_terms: Sequence[str],
    feedback: Mapping[str, str] | None = None,
    current_year: int | None = None,
) -> dict[str, Any]:
    library = normalise_library(library_rows)
    index = _library_identity_index(library)
    feedback = feedback or {}
    year_now = int(current_year or datetime.now(UTC).year)
    deduped, duplicate_count = _dedupe_candidates(candidates)
    outside: list[dict[str, Any]] = []
    in_library: list[dict[str, Any]] = []
    rejected = 0
    for item in deduped:
        title = _clean_space(item.get("title"))
        abstract = _clean_space(item.get("abstract"))
        matched_title = matching_terms(scope_terms, title)
        matched_abstract = matching_terms(scope_terms, abstract)
        matched = list(dict.fromkeys([*matched_title, *matched_abstract]))
        scope_group, matched_library_id = classify_candidate(item, index)
        if not matched and scope_group == "outside":
            rejected += 1
            continue
        scope_strength = len(matched) / max(1, min(len(scope_terms), 8))
        relevance = round(min(1.0, scope_strength), 4)
        year = _explicit_year(item.get("year"))
        freshness = max(0.0, 1.0 - max(0, year_now - year) / 5.0) if year else 0.0
        item_key = str(item.get("key") or "")
        vote = feedback.get(item_key, "")
        feedback_score = 0.15 if vote == "up" else -0.35 if vote == "down" else 0.0
        title_only = not abstract
        base_score = 0.65 * relevance + 0.15 * freshness + feedback_score - (0.12 if title_only else 0.0)
        item["score"] = round(max(0.0, min(1.5, base_score + 0.05)), 4)
        item["components"] = {
            "relevance": relevance,
            "freshness": round(freshness, 4),
            "feedback": feedback_score,
            "title_only_penalty": -0.12 if title_only else 0.0,
        }
        item["matched_terms"] = matched[:8]
        item["year"] = year
        item["feedback"] = vote or "none"
        item["scope_group"] = scope_group
        item["matched_library_id"] = matched_library_id
        cited = item.get("cited_by")
        if isinstance(cited, (list, tuple)):
            item["cited_by_count"] = len(cited)
        explanation = explain_candidate(item, matched)
        if scope_group == "in_library" and not matched and not item.get("title_only"):
            explanation["tags"] = ["库内相关"]
        item.update(explanation)
        item["sources"] = list(dict.fromkeys(str(x) for x in (item.get("sources") or []) if str(x)))
        if item["scope_group"] == "in_library":
            in_library.append(item)
        else:
            outside.append(item)
    outside.sort(key=lambda it: (bool(it.get("title_only")), -float(it.get("score") or 0), str(it.get("title") or "")))
    in_library.sort(key=lambda it: (-float(it.get("score") or 0), str(it.get("title") or "")))
    return {
        "outside": outside,
        "in_library": in_library,
        "deduped_count": len(deduped),
        "duplicate_count": duplicate_count,
        "rejected_no_topic_overlap": rejected,
    }

def _ai_cache_key(owner: str, scope_meta: Mapping[str, Any], items: Sequence[Mapping[str, Any]]) -> str:
    payload = {
        "version": AI_PROMPT_VERSION,
        "owner": owner,
        "scope": {k: scope_meta.get(k) for k in ("mode", "project_id", "query", "batch_index")},
        "items": [
            {"key": it.get("key"), "title": it.get("title"), "abstract": _clean_space(it.get("abstract"))[:500], "terms": it.get("matched_terms")}
            for it in items[:MAX_TOP_REASONS]
        ],
    }
    return "ai:" + hashlib.sha1(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _parse_json_like(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    text = value.strip()
    if text.startswith("```"):
        lines = text.splitlines()[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    try:
        return json.loads(text)
    except Exception:
        pass
    for pos, ch in enumerate(text):
        if ch not in "[{":
            continue
        try:
            parsed, _ = json.JSONDecoder().raw_decode(text[pos:])
            return parsed
        except Exception:
            continue
    return None


def _apply_ai_response(raw: Any, items: list[dict[str, Any]]) -> tuple[dict[str, dict[str, Any]], list[str]]:
    errors: list[str] = []
    raw = _parse_json_like(raw)
    rows: list[Any]
    if isinstance(raw, Mapping):
        if isinstance(raw.get("items"), list):
            rows = list(raw["items"])
        else:
            rows = [{"key": key, **dict(value)} for key, value in raw.items() if isinstance(value, Mapping)]
    elif isinstance(raw, list):
        rows = raw
    else:
        return {}, ["invalid_ai_shape"]
    by_key: dict[str, Mapping[str, Any]] = {}
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        key = str(row.get("key") or row.get("id") or row.get("item_key") or "").strip()
        if key:
            by_key[key] = row
    responses: dict[str, dict[str, Any]] = {}
    for item in items[:MAX_TOP_REASONS]:
        row = by_key.get(str(item.get("key") or ""))
        if row is None:
            continue
        fallback_second = (item.get("reason_sentences") or ["", "可结合摘要继续了解。"])[1]
        if isinstance(row.get("reason_sentences"), (list, tuple)):
            parts = [_clean_space(str(x)) for x in row.get("reason_sentences") if _clean_space(str(x))][:2]
            while len(parts) < 2:
                parts.append(fallback_second)
        else:
            reason = row.get("reason") or row.get("explanation") or ""
            parts = _two_sentence_reason(str(reason), fallback_second)
        tags_raw = row.get("tags")
        if isinstance(tags_raw, (list, tuple)):
            tags = [str(x).strip() for x in tags_raw if str(x).strip()][:MAX_TAGS]
        else:
            tags = list(item.get("tags") or [])[:MAX_TAGS]
        if len(tags) > MAX_TAGS or len(parts) != 2:
            errors.append("invalid_ai_reason_shape")
            continue
        evidence_quote = _clean_space(row.get("evidence_quote") or row.get("quote") or "")
        evidence: list[dict[str, Any]] = []
        if evidence_quote:
            abstract = _clean_space(item.get("abstract"))
            title = _clean_space(item.get("title"))
            hay = abstract if abstract else title
            if evidence_quote not in hay:
                errors.append("ai_evidence_not_in_source")
                continue
            evidence = [{"field": "abstract" if abstract else "title", "quote": evidence_quote, "verified": True}]
        responses[str(item["key"])] = {"reason_sentences": parts, "tags": tags, "evidence": evidence}
    return responses, list(dict.fromkeys(errors))


def apply_ai_reasons(
    store: Rec22Store,
    owner_key: str,
    items: list[dict[str, Any]],
    *,
    request_ai: bool,
    ai_reasoner: Any = None,
    ai_provider: str = "deepseek",
    scope_meta: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Explicitly request at most one injected DeepSeek call for top five; cache it."""
    meta = {
        "requested": bool(request_ai),
        "provider": str(ai_provider or "deepseek"),
        "attempted": False,
        "calls": 0,
        "cached": False,
        "used": False,
        "errors": [],
        "cache_key": "",
    }
    if not request_ai or not items:
        return meta
    scope_meta = dict(scope_meta or {})
    cache_key = _ai_cache_key(owner_key, scope_meta, items)
    meta["cache_key"] = cache_key
    cached = store.ai_cache_get(owner_key, cache_key)
    if isinstance(cached, Mapping) and isinstance(cached.get("responses"), Mapping):
        responses = {str(k): dict(v) for k, v in cached["responses"].items() if isinstance(v, Mapping)}
        meta["cached"] = True
        meta["used"] = bool(responses)
    else:
        if ai_reasoner is None:
            meta["errors"] = ["ai_injector_unavailable"]
            return meta
        payload = {
            "provider": meta["provider"],
            "instruction": "只依据所给标题/摘要，为每项生成至多两句中文理由和最多两个标签；不得编造摘要或出处；没有摘要时明确为标题线索。",
            "items": [
                {
                    "key": it.get("key"),
                    "title": it.get("title"),
                    "abstract": _clean_space(it.get("abstract"))[:600],
                    "matched_terms": it.get("matched_terms") or [],
                    "title_only": bool(it.get("title_only")),
                }
                for it in items[:MAX_TOP_REASONS]
            ],
        }
        meta["attempted"] = True
        meta["calls"] = 1
        try:
            raw = ai_reasoner(payload)
        except Exception as exc:  # noqa: BLE001
            meta["errors"] = [f"ai_error:{type(exc).__name__}"]
            return meta
        responses, errors = _apply_ai_response(raw, items)
        meta["errors"] = errors
        if responses:
            meta["used"] = True
            store.ai_cache_set(owner_key, cache_key, {"responses": responses, "provider": meta["provider"]})
        else:
            return meta
    for item in items[:MAX_TOP_REASONS]:
        response = responses.get(str(item.get("key") or ""))
        if not response:
            continue
        reason_parts = list(response.get("reason_sentences") or [])
        if len(reason_parts) != 2:
            continue
        item["reason_sentences"] = reason_parts
        item["reason"] = " ".join(reason_parts)
        item["tags"] = list(response.get("tags") or [])[:MAX_TAGS]
        if response.get("evidence"):
            item["reason_evidence"] = list(response["evidence"])
        item["reason_source"] = "ai_inference"
        item["reason_verified"] = False
        item["ai_generated"] = True
    return meta


class Rec22Store:
    """Owner-scoped SQLite cache, feedback, AI cache, batches, and subscriptions."""

    def __init__(self, db_path: str | Path, *, clock: Any | None = None) -> None:
        raw = str(db_path or "").strip()
        if not raw:
            raise ValueError("必须显式提供推荐存储 SQLite 路径")
        self._memory = raw == ":memory:"
        if self._memory:
            self.db_path = Path(":memory:")
            self._shared_conn: sqlite3.Connection | None = None
        else:
            self.db_path = Path(raw).resolve()
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            self._shared_conn = None
        self.clock = clock
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        if self._memory:
            if self._shared_conn is None:
                self._shared_conn = sqlite3.connect(":memory:", timeout=10, check_same_thread=False)
                self._shared_conn.row_factory = sqlite3.Row
            return self._shared_conn
        conn = sqlite3.connect(self.db_path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def close(self) -> None:
        if self._memory and self._shared_conn is not None:
            self._shared_conn.close()
            self._shared_conn = None

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS recommendation_cache (
                    owner_key TEXT NOT NULL, cache_key TEXT NOT NULL,
                    payload_json TEXT NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY(owner_key, cache_key)
                );
                CREATE TABLE IF NOT EXISTS feedback (
                    owner_key TEXT NOT NULL, project_id TEXT NOT NULL, item_key TEXT NOT NULL,
                    vote TEXT NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY(owner_key, project_id, item_key)
                );
                CREATE TABLE IF NOT EXISTS ai_cache (
                    owner_key TEXT NOT NULL, cache_key TEXT NOT NULL,
                    payload_json TEXT NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY(owner_key, cache_key)
                );
                CREATE TABLE IF NOT EXISTS batch_state (
                    owner_key TEXT NOT NULL, scope_key TEXT NOT NULL,
                    batch_index INTEGER NOT NULL, seen_json TEXT NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY(owner_key, scope_key)
                );
                CREATE TABLE IF NOT EXISTS subscriptions (
                    id TEXT PRIMARY KEY, owner_key TEXT NOT NULL, name TEXT NOT NULL,
                    project_id TEXT NOT NULL, keywords_json TEXT NOT NULL, paper_ids_json TEXT NOT NULL,
                    cadence TEXT NOT NULL, limit_value INTEGER NOT NULL DEFAULT 12, enabled INTEGER NOT NULL, next_run TEXT NOT NULL,
                    last_run TEXT NOT NULL, last_status TEXT NOT NULL, last_error TEXT NOT NULL,
                    current_items_json TEXT NOT NULL, history_json TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_rec_subs_owner ON subscriptions(owner_key, next_run);
                """
            )

    def get_cache(self, owner_key: str, cache_key: str) -> dict[str, Any] | None:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT payload_json FROM recommendation_cache WHERE owner_key = ? AND cache_key = ?",
                (owner, cache_key),
            ).fetchone()
        if not row:
            return None
        try:
            data = json.loads(row["payload_json"])
        except (TypeError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def set_cache(self, owner_key: str, cache_key: str, payload: Mapping[str, Any], now: Any = None) -> None:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO recommendation_cache (owner_key, cache_key, payload_json, updated_at) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(owner_key, cache_key) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at",
                (owner, cache_key, json.dumps(dict(payload), ensure_ascii=False), iso_time(now or self.clock)),
            )

    def ai_cache_get(self, owner_key: str, cache_key: str) -> dict[str, Any] | None:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT payload_json FROM ai_cache WHERE owner_key = ? AND cache_key = ?", (owner, cache_key)
            ).fetchone()
        if not row:
            return None
        try:
            data = json.loads(row["payload_json"])
        except (TypeError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def ai_cache_set(self, owner_key: str, cache_key: str, payload: Mapping[str, Any], now: Any = None) -> None:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO ai_cache (owner_key, cache_key, payload_json, updated_at) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(owner_key, cache_key) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at",
                (owner, cache_key, json.dumps(dict(payload), ensure_ascii=False), iso_time(now or self.clock)),
            )

    def get_feedback(self, owner_key: str, project_id: str = "") -> dict[str, str]:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT item_key, vote FROM feedback WHERE owner_key = ? AND project_id = ?",
                (owner, str(project_id or "")),
            ).fetchall()
        return {str(row["item_key"]): str(row["vote"]) for row in rows}

    def save_feedback(self, owner_key: str, project_id: str, item_key: str, vote: str) -> dict[str, str]:
        owner = clean_owner(owner_key)
        key = str(item_key or "").strip()
        if not key:
            raise Rec22Error("invalid_item_key", "反馈缺少推荐条目 key")
        vote = str(vote or "").strip().lower()
        if vote not in {"", "up", "down"}:
            raise Rec22Error("invalid_vote", "vote 只能是 up、down 或空")
        pid = str(project_id or "")
        with self._lock, self._connect() as conn:
            if vote:
                conn.execute(
                    "INSERT INTO feedback (owner_key, project_id, item_key, vote, updated_at) VALUES (?, ?, ?, ?, ?) "
                    "ON CONFLICT(owner_key, project_id, item_key) DO UPDATE SET vote=excluded.vote, updated_at=excluded.updated_at",
                    (owner, pid, key, vote, iso_time(self.clock)),
                )
            else:
                conn.execute(
                    "DELETE FROM feedback WHERE owner_key = ? AND project_id = ? AND item_key = ?",
                    (owner, pid, key),
                )
        return self.get_feedback(owner, pid)

    def next_batch(
        self,
        owner_key: str,
        scope_key: str,
        library_rows: Sequence[Mapping[str, Any]],
        *,
        size: int = 5,
        seed: int | None = None,
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT batch_index, seen_json FROM batch_state WHERE owner_key = ? AND scope_key = ?",
                (owner, scope_key),
            ).fetchone()
            index = (int(row["batch_index"]) + 1) if row else 1
            try:
                seen = [str(x) for x in json.loads(row["seen_json"])] if row else []
            except (TypeError, ValueError):
                seen = []
            chosen_seed = int(seed) if seed is not None else int(
                hashlib.sha1(f"{CACHE_VERSION}|{owner}|{scope_key}|{index}".encode()).hexdigest()[:8], 16
            )
            selected, meta = select_distinct_topic_batch(library_rows, size=size, seed=chosen_seed, exclude_ids=seen)
            if not selected:
                seen = []
                selected, meta = select_distinct_topic_batch(library_rows, size=size, seed=chosen_seed)
            selected_ids = [str(row["id"]) for row in selected]
            pool_ids = {str(row["id"]) for row in normalise_library(library_rows)}
            next_seen = sorted(set(seen) | set(selected_ids))
            if pool_ids and set(next_seen) >= pool_ids:
                next_seen = selected_ids
            conn.execute(
                "INSERT INTO batch_state (owner_key, scope_key, batch_index, seen_json, updated_at) VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(owner_key, scope_key) DO UPDATE SET batch_index=excluded.batch_index, seen_json=excluded.seen_json, updated_at=excluded.updated_at",
                (owner, str(scope_key or "all"), index, json.dumps(next_seen, ensure_ascii=False), iso_time(self.clock)),
            )
        meta = {**meta, "batch_index": index, "batch_seed": chosen_seed, "selected_ids": selected_ids}
        return selected, meta

    @staticmethod
    def _sub_payload(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "subscription_id": str(row["id"]),
            "owner": str(row["owner_key"]),
            "name": str(row["name"]),
            "project_id": str(row["project_id"]),
            "keywords": json.loads(row["keywords_json"] or "[]"),
            "paper_ids": json.loads(row["paper_ids_json"] or "[]"),
            "cadence": str(row["cadence"]),
            "limit": int(row["limit_value"] or 12),
            "enabled": bool(row["enabled"]),
            "next_run": str(row["next_run"]),
            "last_run": str(row["last_run"] or ""),
            "last_status": str(row["last_status"] or "idle"),
            "last_error": str(row["last_error"] or ""),
            "current_items": json.loads(row["current_items_json"] or "[]"),
            "history": json.loads(row["history_json"] or "[]"),
            "created_at": str(row["created_at"]),
            "updated_at": str(row["updated_at"]),
        }

    @staticmethod
    def _add_cadence(now: datetime, cadence: str) -> str:
        return (now + timedelta(days=7 if cadence == "weekly" else 1)).astimezone(UTC).isoformat(timespec="seconds")

    def save_subscription(self, owner_key: str, payload: Mapping[str, Any]) -> dict[str, Any]:
        owner = clean_owner(owner_key)
        cadence = str(payload.get("cadence") or "daily").strip().lower()
        if cadence not in {"daily", "weekly"}:
            raise Rec22Error("invalid_cadence", "订阅周期只能是 daily 或 weekly")
        keywords = normalise_keywords(payload.get("keywords") or payload.get("topics") or payload.get("categories"))
        paper_ids = [str(x).strip() for x in (payload.get("paper_ids") or []) if str(x).strip()]
        project_id = str(payload.get("project_id") or "").strip()
        name = _clean_space(payload.get("name") or "")[:120]
        enabled = bool(payload.get("enabled", True))
        try:
            limit = max(1, min(int(payload.get("limit") or 12), 50))
        except (TypeError, ValueError) as exc:
            raise Rec22Error("invalid_limit", "limit 必须是正整数") from exc
        now = parse_time(payload.get("now") or self.clock)
        existing_id = str(payload.get("subscription_id") or "").strip()
        if existing_id:
            existing = self.get_subscription(owner, existing_id)
            if existing is None:
                raise Rec22Error("subscription_not_found", "订阅不存在或不属于当前账号")
            sid = existing_id
            created_at = existing["created_at"]
            current_items = existing["current_items"]
            history = existing["history"]
        else:
            base = {"owner": owner, "project_id": project_id, "keywords": keywords, "paper_ids": paper_ids, "cadence": cadence, "limit": limit, "name": name}
            sid = "recsub_" + hashlib.sha1(json.dumps(base, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]
            created_at = iso_time(now)
            current_items = []
            history = []
        next_run = payload.get("next_run") or self._add_cadence(now, cadence)
        next_run = iso_time(next_run)
        with self._lock, self._connect() as conn:
            exists = conn.execute("SELECT id FROM subscriptions WHERE id = ? AND owner_key = ?", (sid, owner)).fetchone()
            if exists:
                conn.execute(
                    "UPDATE subscriptions SET name=?, project_id=?, keywords_json=?, paper_ids_json=?, cadence=?, limit_value=?, enabled=?, "
                    "next_run=?, last_status=?, last_error=?, updated_at=? WHERE id=? AND owner_key=?",
                    (
                        name or str(payload.get("name") or ""),
                        project_id,
                        json.dumps(keywords, ensure_ascii=False),
                        json.dumps(paper_ids, ensure_ascii=False),
                        cadence,
                        limit,
                        1 if enabled else 0,
                        next_run,
                        str(payload.get("last_status") or "idle"),
                        str(payload.get("last_error") or ""),
                        iso_time(now),
                        sid,
                        owner,
                    ),
                )
            else:
                conn.execute(
                    "INSERT INTO subscriptions (id, owner_key, name, project_id, keywords_json, paper_ids_json, cadence, limit_value, enabled, "
                    "next_run, last_run, last_status, last_error, current_items_json, history_json, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        sid,
                        owner,
                        name or (keywords[0] if keywords else project_id or "推荐订阅"),
                        project_id,
                        json.dumps(keywords, ensure_ascii=False),
                        json.dumps(paper_ids, ensure_ascii=False),
                        cadence,
                        limit,
                        1 if enabled else 0,
                        next_run,
                        "",
                        str(payload.get("last_status") or "idle"),
                        str(payload.get("last_error") or ""),
                        json.dumps(current_items, ensure_ascii=False),
                        json.dumps(history, ensure_ascii=False),
                        created_at,
                        iso_time(now),
                    ),
                )
        return self.get_subscription(owner, sid) or {}

    def get_subscription(self, owner_key: str, subscription_id: str) -> dict[str, Any] | None:
        owner = clean_owner(owner_key)
        sid = str(subscription_id or "").strip()
        if not sid:
            return None
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM subscriptions WHERE id = ? AND owner_key = ?", (sid, owner)
            ).fetchone()
        return self._sub_payload(row) if row else None

    def list_subscriptions(self, owner_key: str, project_id: str = "") -> list[dict[str, Any]]:
        owner = clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            if str(project_id or "").strip():
                rows = conn.execute(
                    "SELECT * FROM subscriptions WHERE owner_key = ? AND project_id = ? ORDER BY next_run, id",
                    (owner, str(project_id).strip()),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM subscriptions WHERE owner_key = ? ORDER BY next_run, id", (owner,)
                ).fetchall()
        return [self._sub_payload(row) for row in rows]

    def delete_subscription(self, owner_key: str, subscription_id: str) -> dict[str, Any]:
        owner = clean_owner(owner_key)
        sid = str(subscription_id or "").strip()
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM subscriptions WHERE id = ? AND owner_key = ?", (sid, owner))
            if cur.rowcount == 0:
                raise Rec22Error("subscription_not_found", "订阅不存在或不属于当前账号")
        return {"subscription_id": sid, "deleted": True}

    def update_subscription_run(
        self,
        owner_key: str,
        subscription_id: str,
        *,
        now: datetime,
        cadence: str,
        status: str,
        error: str = "",
        items: Sequence[Mapping[str, Any]] | None = None,
        preserve_current: bool = False,
        history_record: Mapping[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        owner = clean_owner(owner_key)
        current = self.get_subscription(owner, subscription_id)
        if current is None:
            return None
        next_run = self._add_cadence(now, cadence)
        current_items = current["current_items"] if preserve_current else [dict(x) for x in (items or [])]
        history = list(current.get("history") or [])
        if history_record is not None:
            history.append(dict(history_record))
            history = history[-20:]
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE subscriptions SET next_run=?, last_run=?, last_status=?, last_error=?, current_items_json=?, "
                "history_json=?, updated_at=? WHERE id=? AND owner_key=?",
                (
                    next_run,
                    iso_time(now),
                    status,
                    str(error or "")[:300],
                    json.dumps(current_items, ensure_ascii=False),
                    json.dumps(history, ensure_ascii=False),
                    iso_time(now),
                    subscription_id,
                    owner,
                ),
            )
        return self.get_subscription(owner, subscription_id)

    def list_due_subscriptions(self, now: Any = None, *, owner_key: str | None = None) -> list[dict[str, Any]]:
        at = parse_time(now)
        owner = clean_owner(owner_key) if owner_key is not None else None
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM subscriptions WHERE enabled = 1").fetchall()
        out: list[dict[str, Any]] = []
        for row in rows:
            sub = self._sub_payload(row)
            if owner is not None and sub["owner"] != owner:
                continue
            try:
                due_at = parse_time(sub.get("next_run"))
            except Rec22Error:
                continue
            if due_at <= at:
                out.append(sub)
        return out

def _combine_keywords(keywords: Sequence[str] | str | None, categories: Sequence[str] | str | None) -> list[str]:
    out = normalise_keywords(keywords)
    for term in normalise_keywords(categories):
        if term.casefold() not in {x.casefold() for x in out}:
            out.append(term)
    return out


def _cache_key(
    owner_key: str,
    *,
    scope_mode: str,
    project_id: str,
    paper_ids: Sequence[str] | None,
    keywords: Sequence[str] | None,
    limit: int,
    request_ai: bool,
) -> str:
    payload = {
        "version": CACHE_VERSION,
        "owner": clean_owner(owner_key),
        "mode": scope_mode,
        "project_id": str(project_id or "").strip(),
        "paper_ids": sorted({str(x).strip() for x in (paper_ids or []) if str(x).strip()}),
        "keywords": normalise_keywords(keywords),
        "limit": int(limit),
        "request_ai": bool(request_ai),
    }
    return "rec22:" + hashlib.sha1(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _scope_mode(project_id: str, paper_ids: Sequence[str] | None, keywords: Sequence[str] | None) -> str:
    if any(str(x).strip() for x in (paper_ids or [])):
        return "project"
    if str(project_id or "").strip():
        return "project"
    if normalise_keywords(keywords):
        return "keywords"
    return "all_library"


def _extract_search_items(raw: Any) -> tuple[list[Mapping[str, Any]], bool]:
    if isinstance(raw, Mapping):
        if raw.get("timeout") or str(raw.get("status") or "").lower() == "timeout":
            return [], True
        value = raw.get("items") if isinstance(raw.get("items"), list) else raw.get("results")
        if isinstance(value, list):
            return [x for x in value if isinstance(x, Mapping)], False
        return [], False
    if isinstance(raw, (list, tuple)):
        return [x for x in raw if isinstance(x, Mapping)], False
    return [], False


def _run_maybe_async(value: Any) -> Any:
    if hasattr(value, "__await__"):
        import asyncio

        return asyncio.run(value)
    return value


class RecommendationService:
    """Core D22 recommendation flow with injectable search/AI and SQLite store."""

    def __init__(
        self, store: Rec22Store, *, search_fn: Any = None, ai_reasoner: Any = None,
        deepseek_call: Any = None, clock: Any = None, library_rows: Sequence[Mapping[str, Any]] | None = None,
    ) -> None:
        if not isinstance(store, Rec22Store):
            raise TypeError("store 必须是 Rec22Store")
        self.store = store
        self.search_fn = search_fn
        self.ai_reasoner = ai_reasoner
        self.deepseek_call = deepseek_call
        self.clock = clock
        self.library_rows = list(library_rows or [])

    def build(
        self,
        owner_key: str,
        *,
        library_rows: Sequence[Mapping[str, Any]] | None = None,
        project_id: str = "",
        paper_ids: Sequence[str] | None = None,
        keywords: Sequence[str] | str | None = None,
        categories: Sequence[str] | str | None = None,
        limit: int = 12,
        candidates: Sequence[Mapping[str, Any]] | None = None,
        search_fn: Any = None,
        request_ai: bool = False,
        ai_reasoner: Any = None,
        deepseek_call: Any = None,
        ai_provider: str = "deepseek",
        current_year: int | None = None,
        now: Any = None,
        use_cache: bool = False,
        seed: int | None = None,
        include_all_library: bool = False,
    ) -> dict[str, Any]:
        owner = clean_owner(owner_key)
        if library_rows is None:
            library_rows = self.library_rows
        try:
            cap = max(1, min(int(limit or 12), 50))
        except (TypeError, ValueError) as exc:
            raise Rec22Error("invalid_limit", "limit 必须是正整数") from exc
        explicit_keywords = normalise_keywords(keywords)
        category_terms = normalise_keywords(categories)
        keywords_clean = _combine_keywords(keywords, categories)
        scope = resolve_scope(library_rows, paper_ids=paper_ids, project_id=project_id, keywords=keywords_clean)
        if category_terms and not paper_ids and not project_id and not explicit_keywords:
            scope["mode"] = "all_library"
            include_all_library = True
        if include_all_library and scope["mode"] != "project":
            scope["mode"] = "all_library"
        mode = scope["mode"]
        batch_meta: dict[str, Any] | None = None
        if mode == "all_library":
            library = scope["library"]
            if library:
                selected_rows, raw_batch = self.store.next_batch(
                    owner, "all", library, size=min(5, len(library)), seed=seed
                )
                batch_meta = {
                    "index": raw_batch.get("batch_index"),
                    "seed": raw_batch.get("batch_seed"),
                    "topics": raw_batch.get("topics") or [],
                    "paper_ids": raw_batch.get("selected_ids") or [],
                    "titles": [str(row.get("title") or "") for row in selected_rows],
                }
                scope["rows"] = selected_rows
                parts: list[str] = list(keywords_clean)
                for row in selected_rows:
                    parts.extend([str(row.get("title") or ""), str(row.get("abstract") or "")[:800]])
                    parts.extend(str(x) for x in (row.get("topics") or []))
                scope["query"] = _clean_space(_strip_identifiers(" ".join(parts)))[:2400]
                scope["terms"] = _terms_from_text(" ".join(parts), max_terms=36)
            else:
                scope["query"] = ""
                scope["terms"] = []
        cache_key = _cache_key(
            owner,
            scope_mode=mode,
            project_id=scope.get("project_id") or "",
            paper_ids=paper_ids,
            keywords=keywords_clean,
            limit=cap,
            request_ai=request_ai,
        )
        if use_cache:
            cached = self.store.get_cache(owner, cache_key)
            if cached is not None:
                cached["cache"] = {"hit": True, "key": cache_key}
                return cached
        errors: list[str] = []
        if scope["unresolved_ids"]:
            errors.append("unresolved_scope_ids")
        raw_items: list[Mapping[str, Any]] = list(candidates or [])
        timed_out = False
        if candidates is None:
            fn = search_fn or self.search_fn
            if fn is None:
                errors.append("search_unavailable")
            elif not scope["query"] or not scope["terms"]:
                errors.append("empty_topic_query")
            else:
                try:
                    raw_search = _run_maybe_async(
                        fn(
                            scope["query"],
                            {
                                "mode": mode,
                                "project_id": scope.get("project_id") or "",
                                "keywords": keywords_clean,
                                "paper_ids": [str(x) for x in (paper_ids or [])],
                                "batch_index": (batch_meta or {}).get("index"),
                            },
                        )
                    )
                except TimeoutError:
                    timed_out = True
                    raw_search = None
                    errors.append("search_timeout")
                except Exception as exc:  # noqa: BLE001
                    raw_search = None
                    errors.append(f"search_error:{type(exc).__name__}")
                if timed_out:
                    raw_items = []
                else:
                    raw_items, result_timeout = _extract_search_items(raw_search)
                    if result_timeout:
                        timed_out = True
                        errors.append("search_timeout")
        scored = score_candidates(
            raw_items,
            library_rows=scope["library"],
            scope_terms=scope["terms"],
            feedback=self.store.get_feedback(owner, scope.get("project_id") or ""),
            current_year=current_year,
        )
        outside = scored["outside"]
        items = outside[:cap]
        in_library = scored["in_library"][:cap]
        title_only_clues = [
            {
                "key": it.get("key"),
                "title": it.get("title"),
                "tags": it.get("tags") or [],
                "reason": it.get("reason") or "",
                "reason_sentences": it.get("reason_sentences") or [],
                "display_mode": "title_only_clue",
            }
            for it in outside
            if it.get("title_only")
        ][:MAX_TOP_REASONS]
        ai_meta = apply_ai_reasons(
            self.store,
            owner,
            items,
            request_ai=request_ai,
            ai_reasoner=(
                ai_reasoner if ai_reasoner is not None
                else deepseek_call if deepseek_call is not None
                else self.ai_reasoner if self.ai_reasoner is not None
                else self.deepseek_call
            ),
            ai_provider=ai_provider,
            scope_meta={
                "mode": mode,
                "project_id": scope.get("project_id") or "",
                "query": scope.get("query") or "",
                "batch_index": (batch_meta or {}).get("index"),
            },
        )
        if ai_meta.get("errors"):
            errors.extend(str(x) for x in ai_meta["errors"])
        status = "timeout" if timed_out else ("ok" if (items or in_library) else "no_results")
        payload = {
            "owner": owner,
            "status": status,
            "project_id": scope.get("project_id") or "",
            "scope_mode": mode,
            "project_preserved": bool(scope.get("project_preserved")),
            "scope_query": scope.get("query") or "",
            "scope_terms": list(scope.get("terms") or []),
            "resolved_paper_ids": [str(row.get("id")) for row in scope.get("rows") or []],
            "unresolved_paper_ids": list(scope.get("unresolved_ids") or []),
            "batch": batch_meta,
            "items": items,
            "in_library": in_library,
            "title_only_clues": title_only_clues,
            "counts": {
                "outside": len(items),
                "in_library": len(in_library),
                "title_only": len(title_only_clues),
                "deduped": scored["deduped_count"],
                "duplicates_removed": scored["duplicate_count"],
                "rejected_no_topic_overlap": scored["rejected_no_topic_overlap"],
            },
            "ai": ai_meta,
            "errors": list(dict.fromkeys(errors)),
            "degraded": bool(errors) or status != "ok",
            "cache": {"hit": False, "key": cache_key},
            "cache_key": cache_key,
            "updated_at": iso_time(now or self.clock),
        }
        if timed_out:
            payload["timeout"] = True
        self.store.set_cache(owner, cache_key, payload, now=now or self.clock)
        return payload

    def get_recommendations(
        self,
        owner_key: str,
        *,
        project_id: str = "",
        paper_ids: Sequence[str] | None = None,
        keywords: Sequence[str] | str | None = None,
        categories: Sequence[str] | str | None = None,
        limit: int = 12,
        request_ai: bool = False,
    ) -> dict[str, Any]:
        owner = clean_owner(owner_key)
        combined_keywords = _combine_keywords(keywords, categories)
        mode = _scope_mode(project_id, paper_ids, combined_keywords)
        if normalise_keywords(categories) and not paper_ids and not project_id and not normalise_keywords(keywords):
            mode = "all_library"
        cap = max(1, min(int(limit or 12), 50))
        key = _cache_key(
            owner,
            scope_mode=mode,
            project_id=project_id,
            paper_ids=paper_ids,
            keywords=combined_keywords,
            limit=cap,
            request_ai=request_ai,
        )
        cached = self.store.get_cache(owner, key)
        if cached is None:
            return {
                "owner": owner, "status": "no_cache", "project_id": str(project_id or ""),
                "scope_mode": mode, "items": [], "in_library": [], "title_only_clues": [],
                "errors": [], "degraded": True, "cache": {"hit": False, "key": key},
            }
        cached["cache"] = {"hit": True, "key": key}
        return cached

    def set_feedback(self, owner_key: str, project_id: str, item_key: str, vote: str) -> dict[str, str]:
        return self.store.save_feedback(owner_key, project_id, item_key, vote)

    def get_feedback(self, owner_key: str, project_id: str = "") -> dict[str, str]:
        return self.store.get_feedback(owner_key, project_id)

    def save_subscription(self, owner_key: str, payload: Mapping[str, Any]) -> dict[str, Any]:
        return self.store.save_subscription(owner_key, payload)

    def list_subscriptions(self, owner_key: str, project_id: str = "") -> list[dict[str, Any]]:
        return self.store.list_subscriptions(owner_key, project_id)

    def delete_subscription(self, owner_key: str, subscription_id: str) -> dict[str, Any]:
        return self.store.delete_subscription(owner_key, subscription_id)

    def run_subscription(
        self,
        owner_key: str,
        subscription_id: str,
        *,
        library_rows: Sequence[Mapping[str, Any]] | None = None,
        search_fn: Any = None,
        now: Any = None,
        period: str = "",
        timeout_seconds: float | None = None,
    ) -> dict[str, Any]:
        """Run one due subscription supplement; this path never invokes AI."""
        owner = clean_owner(owner_key)
        sub = self.store.get_subscription(owner, subscription_id)
        if sub is None:
            raise Rec22Error("subscription_not_found", "订阅不存在或不属于当前账号")
        cadence = str(sub.get("cadence") or "daily").lower()
        if str(period or "").strip().lower() in {"daily", "weekly"}:
            cadence = str(period).strip().lower()
        now_dt = parse_time(now or self.clock)
        if library_rows is None:
            library_rows = self.library_rows
        previous = list(sub.get("current_items") or [])
        keywords = list(sub.get("keywords") or [])
        paper_ids = list(sub.get("paper_ids") or [])
        project_id = str(sub.get("project_id") or "")
        scope = resolve_scope(
            library_rows,
            paper_ids=paper_ids,
            project_id=project_id if not paper_ids else "",
            keywords=keywords,
        )
        query = scope.get("query") or ""
        terms = scope.get("terms") or []
        limit = max(1, min(int(sub.get("limit") or 12), 50))
        base_result = {
            "subscription_id": subscription_id,
            "owner": owner,
            "cadence": cadence,
            "query": query,
            "trigger": "schedule",
            "previous_items": previous,
            "new_items": [],
            "in_library": [],
            "ai_calls": 0,
            "ai_used": False,
            "model_called": False,
        }
        if not query or not terms:
            history_rec = {
                "run_at": iso_time(now_dt), "status": "no_results", "new_count": 0,
                "previous_count": len(previous), "history_preserved": False,
            }
            updated = self.store.update_subscription_run(
                owner, subscription_id, now=now_dt, cadence=cadence, status="no_results",
                error="empty_topic_query", items=[], preserve_current=False, history_record=history_rec,
            )
            return {
                **base_result, "status": "no_results", "no_results": True, "timeout": False,
                "history_preserved": False, "items": [], "errors": ["empty_topic_query"],
                "next_run": (updated or {}).get("next_run") or "", "updated_at": iso_time(now_dt),
            }
        fn = search_fn or self.search_fn
        if fn is None:
            history_rec = {
                "run_at": iso_time(now_dt), "status": "error", "new_count": 0,
                "previous_count": len(previous), "history_preserved": True,
            }
            updated = self.store.update_subscription_run(
                owner, subscription_id, now=now_dt, cadence=cadence, status="error",
                error="search_unavailable", preserve_current=True, history_record=history_rec,
            )
            return {
                **base_result, "status": "error", "timeout": False, "history_preserved": True,
                "items": previous, "errors": ["search_unavailable"], "error": "search_unavailable",
                "next_run": (updated or {}).get("next_run") or "", "updated_at": iso_time(now_dt),
            }
        raw_search: Any = None
        timed_out = False
        error_code = ""
        try:
            raw_search = _run_maybe_async(
                fn(query, {"keywords": keywords, "paper_ids": paper_ids, "project_id": project_id, "cadence": cadence})
            )
        except TimeoutError:
            timed_out = True
            error_code = "search_timeout"
        except Exception as exc:  # noqa: BLE001
            error_code = f"search_error:{type(exc).__name__}"
        if not error_code:
            raw_items, result_timeout = _extract_search_items(raw_search)
            if result_timeout:
                timed_out = True
                error_code = "search_timeout"
        if timed_out or error_code or not raw_items:
            status = "timeout" if timed_out else ("error" if error_code else "no_results")
            preserve = timed_out or bool(error_code)
            history_rec = {
                "run_at": iso_time(now_dt), "status": status, "new_count": 0,
                "previous_count": len(previous), "history_preserved": preserve,
            }
            updated = self.store.update_subscription_run(
                owner, subscription_id, now=now_dt, cadence=cadence, status=status,
                error=error_code, items=[] if status == "no_results" else None,
                preserve_current=preserve, history_record=history_rec,
            )
            return {
                **base_result,
                "status": status,
                "timeout": timed_out,
                "no_results": status == "no_results",
                "history_preserved": preserve,
                "items": previous if preserve else [],
                "errors": [error_code] if error_code else [],
                "error": error_code,
                "next_run": (updated or {}).get("next_run") or "",
                "updated_at": iso_time(now_dt),
            }
        scored = score_candidates(
            raw_items,
            library_rows=scope["library"],
            scope_terms=terms,
            feedback=self.store.get_feedback(owner, project_id),
            current_year=now_dt.year,
        )
        new_items = scored["outside"][:limit]
        in_library = scored["in_library"][:limit]
        status = "ok" if new_items else "no_results"
        history_rec = {
            "run_at": iso_time(now_dt), "status": status, "new_count": len(new_items),
            "previous_count": len(previous), "history_preserved": False,
        }
        updated = self.store.update_subscription_run(
            owner, subscription_id, now=now_dt, cadence=cadence, status=status,
            error="", items=new_items, preserve_current=False, history_record=history_rec,
        )
        return {
            **base_result,
            "status": status,
            "timeout": False,
            "no_results": status == "no_results",
            "history_preserved": False,
            "items": new_items,
            "new_items": new_items,
            "in_library": in_library,
            "errors": [] if status == "ok" else ["no_results"],
            "next_run": (updated or {}).get("next_run") or "",
            "updated_at": iso_time(now_dt),
        }

    def run_due_subscriptions(
        self,
        *,
        library_rows: Sequence[Mapping[str, Any]] | None = None,
        search_fn: Any = None,
        now: Any = None,
        owner_key: str | None = None,
    ) -> dict[str, Any]:
        at = parse_time(now or self.clock)
        if library_rows is None:
            library_rows = self.library_rows
        due = self.store.list_due_subscriptions(at, owner_key=owner_key)
        ran: list[dict[str, Any]] = []
        errors: list[str] = []
        for sub in due:
            try:
                result = self.run_subscription(
                    sub["owner"], sub["subscription_id"], library_rows=library_rows,
                    search_fn=search_fn, now=at, period=sub.get("cadence") or "",
                )
                ran.append(result)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{sub.get('subscription_id')}:{type(exc).__name__}")
        return {"ran": ran, "count": len(ran), "errors": errors, "ai_calls": 0, "ai_used": False}


__all__ = [
    "AI_PROMPT_VERSION",
    "CACHE_VERSION",
    "MAX_TAGS",
    "MAX_TOP_REASONS",
    "Rec22Error",
    "Rec22Store",
    "RecommendationService",
    "apply_ai_reasons",
    "candidate_identity_keys",
    "classify_candidate",
    "clean_owner",
    "explain_candidate",
    "matching_terms",
    "normalise_keywords",
    "normalise_library",
    "resolve_scope",
    "score_candidates",
    "select_distinct_topic_batch",
]