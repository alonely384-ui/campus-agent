"""Owner-isolated PDF storage for the fix11 application.

POST /documents/upload accepts a raw application/pdf body and optional
X-Filename. The caller supplies the existing AccountService and public paths.
"""
from __future__ import annotations

import hashlib
import json
import pdf_index
import hmac
import os
import re
import secrets
import sqlite3
import tempfile
import time
from contextlib import closing
from pathlib import Path
from typing import Mapping
from urllib.parse import unquote

import pymupdf
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

MAX_PDF_BYTES = 32 * 1024 * 1024
COOKIE = "hj3_sid"


def _filename(value: str) -> str:
    name = unquote(value).replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip()[:180]
    return name if name.lower().endswith(".pdf") else "document.pdf"


def _validate_pdf(path: Path) -> int:
    try:
        with path.open("rb") as stream:
            if stream.read(5) != b"%PDF-":
                raise ValueError("missing PDF header")
            stream.seek(max(0, path.stat().st_size - 2048))
            if b"%%EOF" not in stream.read():
                raise ValueError("missing PDF trailer")
        with pymupdf.open(stream=path.read_bytes(), filetype="pdf") as document:
            if not document.is_pdf or document.needs_pass or document.page_count < 1:
                raise ValueError("unreadable PDF")
            for page in document:
                _ = page.rect
            return document.page_count
    except Exception as exc:
        raise HTTPException(422, "PDF 无效、损坏或需要密码") from exc


def create_pdf_router(
    service, *, origin: str, storage: str | Path | None = None,
    public_files: Mapping[str, str | Path] | None = None,
) -> APIRouter:
    """Public files must be an explicit trusted key -> local PDF path allowlist.

    The router uses its own database below HJ_STORAGE and does not index PDFs.
    Public downloads require a valid registered or anonymous session.
    """
    configured = storage if storage is not None else os.environ.get("HJ_STORAGE")
    if not configured:
        raise ValueError("HJ_STORAGE or explicit storage is required")
    root = Path(configured).resolve()
    root.mkdir(parents=True, exist_ok=True)
    objects = root / "reader2-pdfs"
    objects.mkdir(exist_ok=True)
    if objects.is_symlink() or objects.resolve().parent != root:
        raise ValueError("PDF directory must be inside HJ_STORAGE")
    database = root / "reader2-documents.sqlite3"
    if database.is_symlink():
        raise ValueError("document database must not be a symlink")
    allowed = {str(key): Path(path).resolve() for key, path in (public_files or {}).items()}
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS reader2_documents(
            id TEXT PRIMARY KEY, owner INTEGER NOT NULL, filename TEXT NOT NULL,
            size INTEGER NOT NULL, pages INTEGER NOT NULL, sha256 TEXT NOT NULL,
            created_at INTEGER NOT NULL)""")
        conn.execute("CREATE INDEX IF NOT EXISTS reader2_owner ON reader2_documents(owner)")
        conn.execute("CREATE INDEX IF NOT EXISTS reader2_digest ON reader2_documents(owner,sha256)")
        conn.execute("CREATE TABLE IF NOT EXISTS pdf_profiles(id TEXT PRIMARY KEY, profile TEXT NOT NULL)")
    router = APIRouter(prefix="/documents", tags=["documents"])

    def principal(request: Request):
        user = service.principal_for_token(request.cookies.get(COOKIE))
        if not user.user_id and not user.is_anonymous_session:
            raise HTTPException(401, "请先登录或进入游客会话")
        return user

    def upload_owner(request: Request) -> int:
        user = principal(request)
        if user.is_guest or not user.user_id:
            raise HTTPException(403, "上传需要注册账户")
        token = request.cookies.get(COOKIE, "")
        expected = hashlib.sha256(("v3-write:" + token).encode()).hexdigest()
        supplied = request.headers.get("x-workspace", "")
        if request.headers.get("origin") != origin or not hmac.compare_digest(supplied.encode(), expected.encode()):
            raise HTTPException(403, "会话或来源校验失败")
        return user.user_id

    def persist(path: Path, owner: int, filename: str, size: int, digest: str) -> dict:
        pages = _validate_pdf(path)
        profile = pdf_index.fingerprint(path, filename)
        candidates = []
        document_id = secrets.token_hex(16)
        final = objects / (document_id + ".pdf")
        try:
            # Exclusive creation prevents accidental overwrite even on ID collision.
            with path.open("rb") as source, final.open("xb") as destination:
                while chunk := source.read(1024 * 1024):
                    destination.write(chunk)
                destination.flush()
                os.fsync(destination.fileno())
        except FileExistsError:
            raise HTTPException(503, "请重试上传")
        except BaseException:
            final.unlink(missing_ok=True)
            raise
        try:
            with closing(sqlite3.connect(database)) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                for old, name in conn.execute("SELECT id,filename FROM reader2_documents WHERE owner=? AND sha256=?", (owner,digest)):
                    existing = objects / (old + ".pdf")
                    if existing.is_file() and not existing.is_symlink() and hashlib.sha256(existing.read_bytes()).hexdigest() == digest:
                        final.unlink()
                        conn.execute("INSERT OR IGNORE INTO pdf_profiles(id,profile) VALUES(?,?)",
                                     (old,json.dumps(profile)))
                        return {"id":old, "filename":name, "size":size, "pages":pages, "sha256":digest,
                                "duplicate":True, "version":profile["version"], "_blank":profile["blank"],
                                "download_url":f"/documents/{old}/download"}
                for old, raw in conn.execute("SELECT d.id,p.profile FROM reader2_documents d JOIN pdf_profiles p ON d.id=p.id WHERE d.owner=?", (owner,)):
                    other = json.loads(raw)
                    relation = pdf_index.related(profile, other)
                    if relation:
                        candidates.append(dict(relation, id=old, version=other["version"]))
                conn.execute("INSERT INTO pdf_profiles VALUES(?,?)",(document_id,json.dumps(profile)))
                conn.execute("INSERT INTO reader2_documents VALUES(?,?,?,?,?,?,?)", (
                    document_id, owner, filename, size, pages, digest, int(time.time()),
                ))
        except BaseException:
            final.unlink(missing_ok=True)
            raise
        return {"id": document_id, "filename": filename, "size": size,
                "pages": pages, "sha256": digest, "duplicate":False, "related": candidates[:10],
                "version":profile["version"], "_blank":profile["blank"],
                "download_url": f"/documents/{document_id}/download"}

    @router.get("/{document_id}/versions")
    def versions(document_id: str, request: Request, compare: str = ""):
        user = principal(request)
        if user.is_guest or not user.user_id:
            raise HTTPException(403, "请登录后对照个人论文")
        if not all(re.fullmatch("[a-f0-9]{32}", k) for k in (document_id, compare or document_id)):
            raise HTTPException(404, "文献不存在")
        with closing(sqlite3.connect(database)) as conn:
            docs = {key: (name, pages, json.loads(profile)) for key, name, pages, profile in conn.execute(
                "SELECT d.id, d.filename, d.pages, p.profile FROM reader2_documents d "
                "JOIN pdf_profiles p ON d.id=p.id WHERE d.owner=?", (user.user_id,))}
        if document_id not in docs:
            raise HTTPException(404, "没有版本记录，重新上传可建立索引")
        name, pages, profile = docs[document_id]
        matches = []
        for key, (other_name, count, other) in docs.items():
            if key == document_id:
                continue
            relation = pdf_index.related(profile, other)
            if relation:
                matches.append(dict(relation, id=key, filename=other_name, pages=count, version=other["version"]))
        matches.sort(key=lambda m: (m["kind"] == "same_arxiv", m["similarity"]), reverse=True)
        result = dict(filename=name, pages=pages, version=profile["version"], matches=matches)
        if compare:
            if not any(m["id"] == compare for m in matches):
                raise HTTPException(404, "未找到相关版本")
            paths = [objects / (key + ".pdf") for key in (compare, document_id)]
            if any(p.is_symlink() or not p.is_file() for p in paths):
                raise HTTPException(404, "文献不存在")
            result["diff"] = pdf_index.text_changes(*paths)
        return result

    @router.post("/upload", status_code=201)
    async def upload(request: Request):
        owner = await run_in_threadpool(upload_owner, request)
        if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/pdf":
            raise HTTPException(415, "请以 application/pdf 发送文件原始内容")
        length = request.headers.get("content-length")
        if length is not None:
            if not length.isdecimal():
                raise HTTPException(400, "文件长度无效")
            if int(length) > MAX_PDF_BYTES:
                raise HTTPException(413, "文件不能超过 32 MiB")
        size = 0
        digest = hashlib.sha256()
        descriptor, temporary = tempfile.mkstemp(prefix="upload-", suffix=".part", dir=objects)
        path = Path(temporary)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_PDF_BYTES:
                        raise HTTPException(413, "文件不能超过 32 MiB")
                    digest.update(chunk)
                    await run_in_threadpool(stream.write, chunk)
            if not size:
                raise HTTPException(422, "PDF 不能为空")
            result = await run_in_threadpool(
                persist, path, owner, _filename(request.headers.get("x-filename", "document.pdf")),
                size, digest.hexdigest(),
            )
            result["ocr"] = await run_in_threadpool(pdf_index.recognize, objects/(result["id"]+".pdf"),
                                                        result.pop("_blank"), result["sha256"])
            if os.getenv("HJ_EMBED_DIR") and not result["duplicate"]:
                from retrieval_runtime import schedule
                schedule(objects/(result["id"]+".pdf"))
            result["download_url"] = str(request.scope.get("root_path", "")).rstrip("/") + result["download_url"]
            return result
        finally:
            path.unlink(missing_ok=True)

    @router.get("/public/{key}/download")
    def public_download(key: str, request: Request):
        principal(request)
        path = allowed.get(key)
        if path is None or not path.is_file() or path.is_symlink():
            raise HTTPException(404, "公开文献不存在")
        _validate_pdf(path)
        return FileResponse(path, media_type="application/pdf", filename=_filename(path.name),
                            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

    @router.get("/{document_id}/download")
    def download(document_id: str, request: Request):
        user = principal(request)
        if user.is_guest or not user.user_id:
            raise HTTPException(403, "游客仅可下载公开白名单文件")
        if not re.fullmatch(r"[a-f0-9]{32}", document_id):
            raise HTTPException(404, "文献不存在")
        with closing(sqlite3.connect(database)) as conn, conn:
            row = conn.execute("SELECT filename FROM reader2_documents WHERE id=? AND owner=?",
                               (document_id, user.user_id)).fetchone()
        path = objects / (document_id + ".pdf")
        if row is None or path.is_symlink() or not path.is_file():
            raise HTTPException(404, "文献不存在")
        return FileResponse(path, media_type="application/pdf", filename=row[0],
                            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

    return router
