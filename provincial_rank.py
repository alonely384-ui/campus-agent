from typing import Any
VOTE_UP = 0.15
VOTE_DOWN = -0.35

def rerank_with_feedback(
    items: list[dict[str, Any]], feedback: dict[str, str] | None = None
) -> list[dict[str, Any]]:
    """按当前反馈重新算分并排序（点完 👍/👎 立刻生效，不必重新抓网）。"""
    feedback = feedback or {}
    for item in items:
        key = item.get("key") or item.get("arxiv_id") or ""
        vote = feedback.get(key, "")
        base = float(item.get("base") or item.get("score") or 0.0)
        vote_score = VOTE_UP if vote == "up" else VOTE_DOWN if vote == "down" else 0.0
        item["vote"] = vote
        item["score"] = round(base + vote_score, 4)
    # 排序口径要和 build_recommendations 一致：有 arXiv 号（能直接下载）的排前面，
    # 同组内再比分数；否则"点赞后重排"会把没 arXiv 号的顶上来，前后两次顺序对不上。
    return sorted(
        items,
        key=lambda item: (bool(item.get("arxiv_id")), item["score"]),
        reverse=True,
    )
