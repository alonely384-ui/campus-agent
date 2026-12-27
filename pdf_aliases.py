"""Integrate document routes and the reading frontend's compatibility aliases."""
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException, Request
from pdf_documents import create_pdf_router


def install_pdf_routes(app, service, origin):
    storage = Path(os.environ["HJ_STORAGE"]).resolve()
    manifest_path = os.environ.get("HJ_PUBLIC_FILES")
    public = json.loads(Path(manifest_path).read_text("utf-8")) if manifest_path else {}
    if not isinstance(public, dict):
        raise ValueError("HJ_PUBLIC_FILES must contain a key-to-metadata JSON object")
    paths = {key: row["path"] for key, row in public.items()}
    router = create_pdf_router(service, origin=origin, public_files=paths)
    app.include_router(router)
    routes = {route.path: route.endpoint for route in router.routes}
    app.add_api_route("/files/{document_id}/pdf", routes["/documents/{document_id}/download"], methods=["GET"])
    app.add_api_route("/files/public/{key}/pdf", routes["/documents/public/{key}/download"], methods=["GET"])

    @app.get("/papers/files/public")
    def accessible_files(request: Request):
        principal = service.principal_for_token(request.cookies.get("hj3_sid"))
        if not principal.user_id and not principal.is_anonymous_session:
            raise HTTPException(401, "请登录")
        rows = []
        for key, item in public.items():
            if not Path(item["path"]).is_file():
                continue
            rows.append({"id": "public/" + key, "filename": item.get("filename", key + ".pdf"),
                         "title": item.get("title", key), "public": True})
        if principal.user_id and not principal.is_guest:
            with closing(sqlite3.connect(storage / "reader2-documents.sqlite3")) as conn:
                records = conn.execute("SELECT id,filename,pages,size,created_at FROM reader2_documents WHERE owner=? ORDER BY created_at DESC,id", (principal.user_id,)).fetchall()
            for key, name, pages, size, created in records:
                rows.append({"id": key, "filename": key + ".pdf", "title": name,
                             "original_filename": name, "pages": pages, "size": size,
                             "created_at": created, "public": False})
        return {"files": rows}
