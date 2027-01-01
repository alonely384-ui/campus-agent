"""Conservative binding of explicit experimental settings to PDF excerpts."""
import re
import unicodedata
from decimal import Decimal

# Keep the vocabulary narrow. A citation cannot establish an unstated setting.
_PARAM = re.compile(
    r"(?<![a-z0-9_])(?P<key>r|rank|秩|batch[ _-]?size|批大小|learning[ _-]?rate|lr|学习率|"
    r"dropout|p[_ ]?drop|beam[ _-]?size|d[_ ]?model|α|alpha)"
    r"(?:\s*(?:=|为|是|:|of|is|as small as)\s*|\s+)"
    r"(?P<number>[+-]?(?:\d+(?:\.\d+)?(?:e[+-]?\d{1,4})?|one|two|four|eight)%?)"
    r"(?![a-z0-9_%]|\.\d|,\d)", re.I)
_WORDS = {"one":"1","two":"2","four":"4","eight":"8"}
_KEYS = {"rank":"r","秩":"r","批大小":"batchsize","lr":"learningrate","学习率":"learningrate",
         "pdrop":"dropout","α":"alpha"}
_NAMES = {
    "split":r"(?<![a-z0-9])(?:test|validation|training|train|dev|development)[\s_-]+(?:set|split|data)(?![a-z])|测试集|验证集|训练集|开发集",
    "size":r"(?<![a-z0-9])(?:base|big|(?:large|small)(?=\s*(?:model|variant|模型|版本)))(?![a-z0-9])",
    "model":r"(?<![a-z0-9])(?:gpt[\s-]?[234](?:\.5)?|llama[\s-]?[23](?:\.\d+)?)(?![a-z0-9.]\d|[a-z0-9])",
    "capacity":r"(?<![a-z0-9_.])\d+(?:\.\d+)?\s*b(?![a-z0-9])",
    "dataset":r"(?<![a-z0-9])(?:wmt[\s-]?(?:20)?\d\d|squad(?:\s*v?\d\.\d)?|mnli|sst-?2|"
              r"cifar-?(?:10|100)|imagenet|mmlu|gsm8k|cnn/daily\s*mail|wikitext-?(?:2|103))(?![a-z0-9])",
    "direction":r"英德|英法|english[\s-]+to[\s-]+(?:german|french)|en[\s-](?:de|fr)",
    "metric":r"(?<![a-z0-9])(?:bleu|rouge[- ]?[12l]|f1|accuracy|perplexity|ppl|precision|recall)(?![a-z0-9])|准确率|困惑度|召回率|精确率",
}
_PATTERNS={k:re.compile(v,re.I) for k,v in _NAMES.items()}
_ALIAS={"测试集":"test","验证集":"validation","训练集":"train","开发集":"dev","英德":"ende","englishtogerman":"ende","英法":"enfr","englishtofrench":"enfr",
        "准确率":"accuracy","困惑度":"ppl","perplexity":"ppl","精确率":"precision","召回率":"recall"}


def focus_text(question):
    """Strip only trailing contrast reminders after a substantive question."""
    match=re.search(r"[？?。；;，,]\s*(?:请)?(?:注意区分|区分|不要混[用淆]|不得借用|不要引用|不要回答|不要答|不要用|排除|别把|而非|而不是)",question)
    if match and question[:match.start()].strip():
        return question[:match.start()]
    return question


def settings(text):
    text=unicodedata.normalize("NFKC",text).lower().replace("−","-")
    result={}
    for m in _PARAM.finditer(text):
        key=re.sub(r"[\s_-]","",m["key"])
        raw=m["number"]
        number=Decimal(_WORDS.get(raw,raw.rstrip("%")))
        if raw.endswith("%"):
            number=number.scaleb(-2)
        result.setdefault(_KEYS.get(key,key),set()).add(number)
    for key,pattern in _PATTERNS.items():
        for m in pattern.finditer(text):
            v=re.sub(r"[\s-]","",m.group())
            if key=="split":
                v=re.sub(r"(set|split|data)$","",v)
                v={"training":"train","development":"dev"}.get(v,v)
            if key=="dataset" and v.startswith("wmt"):
                v="wmt"+v[-2:]
            result.setdefault(key,set()).add(_ALIAS.get(v,v))
    return result


def matches(wanted, text, *, ranking=False):
    if not wanted:
        return True
    actual=settings(text)
    if not ranking and any(re.search(r"(?:not|except|excluding|不是|排除)\s*$",text[:m.start()],re.I)
                           for m in _PARAM.finditer(text)):
        return False
    # Multiple requested values (e.g. base versus big) permit separate excerpts.
    return all(bool(actual.get(k,set()) & values) and
               (ranking or actual[k] <= values) for k,values in wanted.items())


def permits(question, quote, *, value=None, condition=""):
    wanted=settings(focus_text(question))
    if not wanted and not condition:
        return True
    # A matrix reference may be an entire PDF window. Require the value and
    # its settings in the same sentence, not just on the same page.
    parts=re.split(r"(?<=[.!?])\s+|[。！？；;]",quote)
    if value is not None:
        from comparison_contract import _contains
        parts=[p for p in parts if _contains(value,p) and (not condition or _contains(condition,p))]
    elif not matches(wanted,quote):
        return False
    return any(matches(wanted,p) for p in parts)



def claim_matches(question, claim):
    """Do not let a paraphrase silently switch the setting in an exact quote."""
    from adjudicate import relevant
    if not relevant(question,claim["quote"],single_focus=True):
        return False
    scope=settings(focus_text(question))
    spoken=settings(claim["statement"])
    return all(not spoken.get(k,set()).difference(values) for k,values in scope.items())
