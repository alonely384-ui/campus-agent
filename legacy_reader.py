"""Restore reader workbench, citation location and reader22 API over current storage."""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import sqlite3
import unicodedata
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException, Query, Request

from reader22_api import build_reader22_router
from reader_models22 import ReaderModelService, ReaderModelStore
from reader_workspace22 import ReaderWorkspaceStore
import lens22

_QUOTE_TOKEN_RE = re.compile(r"[A-Za-z0-9\u4e00-\u9fff\u0370-\u03ff]+")
_STOP_WORDS = frozenset({
    "this", "that", "these", "those", "there", "their", "them", "they", "than", "then",
    "with", "without", "from", "into", "onto", "over", "under", "upon", "about", "above",
    "after", "before", "between", "during", "through", "which", "while", "where", "when",
    "what", "whose", "whom", "have", "has", "had", "been", "being", "were", "was", "are",
    "is", "am", "will", "would", "shall", "should", "could", "can", "may", "might", "must",
    "also", "such", "more", "most", "much", "many", "some", "any", "all", "both", "each",
    "other", "another", "only", "same", "very", "just", "even", "still", "however",
    "therefore", "thus", "hence", "moreover", "furthermore", "does", "did", "doing", "done",
    "not", "nor", "but", "and", "for", "the", "via", "per", "although", "though", "because",
    "since", "allow", "allows", "allowed", "make", "makes", "made", "use", "uses", "used",
    "using", "based", "given", "show", "shows", "shown", "propose", "proposes", "proposed",
    "achieve", "achieves", "require", "requires", "provide", "provides", "large", "small",
    "high", "low",
})
_WORD_TRIM = ".,;:!?()[]{}\"'“”‘’·…"
_WINDOW_WORDS = 45
_MIN_WINDOW_HITS = 3
_MIN_KEYS = 3


def _norm(text: str) -> str:
    value = unicodedata.normalize("NFKC", str(text or "")).lower()
    value = value.replace("\u00ad", "").replace("–", "-").replace("—", "-").replace("−", "-")
    return re.sub(r"[\s\u200b]+", "", value)


def _content_words(sentence: str) -> list[str]:
    keys = []
    for raw in str(sentence or "").split():
        word = raw.strip(_WORD_TRIM).lower()
        if len(word) >= 4 and word not in _STOP_WORDS and word.isascii():
            keys.append(word)
    return keys


def _is_valid_quote(quote: str, needle: str) -> bool:
    if len(needle) >= 16:
        return True
    if len(needle) < 8:
        return False
    if not (any(ch.isalpha() for ch in needle) and any(ch.isdigit() for ch in needle)):
        return False
    return len(_QUOTE_TOKEN_RE.findall(unicodedata.normalize("NFKC", quote or ""))) >= 2


def _line_blocks(page):
    blocks = []
    raw = page.get_text("dict", flags=0)
    for block in raw.get("blocks", []):
        for line in block.get("lines", []):
            text = "".join(str(span.get("text") or "") for span in line.get("spans", []))
            if text.strip():
                blocks.append((text, [float(x) for x in line.get("bbox", [0, 0, 0, 0])]))
    return blocks


def _ocr_span(words, query):
    needle = _norm(query)
    hay = "".join(_norm(w[4]) for w in words)
    start = hay.find(needle)
    if not _is_valid_quote(query, needle) or start < 0 or hay.find(needle,start+1) >= 0:
        return []
    rects = []
    pos = 0
    for word in words:
        end = pos + len(_norm(word[4]))
        if end > start and pos < start + len(needle):
            rects.append(word[:4])
        pos = end
    return rects


def _exact_span(page, quote):
    """Return only glyphs in a unique excerpt, grouped by PDF line."""
    needle = _norm(quote)
    if not _is_valid_quote(quote, needle):
        return []
    chars, positions = [], []
    for block in page.get_text("rawdict", flags=0).get("blocks", []):
        for line in block.get("lines", []):
            for span in line["spans"]:
                for glyph in span["chars"]:
                    for char in _norm(glyph["c"]):
                        chars.append(char)
                        positions.append((line, glyph["bbox"]))
    hay = "".join(chars)
    start = hay.find(needle)
    if start < 0 or hay.find(needle, start + 1) >= 0:
        return []
    rects, last = [], None
    for line, (x, y, x2, y2) in positions[start:start + len(needle)]:
        if last is not line:
            rects.append([x,y,x2,y2])
            last = line
        else:
            a,b,c,d = rects[-1]
            rects[-1] = [min(x,a),min(y,b),max(x2,c),max(y2,d)]
    return rects


def _exact_page(page, quote: str):
    needle = _norm(quote)
    if not _is_valid_quote(quote, needle):
        return []
    blocks = [( _norm(text), rect) for text, rect in _line_blocks(page) if _norm(text)]
    hay = "".join(text for text, _ in blocks)
    start = hay.find(needle)
    if start < 0 or hay.find(needle, start + 1) >= 0:
        return []
    end = start + len(needle)
    offset = 0
    rects = []
    width, height = page.cropbox.width, page.cropbox.height
    for text, rect in blocks:
        line_end = offset + len(text)
        if offset < end and line_end > start:
            cx = (rect[0] + rect[2]) / 2
            folio = text.isdigit() and len(text) <= 6 and rect[1] > height * .9 and width * .35 < cx < width * .65
            if not folio:
                rects.append([round(v, 2) for v in rect])
        offset = line_end
    return rects


def _fuzzy_page(page, query: str):
    keys = _content_words(query)
    if len(keys) < _MIN_KEYS:
        return None
    key_set = set(keys)
    words = page.get_text("words")
    if len(words) < 10:
        return None
    low = [str(w[4]).strip(_WORD_TRIM).lower() for w in words]
    flags = [w in key_set for w in low]
    if sum(flags) < _MIN_WINDOW_HITS:
        return None
    win = min(_WINDOW_WORDS, len(words))
    best = None
    for start in range(0, max(1, len(words) - win + 1)):
        end = min(start + win, len(words))
        hits = sum(1 for flag in flags[start:end] if flag)
        if hits < _MIN_WINDOW_HITS:
            continue
        score = (hits, -(end - start), -start)
        if best is None or score > best[0]:
            rect = [
                round(min(w[0] for w in words[start:end]), 2),
                round(min(w[1] for w in words[start:end]), 2),
                round(max(w[2] for w in words[start:end]), 2),
                round(max(w[3] for w in words[start:end]), 2),
            ]
            snippet = " ".join(str(w[4]) for w in words[start:end])
            best = (score, hits, rect, snippet)
    if best is None:
        return None
    _, hits, rect, snippet = best
    return {"rect": rect, "rects": [rect], "hits": hits, "keys": len(keys),
            "snippet": " ".join(snippet.split())[:300]}


def _fuzzy_document(doc, query: str):
    best = None
    for index, page in enumerate(doc, 1):
        found = _fuzzy_page(page, query)
        if not found:
            continue
        score = (found["hits"], -index)
        if best is None or score > best[0]:
            best = (score, index, found)
    if best is None:
        return None
    return {"page": best[1], **best[2], "matched": "keywords"}


def install_legacy_reader(app, svc, origin: str):
    root = Path(os.environ["HJ_STORAGE"]).resolve()
    root.mkdir(parents=True, exist_ok=True)
    resolve_request = getattr(app.state, "resolve_paper", None)
    manifest = getattr(app.state, "public_manifest", {})
    storage = getattr(app.state, "storage", root)

    def principal(request: Request):
        user = svc.principal_for_token(request.cookies.get("hj3_sid", ""))
        if not (user.user_id or user.is_anonymous_session):
            raise HTTPException(401, "请登录")
        return user

    def resolve_any(filename: str, owner_key: str = ""):
        if not filename or filename != Path(filename).name or Path(filename).suffix.lower() != ".pdf":
            return None
        for row in (manifest or {}).values():
            if filename == row.get("filename"):
                path = Path(row.get("path") or "")
                if path.is_file() and not path.is_symlink():
                    return path
        key = filename.removesuffix(".pdf")
        owner_id = 0
        if str(owner_key).startswith("user:"):
            try:
                owner_id = int(str(owner_key).split(":", 1)[1])
            except ValueError:
                owner_id = 0
        if re.fullmatch(r"[a-f0-9]{32}", key) and owner_id:
            with closing(sqlite3.connect(Path(storage) / "reader2-documents.sqlite3")) as db:
                row = db.execute("select filename from reader2_documents where id=? and owner=?", (key, owner_id)).fetchone()
            path = Path(storage) / "reader2-pdfs" / (key + ".pdf")
            if row and path.is_file() and not path.is_symlink():
                return path
        return None

    def resolve_for_request(filename: str, request: Request):
        if callable(resolve_request):
            path, row = resolve_request(filename, request)
            return Path(path), row
        user = principal(request)
        if not user.user_id or user.is_guest:
            raise HTTPException(404, "未找到有权阅读的原文")
        path = resolve_any(filename, f"user:{user.user_id}")
        if path is None:
            raise HTTPException(404, "未找到有权阅读的原文")
        return path, {"title": path.stem}

    lens22.set_path_resolver(resolve_any)

    @app.get("/paper/{filename}/lens")
    async def paper_lens(filename: str, request: Request, mode: str = "contribution",
                        query: str = "", depth: str = "quick", page: int | None = None):
        user = principal(request)
        resolve_for_request(filename, request)
        owner_key = f"user:{user.user_id}" if user.user_id and not user.is_guest else ""
        return await lens22.analyze(filename, mode, query, depth, page, owner_key=owner_key)

    @app.get("/reader22/brackets/{filename}/{page}")
    def reader22_brackets(filename: str, page: int, request: Request):
        principal(request)
        path, _ = resolve_for_request(filename, request)
        import pymupdf
        out = []
        with pymupdf.open(path) as doc:
            if not 1 <= page <= len(doc):
                raise HTTPException(404, "页码超出范围")
            pdf_page = doc[page - 1]
            for block in pdf_page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_SEARCH)["blocks"]:
                for line in block.get("lines", []):
                    chars = [c for span in line.get("spans", []) for c in span.get("chars", [])]
                    text = "".join(str(c.get("c") or "") for c in chars)
                    for match in re.finditer(r"\[\s*\d[\d,; –—-]*\]", text):
                        if match.end() <= len(chars):
                            box = pymupdf.Rect(chars[match.start()]["bbox"]) | pymupdf.Rect(chars[match.end() - 1]["bbox"])
                            box *= pdf_page.rotation_matrix
                            out.append([match.group(), box.x0 / pdf_page.rect.width,
                                        box.y0 / pdf_page.rect.height, box.width / pdf_page.rect.width,
                                        box.height / pdf_page.rect.height])
        return out

    @app.get("/paper/{filename}/claim-locate")
    def claim_locate(filename: str, request: Request, page: int | None = None,
                     q: str = Query(default="", max_length=5000), arxiv: str = Query(default="", max_length=80),
                     reference: bool = False):
        principal(request)
        path, _ = resolve_for_request(filename, request)
        query = str(q or arxiv or "").strip()
        if not query:
            raise HTTPException(422, "缺少定位文本")
        import pymupdf
        with pymupdf.open(path) as doc:
            if arxiv:
                wanted = _norm(arxiv)
                for index, pdf_page in enumerate(doc, 1):
                    text = _norm(pdf_page.get_text("text"))
                    pos = text.find(wanted)
                    if pos >= 0:
                        rects = [list(r) for r in pdf_page.search_for(arxiv)]
                        rect = rects[0] if rects else None
                        return {"found": True, "page": index, "rect": rect, "rects": rects, "matched": "arxiv"}
                return {"found": False, "page": 0, "rect": None, "rects": [], "matched": "arxiv"}
            if page is not None:
                if not 1 <= page <= len(doc):
                    raise HTTPException(404, "页码超出范围")
                from pdf_index import read_index
                scan = read_index(path).get(str(page - 1))
                if scan:
                    rects = _ocr_span(scan["words"],query)
                    return {"found":bool(rects),"page":page,"rects":rects,"method":"ocr_words"}
                if request.query_params.get("exact") == "1":
                    rects = _exact_span(doc[page - 1], query)
                    return {"found": bool(rects), "page": page, "rects": rects, "method": "pdf_lines"}
                rects = _exact_page(doc[page - 1], query)
                if rects:
                    return {"found": True, "page": page, "rects": rects, "method": "pdf_lines"}
                fuzzy = _fuzzy_page(doc[page - 1], query)
                if fuzzy:
                    return {"found": True, "page": page, **fuzzy, "method": "pdf_keywords"}
                return {"found": False, "page": page, "rects": [], "method": "none"}
            if reference:
                wanted = _norm(query)
                for index, pdf_page in enumerate(doc, 1):
                    if wanted and wanted in _norm(pdf_page.get_text("text")):
                        rects = [list(r) for r in pdf_page.search_for(query)] or []
                        return {"found": True, "page": index, "rect": rects[0] if rects else None,
                                "rects": rects, "matched": "title_exact"}
            found = _fuzzy_document(doc, query)
            if found:
                return {"found": True, **found}
            return {"found": False, "page": 0, "rect": None, "rects": []}

    model_store = ReaderModelStore(root / "reader22-model.sqlite3")
    workspace_store = ReaderWorkspaceStore(root / "reader22-notes.sqlite3")

    async def llm_chat(*, route, messages, temperature=0.2, max_tokens=1200):
        import httpx
        key = str(getattr(getattr(route, "cloud_profile", None), "key", "") or "")
        base_url = str(getattr(route, "base_url", "") or "").rstrip("/")
        model = str(getattr(route, "model", "") or "")
        if not key or not base_url or not model:
            raise RuntimeError("阅读模型路由不完整")
        url = base_url if base_url.endswith("/chat/completions") else base_url + "/chat/completions"
        async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10), follow_redirects=False) as client:
            response = await client.post(url, headers={"Authorization": "Bearer " + key},
                json={"model": model, "messages": messages, "temperature": temperature,
                      "max_tokens": max_tokens})
            response.raise_for_status()
            return str(response.json()["choices"][0]["message"]["content"] or "")

    model_service = ReaderModelService(
        model_store,
        local_status=lambda: {"available": False, "model": ""},
        llm_chat=llm_chat,
        gemini_transport=lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("Gemini 未启用")),
    )

    def owner_from_request(request: Request):
        user = principal(request)
        if not user.user_id or user.is_guest:
            raise HTTPException(403, detail={"code": "guest_local_only", "message": "游客批注和书签保存在浏览器本地"})
        return f"user:{user.user_id}"

    def write_guard(request: Request):
        token = request.cookies.get("hj3_sid", "")
        expected = hashlib.sha256(("v3-write:" + token).encode()).hexdigest()
        supplied = request.headers.get("x-csrf-token") or request.headers.get("x-workspace") or ""
        if request.headers.get("origin") != origin or not hmac.compare_digest(supplied.encode(), expected.encode()):
            raise HTTPException(403, "会话或来源校验失败")

    router = build_reader22_router(
        model_service=model_service,
        workspace_store=workspace_store,
        owner_resolver=owner_from_request,
        write_guard=write_guard,
    )
    app.include_router(router)
    return {"resolve_any": resolve_any, "resolve_request": resolve_for_request}
