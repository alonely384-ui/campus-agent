"""Context-aware numeric guards. Experimental quantities stay citation-scoped."""
import re
import unicodedata
from decimal import Decimal

NUMBER = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?")


def _normalize(text):
    return unicodedata.normalize('NFKC', text).replace('−', '-')


def _value(match, text):
    value = Decimal(match.group().replace(',', ''))
    # Hyphens in GPT-3 and ranges are punctuation, not negative quantities.
    before = text[:match.start()]
    if before.endswith('-') and (len(before) == 1 or not before[-2].isalnum()):
        value = -value
    return value


def publication_years(first_page):
    text = _normalize(first_page)
    years = set()
    for line in text.splitlines():
        if re.search(r'arxiv:|\b(?:NIPS|NeurIPS|ICLR|ICML|AAAI|ACL|EMNLP|CVPR|ICCV|ECCV)\b', line, re.I):
            years.update(int(value) for value in re.findall(r'\b(?:19|20)\d{2}\b', line))
    return years


def numeric_issues(text, source, *, field='fact', metadata_text='', years=()):
    """Return unsupported occurrences, excluding verified navigation/metadata.

    metadata_text is restricted by the caller to the item's own document(s).
    Bare experimental numbers never fall back to metadata_text.
    """
    text, source, metadata_text = map(_normalize, (text, source, metadata_text))
    supported_values = {_value(match, source) for match in NUMBER.finditer(source)}
    exempt = []

    if field.endswith('.heading') or field == 'heading':
        match = re.match(r'^\s*(?:\d{1,2}[.、)]|第\d{1,2}[章节])\s*', text)
        if match:
            exempt.append(match.span())

    # Formula indices identify variables, not measured parameter values.
    exempt.extend(match.span() for match in re.finditer(r'\bW\s*_?\s*\d{1,2}(?!\d)', text))

    # A known identifier can be resolved elsewhere in the same PDF. Unknown
    # hardware/model/dataset identifiers are still rejected.
    identifier = r'(?<![A-Za-z0-9_.])(?:GPT-?\d+(?:\.\d+)?|[PVAH]\d{2,3})(?![A-Za-z0-9_]|[.]\d)'
    known_identifiers = {match.group().casefold() for match in re.finditer(identifier, metadata_text)}
    for match in re.finditer(identifier, text):
        token = re.sub(r'\s+', '', match.group()).casefold()
        if token in known_identifiers:
            exempt.append(match.span())

    dataset = r'(?<![A-Za-z0-9_])WMT\s*\d{2,4}(?!\d)'
    for match in re.finditer(dataset, text, re.I):
        token = re.sub(r'\s+', '', match.group()).casefold()
        if token in {re.sub(r'\s+', '', known.group()).casefold() for known in re.finditer(dataset, metadata_text, re.I)}:
            exempt.append(match.span())

    # Publication dates require explicit first-page bibliographic metadata.
    for match in re.finditer(r'(?<!\d)(?:19|20)\d{2}\s*年|\b(?:in|since|published in|year)\s+((?:19|20)\d{2})\b', text, re.I):
        number = NUMBER.search(match.group())
        if number and int(number.group()) in years:
            exempt.append(match.span())

    # A section reference is checked as a section heading in the same PDF.
    references = r'第\s*(\d+(?:\.\d+)*)\s*[章节]|\b(?:section|sec\.?|chapter)\s+(\d+(?:\.\d+)*)|§\s*(\d+(?:\.\d+)*)'
    for match in re.finditer(references, text, re.I):
        number = next(value for value in match.groups() if value)
        heading = r'(?:^|\n)\s*' + re.escape(number) + r'(?:\s*\n|\s+[A-Za-z\u4e00-\u9fff])'
        if re.search(heading, metadata_text):
            exempt.append(match.span())

    if field.startswith('reading_plan'):
        suggestion = r'(?:建议|计划|预计|安排|预留|阅读|研读)\s*(?:用|花|在|于)?\s*\d+(?:\s*[—–~至到-]\s*\d+)?\s*(?:天|周|小时|分钟)'
        exempt.extend(match.span() for match in re.finditer(suggestion, text))
        schedule = r'第?\s*\d+(?:\s*[—–~至到-]\s*\d+)?\s*(?:天|周|小时|分钟)\s*(?:阅读|研读|复习|核对|学习)'
        exempt.extend(match.span() for match in re.finditer(schedule, text))

    issues = []
    for match in NUMBER.finditer(text):
        if any(start <= match.start() and match.end() <= end for start, end in exempt):
            continue
        if _value(match, text) not in supported_values:
            issues.append({'number': match.group(), 'context': text[max(0, match.start()-20):match.end()+20]})
    return issues


def _numeric_supported(text, source, **kwargs):
    return not numeric_issues(text, source, **kwargs)
