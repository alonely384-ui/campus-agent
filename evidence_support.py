"""Deterministic citation completion and checks for explicit measured quantities."""
from decimal import Decimal
import re
import unicodedata

from numeric_validation import numeric_issues

VALUE = r"\d+(?:,\d{3})*(?:\.\d+)?"
WORD_NUMBERS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "twelve": 12, "sixteen": 16,
}


def normalize_quantities(text):
    text = unicodedata.normalize("NFKC", text).replace("−", "-")
    for word, value in WORD_NUMBERS.items():
        text = re.sub(
            rf"\b{word}\b(?=\s+(?:(?:NVIDIA\s+)?[PVAH]\d+\s+)?(?:GPUs?|layers?|hours?|days?|times)\b)",
            str(value), text, flags=re.I)
    scale = {"万": Decimal(10000), "亿": Decimal(100000000),
             "million": Decimal(1000000), "billion": Decimal(1000000000)}
    pattern = rf"({VALUE})\s*(万|亿|million\b|billion\b)"

    def expand(match):
        value = Decimal(match[1].replace(",", "")) * scale[match[2].lower()]
        return format(value, "f")

    return re.sub(pattern, expand, text, flags=re.I)


def complete_citations(ids, whitelist):
    """Complete only a word cut at a contiguous same-page chunk boundary."""
    chosen = list(dict.fromkeys(ids))
    for key in list(chosen):
        current = whitelist[key]
        match = re.fullmatch(r"(.+:p\d+:)(\d+)", key)
        if not match or not current["quote"]:
            continue
        next_key = match[1] + str(int(match[2]) + len(current["quote"]))
        following = whitelist.get(next_key)
        if (following and following["document_id"] == current["document_id"]
                and following["page"] == current["page"]
                and following.get("version_hash") == current.get("version_hash")
                and following["quote"]
                and current["quote"][-1].isalnum() and following["quote"][0].isalnum()
                and next_key not in chosen):
            chosen.append(next_key)
    return chosen


def citation_text(ids, whitelist):
    """Preserve contiguous chunk characters, retaining boundaries elsewhere."""
    ordered = sorted((whitelist[key] for key in ids),
        key=lambda item: (item["document_id"], item["page"],
                          int(item["id"].rsplit(":", 1)[1]) if item["id"].rsplit(":", 1)[-1].isdigit() else 0))
    parts = []
    previous = None
    for item in ordered:
        contiguous = False
        if previous and item["document_id"] == previous["document_id"] and item["page"] == previous["page"]:
            before = previous["id"].rsplit(":", 1)[-1]
            after = item["id"].rsplit(":", 1)[-1]
            contiguous = before.isdigit() and after.isdigit() and int(after) == int(before) + len(previous["quote"])
        parts.append(("" if contiguous else "\n") + item["quote"])
        previous = item
    return "".join(parts)


def _subject(text, start):
    prefix = text[max(0, start - 250):start]
    # PDF line wraps can separate a measurement and its parenthesized duration.
    prefix = re.sub(r"(?i)(\bsteps?)\s*\n\s*(?=\()", r"\1 ", prefix)
    # A subject from an earlier sentence/contrast clause cannot own this value.
    prefix = re.split(r"[。！？；;!?\n]|(?<!\d)\.|\.(?!\d)|\b(?:whereas|while|but)\b|然而|但是", prefix, flags=re.I)[-1]
    # Comma-delimited comparison asides name the *other* model, not the subject.
    aside = r"(?:unlike|in contrast to|compared (?:with|to)|rather than|as opposed to)\b[^,，;；]*[,，]"
    prefix = re.sub(aside, " ", prefix, flags=re.I)
    if re.search(r"\b(?:unlike|in contrast to|compared (?:with|to)|rather than|as opposed to)\b", prefix, re.I):
        return "ambiguous"
    prefix = re.sub(r"\([^()]*\)|（[^（）]*）", " ", prefix)
    prefix = re.split(r"[,，]\s*(?:and\s+)?(?=(?:for\s+)?(?:the\s+)?(?:base(?![A-Za-z])|big(?![A-Za-z])|基础模型|大模型))", prefix, flags=re.I)[-1]
    names = list(re.finditer(r"(?<![A-Za-z])base(?![A-Za-z])|(?<![A-Za-z])big(?![A-Za-z])|基础模型|大模型", prefix, re.I))
    if not re.search(r"(?<![A-Za-z])base(?![A-Za-z])|基础模型", prefix, re.I):
        names = [match for match in names if match[0] != "大模型"]
    if not names:
        return ""
    subjects = {"base" if name[0].lower() in {"base", "基础模型"} else "big" for name in names}
    return next(iter(subjects)) if len(subjects) == 1 else "ambiguous"


def _metric(text, start):
    prefix = text[max(0, start - 140):start]
    matches = list(re.finditer(r"trainable parameters?|可训练参数|参数|GPU memory|memory requirement|显存", prefix, re.I))
    if not matches:
        return ""
    return "memory" if re.search(r"memory|显存", matches[-1][0], re.I) else "parameters"


def quantities(text):
    """Read explicit unit-bound values, without treating identifiers as counts."""
    text = normalize_quantities(text)
    patterns = {
        "gpu": rf"(?<![A-Za-z0-9_.])({VALUE})\s*(?:张|块|台)?\s*(?:NVIDIA\s+)?(?:(?P<model>[PVAH]\d+)\s*)?GPUs?(?![A-Za-z])",
        "steps": rf"(?<![A-Za-z0-9_.])({VALUE})\s*(?:steps?(?![A-Za-z])|步)",
        "layers": rf"(?<![A-Za-z0-9_.])({VALUE})\s*(?:identical\s+)?(?:layers?(?![A-Za-z])|层)",
        "hours": rf"(?<![A-Za-z0-9_.])({VALUE})\s*(?:hours?(?![A-Za-z])|小时)",
        "days": rf"(?<![A-Za-z0-9_.])({VALUE})\s*(?:days?(?![A-Za-z])|天)",
        "ratio": rf"(?<![A-Za-z0-9_.])({VALUE})\s*(?:times(?![A-Za-z])|倍)",
    }
    found = []
    for unit, pattern in patterns.items():
        for match in re.finditer(pattern, text, re.I):
            value = Decimal(match[1].replace(",", ""))
            subject = _subject(text, match.start()) if unit in {"steps", "hours", "days"} else ""
            metric = _metric(text, match.start()) if unit == "ratio" else ""
            if unit == "days":
                unit_name, value = "hours", value * 24
            else:
                unit_name = unit
            found.append(dict(value=value, unit=unit_name, subject=subject, metric=metric,
                              model=match.groupdict().get("model") or "",
                              context=text[max(0, match.start()-35):match.end()+35]))
    return found


def claim_issues(text, source, *, field="fact", metadata_text="", years=(), single_document=True):
    normalized, original = normalize_quantities(text), normalize_quantities(source)
    issues = numeric_issues(normalized, original, field=field,
                            metadata_text=normalize_quantities(metadata_text), years=years)
    measured = quantities(source)
    editorial = field.startswith("reading_plan") and not re.search(r"训练|train", text, re.I)
    for claim in quantities(text):
        if editorial and claim["unit"] == "hours":
            continue
        same_unit = [item for item in measured if item["unit"] == claim["unit"]]
        # A measured quantity needs its own unit and condition, including when
        # another unit happens to have the same numeric value.
        if not any(
            item["value"] == claim["value"]
            and item["subject"] != "ambiguous" and claim["subject"] != "ambiguous"
            and (not claim["subject"] or claim["subject"] == item["subject"])
            and (not claim["metric"] or claim["metric"] == item["metric"])
            and (not claim["model"] or claim["model"].lower() == item["model"].lower())
            for item in same_unit
        ):
            issues.append(dict(number=str(claim["value"]), context=claim["context"],
                reason="数值与单位、对象或实验条件不匹配"))
    # Known publication and revision dates have different meanings.
    if single_document and re.search(r"首次提出|最早提出|first introduced|first proposed", text, re.I):
        conference = re.findall(
            r"(?:NIPS|NeurIPS|ICLR|ICML|AAAI|ACL|EMNLP|CVPR|ICCV)[^\n]{0,30}?\b((?:19|20)\d{2})\b",
            metadata_text)
        for match in re.finditer(r"((?:19|20)\d{2})\s*年", text):
            if conference and int(match[1]) != min(map(int, conference)):
                issues.append(dict(number=match[1], context=match[0],
                    reason="方法提出年份与会议元数据不符，不能使用版本上传日期替代"))
    return issues
