"""Restore legacy read-only probes and PDF preview over current account-owned storage."""
import hashlib,json,os,re,sqlite3
from pathlib import Path
from contextlib import closing
from fastapi import Request,HTTPException
from fastapi.responses import Response
import pymupdf

# Keep the legacy reader's one-based page lists. Only inspect the text layer.
_CAPTION = re.compile(
    r"^(table|fig(?:ure)?\.?|表|图)\s*([A-Z]?\d+(?:[.\-]\d+)*|[IVXLCDM]+|[一二三四五六七八九十]+)"
    r"(?=[\s.:：|—\-]|[\u4e00-\u9fff]|$)(.*)$", re.I)
_MATH = re.compile(r"[∑∏∫√∇≈≡≤≥≠∈∝∞]|[=＋+×÷−]\s*[\w(√]|[α-ωΑ-Ω]\s*[₀-₉²³^_]")


def _formula_line(text):
    if not 2 <= len(text) <= 160 or not _MATH.search(text):
        return False
    if len(re.findall(r"[A-Za-z]{2,}", text)) >= 8 or len(re.findall(r"[一-鿿]", text)) > 5:
        return False
    if re.search(r"https?://|\b\w+@|\b(?:the|with|and|our|we|using|from|for|of)\b", text, re.I):
        return False
    return bool(re.search(r"[=∑∏∫√∇≈≡≤≥≠∈∝∞]", text) or
                re.search(r"\b[a-zA-Zα-ω]\s*[＋+×÷−]\s*\w", text))


def _reading_lists(pdf):
    tables, figures, formulas, samples = [], [], [], []
    seen = set()
    for number, page in enumerate(pdf, 1):
        lines = [line.strip() for line in page.get_text("text").splitlines() if line.strip()]
        hits = []
        for i, line in enumerate(lines):
            match = _CAPTION.match(line)
            if not match:
                if _formula_line(line):
                    hits.append(line)
                continue
            kind, label, rest = match.groups()
            caption = rest.strip().lstrip(".:：|—- ").strip()
            if not caption and i+1 < len(lines):
                caption = lines[i+1]
            if not caption or len(caption) > 200 or caption.startswith(("所示","显示","给出","中","的","为","可见")):
                continue
            if caption[0].islower() and not rest.strip().startswith((":", "：")):
                continue
            is_table = kind.lower() in ("table", "表")
            key = (is_table, label, number)
            if key not in seen:
                seen.add(key)
                (tables if is_table else figures).append(dict(number=label, caption=caption[:100], page=number))
        if hits:
            formulas.append(dict(page=number, count=len(hits)))
            samples.append(dict(page=number, snippet=hits[0][:80]))
    return dict(tables=tables, figures=figures, formula_pages=formulas, formula_samples=samples)


def install_legacy_read(app,svc,origin):
    storage=Path(os.environ["HJ_STORAGE"])
    configured=os.environ.get("HJ_PUBLIC_FILES")
    manifest=json.loads(Path(configured).read_text("utf8")) if configured else {}
    def user(r):
        u=svc.principal_for_token(r.cookies.get("hj3_sid"))
        if not (u.user_id or u.is_anonymous_session):raise HTTPException(401,"请登录")
        return u
    def resolve(filename,r):
        u=user(r)
        for row in manifest.values():
            if filename==row["filename"]:
                path=Path(row["path"])
                if path.is_file() and not path.is_symlink():return path,row
        key=filename.removesuffix(".pdf")
        if re.fullmatch(r"[a-f0-9]{32}",key) and u.user_id and not u.is_guest:
            with closing(sqlite3.connect(storage/"reader2-documents.sqlite3")) as db:
                row=db.execute("select filename from reader2_documents where id=? and owner=?",(key,u.user_id)).fetchone()
            path=storage/"reader2-pdfs"/(key+".pdf")
            if row and path.is_file() and not path.is_symlink():return path,{"title":row[0]}
        raise HTTPException(404,"未找到有权阅读的原文")
    @app.get("/health")
    def health():return {"status":"ok","version":"v3-restore"}
    @app.get("/account18/me")
    def me(r:Request):
        u=user(r)
        return dict(u.to_dict(),authenticated=bool(u.user_id),is_guest=u.is_guest,has_session=True,
            csrf_token=hashlib.sha256(("v3-write:"+r.cookies.get("hj3_sid","")).encode()).hexdigest())
    @app.get("/papers/capabilities")
    def caps(r:Request):
        u=user(r)
        can_upload=bool(u.user_id and not u.is_guest)
        return dict(runtime="public",user_role=u.role,can_upload=can_upload,can_delete=False,
            can_manage_versions=False,trash_enabled=False,max_file_mb=32,max_batch_files=5,
            personal_upload_url="/v3/ui/reading.html#upload")
    @app.get("/papers/ocr-status")
    def ocr(r:Request):
        user(r)
        configured=bool(os.environ.get("TESSDATA_PREFIX"))
        return {"enabled":configured,"jobs":{},"message":"上传时识别无文本图像页（最多60页）" if configured else "未配置本地 OCR 语言包；扫描件暂不能检索"}
    @app.get("/local-study/status")
    def local(r:Request):
        user(r)
        # The public release has no local inference provider configured.
        return {"available":False,"model":"","execution":"local","cloud_calls":0,
                "message":"当前服务器未配置本地模型，请使用智能研读"}
    @app.get("/account18/library")
    def library(r:Request):
        u=user(r);items=[]
        if u.user_id and not u.is_guest:
            with closing(sqlite3.connect(storage/"reader2-documents.sqlite3")) as db:
                rows=db.execute("select id,filename,pages,size,created_at from reader2_documents where owner=? order by created_at desc",(u.user_id,)).fetchall()
            for key,name,pages,size,created in rows:
                items.append(dict(id=key,document_id=key,filename=key+".pdf",title=name,pages=pages,size=size,created_at=created,
                    reader_url="/v3/ui/reader.html?paper="+key+".pdf"))
        return {"items":items,"total":len(items)}
    @app.get("/account18/temporary")
    def temporary(r:Request):
        user(r)
        return {"items":[],"total":0,"enabled":False}
    @app.get("/paper/{filename}/page/{page_no}/preview")
    def preview(filename:str,page_no:int,r:Request):
        path,_=resolve(filename,r)
        # Existing app/main.py preview algorithm, with current account scope.
        with pymupdf.open(path) as pdf:
            if not 1<=page_no<=len(pdf):raise HTTPException(404,"页码超出范围")
            page=pdf[page_no-1];rect=page.rect
            zoom=min(130/72,2000/max(rect.width,rect.height,1))
            image=page.get_pixmap(matrix=pymupdf.Matrix(zoom,zoom),alpha=False).tobytes("jpeg",jpg_quality=86)
            headers={"X-Page-Width":str(rect.width),"X-Page-Height":str(rect.height),"X-Page-Count":str(len(pdf))}
        return Response(image,media_type="image/jpeg",headers=headers)


    @app.get("/paper/{filename}/structure")
    def structure(filename:str,r:Request):
        path,row=resolve(filename,r)
        cached=Path(__file__).with_name("restored-metadata.json")
        metadata=json.loads(cached.read_text("utf8")).get(filename,{}) if cached.exists() else {}
        if metadata.get("sha256")!=hashlib.sha256(path.read_bytes()).hexdigest():
            metadata={}
        with pymupdf.open(path) as pdf:
            meta=metadata.get("structure",{})
            sections=[dict(number=str(s.get("number") or ""),title=str(s.get("title") or ""),level=int(s.get("level") or 1),page=int(s.get("page") or 0)+1)
                      for s in meta.get("sections",[]) if str(s.get("title") or "").strip() and 0<=int(s.get("page") or 0)<len(pdf)]
            if not sections:
                sections=[dict(number="",title=title,level=level,page=page) for level,title,page in pdf.get_toc() if 1<=page<=len(pdf)]
            return dict(filename=filename,title=meta.get("title") or row.get("title") or path.stem,
                        authors=meta.get("authors") or [],abstract=meta.get("abstract") or "",pages=len(pdf),
                        sections=sections,references={},**_reading_lists(pdf),
                        source="restored_parser_cache" if meta else "pdf_metadata")
    @app.get("/paper/{filename}/layout")
    def layout(filename:str,r:Request):
        path,_=resolve(filename,r)
        from legacy_layout import detect_layout
        return detect_layout(path)
    app.state.resolve_paper = resolve
    app.state.public_manifest = manifest
    app.state.storage = storage

