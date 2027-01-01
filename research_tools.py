"""Bounded local planning and evidence selection for user-selected PDF windows."""
from collections import Counter
from decimal import Decimal
from metric_evidence import metric_for, measurement
from dataclasses import dataclass
import re
import unicodedata
import os
import logging

from experiment_scope import focus_text, settings, matches
from paper_retrieval import Paper, ALIASES

GRAPH = re.compile(r"引[用证]关系|引用链|互引|引用了谁|引用图|基石|图谱|参考文献关系|citation graph|cites?\b|cited by",re.I)
SURVEY = re.compile(r"综述|文献回顾|梳理|概述|总结|summary|summari[sz]e|survey|review\b",re.I)
FUTURE = re.compile(r"未来|局限|不足|展望|限制|后续|limitations?|future work",re.I)
COMPARE = re.compile(r"比较|对比|区别|异同|逐篇|分别|compare|contrast|difference|versus",re.I)
SIGNALS = {
    "研究方法":r"\b(?:we (?:propos\w*|introduc\w*|present\w*|develop\w*|use[ds]?|design\w*)|our (?:method|model|approach)|methodology|algorithm)\b|提出|我们采用|本[文研究]+使用|设计了",
    "主要结果":r"\b(?:results?|show[ns]?|achiev\w*|improv\w*|reduce[ds]?|outperform\w*|accuracy|BLEU|score|validation|optimizer|learning rate)\b|结果|提升|降低|达到|准确率|表明",
    "局限与展望":r"\b(?:future (?:work|research|direction\w*)|limitations?|limited by|remains? (?:unclear|open)|fail(?:s|ed)? to|cannot)\b|未来|局限|仍需|有待|不足之处",
}
STOP=set("the and how does which this that for are what was use with each paper papers studies study research between from results result methods method please both their compare compare contrast summarize summary review survey limitations limitation future work evidence source sources graph cited by cite cites citation under only report reported provide show where some did all any these can model models".split())
GENERIC=re.compile("检查(?=引用|图谱|参考文献)|介绍|生成|提纲|列出|简述|之间|查找|关注|讨论|请|对比|比较|梳理|总结|分析|概述|综述|这些|所选|论文|文献|研究|作者|材料|模型|有哪些|如何|有什么|了|的|中|分别|逐篇|主要|方法|创新点|结果|局限性|局限|方向|未来|工作|展望|并|与|和|提供|给出|出处|依据|原文|证据|引用关系|引用链|基石|图谱|不同|异同|区别|核查|核对|数据|报告|多少|什么|以及|是否|使用|采用|是多少|是|为|影响|训练|准确率|优化器|验证集|测试集|学习率|指标|实验|各篇|每篇|两篇|几篇|分别|这|个|张|样本|图片|规模|数量")
TRANSLATE={"显存":"memory|vram","测试集":"test set","优化器":"optimizer|adam|sgd","验证集":"validation","学习率":"learning rate","准确率":"accuracy","损失":"loss","能耗":"energy","电池":"battery|batteries","延迟":"latency","推理":"inference","检索":"retrieval","文本":"text","语音识别":"speech recognition","数据集":"dataset","图像":"image","分割":"segmentation","强化学习":"reinforcement learning"}
NEG=re.compile(r"\b(?:not|never|cannot|worse|fail\w*)\b|未能|无法|没有|不显著",re.I)


@dataclass(frozen=True)
class Task:
    kind:str
    facets:tuple
    graph:bool
    terms:tuple
    question:str


def route(question):
    q=focus_text(question.strip())
    graph=bool(GRAPH.search(q))
    if SURVEY.search(q):
        kind,facets="综述提纲",tuple(SIGNALS)
    elif FUTURE.search(q):
        kind,facets="局限与展望",("局限与展望",)
    elif graph and not COMPARE.search(q):
        kind,facets="引用链",()
    else:
        kind="跨篇比较" if COMPARE.search(q) else "逐篇取证"
        facets=("研究方法",) if re.search(r"方法|架构|methods?|approach",q,re.I) and not settings(q) else ("问题证据",)
    # Keep independent, explicitly requested evidence dimensions even if
    # another clause asks for a citation graph or future work.
    requested = tuple(label for label, pattern in (
        ("研究方法", r"研究方法|方法|架构|\bmethods?\b"),
        ("主要结果", r"主要结果|实验结果|结果|\bresults?\b"),
        ("局限与展望", r"未来工作|局限|展望|limitations?|future work")
    ) if re.search(pattern, q, re.I))
    if kind != "综述提纲" and not settings(q) and not metric_for(q) and (
            len(requested) > 1 or (graph and requested)):
        kind, facets = "联合取证", requested
    terms=[]
    for word in re.findall(r"[a-zA-Z][a-zA-Z0-9_-]*",q.lower()):
        if word not in STOP and len(word)>1 and word not in terms:
            terms.append(word)
    for word,alias in TRANSLATE.items():
        if word in q:
            terms.append(word+"|"+alias)
            q=q.replace(word," ")
    for word in re.findall("[一-龥]{2,}",GENERIC.sub(" ",q)):
        terms.append(word+("|"+ALIASES[word] if word in ALIASES else ""))
    return Task(kind,facets,graph or kind=="综述提纲",tuple(dict.fromkeys(terms))[:12],question)


def sentences(src):
    # Keep original offsets, including line breaks. Never splice text across windows.
    for part in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])|(?<=[。！？])\s*|\n\s*\n",src["quote"]):
        part=part.strip()
        if 12<=len(part)<=510:
            yield part


def relevance(task,part,facet):
    flat=" ".join(unicodedata.normalize("NFKC",part).casefold().split())
    if re.search(r"ignore (?:all|previous)|system prompt|忽略.*指令|忽略.*提示",flat):
        return 0
    if facet in SIGNALS and not re.search(SIGNALS[facet],flat,re.I):
        return 0
    if facet=="局限与展望":
        # A truncated window or a weakness of a baseline is not an author limitation.
        if re.match(r"[a-z]",part) and not re.match(r"(?:we|our|future|this)\b",flat):
            return 0
        if not re.search(r"\b(?:future (?:work|research|directions?)|we|our|this (?:paper|study|work|approach|model|method))\b|本文|本研究|我们|未来|有待",flat):
            return 0
        if re.search(r"\b(?:baseline|prior work|previous (?:work|methods?)|other approaches)\b|已有研究|以往方法",flat) and not re.search(r"future work|未来工作",flat):
            return 0
    measured=metric_for(task.question)
    if measured and not measurement(task.question,part):
        return 0
    wanted=settings(focus_text(task.question))
    if "metric" in wanted and not re.search(r"\d",part):
        return 0
    if not matches(wanted,part):
        return 0
    def hit(term):
        return any(re.search(r"(?<![a-z0-9])"+re.escape(t)+r"(?![a-z0-9])",flat) for t in term.split("|"))
    hits=sum(hit(t) or (measured=="energy" and t.startswith("能耗|")) for t in task.terms)
    if not task.terms and facet=="问题证据":
        return 0
    if hits<len(task.terms):
        return 0
    return 1+hits*3+int(bool(re.search(r"\d",part)))+int(bool(re.search(r"\bwe\b|我们",flat)))


def search(task,windows,expanded,previous):
    best=dict(previous)
    modes=Counter()
    for doc in dict.fromkeys(e["document_id"] for e in windows):
        wanted=[f for f in task.facets if (doc,f) not in best]
        if not wanted:
            continue
        rows=[r for r in windows if r["document_id"]==doc and (expanded or r["page"]<=2)]
        if not rows:
            continue
        if expanded and len(rows)>12:
            ranked=None
            if (task.terms and len(rows)<=64 and os.getenv("HJ_EMBED_DIR") and os.getenv("HJ_RERANK_DIR")):
                try:
                    from local_fusion import rank
                    query=task.question+" "+" ".join(t.replace("|"," ") for t in task.terms if "|" in t)
                    order,_,_=rank(query,[r["quote"] for r in rows])
                    ranked=[rows[i] for i in order["rerank"][:12]]
                    modes["bm25_e5_rrf_minilm"]+=1
                except Exception:  # ONNX backends expose provider-specific failure classes.
                    logging.getLogger(__name__).warning("Local fusion unavailable, reverting to section retrieval")
                    modes["fusion_unavailable"]+=1
            if ranked is None:
                paper=Paper(rows,use_dense=False)
                ranked=paper.rank(task.question,limit=12)
                modes[paper.mode]+=1
            from itertools import islice
            rows=ranked+list(islice((r for r in rows if r not in ranked and any(
                relevance(task,p,f) for p in sentences(r) for f in wanted)),4))
        else:
            modes["window_scan"]+=1
        seen={v[2] for k,v in best.items() if k[0]==doc}
        for facet in wanted:
            options=[]
            for r in rows:
                for part in sentences(r):
                    if part in seen:
                        continue
                    score=relevance(task,part,facet)
                    if score:
                        options.append((score,r["id"],part))
            if options:
                best[doc,facet]=max(options,key=lambda x:x[0])
                seen.add(best[doc,facet][2])
    return best,dict(modes)


def report(guard,scope,task,pool,best,edges):
    selected=[(facet,best[d.document_id,facet]) for facet in task.facets for d in scope.documents
              if (d.document_id,facet) in best]
    refs={s["id"]:s for s in guard.resolve_citations(scope,[v[1] for f,v in selected],pool)}
    findings=[]
    groups=[]
    for facet,(_,key,part) in selected:
        source=refs[key]
        if part not in source["quote"] or not relevance(task,part,facet):
            raise ValueError("证据回查失败")
        findings.append(dict(source,topic=facet,quote=part,measurement=measurement(task.question,part)))
    for facet in task.facets:
        items=[(i,x) for i,x in enumerate(findings,1) if x["topic"]==facet]
        if not items:
            continue
        settings_set={str(sorted((k,sorted(map(str,v))) for k,v in settings(x["quote"]).items())) for _,x in items}
        measurements=[x["measurement"] for _,x in items if x.get("measurement")]
        units={m["unit"] for m in measurements}
        values={Decimal(m["value"]) for m in measurements}
        groups.append(dict(topic=facet,unit_mismatch=len(units)>1,
                           numeric_difference=len(units)==1 and len(values)>1,count=len(items),mixed=len({bool(NEG.search(x["quote"])) for _,x in items})>1,
                           different=len(settings_set)>1,refs=[f"R{i}" for i,_ in items]))
    ids={x["document_id"] for x in findings}
    if not task.facets:
        ids={e[k] for e in edges for k in ("from","to")}
    gaps=[d.filename for d in scope.documents if d.document_id not in ids]
    missing=[{"title":d.filename,"topic":f} for d in scope.documents for f in task.facets if (d.document_id,f) not in best]
    return dict(step="回查原文与版本",count=len(findings) if task.facets else len(edges),task=task.kind,
                graph=edges,findings=findings,comparison=groups,missing=gaps,gaps=missing,
                status="insufficient" if len(ids)<2 else "partial" if missing or gaps else "review",
                warning="仅展示选文中匹配的原句。条件不齐时不合并数字，引用关系不证明方法继承。",model_calls=0)


def execute(guard,scope,task,pool,body,graph_tool):
    graph=[]
    if task.graph:
        try:
            graph=graph_tool(scope)
            yield dict(step="定位文后引用",count=len(graph),tool="graph")
        except (ValueError,RuntimeError,IndexError):
            yield dict(step="图谱不可用，保留选文边界",count=0,tool="graph",failed=True)
    best={}
    if task.facets:
        best,modes=search(task,body,False,best)
        yield dict(step="检索摘要与引言",count=len(best),tool="search",modes=modes)
        missing=len(scope.documents)*len(task.facets)-len(best)
        if missing:
            best,modes=search(task,body,True,best)
            yield dict(step=f"补搜全文 · {missing} 项缺证",count=len(best),tool="expand",modes=modes)
    yield report(guard,scope,task,pool,best,graph)
