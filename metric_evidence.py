"""Conservative, extractive measurement binding. No unit conversions or inferred values."""
import re
import unicodedata
from decimal import Decimal
from functools import lru_cache

# Intent, measured subject, permitted units. Power, capacity and savings are not energy consumed.
RULES={
 "energy":(r"能耗|耗能|能源消耗|energy (?:use|usage|consumption|consumed)|energy cost",
           r"能耗|耗能|(?:能源|能量)消耗|消耗(?:了)?|energy (?:use|usage|consumption|consumed|cost)|consum(?:ed|es)",
           r"kWh|mWh|Wh|[mkM]?J|joules?|焦耳|瓦时"),
 "latency":(r"延迟|时延|latency",r"延迟|时延|latency",r"ms|μs|seconds?|s|milliseconds?|毫秒|秒"),
 "memory":(r"显存|VRAM|GPU memory",r"显存(?:占用)?|VRAM(?: consumption)?|GPU memory(?: usage)?",r"[KMGT]i?B"),
 "accuracy":(r"准确率|\baccuracy\b",r"准确率|accuracy",r"%|"),
 "bleu":(r"\bBLEU\b",r"BLEU(?: score)?",r"BLEU|"),
}
MISSING=re.compile(r"\b(?:not|no|never|unknown|unavailable|unreported|hypothetical|target|budget|expected|would|could|if|example|estimated)\b|没有|未|无法|假设|预计|预算|目标|例如",re.I)
CHANGE=re.compile(r"提升|下降|减少|节省|降低|差值|提高|节能|增幅|reduc|improv|decreas|increas|savings?|saved|difference|relative",re.I)
LINK=r"\s*(?:(?:is|was|of|at|equals?|reached|achieved|为|是|达到|达|[:=])\s*)?"
NUMBER=r"(?P<value>\d+(?:\.\d+)?)\s*"
END=r"(?![a-zA-Z0-9%/]|[.,]\d|\s*(?:per\b|/|每|±|[-–]\s*\d))"


@lru_cache(maxsize=128)
def metric_for(q):
    if CHANGE.search(q) or re.search(r"方法|为什么|原理|优化策略|how (?:do|does|did)|why|strategy",q,re.I):
        return None
    fields=[name for name,(intent,_,_) in RULES.items() if re.search(intent,q,re.I)]
    return fields[0] if len(fields)==1 else None


def measurement(q,excerpt):
    name=metric_for(q)
    if not name:
        return None
    _,subject,units=RULES[name]
    text=" ".join(unicodedata.normalize("NFKC",excerpt).split())
    if MISSING.search(text) or CHANGE.search(text):
        return None
    if name=="energy" and re.search(r"capacity|stored|stores|provides|容量|存储|储能",text,re.I):
        return None
    if name=="energy" and re.search(r"电池|batter",q,re.I) and not re.search(r"电池|batter",text,re.I):
        return None
    # Case matters for SI prefixes, e.g. mJ and MJ.
    unit=r"(?P<unit>"+units+r")"
    prefix=r"(?i:(?:"+subject+r")"+LINK+r")"
    pattern=prefix+NUMBER+unit+END
    hits=list(re.finditer(pattern,text))
    if len(hits)!=1:
        return None
    m=hits[0]
    value,symbol=m["value"],m["unit"]
    # A battery mentioned in a previous clause does not identify the consuming device.
    if name=="energy" and re.search(r"电池|batter",q,re.I):
        lead=re.split(r"[,;，；]|\band\b",text[:m.start()],flags=re.I)[-1].strip()
        if not re.search(r"(?i)(?:\bbatter(?:y|ies)(?: pack)?(?:'s)?|电池(?:组)?(?:的)?)\s*$",lead):
            return None
    if name=="accuracy":
        if Decimal(value)>(100 if symbol else 1):
            return None
        if not symbol and re.match(r"\s*(?:percent|points|个百分点)",text[m.end():],re.I):
            return None
    if name=="bleu":
        if Decimal(value)>100:
            return None
        symbol="BLEU"
    if name not in ("accuracy","bleu") and re.search(r"(?<![A-Za-z])(?:"+units+r")(?![A-Za-z])",q) and not re.search(
            r"(?<![A-Za-z])"+re.escape(symbol)+r"(?![A-Za-z])",q):
        return None
    if re.search(r"(?:分别|respectively|\b(?:and|or|to)\s+\d|[,，]\s*\d)",text[m.end():],re.I):
        return None
    return dict(metric=name,value=value,unit=symbol,span=m[0].strip())
