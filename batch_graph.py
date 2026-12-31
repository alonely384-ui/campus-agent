"""Batch-local reference extraction. No resolver, network or cross-user cache."""
from collections import Counter
import re
import unicodedata
import pymupdf
from fastapi import HTTPException

ARXIV = re.compile(r"(?<![\d.])(\d{4}\.\d{4,5})(?:v\d+)?(?!\d)")
START = re.compile(r"(?im)^\s*(?:\d+\.?\s+)?(?:references|bibliography|参考文献)\s*$")
END = re.compile(r"(?im)^\s*(?:appendix(?:\s+\w+)?|[A-Z]\.?\s+(?:supplementary|additional|appendix|implementation)\b.*)\s*$")


def norm(s):
    return "".join(c for c in unicodedata.normalize("NFKC", s).casefold() if c.isalnum())


def title_of(doc):
    title = (doc.metadata or {}).get("title","").strip()
    if len(title) > 14 and not title.lower().startswith(("microsoft","untitled","proceedings")):
        return title[:240]
    spans = [s for block in doc[0].get_text("dict",flags=0)["blocks"] for line in block.get("lines",[])
             if line["dir"][0] > .9 for s in line["spans"]
             if s["bbox"][1] < doc[0].rect.height*.45 and s["text"].strip()]
    size = max((s["size"] for s in spans),default=0)
    return " ".join("".join(s["text"] for s in line["spans"] if s["size"]>=size*.72).strip()
                    for block in doc[0].get_text("dict",flags=0)["blocks"] for line in block.get("lines",[])
                    if line["dir"][0]>.9 and line["bbox"][1]<doc[0].rect.height*.45).strip()[:240]


def inspect_pdf(filename, raw):
    try:
        with pymupdf.open(stream=raw,filetype="pdf") as doc:
            if doc.needs_pass or not 1 <= len(doc) <= 600:
                raise ValueError()
            pages = []
            length = 0
            for page in doc:
                text = page.get_text()
                length += len(text)
                if length > 2400000:
                    raise ValueError()
                pages.append(text)
            title = title_of(doc)
    except Exception as exc:
        raise HTTPException(422,"PDF 损坏、已加密或超出建图上限") from exc
    if not any(s.strip() for s in pages):
        raise HTTPException(422,"批内含无文本层 PDF，请先 OCR")
    return filename,title,pages


def extract(entries):
    nodes, refs = [], []
    for i,(name,title,pages) in enumerate(entries):
        arxiv = re.search(r"(?i)arxiv:\s*(\d{4}\.\d{4,5})",pages[0]) or ARXIV.match(name)
        nodes.append(dict(id=str(i),title=title or name,copies=[name],arxiv_id=arxiv[1] if arxiv else ""))
        started = False
        for number, page in enumerate(pages,1):
            if not started:
                heading = START.search(page)
                if not heading:
                    continue
                started = True
                page = page[heading.end():]
            stop = END.search(page)
            if stop:
                page = page[:stop.start()]
            if page.strip():
                refs.append((str(i),number,page))
            if stop:
                break
    titles = [norm(e[1]) for e in entries]
    counts = Counter(titles)
    ids = Counter(n["arxiv_id"] for n in nodes)
    found = {}
    for source,number,page in refs:
        normalized = norm(page)
        codes = {m[1]:m.start() for m in ARXIV.finditer(page)}
        for j,target in enumerate(nodes):
            key = (source,str(j))
            if key[0]==key[1]:
                continue
            title,code = titles[j],target["arxiv_id"]
            if code in codes and ids[code]==1:
                method,pos = "arxiv",codes[code]
            elif len(title)>=16 and counts[title]==1 and title in normalized:
                method,pos = "title_exact",normalized.index(title)
            else:
                tokens = set(re.findall(r"[a-z]{4,}",target["title"].lower()))
                if len(tokens)<5 or key in found:
                    continue
                hits = [m.start() for m in re.finditer(r"[a-z]{4,}",page.lower()) if m[0] in tokens]
                pos = next((p for p in hits[:50] if len(tokens.intersection(
                    re.findall(r"[a-z]{4,}",page[p:p+155].lower()))) >= max(5, .85*len(tokens))), None)
                if pos is None:
                    continue
                method = "title_fuzzy"
            if key in found and found[key]["match_method"] != "title_fuzzy":
                continue
            if method=="title_exact":
                # Map normalized offsets back to the original reference page.
                length = 0
                for offset,c in enumerate(page):
                    length += len(norm(c))
                    if length > pos:
                        pos=offset
                        break
            found[key]=dict(source=source,target=str(j),match_method=method,
                source_file=entries[int(source)][0],reference_page=number,
                reference_title=page[max(0,pos-95):pos+220].strip(),kind="bibliography")
    return nodes,[e for e in found.values() if e["match_method"]!="title_fuzzy"],[
        e for e in found.values() if e["match_method"]=="title_fuzzy"]
