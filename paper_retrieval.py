"""Budgeted full text, then per-paper lexical, hybrid and section retrieval."""
import json
import math
import os
import re
from collections import Counter
from functools import lru_cache
from pathlib import Path

from legacy_rag_bridge import HybridIndex, chunks_from_dicts
from provincial import query_terms

SHORT_BYTES = 48000
# Intent -> heading patterns. Only short standalone lines start a section.
SECTIONS = [
    (r"消融|ablation", r"ablation(?: study| studies| experiments?)?|消融实验"),
    (r"训练|硬件|training|gpu", r"training|hardware and schedule|training details|训练"),
    (r"实验|性能|结果|评估|experiments?|results?|evaluation", r"experiments?|results?|evaluation|实验|实验结果"),
    (r"方法|模型架构|结构|method|architecture", r"methods?|methodology|model architecture|approach|方法|模型架构"),
    (r"局限|缺点|limitations?", r"limitations?|discussion|局限性"),
    (r"概述|摘要|主要|贡献|abstract|overview", r"abstract|introduction|conclusions?|摘要|引言|结论"),
    (r"参考文献|references", r"references|bibliography|参考文献"),
]
HEADINGS = [re.compile(r"^(?:\d+(?:\.\d+)*\.?\s+)?(?:" + h + r")\s*[:：]?$", re.I) for _, h in SECTIONS]
ALIASES = {"前馈":"feed-forward inner layer dimensionality", "内层维度":"inner layer dimensionality", "d_ff":"dff feed-forward", "消融":"ablation", "硬件":"hardware gpu", "规模":"size parameters", "上下文":"context length",
           "数据集":"dataset", "归一化":"normalization layernorm", "指标":"metrics", "准确率":"accuracy",
           "性能":"performance", "优化器":"optimizer", "学习率":"learning rate", "损失":"loss",
           "架构":"architecture", "方法":"method", "创新":"propose", "区别":"method", "评估":"evaluation",
           "预热":"warmup steps", "训练步数":"training steps",
           "验证集":"validation set", "量化":"quantization", "低秩":"low rank",
           "位数据类型":"bit data type", "初始化":"initialization", "聊天机器人":"chatbot"}


@lru_cache(maxsize=1)
def _local_model(folder):
    if not Path(folder).is_dir():
        raise ValueError("no local embedding model")
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(folder, local_files_only=True, trust_remote_code=False, device="cpu")


class LocalEncoder:
    def __init__(self, folder):
        self.folder = folder

    def _run(self, texts, query):
        if (Path(self.folder)/"model_quantized.onnx").is_file():
            from local_e5 import encode
            return encode(self.folder, texts, query=query)
        return _local_model(self.folder).encode(texts, show_progress_bar=False).tolist()

    def embed_query(self, texts):
        return self._run(texts, True)

    def embed_passages(self, texts):
        return self._run(texts, False)


def section_tags(chunks):
    current = None
    for c in chunks:
        tags = set()
        for line in c["quote"].splitlines():
            line = line.strip()
            if current == len(SECTIONS)-1 and re.fullmatch(r"(?:[A-Z](?:\.\d+)*|Appendix(?:\s+.*)?|附录.*)",line):
                current = None
            if len(line) <= 70:
                for i, pattern in enumerate(HEADINGS):
                    if pattern.fullmatch(line):
                        current = i
                        tags.add(i)
                        break
        yield tags or {current}


class Paper:
    def __init__(self, chunks, use_dense=True):
        # An overlapping final window can be entirely contained in its predecessor.
        chunks = [c for i,c in enumerate(chunks) if not (
            i and len(c["quote"]) <= 150 and c["page"] == chunks[i-1]["page"]
            and chunks[i-1]["quote"].endswith(c["quote"]))]
        self.chunks = chunks
        self.tags = list(section_tags(chunks))
        self.dense = use_dense and bool(os.getenv("HJ_EMBED_DIR"))
        self.index = HybridIndex(chunks_from_dicts(chunks), dense_embedder=LocalEncoder(os.environ["HJ_EMBED_DIR"]) if self.dense else None)
        self.mode = "lexical"

    def rank(self, question, limit=6, exclude=(), *, semantic_query=None):
        from cloud_study import _terms
        query = query_terms(question) + " " + " ".join(v for k,v in ALIASES.items() if k in question)
        terms = _terms(query)
        wanted = {i for i,(pattern,_) in enumerate(SECTIONS) if re.search(pattern, query, re.I)}
        result = self.index.query(query, 24, use_dense=self.dense, max_per_page=6,
                                  require_term_overlap=not self.dense, semantic_query=semantic_query or question)
        self.mode = result.meta["retrieval_mode"]
        if self.mode == "degraded_dense_failed":
            self.dense = False
            result = self.index.query(query, 24, use_dense=False, max_per_page=6)
        scores = Counter()
        for rank, hit in enumerate(result.hits):
            scores[hit.chunk.index] += 1 / (10 + rank)
        words = [_terms(c["quote"]) & terms for c in self.chunks]
        counts = Counter(w for bag in words for w in bag)
        overlap = [sum(math.log1p(len(words)/counts[w]) for w in sorted(bag)) for bag in words]
        for rank, i in enumerate(sorted(range(len(words)), key=lambda i:-overlap[i])[:24]):
            if overlap[i]:
                scores[i] += 1.2 / (10 + rank)
        # Keep the strongest lexical match unless it belongs to the bibliography.
        if overlap and max(overlap)>0:
            scores[overlap.index(max(overlap))] += .25
        for i,tags in enumerate(self.tags):
            if wanted & tags:
                scores[i] += .08
            if len(SECTIONS)-1 in tags and len(SECTIONS)-1 not in wanted and i in scores:
                scores[i] *= .2
        picked, pages, seen = [], Counter(), set(exclude)
        from retrieval_runtime import rerank
        order, self.rerank_status = rerank(query + (" GPU memory VRAM" if "显存" in question else ""), self.chunks, sorted(scores, key=lambda i:(-scores[i],i)))
        from experiment_scope import matches,settings,focus_text
        wanted=settings(focus_text(semantic_query or question))
        if wanted:
            # A rare exact setting can lie outside the hybrid shortlist.
            aligned=[i for i,c in enumerate(self.chunks) if matches(wanted,c["quote"],ranking=True)]
            preferred=set(aligned)
            order=sorted(order,key=lambda i:i not in preferred)
            extras=preferred.difference(order)
            if extras:
                split=sum(i in preferred for i in order)
                order[split:split]=sorted(extras,key=lambda i:(-overlap[i],i))[:3]
            # Prefer an unambiguous setting over a row comparing many runs.
            strict={i for i in preferred if matches(wanted,self.chunks[i]["quote"])}
            order.sort(key=lambda i:i not in strict)
        for i in order:
            c = self.chunks[i]
            key = c["page"], c["quote"]
            if key in seen or pages[c["page"]] >= 2:
                continue
            picked.append(c)
            seen.add(key)
            pages[c["page"]] += 1
            if len(picked) == limit:
                break
        return picked


def single(chunks, question, use_dense=True):
    from cloud_study import _retrieve, _retrieval_backend
    if _retrieval_backend() in ("legacy", "hybrid", "hybrid_rrf"):
        return _retrieve(chunks, query_terms(question))
    if len(json.dumps(chunks, ensure_ascii=False).encode()) + 32*len(chunks) <= SHORT_BYTES and len(chunks)<=64:
        picked, mode = chunks, "short_fulltext"
    else:
        paper = Paper(chunks, use_dense)
        picked = paper.rank(question, 10)
        mode = "section_rrf_" + paper.mode
        if paper.rerank_status!="off":
            mode += "_rerank_"+paper.rerank_status
        if not picked:
            return _retrieve(chunks, query_terms(question))
    return [dict(c,id=f"E{i}") for i,c in enumerate(picked,1)], mode


def compare_pool(pool, question, dimensions, budget):
    """Round robin across documents and dimensions. Preserve aliases from full text."""
    groups = {}
    for alias,c in pool.items():
        groups.setdefault(c["document_id"], []).append(dict(c,alias=alias))
    queues = []
    for chunks in groups.values():
        paper = Paper(chunks)
        for dim in dimensions or [question]:
            hits = paper.rank(dim+" "+question) if dim != question else []
            queues.append(hits or paper.rank(question) or chunks[:1])
    selected = set()
    for depth in range(6):
        for queue in queues:
            if depth >= len(queue):
                continue
            c = queue[depth]
            if c["alias"] in selected:
                continue
            size = len((c["quote"]+c["title"]).encode())+128
            if size <= budget:
                selected.add(c["alias"])
                budget -= size
    if {pool[k]["document_id"] for k in selected} != set(groups):
        from fastapi import HTTPException
        raise HTTPException(422, {"code":"fulltext_too_large","message":"无法覆盖全部论文，请减少材料或拆组"})
    return {k:v for k,v in pool.items() if k in selected}
