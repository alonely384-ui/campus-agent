"""Restore paper translation endpoints using the current LLM environment and quota."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from cloud_study import StudyStore
from translation_core import aligned_page, page_blocks, _echo

SELECTION_MAX_CHARS = 6000
MAX_PAGES_PER_REQUEST = 300
SYSTEM_PROMPT = (
    "你是学术论文翻译专家，把英文论文片段译成简体中文。忠实准确，术语用通行译法。"
    "数学公式、LaTeX、代码、变量名、URL、参考文献编号、图表编号一律原样保留。"
    "输出 Markdown，只输出译文，不要开场白，不编造原文没有的内容。"
)


def _event(kind: str, payload: dict) -> str:
    return "data: " + json.dumps({"type": kind, **payload}, ensure_ascii=False) + "\n\n"


def _clean_text(text: str) -> str:
    text = str(text or "").replace("\u00ad", "")
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)
    text = re.sub(r"\s*\n\s*", " ", text)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
    return re.sub(r"[ \t]{2,}", " ", text).strip()


def _llm_config():
    key = os.environ.get("LLM_API_KEY", "").strip()
    base = os.environ.get("LLM_BASE_URL", "").strip().rstrip("/")
    model = os.environ.get("LLM_MODEL", "").strip()
    parsed = urlsplit(base)
    if not key or not model or parsed.scheme not in {"https", "http"} or not parsed.netloc or parsed.username or parsed.query or parsed.fragment:
        raise HTTPException(503, "翻译模型未配置，请设置 LLM_API_KEY、LLM_BASE_URL、LLM_MODEL")
    return key, base, model


def install_legacy_translate(app, svc, origin: str, resolver):
    root = Path(os.environ["HJ_STORAGE"]).resolve()
    cache_root = root / "translations"
    cache_root.mkdir(parents=True, exist_ok=True)
    store = StudyStore(root / "cloud3-study.sqlite3")

    def principal(request: Request, *, registered: bool = False, write: bool = False):
        token = request.cookies.get("hj3_sid", "")
        user = svc.principal_for_token(token)
        if not (user.user_id or user.is_anonymous_session):
            raise HTTPException(401, "请登录")
        if registered and (not user.user_id or user.is_guest):
            raise HTTPException(403, "翻译需要注册账户登录")
        if write:
            expected = hashlib.sha256(("v3-write:" + token).encode()).hexdigest()
            supplied = request.headers.get("x-workspace") or request.headers.get("x-csrf-token") or ""
            if request.headers.get("origin") != origin or not hmac.compare_digest(supplied.encode(), expected.encode()):
                raise HTTPException(403, "会话或来源校验失败")
        return user

    def cache_file(filename: str, digest: str) -> Path:
        key = hashlib.sha256((filename + "|" + digest).encode()).hexdigest()[:28]
        return cache_root / (key + ".json")

    def load_cache(filename: str, digest: str) -> dict:
        path = cache_file(filename, digest)
        if not path.is_file():
            return {"source": filename, "cache_version": "v3-translate-1", "pages": {}}
        try:
            data = json.loads(path.read_text("utf8"))
            if isinstance(data, dict) and isinstance(data.get("pages"), dict):
                return data
        except (OSError, ValueError):
            pass
        return {"source": filename, "cache_version": "v3-translate-1", "pages": {}}

    def save_cache(filename: str, digest: str, data: dict) -> None:
        path = cache_file(filename, digest)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(data, ensure_ascii=False), "utf8")
        temp.replace(path)

    async def call_model(owner_id: int, document_id: str, question: str, messages: list[dict],
                         max_tokens: int = 1800) -> str:
        key, base, model = _llm_config()
        call_id = store.reserve(owner_id, document_id, question[:500], [])
        status, error_code = "failed", ""
        try:
            url = base if base.endswith("/chat/completions") else base + "/chat/completions"
            payload = {"model": model, "messages": messages, "temperature": 0.15,
                       "max_tokens": max_tokens, "stream": False}
            async with httpx.AsyncClient(timeout=httpx.Timeout(75, connect=10), follow_redirects=False) as client:
                response = await client.post(url, headers={"Authorization": "Bearer " + key}, json=payload)
                response.raise_for_status()
                data = response.json()
            if data["choices"][0].get("finish_reason") == "length":
                raise ValueError("truncated output")
            text = str(data["choices"][0]["message"]["content"] or "").strip()
            if not text:
                raise ValueError("模型未返回译文")
            status = "completed"
            store.finish(call_id, status, text, data.get("usage") or {})
            return text
        except asyncio.CancelledError:
            store.finish(call_id, "failed", "", {}, "client_cancelled")
            raise
        except HTTPException:
            store.finish(call_id, "failed", "", {}, "quota_exhausted")
            raise
        except Exception as exc:
            error_code = "translation_provider_error"
            store.finish(call_id, "failed", "", {}, error_code)
            raise HTTPException(502, "模型服务暂时不可用或输出过长，请缩短输入后重试") from exc

    @app.post("/translate/selection")
    async def translate_selection(request: Request, body: dict):
        user = principal(request, registered=True, write=True)
        text = str(body.get("text") or "").strip()
        if not text:
            raise HTTPException(422, "请选择要翻译的文字")
        if len(text) > SELECTION_MAX_CHARS:
            raise HTTPException(413, "选中文字过长，请分段翻译")
        prompt = "请把下面这段论文文字译成简体中文，只输出译文：\n\n" + text
        markdown = await call_model(
            user.user_id, "translation:selection", text[:120],
            [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}],
            max_tokens=1400,
        )
        return {"markdown": markdown, "model": os.environ.get("LLM_MODEL", "")}

    @app.get("/paper/{filename}/translation")
    def translation_cache(filename: str, request: Request):
        principal(request)
        path, _ = resolver(filename, request)
        import pymupdf
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        with pymupdf.open(path) as doc:
            total = len(doc)
        data = load_cache(filename, digest)
        data["total_pages"] = total
        return data

    @app.get("/paper/{filename}/translate")
    def translate_pages(filename: str, request: Request, pages: str = Query(default="all")):
        user = principal(request, registered=True)
        path, _ = resolver(filename, request)
        import pymupdf
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        with pymupdf.open(path) as doc:
            total = len(doc)
            if str(pages or "all").strip().lower() == "all":
                wanted = list(range(1, total + 1))
            else:
                wanted = []
                for part in str(pages).split(","):
                    part = part.strip()
                    if not part:
                        continue
                    if not part.isdigit():
                        raise HTTPException(422, "页码格式无效")
                    page_no = int(part)
                    if 1 <= page_no <= total and page_no not in wanted:
                        wanted.append(page_no)
            if not wanted:
                raise HTTPException(422, "没有可翻译的页码")
            if len(wanted) > MAX_PAGES_PER_REQUEST:
                wanted = wanted[:MAX_PAGES_PER_REQUEST]
            raws = {}
            for page_no in wanted:
                page = doc[page_no - 1]
                # Old V3 entries use the flattened text hash. Keep them readable without rebilling.
                raws[page_no] = (_clean_text(page.get_text("text")), *page_blocks(page))

        async def events():
            cache = load_cache(filename, digest)
            fallback_pages = []
            done = 0
            try:
                for page_no in wanted:
                    legacy, parts, boxes = raws.pop(page_no)
                    raw = "\n\n".join(parts)
                    old_hash = hashlib.sha256(legacy.encode()).hexdigest()[:16]
                    page_key = str(page_no)
                    raw_hash = hashlib.sha256(raw.encode()).hexdigest()[:16]
                    cached = cache.get("pages", {}).get(page_key) or {}
                    if (isinstance(cached, dict) and cached.get("hash") in (raw_hash, old_hash)
                            and cached.get("markdown") and not _echo(legacy, cached["markdown"])):
                        done += 1
                        yield _event("page", {"page": page_no, "markdown": cached["markdown"], "cached": True,
                                              "fallback": False, "preservation": cached.get("preservation"), "warning": "",
                                              "done": done, "total": len(wanted)})
                        continue
                    if len(raw) < 20:
                        fallback_pages.append(page_no)
                        done += 1
                        yield _event("page", {"page": page_no, "markdown": raw, "cached": False,
                                              "fallback": True, "preservation": {"reason": "too_short"},
                                              "warning": "该页几乎没有可翻译正文，已保留原文字",
                                              "done": done, "total": len(wanted)})
                        continue
                    try:
                        async def chat(messages):
                            return await call_model(user.user_id, "translation:" + filename,
                                                    f"page {page_no}", messages, max_tokens=3600)
                        markdown, preservation = await aligned_page(parts, boxes, chat)
                    except ValueError:
                        fallback_pages.append(page_no)
                        done += 1
                        yield _event("page", {"page": page_no, "markdown": raw, "cached": False,
                                              "fallback": True, "preservation": {"fallback": True},
                                              "warning": "段落或保留项校验失败，已显示原文",
                                              "done": done, "total": len(wanted)})
                        continue
                    except Exception as exc:
                        # 单页失败只跳过这一页；认证/配额类错误继续翻也没有意义，直接收口。
                        detail = exc.detail if isinstance(exc, HTTPException) else "翻译失败，请稍后重试"
                        yield _event("error", {"message": str(detail), "page": page_no})
                        if isinstance(exc, HTTPException) and exc.status_code in {401, 403, 429}:
                            break
                        continue
                    cache = load_cache(filename, digest)
                    cache.setdefault("pages", {})[page_key] = {
                        "preservation": preservation,
                        "hash": raw_hash, "markdown": markdown, "translated_at": __import__("time").time()
                    }
                    save_cache(filename, digest, cache)
                    done += 1
                    yield _event("page", {"page": page_no, "markdown": markdown, "cached": False,
                                          "fallback": False, "preservation": preservation, "warning": "",
                                          "done": done, "total": len(wanted)})
                yield _event("done", {"total": len(wanted), "fallback_pages": fallback_pages})
            finally:
                raws.clear()

        return StreamingResponse(events(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    return call_model
