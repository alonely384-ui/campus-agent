"""Read-only study IDs for the server's public PDF allowlist."""
import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path

import pymupdf
from fastapi import HTTPException


def catalog():
    source = os.environ.get("HJ_PUBLIC_FILES")
    if not source:
        return {}
    snapshot = Path(__file__).with_name("public.json")
    papers = {}
    if snapshot.is_file():
        files = json.loads(snapshot.read_text("utf8"))["/papers/files"]["files"]
        papers = {r["filename"]:r for r in files if isinstance(r,dict) and r.get("filename")}
    result = {}
    for row in json.loads(Path(source).read_text("utf8")).values():
        name = row["filename"]
        if papers and name not in papers:
            continue
        key = hashlib.sha256(("public-study-v1:" + name).encode()).hexdigest()[:32]
        result[key] = (Path(row["path"]), name, papers.get(name,{}).get("title") or row.get("title") or name)
    return result


def checked(entry):
    path = entry[0]
    if path.is_symlink() or not path.is_file():
        raise HTTPException(404, "论文原文暂不可用")
    return path


@lru_cache(maxsize=128)
def _inspect(path, stamp, size):
    with pymupdf.open(path) as pdf:
        available = not pdf.needs_pass and any(page.get_text().strip() for page in pdf)
        return len(pdf), available


def rows(library):
    for doc_id, entry in library.items():
        try:
            path = checked(entry)
            stat = path.stat()
            count, ready = _inspect(path, stat.st_mtime_ns, stat.st_size)
        except (HTTPException, RuntimeError, ValueError, OSError):
            continue
        if ready:
            yield dict(document_id=doc_id, filename=entry[1], title=entry[2], reader_filename=entry[1],
                       pages=count, public=True, parse_status="ready", detail="")
