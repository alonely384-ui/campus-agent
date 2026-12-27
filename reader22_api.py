"""Optional FastAPI router factory for the D22 reading stack.

Main mounts this with an explicit trusted ``owner_resolver(request)`` (for
example, account18 session -> ``owner_from_session``) and optional CSRF
``write_guard(request)``.  Owner ids are never accepted from request bodies.
"""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from reader_models22 import (
    ReaderModelCallError,
    ReaderModelError,
    ReaderModelService,
    ReaderModelUnavailable,
)
from reader_workspace22 import (
    ReaderWorkspaceStore,
    WorkspaceError,
    WorkspaceGuestLocalOnly,
    WorkspaceNotFound,
)
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

import lens22


class ModelPreferenceBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    profile: str = Field(min_length=1, max_length=32)
    custom_base_url: str | None = Field(default=None, max_length=500)
    custom_model: str | None = Field(default=None, max_length=120)
    custom_api_key: str | None = Field(default=None, max_length=500)


class FolderBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)


class CollectionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=240)
    title: str = Field(default="", max_length=320)
    folder_ids: list[str] | None = None
    starred: bool | None = None


class CollectionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folder_ids: list[str] | None = None
    starred: bool | None = None


class BookmarkBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=240)
    page: int = Field(ge=1)
    offset: float = Field(default=0.0, ge=0.0, le=1.0)
    title: str = Field(default="", max_length=320)
    note: str = Field(default="", max_length=8000)


class BookmarkPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page: int | None = Field(default=None, ge=1)
    offset: float | None = Field(default=None, ge=0.0, le=1.0)
    title: str | None = Field(default=None, max_length=320)
    note: str | None = Field(default=None, max_length=8000)


class AnnotationBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=240)
    page: int = Field(ge=1)
    quote: str = Field(min_length=1, max_length=12000)
    translation: str = Field(default="", max_length=12000)
    note: str = Field(default="", max_length=8000)
    start_offset: int | None = Field(default=None, ge=0)
    end_offset: int | None = Field(default=None, ge=0)
    rects: list[list[float]] | None = None


class AnnotationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page: int | None = Field(default=None, ge=1)
    quote: str | None = Field(default=None, min_length=1, max_length=12000)
    translation: str | None = Field(default=None, max_length=12000)
    note: str | None = Field(default=None, max_length=8000)
    start_offset: int | None = Field(default=None, ge=0)
    end_offset: int | None = Field(default=None, ge=0)
    rects: list[list[float]] | None = None


class ExportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope: str = Field(min_length=1, max_length=32)
    filename: str | None = Field(default=None, max_length=240)
    folder_id: str | None = Field(default=None, max_length=128)
    ids: list[str] | None = None
    include_translation: bool = True
    include_notes: bool = True
    include_ai: bool = False
    ai_comments: dict[str, str] | None = None
    base_url: str = Field(default="reader.html", max_length=500)


def _http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, HTTPException):
        return exc
    if isinstance(exc, WorkspaceGuestLocalOnly):
        return HTTPException(status_code=403, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, WorkspaceNotFound):
        return HTTPException(status_code=404, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, WorkspaceError):
        return HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, ReaderModelUnavailable):
        return HTTPException(status_code=503, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, ReaderModelCallError):
        return HTTPException(status_code=502, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, ReaderModelError):
        return HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message})
    return HTTPException(status_code=400, detail={"code": "bad_request", "message": str(exc)})


def build_reader22_router(
    *,
    model_service: ReaderModelService,
    workspace_store: ReaderWorkspaceStore,
    owner_resolver: Callable[[Request], Any],
    write_guard: Callable[[Request], None] | None = None,
    lens_analyzer: Callable[..., Any] | None = None,
) -> APIRouter:
    """Build a mountable router with explicit trusted owner/CSRF hooks."""
    if not isinstance(model_service, ReaderModelService):
        raise TypeError("model_service 必须是 ReaderModelService")
    if not isinstance(workspace_store, ReaderWorkspaceStore):
        raise TypeError("workspace_store 必须是 ReaderWorkspaceStore")
    if not callable(owner_resolver):
        raise TypeError("必须提供 owner_resolver(request) 以从可信会话取用户")
    router = APIRouter(prefix="/reader22", tags=["D22-READ"])
    analyze_lens = lens_analyzer or lens22.analyze

    def owner(request: Request) -> Any:
        value = owner_resolver(request)
        if value is None:
            raise HTTPException(status_code=401, detail={"code": "auth_required", "message": "需要有效用户会话"})
        return value

    def guard(request: Request) -> None:
        if write_guard is not None:
            write_guard(request)

    @router.get("/model")
    async def get_reader_model(request: Request) -> dict[str, Any]:
        try:
            return await model_service.state(owner(request))
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.post("/model")
    async def set_reader_model(body: ModelPreferenceBody, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            owner_key = owner(request)
            model_service.store.set(
                owner_key,
                body.profile,
                custom_base_url=body.custom_base_url,
                custom_model=body.custom_model,
                custom_api_key=body.custom_api_key,
            )
            return await model_service.state(owner_key)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.get("/paper/{filename}/lens")
    async def reader_lens(
        filename: str,
        request: Request,
        mode: str = Query(default="contribution"),
        query: str = Query(default="", max_length=300),
        depth: str = Query(default="quick"),
        page: int | None = Query(default=None, ge=1),
        reanalyze: bool = Query(default=False),
        cached_only: bool = Query(default=False),
        limit: int | None = Query(default=None, ge=1, le=20),
    ) -> dict[str, Any]:
        try:
            owner_key = owner(request)
            model_key = model_service.cache_fingerprint(owner_key)
            selector = model_service.build_lens_selector(owner_key, filename)
            result = await analyze_lens(
                filename,
                mode,
                query,
                depth,
                page,
                owner_key=owner_key,
                model_key=model_key,
                reanalyze=reanalyze,
                cached_only=cached_only,
                limit=limit,
                selector=selector,
            )
            if result.get("error"):
                code = str((result.get("error") or {}).get("code") or "lens_error")
                status = 404 if code == "paper_not_found" else 422 if code.startswith("invalid_") else 400
                raise HTTPException(
                    status_code=status,
                    detail={"code": code, "message": str((result.get("error") or {}).get("message") or "透镜分析失败")},
                )
            return result
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.get("/folders")
    async def list_folders(request: Request) -> dict[str, Any]:
        try:
            rows = workspace_store.list_folders(owner(request))
            return {"folders": rows}
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.post("/folders")
    async def create_folder(body: FolderBody, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.create_folder(owner(request), body.name)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.delete("/folders/{folder_id}")
    async def delete_folder(folder_id: str, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.delete_folder(owner(request), folder_id)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.get("/collection")
    async def list_collection(
        request: Request,
        folder_id: str | None = Query(default=None),
        starred_only: bool = Query(default=False),
        filename: str | None = Query(default=None),
    ) -> dict[str, Any]:
        try:
            rows = workspace_store.list_collection(
                owner(request), folder_id=folder_id, starred_only=starred_only, filename=filename
            )
            return {"items": rows}
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.post("/collection")
    async def add_collection(body: CollectionBody, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.add_to_collection(
                owner(request),
                body.filename,
                title=body.title,
                folder_ids=body.folder_ids,
                starred=body.starred,
            )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.patch("/collection/{filename}")
    async def patch_collection(filename: str, body: CollectionPatch, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            owner_key = owner(request)
            if body.folder_ids is None and body.starred is None:
                raise WorkspaceError("empty_update", "没有需要更新的收藏字段")
            row: dict[str, Any] | None = None
            if body.folder_ids is not None:
                row = workspace_store.set_item_folders(owner_key, filename, body.folder_ids)
            if body.starred is not None:
                row = workspace_store.set_star(owner_key, filename, body.starred)
            return row or {}
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.delete("/collection/{filename}")
    async def delete_collection(
        filename: str, request: Request, folder_id: str | None = Query(default=None)
    ) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.remove_from_collection(owner(request), filename, folder_id=folder_id)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.get("/bookmarks")
    async def list_bookmarks(request: Request, filename: str | None = Query(default=None)) -> dict[str, Any]:
        try:
            return {"bookmarks": workspace_store.list_bookmarks(owner(request), filename=filename)}
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.post("/bookmarks")
    async def add_bookmark(body: BookmarkBody, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.add_bookmark(
                owner(request),
                body.filename,
                body.page,
                body.offset,
                title=body.title,
                note=body.note,
            )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.patch("/bookmarks/{bookmark_id}")
    async def update_bookmark(bookmark_id: str, body: BookmarkPatch, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.update_bookmark(
                owner(request),
                bookmark_id,
                page=body.page,
                offset=body.offset,
                title=body.title,
                note=body.note,
            )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.delete("/bookmarks/{bookmark_id}")
    async def delete_bookmark(bookmark_id: str, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.delete_bookmark(owner(request), bookmark_id)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.get("/annotations")
    async def list_annotations(request: Request, filename: str | None = Query(default=None)) -> dict[str, Any]:
        try:
            return {"annotations": workspace_store.list_annotations(owner(request), filename=filename)}
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.post("/annotations")
    async def add_annotation(body: AnnotationBody, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.add_annotation(
                owner(request),
                body.filename,
                body.page,
                body.quote,
                translation=body.translation,
                note=body.note,
                start_offset=body.start_offset,
                end_offset=body.end_offset,
                rects=body.rects,
            )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.patch("/annotations/{annotation_id}")
    async def update_annotation(annotation_id: str, body: AnnotationPatch, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.update_annotation(
                owner(request),
                annotation_id,
                page=body.page,
                quote=body.quote,
                translation=body.translation,
                note=body.note,
                start_offset=body.start_offset,
                end_offset=body.end_offset,
                rects=body.rects,
            )
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.delete("/annotations/{annotation_id}")
    async def delete_annotation(annotation_id: str, request: Request) -> dict[str, Any]:
        try:
            guard(request)
            return workspace_store.delete_annotation(owner(request), annotation_id)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    @router.post("/export")
    async def export_markdown(body: ExportBody, request: Request) -> dict[str, Any]:
        try:
            markdown = workspace_store.export_markdown(
                owner(request),
                body.scope,
                filename=body.filename,
                folder_id=body.folder_id,
                ids=body.ids,
                include_translation=body.include_translation,
                include_notes=body.include_notes,
                include_ai=body.include_ai,
                ai_comments=body.ai_comments,
                base_url=body.base_url,
            )
            return {"markdown": markdown, "scope": body.scope}
        except Exception as exc:  # noqa: BLE001
            raise _http_error(exc) from exc

    return router


__all__ = ["build_reader22_router"]