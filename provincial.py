"""Adapt the provincial release to V3 sessions, document IDs and the shared call ledger."""
import sqlite3
from contextlib import closing
from datetime import datetime,timezone
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse, Response
from starlette.concurrency import run_in_threadpool

from provincial_rank import rerank_with_feedback

ROOT = Path(__file__).parent
OLD = "http://127.0.0.1:8000"
CARDS = json.loads((ROOT/"provincial_cards.json").read_text("utf8"))
OVERVIEW = re.compile(r"主旨|主题|摘要|概述|讲了什么|讲什么|主要内容|研究问题|研究目标|贡献|方法|结论|局限|总结|概括|大意|介绍|讲的什么|说了什么|summari[sz]|summary|abstract|overview|contribution|method",re.I)
GENERAL = re.compile(r"^(请问|请|帮我|给我|简单|简要|大概|用中文|一下|一句话|能否|能不能|这篇|这份|这个|该篇|该|本文|论文|文章|文献|它|的|里|都|主要|内容|讲|讲述|研究|说|了|什么|是|有|哪些|怎么|做|总结|概述|摘要|概括|介绍|大意|主旨|主题|下|呢|吗|[，。？！,.!?\s])+$")
GREETING = re.compile(r"(?:你好[呀啊哇]?|您好|嗨|哈喽|在吗|hello|hi|hey)[！!？?。，,. ]*",re.I)


def query_terms(question):
    aliases = {"注意力":"attention", "训练":"training", "参数":"parameters", "作者":"authors",
               "数据集":"dataset", "实验":"experiments", "翻译":"translation", "局限":"limitations",
               "多头":"multi-head", "编码器":"encoder", "解码器":"decoder", "结果":"results"}
    return " ".join([question]+[v for k,v in aliases.items() if k in question]+
                    (["摘要 abstract introduction"] if OVERVIEW.search(question) else []))


def card_for(path):
    with path.open("rb") as pdf:
        return CARDS.get(hashlib.file_digest(pdf, "sha256").hexdigest())


def summary(card, chunks):
    first = [c for c in chunks if c["page"] == 1]
    if not first or not card.get("method") or "未提及" in card["method"]:
        return None
    # Only bind a stored summary when its abstract can also be found in the active first page.
    import unicodedata
    def norm(text):
        return re.sub(r"[\W_]+","",unicodedata.normalize("NFKC",text).lower())
    abstract = norm(card.get("abstract") or "")
    if len(abstract)<45 or not any(abstract[:45] in norm(c["quote"]) for c in first):
        return None
    first.sort(key=lambda c:abstract[:45] not in norm(c["quote"]))
    excerpt = first[0]["quote"]
    heading = re.search(r"\babstract\b",excerpt,re.I)
    if heading and abstract[:45] in norm(excerpt[heading.end():]):
        excerpt = excerpt[heading.end():].lstrip(" \r\n:—-")
    evidence = [dict(page=1,quote=excerpt,id="E1",channels=["首页摘要"])]
    points = [str(p) for p in (card.get("contributions") or []) if p and "未提及" not in p]
    basis = "\n".join("• "+p for p in points[:3]) or card.get("problem") or card["method"]
    return ("【结论】"+card["method"]+"（PDF 第 1 页）\n\n【依据】"+basis+
            "\n\n【局限】以上概述来自首页摘要，具体实验条件与结果需结合正文核对。"
            "\n\n【下一步】可以继续问：作者如何验证这个方法？", evidence)


async def single_response(body, path, entry, owner, previous, store, event, extract, *, allow_remote=True):
    q = body.question.strip()
    if GREETING.fullmatch(q):
        async def greet():
            yield event("delta",dict(text="你好！可以问我这篇论文讲了什么，或让我解释某个方法、找出实验依据。"))
            yield event("done",dict(greeting=True))
        return StreamingResponse(greet(),media_type="text/event-stream")
    if not entry or len(q)>2000:
        return None
    card = await run_in_threadpool(card_for, path)
    if not card:
        return None
    source = card["source"]
    if len(q)<100 and GENERAL.fullmatch(q) and OVERVIEW.search(q):
        selected = summary(card, await run_in_threadpool(extract,path))
        if selected:
            answer, items = selected
            if not body.preview_only:
                def remember():
                    with closing(sqlite3.connect(store.path)) as conn,conn:
                        conn.execute("DELETE FROM study_calls WHERE owner=? AND document_id=? AND status='card'",(owner,body.document_id))
                        conn.execute("INSERT INTO study_calls(id,owner,document_id,day,status,question,answer,evidence,created_at) VALUES(lower(hex(randomblob(16))),?,?,'','card',?,?,?,?)",
                            (owner,body.document_id,q,answer,json.dumps(items,ensure_ascii=False),datetime.now(timezone.utc).isoformat()))
                await run_in_threadpool(remember)
            async def cached():
                yield event("meta",dict(retrieval_mode="paper_card"))
                yield event("delta",dict(text=answer))
                yield event("evidence",dict(document_id=body.document_id,items=items))
                yield event("done",dict(cached=True))
            return StreamingResponse(cached(),media_type="text/event-stream")
    if body.preview_only:
        raise HTTPException(409,"此问题需要模型研读")
    if not allow_remote:
        return None
    history = []
    for row in previous[-3:]:
        history.extend([dict(role="user",content=row["question"]),dict(role="assistant",content=row["answer"][:4000])])
    payload = dict(message=q,source=source,history=history,use_dense=body.use_dense)
    async def stream():
        call = None
        answer, evidence, status = "", [], "failed"
        try:
            call = store.reserve(owner,body.document_id,q,[])
            yield event("meta",dict(retrieval_mode="provincial"))
            async with httpx.AsyncClient(timeout=httpx.Timeout(85,connect=4),trust_env=False) as client:
                async with client.stream("POST",OLD+"/chat/stream",json=payload) as resp:
                    resp.raise_for_status()
                    async for line in resp.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        row = json.loads(line[5:])
                        kind = row.get("type")
                        if kind == "answer_delta":
                            piece = row.get("text") or ""
                            answer += piece
                            yield event("delta",dict(text=piece))
                        elif kind == "evidence":
                            for item in row.get("items",[]):
                                if item.get("source") != source or not isinstance(item.get("page"),int):
                                    continue
                                evidence.append(dict(id=f"E{len(evidence)+1}",page=item["page"],
                                                     quote=item.get("text","")[:1800],channels=item.get("channels",[])))
                            yield event("evidence",dict(document_id=body.document_id,items=evidence))
                        elif kind == "roles":
                            yield event("roles",dict(items=row.get("items",[])))
                        elif kind == "status":
                            yield event("status",dict(text=row.get("text","")))
                        elif kind == "error":
                            raise ValueError("legacy service error")
                        elif kind == "done":
                            if not answer.strip():
                                raise ValueError("empty answer")
                            with closing(sqlite3.connect(store.path)) as conn,conn:
                                conn.execute("UPDATE study_calls SET evidence=? WHERE id=? AND owner=?",
                                             (json.dumps(evidence,ensure_ascii=False),call,owner))
                            status = "completed"
                            store.finish(call,status,answer,{})
                            yield event("done",dict(document_id=body.document_id))
                            return
            raise ValueError("interrupted")
        except HTTPException as exc:
            yield event("error",dict(message=exc.detail))
        except (httpx.HTTPError,ValueError,KeyError,TypeError):
            yield event("error",dict(message="研读服务暂时没有返回完整结果，请重试。"))
        finally:
            if call and status!="completed":
                store.finish(call,"failed",answer,{},"provincial_interrupted")
    return StreamingResponse(stream(), media_type="text/event-stream",headers={"X-Accel-Buffering":"no","Cache-Control":"no-store"})


async def old_json(path, params=None, method="GET"):
    async with httpx.AsyncClient(timeout=httpx.Timeout(70,connect=5),trust_env=False) as client:
        r = await client.request(method,OLD+path,params=params)
        r.raise_for_status()
        return r.json()


def install_discovery(app, principal, nonce, discover):
    def access(request,write=False):
        user=principal(request)
        if not (user.user_id or user.is_anonymous_session):
            raise HTTPException(401,"请登录")
        if write and not discover["owner_for"](request,write=True):
            raise HTTPException(403,"请登录注册账户后操作")

    async def metered(request, label, route, params, method="GET"):
        ledger=app.state.prov_study
        call=await run_in_threadpool(ledger.reserve,principal(request).user_id,"discovery",label,[])
        status="failed"
        try:
            result=await old_json(route,params,method)
            status="completed"
            return result
        finally:
            ledger.finish(call,status,"",{})

    @app.get("/provincial/recommendations")
    async def recommendations(request:Request):
        access(request)
        try:
            data=await old_json("/recommendations",{"user":"v3_public"})
        except (httpx.HTTPError,ValueError):
            data=json.loads((ROOT/"provincial_feed.json").read_text("utf8"))
            data["offline"]=True
        discover["decorate"](data,discover["owner_for"](request))
        items=rerank_with_feedback(data.get("items",[]),{i.get("key"):i.get("feedback","") for i in data.get("items",[])})
        for item in items:
            for field in ("url","github"):
                if not str(item.get(field) or "").startswith("https://"):
                    item[field]=""
        return {"items":items,"updated_at":data.get("updated_at"),"offline":bool(data.get("offline"))}

    @app.get("/provincial/schedule")
    async def schedule(request:Request):
        access(request)
        try:
            return await old_json("/recommendations/schedule")
        except (httpx.HTTPError,ValueError):
            return {"mode":"off"}

    @app.post("/provincial/refresh")
    async def refresh(request:Request,body:dict):
        access(request,True)
        if getattr(principal(request),"role","") not in ("owner","admin"):
            raise HTTPException(403,"全库刷新仅管理员可用，已保留上次推荐。")
        params={"period":"weekly" if body.get("period")=="weekly" else "daily","max_papers":6,"user":"v3_public"}
        try:
            await metered(request,"推荐刷新","/recommendations/refresh",params,"POST")
        except (httpx.HTTPError,ValueError):
            raise HTTPException(503,"旧服务暂不能刷新，请先浏览已有推荐。")
        return {"ok":True}

    @app.post("/provincial/references")
    async def references(request:Request,body:dict):
        access(request,True)
        entry=next((r for r in app.state.public_manifest.values() if r["filename"]==body.get("paper")),None)
        if not entry:
            raise HTTPException(404,"请重新选择公开论文")
        card=await run_in_threadpool(card_for,Path(entry["path"]))
        if not card:
            raise HTTPException(404,"此版本暂无旧版参考文献索引")
        try:
            params={"limit":max(1,min(20,int(body.get("limit",5)))),"min_cites":max(1,min(30,int(body.get("min_cites",2))))}
            return await metered(request,"参考推荐","/paper/"+quote(card["source"],safe="")+"/references/plan",params)
        except (httpx.HTTPError,ValueError,TypeError):
            raise HTTPException(503,"暂时无法获取推荐，请稍后再试")

    @app.post("/provincial/pdf")
    async def download(request:Request,body:dict):
        access(request,True)
        query=str(body.get("query") or "").strip()[:250]
        if not query:
            raise HTTPException(422,"请输入标题或 arXiv 编号")
        pattern=r"\d{4}\.\d{4,5}(?:v\d+)?"
        try:
            async with httpx.AsyncClient(timeout=28,trust_env=False) as client:
                match=re.fullmatch(r"(?:https://arxiv.org/(?:abs|pdf)/)?("+pattern+r")(?:\.pdf)?",query)
                if match:
                    arxiv=match[1]
                else:
                    res=await client.get("https://export.arxiv.org/api/query",params={"search_query":'ti:"'+query+'"',"max_results":1})
                    res.raise_for_status()
                    arxiv=ElementTree.fromstring(res.content).findtext("{*}entry/{*}id","").split("/")[-1]
                if not re.fullmatch(pattern,arxiv):
                    raise HTTPException(404,"没有找到对应论文，请使用 arXiv 编号")
                async with client.stream("GET","https://arxiv.org/pdf/"+arxiv) as res:
                    res.raise_for_status()
                    buf=bytearray()
                    async for chunk in res.aiter_bytes():
                        buf.extend(chunk)
                        if len(buf)>20*1024*1024:
                            raise HTTPException(413,"文件超过 20 MiB")
                if not buf.startswith(b"%PDF-"):
                    raise ValueError("not PDF")
                return Response(bytes(buf),media_type="application/pdf",headers={"X-Arxiv":arxiv})
        except (httpx.HTTPError,ValueError,ElementTree.ParseError):
            raise HTTPException(502,"arXiv 暂时不可用，请稍后重试或从文献库上传")
