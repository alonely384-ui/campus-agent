"""Per-paper retrieval and resumable, metered INS12 report stages."""
from collections import defaultdict
from contextlib import closing
import json
import re
import sqlite3
import time

from fastapi import HTTPException

GROUP = 4
AXES = ("method approach architecture proposed 方法 架构",
        "experiments performance evaluation results dataset GPU memory cost 实验 结果",
        "limitations conclusion discussion future work 局限 结论")


def retrieve(items, goal):
    from legacy_rag_bridge import HybridIndex, chunks_from_dicts
    from paper_retrieval import Paper
    from provincial import query_terms

    lexical = HybridIndex(chunks_from_dicts(items))
    def hits(query):
        result = lexical.query(query, 4, use_dense=False, max_per_page=2)
        return [hit.chunk.index for hit in result.hits]

    topic = query_terms(goal[:900]) if goal.strip() else "research contributions"
    pools = [hits(topic)] + [hits(axis) for axis in AXES]
    last = next((i for i in reversed(range(len(items))) if re.search(
        r"(?im)^\s*(?:\d+\.?\s*)?(?:conclusions?|limitations?|discussion|future work|局限|结论)\s*$",
        items[i]["quote"])), None)
    order = [0] + ([last] if last is not None else [])
    order += [p[d] for d in range(4) for p in pools if d < len(p)]
    shortlist = [items[i] for i in list(dict.fromkeys(order))[:12]]
    query = (goal[:900] + " method results limitations").strip()
    paper = Paper(shortlist)
    ranked = paper.rank(query, limit=10, semantic_query=goal[:900] or query)
    rank = {c["id"]: i for i,c in enumerate(ranked)}
    chosen = [0]
    for pool in pools[1:]:
        candidates = [i for i in pool if i not in chosen and items[i]["id"] in rank]
        if candidates:
            chosen.append(min(candidates, key=lambda i: rank[items[i]["id"]]))
    if last is not None:
        chosen.append(last)
    by_id = {x["id"]: i for i,x in enumerate(items)}
    chosen += [by_id[x["id"]] for x in ranked] + order
    picked = [items[i] for i in list(dict.fromkeys(chosen))[:6]]
    return picked, dict(document_id=items[0]["document_id"], mode=paper.mode,
                        rerank=paper.rerank_status, candidates=len(shortlist), used=len(picked))


def batches(evidence, goal):
    groups = defaultdict(list)
    for e in evidence:
        groups[e["document_id"]].append(e)
    selected, stats = [], []
    for items in groups.values():
        picks, meta = retrieve(items,goal)
        selected.extend(picks)
        stats.append(meta)
    return selected, stats


def compact(evidence):
    return [{k:x[k] for k in ("id","document_id","page","quote")} for x in evidence]


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",",":"))



def checkpoint(path, owner, key, part=None, data=None, clear=False):
    with closing(sqlite3.connect(path,timeout=15)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS insight_parts(
            owner INTEGER, task TEXT, part INTEGER, created REAL, payload TEXT,
            PRIMARY KEY(owner,task,part))""")
        db.execute("DELETE FROM insight_parts WHERE created < ?",(time.time()-86400,))
        if clear:
            db.execute("DELETE FROM insight_parts WHERE owner=? AND task=?",(owner,key))
        elif data is not None:
            db.execute("INSERT INTO insight_parts VALUES(?,?,?,?,?)",
                       (owner,key,part,time.time(),encode(data)))
        else:
            return {n:json.loads(s) for n,s in db.execute(
                "SELECT part,payload FROM insight_parts WHERE owner=? AND task=?",(owner,key))}


def collect_ids(value):
    if isinstance(value,dict):
        for k,v in value.items():
            if k.endswith("evidence_ids") and isinstance(v,list):
                yield from (s for s in v if isinstance(s,str))
            else:
                yield from collect_ids(v)
    elif isinstance(value,list):
        for item in value:
            yield from collect_ids(item)


def validate_part(raw, docs, evidence):
    pool={x["id"]:x for x in evidence}
    wanted={d["document_id"] for d in docs}
    table=raw.get("comparison")
    if not isinstance(table,dict):
        raise ValueError("缺少方法对比")
    for kind,rows in (("plan",raw.get("reading_plan")),("table",table.get("rows")),
                      ("evolution",raw.get("evolution",[]))):
        if not isinstance(rows,list) or len(rows)>len(docs):
            raise ValueError("逐篇结构不完整")
        seen=set()
        for row in rows:
            if not isinstance(row,dict):
                raise ValueError("无效条目")
            doc=row.get("document_id")
            if not isinstance(doc,str) or doc not in wanted or doc in seen:
                raise ValueError("材料重复或越界")
            seen.add(doc)
            targets=row.get("focus") if kind=="plan" else [row]
            if not isinstance(targets,list) or not targets:
                raise ValueError("缺少阅读重点")
            for target in targets:
                ids=target.get("evidence_ids") if isinstance(target,dict) else None
                if not isinstance(ids,list) or not ids or any(
                    not isinstance(i,str) or i not in pool or pool[i]["document_id"]!=doc for i in ids
                ):
                    raise ValueError("引文缺失或来源不符")
                if kind=="plan":
                    pages={pool[i]["page"] for i in ids}
                    if len(pages)!=1:
                        raise ValueError("阅读重点需绑定单页")
                    target["page"]=pages.pop()
        if kind!="evolution" and seen!=wanted:
            raise ValueError("缺少部分论文的阅读任务或对比行")


def advance(store,budget,invoke,owner,body,key,docs,evidence,structure):
    """One request advances at most one model call. Caller owns the task lock."""
    parts=checkpoint(store.path,owner,key)
    groups=[docs[i:i+GROUP] for i in range(0,len(docs),GROUP)]
    task=dict(goal=body.goal,conditions=body.conditions.model_dump())
    for n,group in enumerate(groups):
        if n in parts:
            continue
        ids={d["document_id"] for d in group}
        selected,stats=batches([e for e in evidence if e["document_id"] in ids],body.goal)
        prompt=encode(dict(task=task,documents=group,selected_excerpts=compact(selected),
            instructions="只生成本组阅读路线、技术演进与对比。每篇各一条，focus只给一个问题并附同页证据ID。每个对比字段不超过60字。只看所给原文摘录，不能假设全文未报告。技术演进只填证据充分的文献。",
            output_schema={k:structure[k] for k in ("reading_plan","evolution","comparison")}))
        raw,cid,usage,answer=invoke(owner,body.project_id,selected,prompt,stage="group")
        try:
            validate_part(raw,group,selected)
            checkpoint(store.path,owner,key,n,dict(
                raw={k:raw.get(k,[]) for k in ("reading_plan","evolution","comparison")},
                ids=[x["id"] for x in selected],stats=stats,usage=usage,call_id=cid))
        except Exception as exc:
            budget.finish(cid,"failed","",usage,"invalid_batch")
            raise HTTPException(502,"本批未通过来源或结构核验，已完成的批次保留。可按原条件继续。") from exc
        budget.finish(cid,"completed",answer,usage)
        return dict(status="progress",completed=len(parts)+1,groups=len(groups),
                    papers=sum(len(g) for i,g in enumerate(groups) if i in parts or i==n),
                    total=len(docs),task_key=key)
    # Rebuild citations only from the current, re-authorized versions of the PDFs.
    index={x["id"]:x for x in evidence}
    picked=[index[k] for i in range(len(groups)) for k in parts[i]["ids"]]
    merged=dict(reading_plan=[],evolution=[],comparison={"rows":[]})
    for i in range(len(groups)):
        obj=parts[i]["raw"]
        for field in ("reading_plan","evolution"):
            merged[field].extend(obj[field])
        merged["comparison"]["rows"].extend(obj["comparison"]["rows"])
    used=set(collect_ids(merged))
    # Limit synthesis to three verbatim windows per paper, prioritizing cited spans.
    by_doc=defaultdict(list)
    for e in picked:
        by_doc[e["document_id"]].append(e)
    source=[e for group in by_doc.values() for e in sorted(group,key=lambda x:x["id"] not in used)[:3]]
    prompt=encode(dict(task=task,documents=docs,selected_excerpts=compact(source),
        instructions="仅按所给原文摘录生成跨论文概览和综述。平衡引用不同论文，明确实验条件和不足。不要重写逐篇阅读计划和表格。综述依次为研究背景、技术历程、技术路线、代表工作、比较争议、局限、作者未来方向。",
        output_schema={k:structure[k] for k in ("overview","review")}))
    raw,cid,usage,answer=invoke(owner,body.project_id,source,prompt,stage="summary")
    allowed={e["id"] for e in source}
    if (not isinstance(raw.get("overview"),dict) or not isinstance(raw.get("review"),dict)
        or not isinstance(raw["review"].get("sections"),list) or not raw["review"]["sections"]
        or not set(collect_ids(raw)) or not set(collect_ids(raw))<=allowed):
        budget.finish(cid,"failed","",usage,"invalid_summary")
        raise HTTPException(502,"汇总结构或引用无效，已保留所有逐篇结果。按原条件继续只重试汇总。")
    merged.update(overview=raw["overview"],review=raw["review"])
    meta=dict(groups=len(groups),summary_windows=len(source),
              retrieval=[s for i in range(len(groups)) for s in parts[i]["stats"]],
              call_ids=[parts[i]["call_id"] for i in range(len(groups))]+[cid])
    total={k:sum(v[k] if type(v.get(k)) is int else 0 for v in [usage]+[p["usage"] for p in parts.values()])
           for k in ("prompt_tokens","completion_tokens","total_tokens")}
    return merged,cid,usage,answer,picked,meta,total
