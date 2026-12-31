"""Offline five-paper directed bibliography reference set. Run from the repository root."""
import sys
from pathlib import Path
import random
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from batch_graph import inspect_pdf, extract

names=["1607.06450v1","1706.03762v7","1707.06347v2","1910.02054v3","1910.10683v4"]
expected={(1,0):10,(4,0):58,(4,1):66}
if __name__=="__main__":
    files=[p for p in sorted(Path(sys.argv[1]).glob("*.pdf")) if p.name[0].isdigit() and not p.name.startswith("1706.03762v1")][:20]
    if [p.stem for p in files[:5]]!=names:
        raise SystemExit("First five PDF versions do not match the annotated set")
    entries=[inspect_pdf(p.name,p.read_bytes()) for p in files]
    nodes,edges,pending=extract(entries)
    actual={(int(e["source"]),int(e["target"])):e["reference_page"] for e in edges
            if max(int(e["source"]),int(e["target"]))<5}
    print("nodes, automatic, pending",len(nodes),len(edges),len(pending))
    print("missing or wrong page",expected.items()-actual.items(),"unexpected",actual.items()-expected.items())
    for e in random.Random(3101).sample(edges,min(len(edges),10)):
        i,j=int(e["source"]),int(e["target"])
        if e["reference_title"] not in entries[i][2][e["reference_page"]-1]:
            raise ValueError("reference excerpt not on expected PDF page")
        print(files[i].stem,"->",files[j].stem,e["reference_page"],e["match_method"])
    if actual!=expected:
        raise SystemExit(1)
