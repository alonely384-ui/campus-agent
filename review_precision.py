"""Display paired evidence when an explicit approximation agrees at its stated precision."""
from decimal import Decimal, ROUND_HALF_UP
import re

RATE=re.compile(r"\b(?:saving(?:s of)?|reduction of|saving an average of|saves?)\s+"
                r"(?P<approx>about |approximately |roughly )?"
                r"(?P<amount>\d{1,6}\.\d{1,7})\s+(?P<unit>bits?|bytes?) per (?P<denom>parameter|token|weight)\b",re.I)


def precision_pair(question,conflicts):
    if len(conflicts)!=1 or not re.search(r"节省|减少|saving|save|reduction",question,re.I):
        return None
    cf=conflicts[0]
    claims=(cf.primary_claim,cf.secondary_claim)
    if claims[0].source!=claims[1].source:
        return None
    hits=[]
    for c in claims:
        text=" ".join(c.quote.split())
        if c.stance!="affirm" or re.search(r"\b(?:not|no|instead|except|would|if|hypothetical|estimated)\b",text,re.I):
            return None
        found=list(RATE.finditer(text))
        if len(found)!=1:
            return None
        m=found[0]
        hits.append((m,c))
    hits.sort(key=lambda x:bool(x[0]["approx"]),reverse=True)
    (a,ca),(b,cb)=hits
    if not a["approx"] or b["approx"]:
        return None
    unit=a["unit"].lower().rstrip("s")
    denom=a["denom"].lower()
    if unit!=b["unit"].lower().rstrip("s") or denom!=b["denom"].lower():
        return None
    if re.search(r"\bbytes?\b|字节",question,re.I) and unit!="byte":
        return None
    if re.search(r"\bbits?\b|比特",question,re.I) and unit!="bit":
        return None
    if not re.search({"parameter":"参数|parameter","token":"token|词元","weight":"权重|weight"}[denom],question,re.I):
        return None
    approx,exact=Decimal(a["amount"]),Decimal(b["amount"])
    if not approx or exact.as_tuple().exponent>=approx.as_tuple().exponent:
        return None
    if exact.quantize(approx,rounding=ROUND_HALF_UP)!=approx:
        return None
    return [ca,cb]
