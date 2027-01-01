"""Bounded, evidence-only research workflow for Transformer follow-up work."""
import json
import re

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import StreamingResponse

from batch_graph import extract, START
from multi_scope import MultipleSelection

TOPICS = {
    "归一化位置与训练稳定性": r"pre[- ]?ln|post[- ]?ln|layer normali[sz]ation",
    "注意力的计算与显存效率": r"flashattention|io-aware|memory.efficient|sparse attention",
    "参数高效微调": r"low.rank adaptation|\blora\b|qlora",
    "预训练与迁移": r"pre.training|fine.tuning|transfer learning|bidirectional representations",
    "长上下文": r"long.context|long.range|long sequences",
    "模型规模与算力": r"scaling laws|power.law|scaling up",
}
ACTION = re.compile(r"\b(?:we|our|propose|introduce|present|show|demonstrate|improve|achieve|reduce|outperform|faster)\b",re.I)


def candidates(pool, focus, expanded):
    best = {}
    for src in pool:
        if not expanded and src["page"] > 2:
            continue
        text = START.split(src["quote"])[0]
        for part in re.split(r"(?<=[.!?])\s+(?=[A-Z])",text):
            if not 45 <= len(part) <= 510 or not ACTION.search(part):
                continue
            for name in focus:
                if not re.search(TOPICS[name],part,re.I):
                    continue
                score = 5*(src["page"]==1) + 3*bool(re.search(r"we (?:propose|introduce|present|show)",part,re.I))
                score += int("transformer" in part.lower())
                key = (src["document_id"],name)
                if key not in best or best[key][0]<score:
                    best[key]=(score,src["id"],part)
    return best


def links(scope):
    graph=[]
    entries=[(d.filename,d.filename,d.pages) for d in scope.documents]
    _,edges,_=extract(entries)
    for edge in edges:
        i,j=int(edge["source"]),int(edge["target"])
        graph.append({"from":scope.document_ids[i],"to":scope.document_ids[j],
                      "page":edge["reference_page"],"method":edge["match_method"]})
    return graph


def plan(guard,scope,question,proposed=None):
    from research_tools import route, execute
    task=proposed or route(question)
    specialized=not proposed and bool(re.search("transformer|注意力",question,re.I) and
                     re.search("改进方向|演进方向|^transformer$",question,re.I) and not task.graph)
    focus = [t for t in TOPICS if re.search(TOPICS[t],question,re.I) or
             any(k in question and k in t for k in ("归一化","显存","微调","迁移","上下文","规模","算力"))] or list(TOPICS)
    pool=guard.fulltext(scope)
    yield {"step":"任务规划 · "+("方向探索" if specialized else task.kind),
           "count":len(scope.documents),"windows":len(pool),"tool":"plan",
           "facets":focus if specialized else task.facets,"graph_requested":specialized or task.graph}
    # Preserve the original windows for verification. Search only body text.
    ends={}
    for doc in scope.documents:
        for page,text in enumerate(doc.pages,1):
            heading=START.search(text)
            if heading:
                ends[doc.document_id]=(page,heading.start())
                break
    body=[]
    for src in pool:
        end=ends.get(src["document_id"])
        if end and src["page"]>end[0]:
            continue
        if end and src["page"]==end[0]:
            pos=int(src["id"].rsplit(":",1)[1])
            doc=scope.documents[scope.document_ids.index(src["document_id"])]
            text=doc.pages[src["page"]-1][pos:min(pos+1200,end[1])].strip()
            if not text:
                continue
            src=dict(src,quote=text)
        body.append(src)
    if not specialized:
        yield from execute(guard,scope,task,pool,body,links)
        return
    best=candidates(body,focus,False)
    yield {"step":"检索摘要与引言","count":len(best)}
    graph=[]
    try:
        graph=links(scope)
        yield {"step":"核对文后引用","count":len(graph)}
    except (ValueError,RuntimeError,IndexError):
        yield {"step":"引用图谱不可用，仅使用原文证据","count":0}
    if not graph or len({k[0] for k in best}) < len(scope.documents):
        best=candidates(body,focus,True)
        yield {"step":"补搜全文一次","count":len(best)}
    selected=[]
    for doc in scope.documents:
        choices=sorted(((v,k[1]) for k,v in best.items() if k[0]==doc.document_id),reverse=True)
        used=set()
        for (_,identity,part),topic in choices:
            if part not in used and len(used)<2:
                selected.append((topic,identity,part))
                used.add(part)
    resolved={s["id"]:s for s in guard.resolve_citations(scope,[x[1] for x in selected],pool)}
    findings=[]
    for topic,key,excerpt in selected:
        source=resolved[key]
        if source["id"]!=key or excerpt not in source["quote"]:
            raise ValueError("原文版本不一致")
        findings.append(dict(source,quote=excerpt,topic=topic))
    findings.sort(key=lambda row:row["topic"])
    comparison=[]
    for topic in focus:
        rows=[r for r in findings if r["topic"]==topic]
        if len(rows)<2:
            continue
        polarity={bool(re.search(r"\b(?:not|never|fails?|worse|slower|cannot)\b",r["quote"],re.I)) for r in rows}
        comparison.append({"topic":topic,"count":len(rows),"mixed":len(polarity)>1})
    coverage={row["document_id"] for row in findings}
    yield {"step":"逐条回查原文","count":len(findings),"comparison":comparison,"findings":findings,"graph":graph,
           "missing":[d.filename for d in scope.documents if d.document_id not in coverage],
           "status":"insufficient" if len(coverage)<2 else "review",
           "warning":"按方向列出原文候选。文后引用不代表方法继承，跨实验结果不直接排名。","model_calls":0}


class ResearchSelection(MultipleSelection):
    model_planning: bool = False


def install(router,guard):
    @router.post("/research")
    async def research(body:ResearchSelection, request:Request):
        scope=await run_in_threadpool(guard.select,request,body.document_ids)
        question=(body.question or "").strip() or "Transformer"
        proposed, calls, label = None, 0, ""
        if body.model_planning:
            from research_planner import propose
            proposed, calls, label = await propose(guard,scope,question)
        async def stream():
            steps=plan(guard,scope,question,proposed)
            try:
                for _ in range(5):
                    if await request.is_disconnected():
                        return
                    item=await run_in_threadpool(next,steps,None)
                    if item is None:
                        break
                    if label and item.get("tool")=="plan":
                        tools = list(item["facets"])
                        if item["graph_requested"]:
                            tools.append("批内引用")
                        item["step"]=label+" · "+"、".join(tools)
                    if "findings" in item:
                        item.update(model_calls=calls, planner=label or "本地规划")
                    yield json.dumps(item,ensure_ascii=False)+"\n"
            except (HTTPException,ValueError,RuntimeError):
                yield json.dumps({"error":"证据未通过校验或任务不支持，请核对选文与主题。"},ensure_ascii=False)+"\n"
        return StreamingResponse(stream(), media_type="application/x-ndjson",headers={"X-Accel-Buffering":"no"})
