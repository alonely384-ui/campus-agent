"""Offline QASPER test-v0.3 evidence retrieval. No model generation, no network."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tarfile

SHA="72a52a41193e2838b8074f80ac074b94f956b84886c36a61c58a7df4171bdd72"


def order(key):
    return hashlib.sha256(("hengjian-100-v1:"+key).encode()).hexdigest()


def sample(data):
    taken=0
    for pid in sorted(data,key=order):
        doc=data[pid]
        paras=[doc["abstract"]]+[s for sec in doc["full_text"] for s in sec["paragraphs"]]
        paras=[s.strip() for s in paras if s and s.strip()]
        if len(paras)<12:
            continue
        for q in sorted(doc["qas"],key=lambda x:order(x["question_id"])):
            answers=[a["answer"] for a in q["answers"]]
            if not answers or any(a["unanswerable"] for a in answers):
                continue
            gold={s.strip() for a in answers for s in a["evidence"] if s and s.strip() in paras}
            if gold:
                yield pid,q,paras,gold
                taken+=1
                break
        if taken==100:
            return


def main(archive,output,code):
    sys.path.insert(0,str(code.resolve()))
    os.environ.pop("HJ_RERANK_DIR",None)
    from paper_retrieval import Paper
    if hashlib.sha256(archive.read_bytes()).hexdigest()!=SHA:
        raise ValueError("QASPER archive checksum mismatch")
    with tarfile.open(archive) as t:
        data=json.load(t.extractfile("qasper-test-v0.3.json"))
    rows=[]
    for pid,q,paras,gold in sample(data):
        chunks=[dict(page=i,quote=p) for i,p in enumerate(paras,1)]
        hits=Paper(chunks,use_dense=False).rank(q["question"],limit=6)
        indices=[h["page"] for h in hits]
        relevant=[i for i,p in enumerate(paras,1) if p in gold]
        rows.append(dict(paper=pid,question=q["question_id"],hits=indices,gold=relevant,
                         first=next((r for r,i in enumerate(indices,1) if i in relevant),0)))
    assert len(rows)==len({r["paper"] for r in rows})==100
    output.write_text(json.dumps(rows,indent=1),"utf8")
    print("hit@1/3/6",*[sum(0<x["first"]<=k for x in rows) for k in (1,3,6)],
          "MRR@6",round(sum(1/x["first"] for x in rows if x["first"])/100,4))


if __name__=="__main__":
    main(Path(sys.argv[1]),Path(sys.argv[2]),Path(sys.argv[3]) if len(sys.argv)>3 else Path(__file__).resolve().parents[1])
