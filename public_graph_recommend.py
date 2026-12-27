"""Offline recommendations derived solely from a public graph snapshot.

Run with --snapshot ../login-release/public.json. Import build_recommendations
from a web adapter to support seed, query and batch parameters without I/O.
"""
from __future__ import annotations

import argparse
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any


def _tokens(text: str) -> set[str]:
    normalized = unicodedata.normalize("NFKC", text).casefold()
    return set(re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]", normalized))


def build_recommendations(
    snapshot: dict[str, Any], *, seed: str = "", query: str = "",
    limit: int = 12, batch: int = 0,
) -> dict[str, Any]:
    """Return discovery cards. Edge direction is citing source -> cited target.

    Scores use direct citation links, shared references and title-token overlap.
    Global fallback orders by the number of incoming snapshot edges. Batch
    rotates that deterministic order. An unknown seed is an explicit error.
    """
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError("limit must be an integer between 1 and 100")
    if isinstance(batch, bool) or not isinstance(batch, int) or batch < 0:
        raise ValueError("batch must be a nonnegative integer")
    graph = snapshot.get("/graph", snapshot)
    if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list):
        raise ValueError("snapshot must contain a graph nodes list")
    nodes = {}
    aliases = {}
    for node in graph["nodes"]:
        if not isinstance(node, dict) or not node.get("id") or not node.get("title"):
            continue
        key = str(node["id"])
        if key in nodes:
            raise ValueError("duplicate graph node ID")
        nodes[key] = node
        for alias in [key, node.get("arxiv_id"), *(node.get("copies") or [])]:
            if alias:
                aliases.setdefault(str(alias), set()).add(key)
    seed_id = ""
    if seed:
        matches = aliases.get(seed, set())
        if len(matches) != 1:
            raise ValueError("seed must identify exactly one public graph paper")
        seed_id = next(iter(matches))
    outgoing = defaultdict(set)
    incoming = Counter()
    for edge in graph.get("edges", []):
        if not isinstance(edge, dict):
            continue
        source, target = str(edge.get("source", "")), str(edge.get("target", ""))
        if source in nodes and target in nodes and source != target and target not in outgoing[source]:
            outgoing[source].add(target)
            incoming[target] += 1
    query_tokens = _tokens(query.strip())
    if query.strip() and not query_tokens:
        raise ValueError("query must contain searchable text")
    ranked = []
    for key, node in nodes.items():
        if key == seed_id:
            continue
        overlap = sorted(query_tokens & _tokens(str(node["title"])))
        if query_tokens and not overlap:
            continue
        reasons = []
        evidence = []
        relation_score = 0
        if seed_id:
            seed_title = nodes[seed_id]["title"]
            if key in outgoing[seed_id]:
                reasons.append(f"公开图谱记录《{seed_title}》引用了本篇，可沿参考文献继续阅读。")
                evidence.append({"type": "citation", "source": seed_id, "target": key})
                relation_score += 4
            if seed_id in outgoing[key]:
                reasons.append(f"公开图谱记录本篇引用了《{seed_title}》，可用于追踪相关后续研究。")
                evidence.append({"type": "citation", "source": key, "target": seed_id})
                relation_score += 4
            shared = sorted(outgoing[seed_id] & outgoing[key])
            if shared:
                reasons.append(f"与所选论文共享 {len(shared)} 篇图谱内参考文献，可比较研究背景。")
                evidence.append({"type": "shared_references", "ids": shared})
                relation_score += min(len(shared), 3)
            if not relation_score and not query_tokens:
                continue
        if overlap:
            reasons.append("标题包含检索词 " + "、".join(overlap[:5]) + "，可核对主题关联。")
            evidence.append({"type": "title_match", "tokens": overlap})
        if not reasons:
            reasons.append(f"在当前公开图谱中被 {incoming[key]} 篇论文引用，可作为阅读入口。")
            evidence.append({"type": "incoming_citations", "count": incoming[key]})
        arxiv_id = str(node.get("arxiv_id") or "")
        url = "https://arxiv.org/abs/" + arxiv_id if re.fullmatch(r"(?:\d{4}\.\d{4,5}|[A-Za-z.-]+/\d{7})(?:v\d+)?", arxiv_id) else ""
        item = {
            "key": key, "id": key, "paper_id": key, "title": node["title"],
            "arxiv_id": arxiv_id, "url": url, "source": "public_graph",
            "reason": " ".join(reasons[:2]), "reason_sentences": reasons[:2],
            "reason_source": "public_graph", "graph_evidence": evidence,
            "reason_evidence": [], "tags": ["公开图谱", "引用关联" if relation_score else "标题匹配" if overlap else "图谱被引"],
            "in_public_graph": True,
        }
        ranked.append((-(relation_score + len(overlap)), -incoming[key], key, item))
    ranked.sort(key=lambda row: row[:3])
    total = len(ranked)
    offset = (batch * min(limit, total)) % total if total else 0
    rotated = ranked[offset:] + ranked[:offset]
    return {
        "status": "ok" if total else "no_results", "items": [row[3] for row in rotated[:limit]],
        "total": total, "batch": batch, "seed": seed, "query": query,
        "source": "public_graph", "model_calls": 0,
        "scope_note": "推荐基于当前公开图谱的引用边和标题，引用计数限于此图谱。",
    }


def build_bootstrap(snapshot: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
    """Preserve bootstrap metadata while replacing the empty recommendations."""
    original = snapshot.get("/recommend22/bootstrap", {})
    result = dict(original) if isinstance(original, dict) else {}
    result["recommendations"] = build_recommendations(snapshot, **kwargs)
    files = snapshot.get("/papers/files", {})
    result.setdefault("papers", files.get("files", []) if isinstance(files, dict) else [])
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--seed", default="")
    parser.add_argument("--query", default="")
    parser.add_argument("--limit", type=int, default=12)
    parser.add_argument("--batch", type=int, default=0)
    parser.add_argument("--bootstrap", action="store_true")
    args = parser.parse_args()
    try:
        snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
        builder = build_bootstrap if args.bootstrap else build_recommendations
        result = builder(snapshot, seed=args.seed, query=args.query, limit=args.limit, batch=args.batch)
    except (OSError, ValueError, TypeError) as exc:
        parser.exit(2, f"{exc}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
