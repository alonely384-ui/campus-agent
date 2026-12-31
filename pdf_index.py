"""Private PDF text index. Original bytes and PDF page numbering never change."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import unicodedata

import pymupdf

_slots = threading.BoundedSemaphore(1)


def fingerprint(path, filename):
    with pymupdf.open(path, filetype="pdf") as pdf:
        first = pdf[0].get_text()
        sample = " ".join(pdf[i].get_text()[:5000] for i in range(min(4, len(pdf))))
        blank = [i for i, page in enumerate(pdf) if not page.get_text().strip() and page.get_images()]
    match = re.search(r"(?i)(?:arxiv:\s*|^)(\d{4}\.\d{4,5})(v\d+)?", first + "\n") or re.match(
        r"(\d{4}\.\d{4,5})(v\d+)?", filename, re.I)
    words = re.findall(r"\w+", unicodedata.normalize("NFKC", sample).casefold())
    shingles = {" ".join(words[i:i+4]) for i in range(len(words)-3)}
    return {"paper": match[1] if match else "", "version": (match[2] or "") if match else "",
            "signature": sorted({hashlib.blake2s(x.encode(), digest_size=6).hexdigest()
                                 for x in shingles})[:256], "blank": blank}


def related(a, b):
    left, right = set(a["signature"]), set(b["signature"])
    score = len(left & right) / max(1, len(left | right))
    same_id = a["paper"] and a["paper"] == b["paper"]
    if same_id or (min(len(left), len(right)) >= 50 and score >= 0.48):
        return {"kind": "same_arxiv" if same_id else "similar_text", "similarity": round(score, 3)}


def cachefile(path):
    return Path(path).with_suffix(".ocr.json")


def read_index(path, digest=None):
    cache = cachefile(path)
    if cache.parent.name != "reader2-pdfs" or not cache.is_file() or cache.is_symlink():
        return {}
    try:
        obj = json.loads(cache.read_text("utf8"))
        if obj["digest"] == (digest or hashlib.sha256(Path(path).read_bytes()).hexdigest()):
            return obj["pages"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {}


def recognize(path, indices, digest):
    if not indices:
        return "native"
    cache = read_index(path, digest)
    if cache and all(str(i) in cache for i in indices):
        return "indexed"
    directory = os.getenv("TESSDATA_PREFIX")
    if not directory:
        return "not_configured"
    if len(indices) > 60:
        return "page_limit"
    if not _slots.acquire(blocking=False):
        return "busy"
    try:
        with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
            out = Path(tmp) / "result"
            try:
                subprocess.run([sys.executable, str(Path(__file__).resolve()), str(path),
                                json.dumps(indices), digest, str(out)], check=True, timeout=100,
                               stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
                if out.stat().st_size > 32 * 1024**2:
                    return "too_large"
                os.replace(out, cachefile(path))
                pages = read_index(path,digest)
                if not pages:
                    return "no_text"
                return "indexed" if all(str(i) in pages for i in indices) else "partial"
            except (OSError, subprocess.SubprocessError):
                return "failed"
    finally:
        _slots.release()


if __name__ == "__main__":
    _, source, indices, digest, output = sys.argv
    pages = {}
    with pymupdf.open(source) as pdf:
        for i in json.loads(indices):
            page = pdf[i]
            if page.rect.get_area() > 2000000:
                raise ValueError("page too large")
            tp = page.get_textpage_ocr(full=True, dpi=150, language=os.getenv("HJ_OCR_LANG", "eng"),
                                       tessdata=os.environ["TESSDATA_PREFIX"])
            text = tp.extractText().strip()
            if text:
                pages[str(i)] = {"text": text, "words": tp.extractWORDS()}
    Path(output).write_text(json.dumps({"digest": digest, "pages": pages}, ensure_ascii=False), "utf8")
