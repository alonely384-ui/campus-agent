"""Local BM25 + E5 rank fusion with MiniLM reranking. Requires both assets."""
import os
import time
from legacy_rag_bridge import build_bm25,bm25_rank,tokens
from local_e5 import encode
from retrieval_runtime import rerank


def fuse(a,b):
    scores={}
    for order in (a,b):
        for i,k in enumerate(order,1):
            scores[k]=scores.get(k,0)+1/(60+i)
    return sorted(scores,key=lambda k:(-scores[k],k))


def rank(query,paras):
    import numpy as np
    t=time.perf_counter()
    def ms():
        return round((time.perf_counter()-t)*1000,1)
    lexical=bm25_rank(build_bm25([tokens(p) for p in paras]),tokens(query),len(paras))
    l=ms()
    path=os.environ["HJ_EMBED_DIR"]
    docs=np.asarray(encode(path,paras,query=False))
    start=ms()
    vector=np.asarray(encode(path,[query],query=True)[0])
    dense=np.argsort(-(docs@vector),kind="stable").tolist()
    d=ms()
    hybrid=fuse(lexical,dense)
    h=ms()
    final,status=rerank(query,[{"quote":p} for p in paras],hybrid)
    if status!="applied":
        raise RuntimeError(status)
    end=ms()
    orders=dict(bm25=lexical,e5=dense,rrf=hybrid,rerank=final)
    return orders,dict(bm25=l,e5=d-start,rrf=h-start+l,rerank=end-start+l),start-l
