"""Public-graph candidate adapter using the legacy abstract explanation module."""
from __future__ import annotations

import json
import os
from pathlib import Path

from public_graph_recommend import build_recommendations as graph_recommendations
from legacy_recommend22 import (
    Rec22Store, apply_ai_reasons, explain_candidate, matching_terms, resolve_scope,
)


def _catalog_rows(catalog):
    if catalog is None:
        configured = os.environ.get("V3_RECOMMEND_CATALOG", str(Path(__file__).with_name("abstract_catalog.json")))
        if not configured:
            return {}, "not_configured"
        try:
            catalog = json.loads(Path(configured).read_text("utf8"))
        except (OSError, ValueError):
            return {}, "unavailable"
    rows = catalog.get("papers", catalog) if isinstance(catalog, dict) else {}
    if not isinstance(rows, dict):
        raise ValueError("invalid_abstract_catalog")
    return rows, "loaded"


def library_rows(snapshot, abstract_catalog=None):
    """Return owner-independent paper metadata used by legacy scope/scoring helpers."""
    catalog, _ = _catalog_rows(abstract_catalog)
    graph = snapshot.get("/graph", snapshot)
    rows = []
    for node in graph["nodes"]:
        if not isinstance(node, dict) or not node.get("id") or not node.get("title"):
            continue
        key = str(node["id"])
        raw = catalog.get(key, {}) if isinstance(catalog, dict) else {}
        abstract = raw.get("abstract", "") if isinstance(raw, dict) else ""
        rows.append({
            "id": key, "title": node["title"],
            "abstract": " ".join(str(abstract or "").split()),
            "arxiv_id": node.get("arxiv_id", ""),
            "filename": str((node.get("copies") or [""])[0]),
        })
    return rows


def build_recommendations(snapshot, *, seed="", query="", limit=12, batch=0,
                          abstract_catalog=None, request_ai=False, ai_reasoner=None, owner_key=""):
    if type(request_ai) is not bool:
        raise ValueError("request_ai must be boolean")
    result = graph_recommendations(snapshot, seed=seed, query=query, limit=limit, batch=batch)
    catalog, catalog_status = _catalog_rows(abstract_catalog)
    graph = snapshot.get("/graph", snapshot)
    library = []
    for node in graph["nodes"]:
        if not isinstance(node, dict) or not node.get("id") or not node.get("title"):
            continue
        row = catalog.get(str(node["id"]), {})
        # The catalog is an explicit paper-ID allowlist, never a filename scan.
        abstract = row.get("abstract", "") if isinstance(row, dict) else ""
        if not isinstance(abstract, str):
            abstract = ""
        library.append({"id": str(node["id"]), "title": node["title"],
            "abstract": " ".join(abstract.split()), "arxiv_id": node.get("arxiv_id", ""),
            "filename": str((node.get("copies") or [""])[0])})
    by_id = {row["id"]: row for row in library}
    if seed:
        matches = [node for node in graph["nodes"] if isinstance(node, dict) and
                   seed in [str(node.get("id", "")), str(node.get("arxiv_id", "")), *(node.get("copies") or [])]]
        scope_ids = [str(matches[0]["id"])] if len(matches) == 1 else []
    else:
        scope_ids = []
    scope = resolve_scope(library, paper_ids=scope_ids, keywords=query)
    for item in result["items"]:
        row = by_id[item["key"]]
        abstract = row["abstract"]
        matched = matching_terms(scope["terms"], abstract)
        explanation = explain_candidate({**item, "abstract": abstract}, matched)
        if abstract:
            if matched:
                focus = "、".join(matched[:2])
                sentences = [
                    f"与当前方向在「{focus}」上相近。",
                    "可结合摘要中的研究问题和方法继续了解。",
                ]
                tags = [term for term in matched[:2] if term] or ["同方向延伸"]
            else:
                sentences = [
                    "与当前推荐方向相近，可作为延伸阅读。",
                    "可先浏览摘要，了解其研究问题与结论。",
                ]
                tags = ["同方向延伸"]
            explanation.update(
                reason=" ".join(sentences), reason_sentences=sentences, reason_evidence=[],
                tags=tags[:2], reason_source="topic_summary", reason_verified=False,
                evidence_status="topic_summary", relation_verified=False,
            )
        item.update(explanation, abstract=abstract, ai_generated=False, matched_terms=matched,
                    abstract_source=catalog.get(item["key"], {}).get("source_record", "") if abstract else "")
        # Keep graph evidence independently available, without substituting it for abstract support.
    ai = {"requested": request_ai, "attempted": False, "calls": 0, "used": False, "errors": []}
    if request_ai:
        if ai_reasoner is None:
            ai["errors"] = ["ai_injector_unavailable"]
        elif not owner_key:
            raise ValueError("AI reasons require an explicit owner")
        else:
            store = Rec22Store(str(Path(os.environ["HJ_STORAGE"]) / "recommend-reasons.sqlite3") if os.environ.get("HJ_STORAGE") else ":memory:")
            try:
                ai = apply_ai_reasons(store, owner_key, result["items"], request_ai=True,
                    ai_reasoner=ai_reasoner, scope_meta={"query": query, "batch_index": batch})
            finally:
                if store._shared_conn is not None:
                    store._shared_conn.close()
    result.update(source="public_graph_with_abstracts", model_calls=ai["calls"], ai=ai,
        abstract_catalog_status=catalog_status,
        scope_note="候选与换批沿用公开图谱。默认理由用摘要主题和匹配词作简短同方向说明，不强制引用原句；缺摘要时显示标题线索。")
    return result
