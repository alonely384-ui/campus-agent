"""Restore the local citation-graph endpoint over the public graph snapshot."""
from __future__ import annotations

import math
from collections import Counter, defaultdict

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse


def install_legacy_graph(app, svc, origin, snapshot):
    graph = snapshot.get("/graph", snapshot)
    nodes = [n for n in (graph.get("nodes") or []) if isinstance(n, dict) and n.get("id")]
    edges = [e for e in (graph.get("edges") or []) if isinstance(e, dict)]

    def principal(request: Request):
        user = svc.principal_for_token(request.cookies.get("hj3_sid", ""))
        if not (user.user_id or user.is_anonymous_session):
            raise HTTPException(401, "请先登录")
        return user

    def compute_subgraph(filenames, nodes=nodes, edges=edges):
        wanted = set(filenames)
        selected = []
        for node in nodes:
            copies = {str(x) for x in (node.get("copies") or [])}
            keys = copies | {str(node.get("id") or ""), str(node.get("arxiv_id") or "")}
            if wanted & keys:
                selected.append(node)
        if len(selected) < 2:
            return None
        ids = {str(n["id"]) for n in selected}
        subedges = [e for e in edges if str(e.get("source")) in ids and str(e.get("target")) in ids]
        out_deg, in_deg = Counter(), Counter()
        incoming = defaultdict(list)
        outgoing = defaultdict(list)
        for edge in subedges:
            source, target = str(edge["source"]), str(edge["target"])
            out_deg[source] += 1
            in_deg[target] += 1
            outgoing[source].append(target)
            incoming[target].append(source)
        n = len(selected)
        pagerank = {str(node["id"]): 1.0 / n for node in selected}
        damping = 0.85
        for _ in range(30):
            sinks = sum(pagerank[i] for i in ids if out_deg[i] == 0)
            new = {}
            for i in ids:
                rank = (1.0 - damping) / n
                rank += damping * (sinks / n + sum(pagerank[src] / out_deg[src] for src in incoming[i]))
                new[i] = rank
            pagerank = new
        # Cornerstone is the highest in-batch cited paper; role names match atlas.js.
        order = sorted(ids, key=lambda i: (in_deg[i], pagerank[i], str(i)), reverse=True)
        base_id = order[0] if order and in_deg[order[0]] >= 2 else ""
        depth = {}
        if base_id:
            queue = [base_id]
            depth[base_id] = 0
            for current in queue:
                for neighbor in list(incoming[current]) + list(outgoing[current]):
                    if neighbor not in depth:
                        depth[neighbor] = depth[current] + 1
                        queue.append(neighbor)
        out_nodes = []
        out_edges = [{**{k:e[k] for k in ("reference_page","reference_title","source_file","kind") if k in e}, "source": str(e["source"]), "target": str(e["target"]),
                      "match_method": e.get("match_method", "")} for e in subedges]
        for node in selected:
            nid = str(node["id"])
            if nid == base_id:
                role = "cornerstone"
            elif in_deg[nid] == 0 and out_deg[nid] == 0:
                role = "isolated"
            elif out_deg[nid] >= max(2, n // 3) and in_deg[nid] <= 1:
                role = "hub"
            elif in_deg[nid] <= 1 and out_deg[nid] >= 1:
                role = "derivative"
            else:
                role = "middle"
            out_nodes.append({**node, "cites": out_deg[nid], "cited_by": in_deg[nid],
                              "pagerank": round(pagerank[nid], 8),
                              "betweenness": 0.0,
                              "role": role, "depth": depth.get(nid),
                              "cornerstone": nid == base_id})
        return {"nodes": out_nodes, "edges": out_edges,
                "summary": {"nodes": len(out_nodes), "edges": len(out_edges),
                            "cornerstone_id": base_id, "scope": "local_batch"}}

    @app.post("/graph/local")
    def graph_local(request: Request, body: dict):
        principal(request)
        raw = body.get("filenames") or []
        if not isinstance(raw, list):
            return JSONResponse({"detail": "filenames 必须是论文文件名列表"}, status_code=422)
        filenames = [str(x).strip() for x in raw if str(x).strip()]
        if not 2 <= len(filenames) <= 20:
            return JSONResponse({"detail": "局域图谱需要选择 2–20 篇论文"}, status_code=422)
        result = compute_subgraph(filenames)
        if not result:
            return JSONResponse({"detail": "所选论文不足以构建局域图谱"}, status_code=422)
        return result

    @app.post("/graph/local/upload")
    async def graph_local_upload(request: Request):
        from starlette.concurrency import run_in_threadpool
        from batch_graph import extract, inspect_pdf
        from pdf_documents import MAX_PDF_BYTES
        user=principal(request)
        if not user.user_id or user.is_guest or request.headers.get("origin") != origin:
            raise HTTPException(403,"请登录后从本站上传")
        length=request.headers.get("content-length","")
        if not length.isdigit() or int(length)>96*1024**2:
            raise HTTPException(413,"请将本批请求控制在 96 MiB 内")
        async with lock:
            async with request.form(max_files=20,max_fields=1) as form:
                files=form.getlist("files")
                if not 2<=len(files)<=20:
                    raise HTTPException(422,"请选择 2–20 篇 PDF")
                entries=[]
                names=set()
                for file in files:
                    name=getattr(file,"filename","") or ""
                    if not name.lower().endswith(".pdf") or len(name)>255 or name in names:
                        raise HTTPException(422,"请输入文件名不同的 PDF")
                    names.add(name)
                    if file.size>MAX_PDF_BYTES:
                        raise HTTPException(413,"单篇上限 32 MiB")
                    entries.append(await run_in_threadpool(inspect_pdf,name,await file.read()))
            batch,confirmed,pending=await run_in_threadpool(extract,entries)
            result=compute_subgraph(names,batch,confirmed)
            result["pending"]=pending
            return result

    import asyncio
    lock=asyncio.Semaphore(1)
