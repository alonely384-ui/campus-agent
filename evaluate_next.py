"""Offline by default. Fixed-pool four-arm model evaluation, no access to user data."""
import asyncio
import argparse
import contextvars
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import time
from contextlib import closing

import adjudicate
import dual_review
from cloud_study import StudyStore, _extract
from paper_retrieval import Paper
from deep_review import EvidenceItem, run_deep_review, _verify_claim, ClaimItem
from experiment_scope import claim_matches

ROOT=Path(__file__).parent
TITLES={"T":"Attention Is All You Need","L":"LoRA","Q":"QLoRA","A":"Study A","C":"Study C"}
FILES={"T":"1706.03762","L":"2106.09685","Q":"2305.14314"}
SCOPE={"D":"AC","M":"TL","B":"TL"}
PURE='只根据已有知识回答问题，不得编造材料。无依据返回空字符串。不使用工具。只输出 JSON {"answer":"简短答案，逐篇区分来源和条件"}。'
CLAIM_RULES=(ROOT/"evaluation/claims.txt").read_text("utf8")
trace=contextvars.ContextVar("calls")


def freeze(folder, dest):
    papers={}
    versions={}
    for key,stem in FILES.items():
        paths=sorted(folder.glob(stem+"*.pdf"),reverse=True)
        path=next(p for p in paths if "_img" not in p.name)
        versions[key]=hashlib.sha256(path.read_bytes()).hexdigest()
        papers[key]=Paper(_extract(path))
    for key,n,opt in [("A",137,"Adam"),("C",824,"SGD")]:
        text=f"Experiment report. The validation set contains {n} images. The optimizer is {opt}."
        papers[key]=Paper([dict(page=1,quote=text)])
        versions[key]=hashlib.sha256(text.encode()).hexdigest()
    cases=[]
    for index,line in enumerate((ROOT/"evaluation/questions.txt").read_text("utf-8-sig").splitlines(),1):
        flag,q,_=line.split("|")
        scope=SCOPE.get(flag,flag)
        pool=[]
        modes=[]
        for k in scope:
            paper=papers[k]
            picked=paper.chunks if len(paper.chunks)<=4 else paper.rank(q,limit=6 if len(scope)==1 else 4)
            modes.append(["short_fulltext" if len(paper.chunks)<=4 else paper.mode,getattr(paper,"rerank_status","off")])
            for hit in picked:
                pool.append(dict(id="E"+str(len(pool)+1),source=TITLES[k],page=hit["page"],text=hit["quote"]))
        if not pool:raise ValueError(f'no evidence: {index}')
        cases.append(dict(i=index,question=q,papers=[TITLES[k] for k in scope],modes=modes,evidence=pool,
                          versions=[versions[k] for k in scope]))
        print("frozen",index,len(pool),modes,flush=True)
    assert len(cases)==40
    dest.write_text(json.dumps(cases,ensure_ascii=False),"utf8")


async def evaluate(case,arm,store):
    q=case["question"]
    pool={e["id"]:EvidenceItem(e["id"],e["source"],e["page"],e["text"]) for e in case["evidence"]}
    prompt=json.dumps(dict(question=q,papers=case["papers"],evidence=case["evidence"]),ensure_ascii=False)
    if arm=="A":
        raw,_=await dual_review.complete("DeepSeek",json.dumps(dict(question=q,papers=case["papers"]),ensure_ascii=False),rules=PURE)
        return dict(answer=json.loads(raw)["answer"],sources=None)
    async def read(name):
        raw,_=await dual_review.complete(name,prompt,rules=CLAIM_RULES)
        try:
            claims=dual_review.parse(raw,name,pool)
        except Exception as exc:
            reason=str(exc) if str(exc) in {"invalid topic","invalid claims","invalid excerpt","invalid stance"} else type(exc).__name__
            trace.get().setdefault("rejections",{})[name]=reason
            raise
        return [c for c in claims if claim_matches(q,c)]
    if arm=="B":
        claims=[ClaimItem(**c,model="DeepSeek") for c in await read("DeepSeek")]
        verified=[c for c in claims if _verify_claim(c,pool)[0]]
        conflicts=[]
    else:
        received=[]
        def reviewer(name):
            async def fn(*args):
                claims=await read(name)
                received.append(name)
                return dict(model=name,claims=claims)
            return fn
        result=await run_deep_review(question=q,evidence=list(pool.values()),primary_fn=reviewer("DeepSeek"),
            secondary_fn=reviewer("Gemini"),primary_model="DeepSeek",secondary_model="Gemini",
            per_call_timeout=40,overall_timeout=42,max_total_calls=2)
        if len(received)<2:
            raise ValueError("incomplete dual")
        conflicts=result.unresolved_conflicts
        verified=[] if conflicts else result.verified_claims
    pairs=[(c.statement,c.evidence_id,c.quote) for c in verified]
    if arm=="D" and (conflicts or not verified):
        task={"0":dict(disputed=[c.primary_claim.statement for c in conflicts],
                       sources={k:v.text for k,v in pool.items()})}
        resolved,_=await adjudicate.review(store,1,"isolated",q,task,True)
        for key,excerpt in resolved.values():
            pairs.append((excerpt,key,excerpt))
    return dict(answer="\n".join(x for x,_,_ in pairs),conflicts=len(conflicts),
                sources=[dict(source=pool[k].source,page=pool[k].page,quote=text,id=k) for _,k,text in pairs])


async def run(args,folder):
    import httpx
    if not dual_review.configured() or not adjudicate.enabled():
        raise SystemExit("Model configuration and HJ_RECHECK=1 required")
    snapshot=(folder/"fixed.json").read_bytes()
    cases=json.loads(snapshot)
    if len(cases)!=40 or [c["i"] for c in cases]!=list(range(1,41)):
        raise ValueError("invalid frozen cases")
    stamp=folder/"protocol.sha256"
    digest=hashlib.sha256(snapshot+(PURE+CLAIM_RULES+adjudicate.RULES+os.environ["LLM_MODEL"]+"|"+os.environ["GEMINI_MODEL"]).encode()).hexdigest()
    if stamp.exists() and stamp.read_text("ascii")!=digest:
        raise ValueError("protocol changed; refusing to mix results")
    stamp.write_text(digest,"ascii")
    store=StudyStore(folder/"isolated.sqlite")
    journal=folder/"budget.sqlite"
    with closing(sqlite3.connect(journal)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY CHECK(id<=320),q INTEGER, arm TEXT, model TEXT)")
        db.commit()
    real=dual_review.complete
    stop=asyncio.Event()
    lock=asyncio.Semaphore(2)
    async def measured(provider,*a,**kw):
        row=trace.get()
        if stop.is_set():raise RuntimeError("stopped")
        with closing(sqlite3.connect(journal)) as db:
            db.execute("INSERT INTO attempts(q,arm,model) VALUES(?,?,?)",(row["i"],row["arm"],provider))
            db.commit()
        t=time.monotonic()
        call={"provider":provider}
        row["calls"].append(call)
        try:
            raw,usage=await real(provider,*a,**kw)
            call["usage"]=usage
            return raw,usage
        except httpx.HTTPStatusError as e:
            call["http"]=e.response.status_code
            if call["http"] in (401,402,403):stop.set()
            raise
        finally:
            call["ms"]=round(1000*(time.monotonic()-t))
    dual_review.complete=measured
    output=folder/"results.jsonl"
    targets=None
    if args.diagnose_errors:
        targets={(x["i"],x["arm"]) for x in map(json.loads,output.read_text("utf8").splitlines()) if x.get("error")}
        output=folder/"diagnostics.jsonl"
    seen={(x["i"],x["arm"]) for x in map(json.loads,output.read_text("utf8").splitlines())} if output.exists() else set()
    async def task(case,arm):
        async with lock:
            if targets is not None and (case["i"],arm) not in targets:return
            if stop.is_set() or (case["i"],arm) in seen:return
            row=dict(i=case["i"],arm=arm,calls=[],models=[os.environ["LLM_MODEL"],os.environ["GEMINI_MODEL"]])
            trace.set(row)
            t=time.monotonic()
            try:row.update(await evaluate(case,arm,store))
            except Exception as exc:row.update(error=type(exc).__name__)
            row["ms"]=round(1000*(time.monotonic()-t))
            with output.open("a",encoding="utf8") as f:f.write(json.dumps(row,ensure_ascii=False)+"\n")
            print(row["i"],arm,row.get("error","ok"),len(row["calls"]),row["ms"],flush=True)
    await asyncio.gather(*(task(c,a) for c in cases[:args.limit] for a in "ABCD"))


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("papers",type=Path)
    p.add_argument("out",type=Path)
    p.add_argument("--limit",type=int,default=40,choices=range(1,41))
    p.add_argument("--diagnose-errors",action="store_true")
    p.add_argument("--live",action="store_true")
    args=p.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    os.environ["HJ_STORAGE"]=str(args.out.resolve())
    frozen=args.out/"fixed.json"
    if not frozen.exists():freeze(args.papers,frozen)
    if args.live:asyncio.run(run(args,args.out))
