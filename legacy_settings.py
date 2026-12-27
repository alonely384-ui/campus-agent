"""Read-only settings compatibility for the V3 public release.

Server credentials stay in process environment variables. This router restores
the settings page contract without allowing one registered user to rewrite
global keys used by every other user.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import time
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse


def install_legacy_settings(app, svc, origin: str):
    def principal(request: Request, write: bool = False):
        token = request.cookies.get("hj3_sid", "")
        user = svc.principal_for_token(token)
        if not (user.user_id or user.is_anonymous_session):
            raise HTTPException(401, "请登录")
        if write:
            expected = hashlib.sha256(("v3-write:" + token).encode()).hexdigest()
            supplied = request.headers.get("x-workspace") or request.headers.get("x-csrf-token") or ""
            if request.headers.get("origin") != origin or not hmac.compare_digest(supplied.encode(), expected.encode()):
                raise HTTPException(403, "会话或来源校验失败")
        return user

    def env_value(key: str, default: str = "") -> str:
        return str(os.environ.get(key, default) or default)

    def masked(secret: str) -> str:
        if not secret:
            return ""
        if len(secret) <= 8:
            return "••••"
        return secret[:3] + "••••" + secret[-4:]

    def item(group, key, label, value, kind="text", *, secret=False, hint="", masked_value="", has_key=False, choices=None):
        row = {"group": group, "key": key, "label": label, "value": value, "kind": kind,
               "secret": bool(secret), "hint": hint, "env_override": True}
        if secret:
            row.update(has_key=bool(has_key), masked=masked_value)
        if choices:
            row["choices"] = choices
        return row

    def settings_payload():
        key = env_value("LLM_API_KEY")
        base = env_value("LLM_BASE_URL")
        model = env_value("LLM_MODEL")
        groups = {
            "model": [
                item("model", "LLM_BASE_URL", "模型服务地址", base,
                     hint="当前发布由服务器环境变量统一配置。"),
                item("model", "LLM_MODEL", "模型名称", model,
                     hint="用于单篇研读、推荐整理和翻译。"),
                item("model", "LLM_API_KEY", "API Key", "", secret=True,
                     has_key=bool(key), masked_value=masked(key),
                     hint="密钥只保存在服务器环境中，页面不返回明文。"),
            ],
            "rag": [
                item("rag", "RAG_RERANK", "结果重排", "off", kind="bool",
                     hint="当前公开快照未启用重排模型，填写会按原设置保守关闭。"),
                item("rag", "RAG_TOP_K", "返回候选数", "12", kind="int",
                     hint="公开发现页和研读证据使用各自的固定上限。"),
            ],
            "schedule": [
                item("schedule", "DISCOVER_SCHEDULE", "推荐更新周期", "manual", kind="enum",
                     choices=["manual", "daily", "weekly"],
                     hint="公开发布以手动更新为主，避免后台任务无人值守占用额度。"),
            ],
            "ocr": [
                item("ocr", "OCR_QUEUE_DISABLED", "关闭后台 OCR", "1", kind="bool",
                     hint="当前发布未部署 OCR 中间件，扫描件会明确提示。"),
            ],
        }
        return {"groups": groups, "env_overrides": ["LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL"]}

    @app.get("/settings")
    def settings_get(request: Request):
        principal(request)
        return settings_payload()

    @app.post("/settings")
    def settings_post(request: Request, body: dict):
        principal(request, write=True)
        return JSONResponse({"error": "当前发布由服务器环境变量统一配置，页面只读。"}, status_code=403)

    @app.post("/settings/restore")
    def settings_restore(request: Request, body: dict):
        principal(request, write=True)
        return JSONResponse({"error": "当前发布由服务器环境变量统一配置，无需恢复默认值。"}, status_code=403)

    @app.get("/settings/about")
    def settings_about(request: Request):
        principal(request)
        return {"name": "衡简科研小助手", "version": "v3-public", "modules": "1.1 ~ 1.6",
                "stack": ["FastAPI", "PyMuPDF", "SQLite", "Vanilla JavaScript", "Playwright"]}

    @app.get("/settings/schedule")
    def settings_schedule(request: Request):
        principal(request)
        return {"running": False, "mode": "manual", "next_run": None}

    @app.get("/settings/providers")
    def settings_providers(request: Request):
        principal(request)
        base = env_value("LLM_BASE_URL")
        current = "deepseek" if "deepseek.com" in base else "custom"
        return {"current": current, "providers": [{
            "id": "deepseek", "name": "DeepSeek",
            "base_url": "https://api.deepseek.com",
            "models": ["deepseek-chat", "deepseek-reasoner"],
            "key_required": True, "key_hint": "sk-...",
            "note": "公开发布沿用当前服务器模型配置。",
        }]}

    @app.post("/settings/provider")
    def settings_provider(request: Request, body: dict):
        principal(request, write=True)
        return JSONResponse({"error": "服务器模型由部署环境统一配置，请在部署端调整。"}, status_code=403)

    @app.post("/settings/test-connection")
    def settings_probe(request: Request, body: dict):
        principal(request, write=True)
        key = env_value("LLM_API_KEY")
        base = env_value("LLM_BASE_URL").rstrip("/")
        model = env_value("LLM_MODEL")
        parsed = urlsplit(base)
        if not key or not model or parsed.scheme not in {"https", "http"} or not parsed.netloc:
            return {"ok": False, "error": "模型服务地址、模型名或密钥尚未配置"}
        import httpx
        started = time.perf_counter()
        try:
            url = base if base.endswith("/chat/completions") else base + "/chat/completions"
            response = httpx.post(url, headers={"Authorization": "Bearer " + key},
                json={"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 1},
                timeout=12, follow_redirects=False)
            response.raise_for_status()
            return {"ok": True, "model": model, "latency_ms": round((time.perf_counter() - started) * 1000),
                    "detail": "服务商返回 HTTP " + str(response.status_code)}
        except Exception as exc:
            return {"ok": False, "error": type(exc).__name__ + "：" + str(exc)[:120]}

    @app.get("/settings/ocr/cache")
    def settings_ocr_cache(request: Request):
        principal(request)
        return {"result_count": 0, "total_bytes": 0, "referenced_bytes": 0, "idle_bytes": 0,
                "expired_idle_bytes": 0, "delete_clear": True, "ttl_days": 0}

    @app.post("/settings/ocr/cache/cleanup")
    def settings_ocr_cleanup(request: Request, body: dict):
        principal(request, write=True)
        return {"removed": 0, "freed_bytes": 0, "ok": True}

    @app.get("/settings/index/health")
    def settings_index_health(request: Request):
        principal(request)
        try:
            import json
            snapshot = json.loads((Path(__file__).with_name("public.json")).read_text("utf8"))
            count = len(snapshot.get("/papers/files", {}).get("files", []))
        except Exception:
            count = 0
        return {"consistent": True, "papers_on_disk": count, "papers_in_index": count,
                "papers_in_catalog": count, "papers_unique_files": count,
                "docs_total": 0, "dense_total": 0, "bm25_total": 0,
                "ghost_sources": [], "ghost_chunks_docs": 0, "ghost_chunks_dense": 0,
                "ghost_chunks_bm25": 0, "missing_from_index": [],
                "notes": ["当前公开发布使用只读快照索引，未启用 Chroma 清洗任务。"]}

    @app.post("/settings/index/cleanup")
    def settings_index_cleanup(request: Request, body: dict):
        principal(request, write=True)
        sources = [str(x) for x in (body.get("sources") or [])]
        return {"cleaned": [], "skipped": sources, "errors": []}
