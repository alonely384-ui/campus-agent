"""Offline transfer checks on three papers outside the 40-question set."""
import sys
import re
import unicodedata
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from cloud_study import _extract
from paper_retrieval import single

cases=[
    ("2205.14135v2","What does FlashAttention reduce between HBM and SRAM?",["HBM","SRAM","read","write"]),
    ("2002.04745v2","Which architecture removes the warm-up stage, Pre-LN or Post-LN?",["Pre-LN","warm","remov"]),
    ("1707.06347v2","What is the clipped surrogate objective in PPO?",["clip","surrogate","objective"]),
]
def compact(s):
    return re.sub(r"[^a-z]","",unicodedata.normalize("NFKC",s).lower())
if __name__=="__main__":
    for stem,q,words in cases:
        path=Path(sys.argv[1])/(stem+".pdf")
        hits,mode=single(_extract(path),q,False)
        found=next(((n,h["page"]) for n,h in enumerate(hits[:10],1)
                    if all(compact(w) in compact(h["quote"]) for w in words)),None)
        print(stem,mode,"first matching window and PDF page",found)
