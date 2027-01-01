"""Second, paper-disjoint QASPER sample. Offline only. One process per output."""
from pathlib import Path
import sys, json, hashlib, os, tarfile
from statistics import median
from qasper_check import sample, SHA

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from local_fusion import rank


def run(q,paras,gold):
    orders,ms,index_ms=rank(q["question"],paras)
    return dict(question=q["question_id"],gold=[i for i,p in enumerate(paras) if p in gold],
                hits={name:order[:6] for name,order in orders.items()},ms=ms,index_ms=index_ms)


def main(src,dest):
    if hashlib.sha256(src.read_bytes()).hexdigest()!=SHA:
        raise ValueError("unexpected dataset")
    with tarfile.open(src) as t:
        data=json.load(t.extractfile("qasper-test-v0.3.json"))
    for pid,*_ in list(sample(data)):
        del data[pid]
    cases=list(sample(data))
    assert len(cases)==100
    rows=[json.loads(s) for s in dest.read_text().splitlines()] if dest.exists() else []
    assert [x["paper"] for x in rows]==[v[0] for v in cases[:len(rows)]]
    with dest.open("a") as out:
        for pid,q,paras,gold in cases[len(rows):]:
            result=dict(paper=pid,**run(q,paras,gold))
            print(json.dumps(result),file=out,flush=True)
            rows.append(result)
    for name in rows[0]["hits"]:
        first=[next((i for i,k in enumerate(r["hits"][name],1) if k in r["gold"]),0) for r in rows]
        print(name,*[sum(0<i<=k for i in first) for k in (1,3,6)],
              round(sum(1/i for i in first if i)/100,4),round(median(r["ms"][name] for r in rows),2))


if __name__=="__main__":
    main(Path(sys.argv[1]),Path(sys.argv[2]))
