"""Selection and citation boundaries for owner-isolated multi-paper study.

This module performs no provider calls and writes no application data. Install
the preflight route before the host application's catch-all routes.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import re
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

import pymupdf
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from cloud_study import _retrieve
import public_study
from pdf_documents import MAX_PDF_BYTES

DocumentId = Annotated[str, StringConstraints(strict=True, pattern=r"^[a-f0-9]{32}$")]


class MultipleSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["multiple"] = "multiple"
    document_ids: list[DocumentId] = Field(min_length=2, max_length=8)
    question: str | None = Field(default=None, max_length=4000)

    @field_validator("document_ids")
    @classmethod
    def unique_ids(cls, value):
        if len(value) != len(set(value)):
            raise ValueError("所选文档不能重复")
        return value


@dataclass(frozen=True)
class ScopedDocument:
    document_id: str
    filename: str
    version_hash: str
    pages: tuple[str, ...]


@dataclass(frozen=True)
class SelectionScope:
    owner_id: int
    documents: tuple[ScopedDocument, ...]

    @property
    def document_ids(self):
        return tuple(document.document_id for document in self.documents)


def _fail(status, code, message):
    raise HTTPException(status, {"code": code, "message": message})


class SelectionGuard:
    def __init__(self, svc, origin: str, storage: str | Path):
        self.svc = svc
        self.library = public_study.catalog()
        self.origin = origin
        self.root = Path(storage).resolve()
        self.database = self.root / "reader2-documents.sqlite3"
        self.folder = self.root / "reader2-pdfs"

    def owner(self, request: Request):
        token = request.cookies.get("hj3_sid", "")
        principal = self.svc.principal_for_token(token)
        if not principal.user_id or principal.is_guest:
            _fail(403 if principal.is_anonymous_session else 401, "registered_account_required", "多篇研读需要注册账户登录")
        expected = hashlib.sha256(("v3-write:" + token).encode()).hexdigest()
        supplied = request.headers.get("x-workspace", "")
        if request.headers.get("origin") != self.origin or not hmac.compare_digest(expected.encode(), supplied.encode()):
            _fail(403, "invalid_write_context", "会话或来源校验失败")
        return principal.user_id

    def _records(self, owner_id, document_ids):
        private = [key for key in document_ids if key not in self.library]
        records = self._private_records(owner_id, private) if private else {}
        for key in document_ids:
            if key in self.library:
                records[key] = (self.library[key][2], None)
        return records

    def _private_records(self, owner_id, document_ids):
        if self.database.is_symlink() or getattr(self.database, "is_junction", lambda: False)():
            _fail(503, "invalid_storage", "文档存储配置无效")
        if not self.database.is_file():
            _fail(404, "document_unavailable", "部分材料不存在或不可访问")
        try:
            with closing(sqlite3.connect(self.database.as_uri() + "?mode=ro", uri=True)) as connection:
                placeholders = ",".join("?" for _ in document_ids)
                rows = connection.execute(
                    f"SELECT id,filename,sha256 FROM reader2_documents WHERE owner=? AND id IN ({placeholders})",
                    (owner_id, *document_ids),
                ).fetchall()
        except sqlite3.Error:
            _fail(503, "storage_unavailable", "文档信息暂时不可用")
        records = {row[0]: row[1:] for row in rows}
        if set(records) != set(document_ids):
            _fail(404, "document_unavailable", "部分材料不存在或不可访问")
        return records

    def _read(self, document_id, expected_hash):
        if document_id in self.library:
            path = public_study.checked(self.library[document_id])
        else:
            path = self.folder / (document_id + ".pdf")
        if document_id not in self.library and (self.folder.is_symlink() or getattr(self.folder, "is_junction", lambda: False)()
                or path.is_symlink() or not path.is_file() or path.resolve().parent != self.folder.resolve()):
            _fail(404, "document_unavailable", "部分材料不存在或不可访问")
        try:
            if path.stat().st_size > MAX_PDF_BYTES:
                _fail(413, "document_too_large", "材料超过现有PDF大小限制")
            raw = path.read_bytes()
        except OSError:
            _fail(404, "document_unavailable", "部分材料不存在或不可访问")
        if len(raw) > MAX_PDF_BYTES:
            _fail(413, "document_too_large", "材料超过现有PDF大小限制")
        digest = hashlib.sha256(raw).hexdigest()
        if document_id in self.library and expected_hash is None:
            return raw, digest
        if (not isinstance(expected_hash, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", expected_hash)
                or not hmac.compare_digest(digest, expected_hash.lower())):
            _fail(409, "document_version_changed", "原文版本与上传记录不一致，请重新上传后选择")
        return raw, digest

    def select(self, request: Request, document_ids: list[str]) -> SelectionScope:
        owner_id = self.owner(request)
        # Repeat schema validation for callers using this class directly.
        body = MultipleSelection(document_ids=document_ids)
        records = self._records(owner_id, body.document_ids)
        documents = []
        for document_id in body.document_ids:
            filename, expected_hash = records[document_id]
            raw, digest = self._read(document_id, expected_hash)
            try:
                with pymupdf.open(stream=raw, filetype="pdf") as pdf:
                    if pdf.needs_pass or not pdf.is_pdf:
                        raise ValueError("unreadable PDF")
                    from pdf_index import read_index
                    ocr = {} if document_id in self.library else read_index(self.folder/(document_id+".pdf"),digest)
                    pages = tuple(ocr.get(str(page.number),{}).get("text") or page.get_text("text") for page in pdf)
            except Exception:
                _fail(422, "document_unreadable", "所选材料有无法解析的PDF，请重新上传可读原文")
            if not any(page.strip() for page in pages):
                _fail(422, "document_has_no_text", "所选材料有无文本层PDF，请先完成OCR或更换材料")
            documents.append(ScopedDocument(document_id, filename, digest, pages))
        return SelectionScope(owner_id, tuple(documents))

    def assert_fresh(self, scope: SelectionScope):
        records = self._records(scope.owner_id, scope.document_ids)
        for document in scope.documents:
            _, current_hash = records[document.document_id]
            if document.document_id not in self.library and (not isinstance(current_hash, str) or current_hash.lower() != document.version_hash):
                _fail(409, "document_version_changed", "选文版本发生变化，请重新选择")
            self._read(document.document_id, document.version_hash)

    def retrieve(self, scope: SelectionScope, question: str):
        if not isinstance(question, str) or not question.strip() or len(question) > 4000:
            _fail(422, "invalid_question", "请输入不超过4000字的问题")
        self.assert_fresh(scope)
        evidence, coverage = [], []
        for document in scope.documents:
            chunks = self._chunks(document)
            try:
                selected, mode = _retrieve(chunks, question.strip())
            except HTTPException as exc:
                if exc.status_code != 422:
                    raise
                coverage.append({"document_id": document.document_id, "status": "no_match",
                                 "reason": "本篇未检索到相关页段，未转用未选材料"})
                continue
            for item in selected:
                evidence.append({"id": item["source_id"], "document_id": document.document_id,
                    "title": document.filename, "page": item["page"], "quote": item["quote"],
                    "version_hash": document.version_hash})
            coverage.append({"document_id": document.document_id, "status": "matched", "retrieval_mode": mode})
        self._evidence_map(scope, evidence)
        return {"mode": "multiple", "document_ids": list(scope.document_ids), "evidence": evidence, "coverage": coverage}

    @staticmethod
    def _chunks(document):
        return [{"page": page_no, "quote": text[offset:offset + 1200].strip(),
                 "source_id": f"{document.document_id}:p{page_no}:{offset}"}
                for page_no, text in enumerate(document.pages, 1)
                for offset in range(0, len(text), 1050) if text[offset:offset + 1200].strip()]

    def fulltext(self, scope: SelectionScope):
        """Return every readable window, with stable IDs across selection ordering."""
        self.assert_fresh(scope)
        evidence = []
        for document in sorted(scope.documents, key=lambda doc: doc.document_id):
            for item in self._chunks(document):
                evidence.append({"id": item["source_id"], "document_id": document.document_id,
                    "title": document.filename, "page": item["page"], "quote": item["quote"],
                    "version_hash": document.version_hash})
        self._evidence_map(scope, evidence)
        return evidence

    def _evidence_map(self, scope, evidence):
        documents = {doc.document_id: doc for doc in scope.documents}
        result = {}
        if not isinstance(evidence, list):
            _fail(502, "source_out_of_scope", "来源未通过本次选文校验")
        for item in evidence:
            if not isinstance(item, dict):
                _fail(502, "source_out_of_scope", "来源未通过本次选文校验")
            document = documents.get(item.get("document_id")) if isinstance(item.get("document_id"), str) else None
            page = item.get("page")
            quote = item.get("quote")
            key = item.get("id")
            if (document is None or type(page) is not int or not 1 <= page <= len(document.pages)
                    or not isinstance(quote, str) or not quote.strip() or quote not in document.pages[page - 1]
                    or item.get("version_hash") != document.version_hash
                    or not isinstance(key, str) or len(key) > 100 or not re.fullmatch(re.escape(document.document_id) + rf":p{page}:\d+", key)
                    or key in result):
                _fail(502, "source_out_of_scope", "来源未通过本次选文校验")
            offset = int(key.rsplit(":", 1)[-1])
            text = document.pages[page - 1]
            if offset % 1050 or offset >= len(text) or quote != text[offset:offset + 1200].strip():
                _fail(502, "source_out_of_scope", "来源未通过本次选文校验")
            result[key] = {field: item[field] for field in ("id", "document_id", "page", "quote", "version_hash")}
            result[key]["title"] = document.filename
        return result

    def resolve_citations(self, scope: SelectionScope, citation_ids, evidence):
        """Resolve model IDs against the server-held pool; ignore model-authored source metadata."""
        self.assert_fresh(scope)
        pool = self._evidence_map(scope, evidence)
        if not isinstance(citation_ids, list) or any(not isinstance(key, str) or key not in pool for key in citation_ids):
            _fail(502, "unknown_citation", "答案引用未在本次证据白名单中找到")
        return [pool[key] for key in dict.fromkeys(citation_ids)]


def install_selection_guard(app, svc, origin: str, storage: str | Path | None = None):
    configured = storage if storage is not None else os.environ.get("HJ_STORAGE")
    if not configured:
        raise ValueError("HJ_STORAGE or explicit storage is required")
    guard = SelectionGuard(svc, origin, configured)
    router = APIRouter(prefix="/study/selection", tags=["selection"])

    @router.post("/validate")
    def validate(body: MultipleSelection, request: Request):
        if body.question is not None and not body.question.strip():
            _fail(422, "invalid_question", "问题不能为空白")
        scope = guard.select(request, body.document_ids)
        payload = {"mode": "multiple", "document_ids": list(scope.document_ids),
            "documents": [{"document_id": doc.document_id, "filename": doc.filename,
                           "pages": len(doc.pages), "version_hash": doc.version_hash} for doc in scope.documents],
            "model_calls": 0}
        if body.question is not None:
            payload.update(guard.retrieve(scope, body.question))
        return payload

    from research_plan import install
    install(router, guard)
    app.include_router(router)
    return guard
