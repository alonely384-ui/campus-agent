"""Reconnect discover subscriptions, feedback and scoped-run routes to the legacy store."""
from __future__ import annotations

import hashlib
import hmac
import os
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from legacy_recommend22 import Rec22Error, Rec22Store, RecommendationService
from public_graph_recommend import build_recommendations as graph_recommendations


def install_legacy_discover(app, svc, origin, snapshot, build_fn, rows_fn):
    root = Path(os.environ["HJ_STORAGE"]).resolve()
    root.mkdir(parents=True, exist_ok=True)
    store = Rec22Store(root / "recommend22.sqlite3")

    def principal(request: Request):
        user = svc.principal_for_token(request.cookies.get("hj3_sid", ""))
        if not (user.user_id or user.is_anonymous_session):
            raise HTTPException(401, "请登录")
        return user

    def registered_owner(request: Request, write: bool = False):
        user = principal(request)
        if not user.user_id or user.is_guest:
            return None
        if write:
            token = request.cookies.get("hj3_sid", "")
            expected = hashlib.sha256(("v3-write:" + token).encode()).hexdigest()
            supplied = request.headers.get("x-csrf-token") or request.headers.get("x-workspace") or ""
            if request.headers.get("origin") != origin or not hmac.compare_digest(supplied.encode(), expected.encode()):
                raise HTTPException(403, "会话或来源校验失败")
        return f"user:{user.user_id}"

    def account_required():
        return JSONResponse({"error": "登录后即可保存订阅和偏好。", "code": "registered_required"}, status_code=403)

    def rec_error(exc: Rec22Error):
        return JSONResponse({"error": exc.message, "code": exc.code}, status_code=400)

    def public_subscription(row):
        return {key: value for key, value in dict(row).items() if key != "owner"}

    def rows():
        return rows_fn(snapshot)

    def search_fn(query, scope_info):
        # The public snapshot has no live scholar search. Return graph-ranked
        # candidates for scope scoring by the legacy subscription runner.
        mode = str((scope_info or {}).get("project_id") or "").strip()
        if not mode and not query:
            return {"status": "no_results", "items": []}
        try:
            direct = build_fn(snapshot, query=str(query or ""), limit=38)
            items = list(direct.get("items") or [])
        except Exception:
            items = []
        if len(items) < 4:
            fallback = graph_recommendations(snapshot, query="", limit=38)
            known = {str(x.get("key") or "") for x in items}
            items.extend(x for x in fallback.get("items", []) if str(x.get("key") or "") not in known)
        return {"status": "ok" if items else "no_results", "items": items[:38], "degraded": False}

    def decorate(result, owner_key, project_id=""):
        if owner_key and isinstance(result, dict):
            try:
                feedback = store.get_feedback(owner_key, str(project_id or ""))
            except Rec22Error:
                feedback = {}
            for field in ("items", "in_library"):
                for item in result.get(field) or []:
                    if isinstance(item, dict):
                        item["feedback"] = feedback.get(str(item.get("key") or ""), "none")
        return result

    def bootstrap_extras(owner_key):
        if not owner_key:
            return {"subscriptions": []}
        return {"subscriptions": [public_subscription(x) for x in store.list_subscriptions(owner_key)]}

    @app.get("/recommend22/subscriptions")
    def subscriptions_get(request: Request, project_id: str = ""):
        owner = registered_owner(request)
        if not owner:
            return account_required()
        try:
            items = [public_subscription(x) for x in store.list_subscriptions(owner, project_id)]
            return {"owner": "self", "count": len(items), "items": items}
        except Rec22Error as exc:
            return rec_error(exc)

    @app.post("/recommend22/subscriptions")
    def subscriptions_post(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            payload = {
                "subscription_id": body.get("subscription_id") or "",
                "name": body.get("name") or "",
                "project_id": body.get("project_id") or "",
                "paper_ids": body.get("paper_ids") or [],
                "keywords": body.get("keywords") or body.get("categories") or [],
                "cadence": body.get("cadence") or "daily",
                "limit": body.get("limit") or 12,
                "enabled": body.get("enabled", True),
            }
            if body.get("next_run"):
                payload["next_run"] = body.get("next_run")
            row = store.save_subscription(owner, payload)
            return public_subscription(row)
        except Rec22Error as exc:
            return rec_error(exc)

    @app.delete("/recommend22/subscriptions/{subscription_id}")
    def subscriptions_delete(subscription_id: str, request: Request):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            return {"owner": "self", **store.delete_subscription(owner, subscription_id)}
        except Rec22Error as exc:
            return rec_error(exc)

    @app.post("/recommend22/subscriptions/run")
    def subscriptions_run(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            service = RecommendationService(store, search_fn=search_fn, library_rows=rows())
            result = service.run_subscription(
                owner,
                str(body.get("subscription_id") or ""),
                library_rows=rows(),
                search_fn=search_fn,
                period=str(body.get("period") or ""),
            )
            result.pop("owner", None)
            return result
        except Rec22Error as exc:
            return rec_error(exc)

    @app.post("/recommend22/subscriptions/run-due")
    def subscriptions_run_due(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            service = RecommendationService(store, search_fn=search_fn, library_rows=rows())
            result = service.run_due_subscriptions(
                library_rows=rows(), search_fn=search_fn, owner_key=owner
            )
            return {"owner": "self", **result}
        except Rec22Error as exc:
            return rec_error(exc)

    @app.get("/recommend22/feedback")
    def feedback_get(request: Request, project_id: str = ""):
        owner = registered_owner(request)
        if not owner:
            return {"owner": "guest", "project_id": project_id, "feedback": {}}
        try:
            return {"owner": "self", "project_id": project_id,
                    "feedback": store.get_feedback(owner, project_id)}
        except Rec22Error as exc:
            return rec_error(exc)

    @app.post("/recommend22/feedback")
    def feedback_post(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            key = str(body.get("key") or "").strip()
            project_id = str(body.get("project_id") or "")
            vote = str(body.get("vote") or "").strip().lower()
            feedback = store.save_feedback(owner, project_id, key, vote)
            return {"owner": "self", "key": key, "vote": vote or "none", "feedback": feedback}
        except Rec22Error as exc:
            return rec_error(exc)

    # ------------------------------------------------------------------ R14 legacy tools
    def graph_node_map():
        graph = snapshot.get("/graph", snapshot)
        nodes = graph.get("nodes") or []
        return {str(n.get("id")): n for n in nodes if isinstance(n, dict) and n.get("id")}

    def catalogue_papers():
        library = snapshot.get("/papers/library", {})
        return [x for x in (library.get("papers") or []) if isinstance(x, dict)]

    def _simple_tokens(text):
        import re
        return {x for x in re.findall(r"[a-z0-9\u4e00-\u9fff]+", str(text or "").lower()) if len(x) >= 2}

    def _rank_papers(query, kind=""):
        import difflib
        q = str(query or "").strip().lower()
        if kind == "arxiv":
            q = q.replace("arxiv:", "").strip()
        if kind == "doi":
            q = q.replace("doi:", "").strip()
        arxiv_hint = ""
        import re
        found = re.search(r"(?i)(?:arxiv[:/ ]+)?(\d{4}\.\d{4,5})(?:v\d+)?", q)
        if found:
            arxiv_hint = found.group(1)
        q_tokens = _simple_tokens(q)
        nodes = graph_node_map()
        rows = []
        for paper in catalogue_papers():
            pid = str(paper.get("paper_id") or paper.get("id") or "")
            node = nodes.get(pid, {})
            title = str(paper.get("title") or node.get("title") or paper.get("filename") or "")
            arxiv_id = str(paper.get("arxiv_id") or node.get("arxiv_id") or "")
            hay = " ".join([title, str(paper.get("filename") or ""), arxiv_id]).lower()
            if arxiv_hint and arxiv_id and arxiv_id != arxiv_hint:
                continue
            tokens = _simple_tokens(hay)
            overlap = len(q_tokens & tokens)
            ratio = difflib.SequenceMatcher(None, q, title.lower()).ratio() if q else 0.0
            if q and not overlap and ratio < 0.24 and q not in hay:
                continue
            score = round(min(1.0, 0.25 * overlap + ratio), 4)
            source_url = "https://arxiv.org/abs/" + arxiv_id if arxiv_id else ""
            rows.append({
                "id": pid or str(paper.get("filename") or title), "key": pid,
                "title": title, "authors": node.get("authors") or [], "year": paper.get("year"),
                "identifiers": {"arxiv_id": arxiv_id, "doi": paper.get("doi") or ""},
                "metadata_quality": {"status": "library"},
                "open_access": {"status": "unknown", "pdf_url": ""},
                "sources": ([{"url": source_url}] if source_url else []),
                "ambiguous": False, "score": score,
            })
        rows.sort(key=lambda item: (-float(item.get("score") or 0), item.get("title") or ""))
        return rows

    @app.post("/r14/discover/search")
    def r14_discover_search(request: Request, body: dict):
        principal(request)
        query = str(body.get("query") or body.get("arxiv_id") or body.get("doi") or body.get("url") or "").strip()
        if not query:
            return JSONResponse({"error": "请输入检索内容"}, status_code=422)
        kind = str(body.get("kind") or "").strip().lower()
        try:
            limit = max(1, min(int(body.get("limit") or 20), 50))
        except (TypeError, ValueError):
            return JSONResponse({"error": "limit 参数无效"}, status_code=400)
        items = _rank_papers(query, kind)[:limit]
        return {
            "items": items, "ambiguous_count": 0, "degraded": False,
            "providers": {"local_library": {"status": "ok", "count": len(items)}},
            "source": "public_library_snapshot",
        }

    @app.get("/r14/relations")
    def r14_relations(request: Request, paper_id: str = ""):
        principal(request)
        graph = snapshot.get("/graph", snapshot)
        nodes = graph_node_map()
        relations = []
        for edge in graph.get("edges") or []:
            if str(edge.get("source") or "") != str(paper_id):
                continue
            target = str(edge.get("target") or "")
            node = nodes.get(target)
            if not node:
                continue
            relations.append({"from": paper_id, "to": target, "relation_type": "图谱引用",
                              "importance": "图谱边", "title": node.get("title") or target})
        return {"paper_id": paper_id, "count": len(relations), "owner": "self", "items": relations}

    @app.post("/r14/references/analyze")
    def r14_references_analyze(request: Request, body: dict):
        principal(request)
        paper_id = str(body.get("paper_id") or "").strip()
        if not paper_id:
            return JSONResponse({"error": "请先选择论文"}, status_code=422)
        graph = snapshot.get("/graph", snapshot)
        nodes = graph_node_map()
        refs = []
        for edge in graph.get("edges") or []:
            if str(edge.get("source") or "") != paper_id:
                continue
            target = str(edge.get("target") or "")
            node = nodes.get(target)
            if not node:
                continue
            title = str(node.get("title") or target)
            refs.append({
                "index": len(refs) + 1, "reference_id": target, "title": title, "raw": title,
                "authors": node.get("authors") or [], "year": node.get("year"),
                "grade": "metadata_only", "contexts": [],
                "graph_relation": {"relation_type": "图谱引用", "importance": "图谱边"},
            })
        return {
            "paper_id": paper_id, "references": refs,
            "extraction": {"all_references": len(refs), "unique_references": len(refs),
                           "truncated": False, "source": "public_graph"},
            "owner": "self",
        }

    def r14_recommendation_payload(body):
        categories = body.get("categories") or []
        keywords = body.get("keywords") or categories or []
        paper_ids = body.get("paper_ids") or []
        query = " ".join(str(x) for x in keywords if str(x).strip())
        seed = str(paper_ids[0]) if paper_ids else ""
        result = build_fn(snapshot, seed=seed, query=query[:180],
                          limit=max(1, min(int(body.get("limit") or 12), 38)),
                          batch=int(body.get("batch") or 0))
        owner = registered_owner(request_placeholder) if False else ""
        mapped = []
        for index, item in enumerate(result.get("items") or []):
            reasons = [{"type": "方向", "text": str(line)}
                       for line in (item.get("reason_sentences") or []) if str(line).strip()]
            mapped.append({
                "key": item.get("key") or item.get("id") or item.get("title"),
                "title": item.get("title") or "", "year": item.get("year"),
                "score": max(0.1, round(1.0 - index * 0.03, 2)),
                "reasons": reasons, "feedback": item.get("feedback") or "none",
            })
        result["items"] = mapped
        result["cache"] = {"isolated_by": "user_project" if body.get("project_id") else "public"}
        return result

    @app.post("/r14/recommendations")
    def r14_recommendations(request: Request, body: dict):
        user = principal(request)
        try:
            limit = max(1, min(int(body.get("limit") or 12), 38))
            batch = int(body.get("batch") or 0)
            paper_ids = body.get("paper_ids") or []
            if not isinstance(paper_ids, list): raise ValueError("paper_ids")
            query = " ".join(str(x) for x in (body.get("categories") or body.get("keywords") or []))
            result = build_fn(snapshot, seed=str(paper_ids[0]) if paper_ids else "",
                              query=query, limit=limit, batch=batch)
        except (TypeError, ValueError, OverflowError):
            return JSONResponse({"error": "推荐参数无效"}, status_code=400)
        owner = f"user:{user.user_id}" if user.user_id and not user.is_guest else ""
        decorate(result, owner, str(body.get("project_id") or ""))
        mapped = []
        for index, item in enumerate(result.get("items") or []):
            reasons = [{"type": "方向", "text": str(line)}
                       for line in (item.get("reason_sentences") or []) if str(line).strip()]
            mapped.append({
                "key": item.get("key") or item.get("id") or item.get("title"),
                "title": item.get("title") or "", "year": item.get("year"),
                "score": max(0.1, round(1.0 - index * 0.03, 2)),
                "reasons": reasons, "feedback": item.get("feedback") or "none",
            })
        result["items"] = mapped
        result["cache"] = {"isolated_by": "user_project" if body.get("project_id") else "public"}
        return result

    @app.get("/r14/recommendations")
    def r14_recommendations_get(request: Request, limit: int = 12):
        principal(request)
        result = build_fn(snapshot, limit=max(1, min(limit, 38)))
        result["items"] = [{
            "key": item.get("key") or item.get("id") or item.get("title"),
            "title": item.get("title") or "", "year": item.get("year"),
            "score": max(0.1, round(1.0 - index * 0.03, 2)),
            "reasons": [{"type": "方向", "text": str(line)} for line in (item.get("reason_sentences") or [])],
            "feedback": item.get("feedback") or "none",
        } for index, item in enumerate(result.get("items") or [])]
        return result

    @app.post("/r14/recommendations/feedback")
    def r14_feedback(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            store.save_feedback(owner, str(body.get("project_id") or ""), str(body.get("key") or ""),
                                str(body.get("vote") or "").lower())
            return {"ok": True}
        except Rec22Error as exc:
            return rec_error(exc)

    @app.get("/r14/subscriptions")
    def r14_subscriptions_get(request: Request, project_id: str = ""):
        owner = registered_owner(request)
        if not owner:
            return account_required()
        items = [public_subscription(x) for x in store.list_subscriptions(owner, project_id)]
        return {"owner": "self", "count": len(items), "items": items}

    @app.post("/r14/subscriptions")
    def r14_subscriptions_post(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        try:
            payload = {
                "subscription_id": body.get("subscription_id") or "",
                "name": body.get("name") or body.get("project_id") or "论文推荐订阅",
                "project_id": body.get("project_id") or "",
                "paper_ids": body.get("paper_ids") or [],
                "keywords": body.get("keywords") or body.get("categories") or [],
                "cadence": body.get("cadence") or "daily",
                "limit": body.get("limit") or 12,
                "enabled": body.get("enabled", True),
            }
            return public_subscription(store.save_subscription(owner, payload))
        except Rec22Error as exc:
            return rec_error(exc)

    @app.get("/r14/schedule")
    def r14_schedule(request: Request, project_id: str = ""):
        owner = registered_owner(request)
        count = len(store.list_subscriptions(owner, project_id)) if owner else 0
        return {"mode": "manual", "next_run": None, "subscriptions": count, "project_id": project_id}

    @app.post("/r14/schedule/run")
    def r14_schedule_run(request: Request, body: dict):
        owner = registered_owner(request, write=True)
        if not owner:
            return account_required()
        service = RecommendationService(store, search_fn=search_fn, library_rows=rows())
        try:
            result = service.run_subscription(owner, str(body.get("subscription_id") or ""),
                                              library_rows=rows(), search_fn=search_fn,
                                              period=str(body.get("period") or ""))
            result.pop("owner", None)
            return result
        except Rec22Error as exc:
            return rec_error(exc)

    return {
        "decorate": decorate,
        "bootstrap_extras": bootstrap_extras,
        "owner_for": registered_owner,
    }
