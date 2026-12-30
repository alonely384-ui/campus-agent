"""AG-DEEP13：双模型互盲协作与证据核验核心（纯离线可注入异步内核，暂不挂载 HTTP 路由）。

接入接口与边界说明：
1. 调用方通过可注入异步函数接入具体模型实现：
   - `primary_fn(question, evidence)` -> `ModelReviewOutput | dict`
   - `secondary_fn(question, evidence)` -> `ModelReviewOutput | dict`
   - 可选 `recheck_fn(question, evidence, conflicts)` -> `ModelReviewOutput | dict`（至多 1 次）
   - 可选 `merge_fn(question, evidence, primary_verified, secondary_verified, unresolved_conflicts)` -> `ModelReviewOutput | dict`
   本模块本身不发真实网络请求、不读外部 API 密钥、不修改 `app/llm.py` 或 `app/main.py`。
2. 模型标签约定（供后续总体集成对接参考）：
   - 主模型默认标签：`deepseek`
   - 第二云模型默认标签：`minim4_pending`（仅保留 MiniMax 意图占位；具体模型名与地域/端点尚未核实，
     严禁在本模块硬编码未核实模型 ID、端点或 API Key）
   - 本地模型：`qwen2.5:3b` 仍保留作为本地备用标签，可由调用方显式传入。
3. 运行保护上限：
   - 单次模型调用超时：`per_call_timeout`（默认 5.0 秒）
   - 整轮总超时：`overall_timeout`（默认 12.0 秒）
   - 总调用次数预算：`max_total_calls`（默认 4 次：2 路互盲 + 至多 1 次补查复核 + 1 次主模型合并）
   - 超时或异常时显式取消未完成任务并 `await` 清理，确保无悬空后台协程，正确透传外部 `CancelledError`。
4. 严格证据与事实核验硬规则：
   - 不仅校验 `evidence_id` / `source` / `page` / `quote` 出处定位，还必须校验主张与原句的：
     (a) 数值精确一致（保护小数点与负号，`8` != `16`、`0.2` != `2`、`-0.5` != `0.5`）；
     (b) 单位与量级兼容（如 `million` vs `billion`、`hours` vs `days`、`%`）；
     (c) 否定极性一致（原文肯定与主张否定，或原文否定与主张肯定，一律拒绝）；
     (d) 关键条件与范围限定一致（如 `base` vs `big`、`at least` vs `at most`、`per-model` vs `total`、`only`）。
   - **即使双模型共识，只要未通过事实核验（或标注不确定），一律入 `rejected_claims`，仅保留原句到 `quote_only_notes` 而不进 `verified_claims`。**
   - **未决分歧绝对禁止将主模型结论放入 `verified_claims`**，统一留存 `unresolved_conflicts`。
   - 主模型独立合并输出（`merge_fn`）同样必须二次通过 `_verify_claim`；预算或时间不足时显式降级。
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
import re
import time
from typing import Any, Awaitable, Callable


@dataclass(frozen=True)
class EvidenceItem:
    """统一证据输入项（冻结不可变，防止双模型并发期间互相污染）。"""

    evidence_id: str
    source: str
    page: int | None
    text: str


@dataclass
class ClaimItem:
    """单条待核验断言。"""

    claim_id: str
    topic: str
    statement: str
    evidence_id: str
    source: str
    page: int | None
    quote: str
    stance: str = "affirm"
    value: str | None = None
    model: str = ""
    rejection_reason: str = ""


@dataclass
class ModelReviewOutput:
    """单个可注入模型函数的输出结构。"""

    model: str = ""
    claims: list[ClaimItem] = field(default_factory=list)
    summary: str = ""
    usage: dict[str, int] = field(default_factory=dict)


@dataclass
class ConflictItem:
    """双模型已核验断言间的冲突记录。"""

    topic: str
    primary_claim: ClaimItem
    secondary_claim: ClaimItem
    reason: str
    resolved_by_recheck: bool = False
    resolution_note: str = ""


@dataclass
class DeepReviewResult:
    """双模型互盲协同与证据核验的完整可观测输出。"""

    question: str
    primary_model: str
    secondary_model: str
    verified_claims: list[ClaimItem] = field(default_factory=list)
    rejected_claims: list[ClaimItem] = field(default_factory=list)
    unresolved_conflicts: list[ConflictItem] = field(default_factory=list)
    quote_only_notes: list[dict[str, Any]] = field(default_factory=list)
    merged_summary: str = ""
    degraded: bool = False
    degraded_reasons: list[str] = field(default_factory=list)
    status: str = "ok"
    stages: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, Any] = field(default_factory=dict)
    total_calls: int = 0
    interpretation: str = ""


ReviewCallable = Callable[[str, list[EvidenceItem]], Awaitable[ModelReviewOutput | dict[str, Any]]]
RecheckCallable = Callable[
    [str, list[EvidenceItem], list[ConflictItem]], Awaitable[ModelReviewOutput | dict[str, Any]]
]
MergeCallable = Callable[
    [str, list[EvidenceItem], list[ClaimItem], list[ClaimItem], list[ConflictItem]],
    Awaitable[ModelReviewOutput | dict[str, Any]],
]


_CITATION_BRACKET_RE = re.compile(r"\[来源\s*[:：][^\]\n]*\]|第\s*\d+\s*页")
# 匹配科学计数法、NxM 二维尺寸、带可选负号和小数点的数值；严格限定负号前瞻，避免把 GPT-3 拆出 -3
_NUMBER_RE = re.compile(
    r"(?:(?<=^)|(?<=[\s=:(\[（,，；;、为是]))(-?\d+(?:\.\d+)?[eE][+-]?\d+)(?![A-Za-z0-9_.])"
    r"|(?<![A-Za-z0-9_.-])(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)(?![A-Za-z0-9_.])"
    r"|(?:(?<=^)|(?<=[\s=:(\[（,，；;、为是]))(-\d{1,3}(?:,\d{3})*(?:\.\d+)?|-\d+(?:\.\d+)?)(?![A-Za-z0-9_.])"
    r"|(?<![A-Za-z0-9_.-])(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?![A-Za-z0-9_.])"
)
_NUMBER_WITH_UNIT_RE = re.compile(
    r"(?:(?:(?<=^)|(?<=[\s=:(\[（,，；;、为是]))(-\d{1,3}(?:,\d{3})+(?:\.\d+)?|-\d+(?:\.\d+)?)"
    r"|(?<![A-Za-z0-9_.-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?))"
    r"\s*(%|％|percent\b|billion\b|十亿|million\b|百万|trillion\b|万亿|thousand\b|"
    r"hours?\b|小时|days?\b|天|mins?\b|minutes?\b|分钟|ms\b|毫秒|secs?\b|seconds?\b|秒|"
    r"gpus?\b|tpus?\b|tokens?\b|heads?\b|layers?\b|parameters?\b|params?\b|gb\b|mb\b|kb\b|tb\b|"
    r"(?<![A-Za-z])[bmk](?![A-Za-z]))?",
    re.IGNORECASE,
)
# 字母开头的硬件/模型/数据集编码（如 P100、V100、A100、GPT-3、WMT14、TPUv3），天然排除 175B/16x16/1e-4
_ENTITY_CODE_RE = re.compile(
    r"\b(?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z0-9-]*\d)[A-Za-z][A-Za-z0-9-]{1,15}\b"
)

_UNIT_CANONICAL: dict[str, tuple[str, str]] = {
    "%": ("percent", "percent"),
    "％": ("percent", "percent"),
    "percent": ("percent", "percent"),
    "k": ("scale", "thousand"),
    "thousand": ("scale", "thousand"),
    "千": ("scale", "thousand"),
    "m": ("scale", "million"),
    "million": ("scale", "million"),
    "百万": ("scale", "million"),
    "b": ("scale", "billion"),
    "billion": ("scale", "billion"),
    "十亿": ("scale", "billion"),
    "t": ("scale", "trillion"),
    "trillion": ("scale", "trillion"),
    "万亿": ("scale", "trillion"),
    "ms": ("time", "ms"),
    "毫秒": ("time", "ms"),
    "s": ("time", "second"),
    "sec": ("time", "second"),
    "secs": ("time", "second"),
    "second": ("time", "second"),
    "seconds": ("time", "second"),
    "秒": ("time", "second"),
    "min": ("time", "minute"),
    "mins": ("time", "minute"),
    "minute": ("time", "minute"),
    "minutes": ("time", "minute"),
    "分钟": ("time", "minute"),
    "h": ("time", "hour"),
    "hr": ("time", "hour"),
    "hour": ("time", "hour"),
    "hours": ("time", "hour"),
    "小时": ("time", "hour"),
    "day": ("time", "day"),
    "days": ("time", "day"),
    "天": ("time", "day"),
    "gpu": ("hw", "gpu"),
    "gpus": ("hw", "gpu"),
    "tpu": ("hw", "tpu"),
    "tpus": ("hw", "tpu"),
    "gb": ("size", "gb"),
    "mb": ("size", "mb"),
    "kb": ("size", "kb"),
    "tb": ("size", "tb"),
    "token": ("tok", "token"),
    "tokens": ("tok", "token"),
    "head": ("struct", "head"),
    "heads": ("struct", "head"),
    "layer": ("struct", "layer"),
    "layers": ("struct", "layer"),
    "param": ("param", "param"),
    "params": ("param", "param"),
    "parameter": ("param", "param"),
    "parameters": ("param", "param"),
}

_NEGATION_EN_RE = re.compile(
    r"\b(?:not|no|never|without|none|neither|nor|cannot|can't|couldn't|won't|wouldn't|"
    r"shouldn't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|hasn't|haven't|"
    r"fail\s+to|failed\s+to|fails\s+to|lacks?|lacked)\b",
    re.IGNORECASE,
)
_NEGATION_ZH_RE = re.compile(
    r"(?:并非|不是|不会|不能|不可|不再|没有|未曾|未能|并未|尚未|不采用|不使用|不依赖|不含|"
    r"不包含|不包括|无法|未报告|未采用|未使用|(?<![\u4e00-\u9fff])未(?=[\u4e00-\u9fff]))"
)
_NEGATIVE_STANCES = {"refute", "deny", "negate", "false", "negative", "contradict"}
_UNCERTAIN_STANCES = {"uncertain", "unknown", "unverified", "conflict"}

_MODEL_SIZE_QUALS = ("base", "big", "large", "small", "tiny")
_EXCLUSIVE_RE = re.compile(r"\bonly\b|仅|只|唯一", re.IGNORECASE)
_LOWER_BOUND_RE = re.compile(r"\bat\s+least\b|>=|≥|至少|不少于", re.IGNORECASE)
_UPPER_BOUND_RE = re.compile(r"\bat\s+most\b|<=|≤|至多|最多|不超过", re.IGNORECASE)
_GT_BOUND_RE = re.compile(r"\bmore\s+than\b|\bgreater\s+than\b|超过|大于|以上", re.IGNORECASE)
_LT_BOUND_RE = re.compile(r"\bless\s+than\b|\bfewer\s+than\b|少于|低于|以下", re.IGNORECASE)
_PER_UNIT_RE = re.compile(r"\bper[- ]?(?:model|step|token|layer|head)\b|单个|逐模型|每步|每层", re.IGNORECASE)
_TOTAL_SCOPE_RE = re.compile(r"\btotal\b|\boverall\b|\bcombined\b|总计|合计|一共", re.IGNORECASE)


def _norm_ws(text: str) -> str:
    return " ".join((text or "").split()).casefold()


def _parse_decimal(raw: str) -> Decimal | None:
    cleaned = raw.replace(",", "").strip()
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def _extract_numbers(text: str, *, strip_citations: bool = False) -> list[Decimal]:
    src = _CITATION_BRACKET_RE.sub(" ", text or "") if strip_citations else (text or "")
    # A period terminating a sentence is not a decimal point or version separator.
    src = re.sub(r"(?<=\d)\.(?=\s|$)", " ", src)
    out: list[Decimal] = []
    for m in _NUMBER_RE.finditer(src):
        if m.group(2) is not None and m.group(3) is not None:
            for tok in (m.group(2), m.group(3)):
                val = _parse_decimal(tok)
                if val is not None:
                    out.append(val)
            continue
        token = m.group(1) or m.group(4) or m.group(5)
        if token is None:
            continue
        val = _parse_decimal(token)
        if val is not None:
            out.append(val)
    return out


def _extract_number_units(text: str, *, strip_citations: bool = False) -> list[tuple[Decimal, tuple[str, str] | None]]:
    src = _CITATION_BRACKET_RE.sub(" ", text or "") if strip_citations else (text or "")
    items: list[tuple[Decimal, tuple[str, str] | None]] = []
    for m in _NUMBER_WITH_UNIT_RE.finditer(src):
        num_raw = m.group(1) or m.group(2)
        unit_raw = m.group(3)
        if not num_raw:
            continue
        val = _parse_decimal(num_raw)
        if val is None:
            continue
        canon = _UNIT_CANONICAL.get(unit_raw.casefold()) if unit_raw else None
        items.append((val, canon))
    return items


def _extract_entity_codes(text: str, *, strip_citations: bool = False) -> set[str]:
    src = _CITATION_BRACKET_RE.sub(" ", text or "") if strip_citations else (text or "")
    return {re.sub(r"-+", "", m.group(0).casefold()) for m in _ENTITY_CODE_RE.finditer(src)}


def _has_negation(text: str) -> bool:
    return bool(_NEGATION_EN_RE.search(text or "") or _NEGATION_ZH_RE.search(text or ""))


def _check_conditions(claim_text: str, quote_text: str) -> str:
    c_low = claim_text.casefold()
    q_low = quote_text.casefold()

    # 1. 模型尺寸限定（如 quote 说 big/base 而主张写另一个）
    q_sizes = {w for w in _MODEL_SIZE_QUALS if re.search(rf"\b{w}\b", q_low)}
    c_sizes = {w for w in _MODEL_SIZE_QUALS if re.search(rf"\b{w}\b", c_low)}
    if c_sizes - q_sizes:
        if q_sizes or _EXCLUSIVE_RE.search(c_low):
            return "condition_mismatch"

    # 2. 排他限定词（only/仅/只）：主张引入了原文未出现的绝对限定
    if _EXCLUSIVE_RE.search(claim_text) and not _EXCLUSIVE_RE.search(quote_text):
        return "condition_mismatch"

    # 3. 上下界比较方向（至少 vs 至多、大于 vs 小于）
    for c_re, opp_re in (
        (_LOWER_BOUND_RE, _UPPER_BOUND_RE),
        (_UPPER_BOUND_RE, _LOWER_BOUND_RE),
        (_GT_BOUND_RE, _LT_BOUND_RE),
        (_LT_BOUND_RE, _GT_BOUND_RE),
    ):
        if c_re.search(claim_text):
            if opp_re.search(quote_text) or not c_re.search(quote_text):
                return "condition_mismatch"

    # 4. 作用域（per-model/单个 vs total/总计）
    if _PER_UNIT_RE.search(claim_text) and _TOTAL_SCOPE_RE.search(quote_text) and not _PER_UNIT_RE.search(quote_text):
        return "condition_mismatch"
    if _TOTAL_SCOPE_RE.search(claim_text) and _PER_UNIT_RE.search(quote_text) and not _TOTAL_SCOPE_RE.search(quote_text):
        return "condition_mismatch"

    return ""


def _coerce_claim(raw: ClaimItem | dict[str, Any], default_model: str) -> ClaimItem:
    if isinstance(raw, ClaimItem):
        return ClaimItem(
            claim_id=raw.claim_id,
            topic=raw.topic,
            statement=raw.statement,
            evidence_id=raw.evidence_id,
            source=raw.source,
            page=raw.page,
            quote=raw.quote,
            stance=raw.stance,
            value=raw.value,
            model=raw.model or default_model,
            rejection_reason=raw.rejection_reason,
        )
    return ClaimItem(
        claim_id=str(raw.get("claim_id") or ""),
        topic=str(raw.get("topic") or ""),
        statement=str(raw.get("statement") or ""),
        evidence_id=str(raw.get("evidence_id") or ""),
        source=str(raw.get("source") or ""),
        page=raw.get("page"),
        quote=str(raw.get("quote") or ""),
        stance=str(raw.get("stance") or "affirm"),
        value=raw.get("value"),
        model=str(raw.get("model") or default_model),
    )


def _coerce_output(raw: ModelReviewOutput | dict[str, Any] | None, default_model: str) -> ModelReviewOutput:
    if raw is None:
        return ModelReviewOutput(model=default_model)
    if isinstance(raw, ModelReviewOutput):
        return ModelReviewOutput(
            model=raw.model or default_model,
            claims=[_coerce_claim(c, raw.model or default_model) for c in raw.claims],
            summary=raw.summary or "",
            usage={str(k): int(v) for k, v in (raw.usage or {}).items() if isinstance(v, (int, float))},
        )
    if isinstance(raw, dict):
        model = str(raw.get("model") or default_model)
        raw_claims = raw.get("claims") or []
        usage = {
            str(k): int(v)
            for k, v in (raw.get("usage") or {}).items()
            if isinstance(v, (int, float))
        }
        return ModelReviewOutput(
            model=model,
            claims=[_coerce_claim(c, model) for c in raw_claims],
            summary=str(raw.get("summary") or ""),
            usage=usage,
        )
    raise TypeError(f"Unsupported review output type: {type(raw).__name__}")


def _verify_claim(
    claim: ClaimItem, evidence_map: dict[str, EvidenceItem]
) -> tuple[bool, ClaimItem]:
    """严格核验单条断言的出处与事实（数值/单位/极性/条件）是否一致。"""
    def _reject(reason: str) -> tuple[bool, ClaimItem]:
        return False, ClaimItem(**{**claim.__dict__, "rejection_reason": reason})

    ev_id = (claim.evidence_id or "").strip()
    if not ev_id or ev_id not in evidence_map:
        return _reject("unknown_evidence_id")

    ev = evidence_map[ev_id]
    if (claim.source or "").strip() != ev.source.strip():
        return _reject("source_mismatch")

    if claim.page != ev.page:
        return _reject("page_mismatch")

    quote_raw = (claim.quote or "").strip()
    if not quote_raw:
        return _reject("missing_quote")

    quote_norm = _norm_ws(quote_raw)
    text_norm = _norm_ws(ev.text)
    if not quote_norm or quote_norm not in text_norm:
        compact_q = re.sub(r"[\W_]+", "", quote_norm)
        compact_t = re.sub(r"[\W_]+", "", text_norm)
        if not (len(compact_q) >= 4 and compact_q in compact_t):
            return _reject("quote_not_found")

    stance_low = (claim.stance or "").strip().casefold()
    if stance_low in _UNCERTAIN_STANCES:
        return _reject("uncertain_claim")

    # ---- 事实核验 1：数值一致性（保护小数点与负号）----
    quote_nums = _extract_numbers(quote_raw, strip_citations=False)
    stmt_nums = _extract_numbers(claim.statement, strip_citations=True)
    val_nums = _extract_numbers(str(claim.value or ""), strip_citations=False)
    claim_nums = [*stmt_nums, *val_nums]
    if claim_nums:
        if not quote_nums:
            return _reject("numeric_mismatch")
        for num in claim_nums:
            if not any(num == qn for qn in quote_nums):
                return _reject("numeric_mismatch")

    # ---- 事实核验 2：单位与量级一致性（含防量级/百分号剥离）----
    q_pairs = _extract_number_units(quote_raw, strip_citations=False)
    c_pairs = _extract_number_units(
        f"{claim.statement} {claim.value or ''}", strip_citations=True
    )
    for c_val, c_unit in c_pairs:
        matching_q_units = [q_unit for q_val, q_unit in q_pairs if q_val == c_val]
        if c_unit is None:
            # 原句中该数值每次出现都绑定了量级（million/billion/...）或百分号（%），主张不得剥离
            if matching_q_units and all(
                q_u is not None and q_u[0] in ("scale", "percent") for q_u in matching_q_units
            ):
                return _reject("unit_mismatch")
            continue
        if not matching_q_units:
            return _reject("numeric_mismatch")
        if not any(q_unit == c_unit for q_unit in matching_q_units):
            return _reject("unit_mismatch")

    # ---- 事实核验 3：硬件/模型字母数字实体一致性（如 P100 vs V100、GPT-3 vs GPT-4）----
    claim_codes = _extract_entity_codes(
        f"{claim.statement} {claim.value or ''}", strip_citations=True
    )
    if claim_codes:
        quote_compact = re.sub(r"-+", "", quote_raw.casefold())
        quote_codes = _extract_entity_codes(quote_raw, strip_citations=False)
        for code in claim_codes:
            if code not in quote_codes and code not in quote_compact:
                return _reject("entity_mismatch")

    # ---- 事实核验 4：否定极性一致性 ----
    quote_neg = _has_negation(quote_raw)
    claim_neg = _has_negation(claim.statement) or (stance_low in _NEGATIVE_STANCES)
    if quote_neg != claim_neg:
        return _reject("negation_mismatch")

    # ---- 事实核验 5：条件与范围限定一致性 ----
    cond_err = _check_conditions(f"{claim.statement} {claim.value or ''}", quote_raw)
    if cond_err:
        return _reject(cond_err)

    # The numeric/unit checks above are necessary but cannot bind an entity or
    # attribute to a value. Until a semantic verifier is available, certify
    # numeric assertions in multi-value evidence only as contiguous extracts.
    # Translations/paraphrases fall back to unverified source quotations.
    # Keep decimal points,
    # signs, operators, table cells and word boundaries intact.
    if claim_nums and len(set(_extract_numbers(ev.text))) > 1:
        def tokens(text: str) -> list[str]:
            result = re.findall(r"\w+|[^\w\s]", text.casefold(), re.UNICODE)
            while result and result[-1] in (".", "。"):
                result.pop()
            return result

        # A complete scalar assignment may precede descriptive prose.
        # Never split an attached suffix, a decimal, or an explicit unit.
        assignment = re.fullmatch(r"[A-Za-z_]\w*\s*=\s*-?\d+(?:\.\d+)?", claim.statement.strip())
        scalar = bool(assignment and re.search(
            r"(?<!\w)" + re.escape(claim.statement.strip()) + r"\s+(?:parallel|independent|identical|stacked|consecutive)\s+\w+", quote_raw, re.I)
            and all(unit is None for number,unit in q_pairs if number in stmt_nums))
        statement_tokens = tokens(claim.statement)
        quote_tokens = tokens(quote_raw)
        if not statement_tokens or not any(
            quote_tokens[i:i + len(statement_tokens)] == statement_tokens
            and not (
                re.fullmatch(r"\d+", statement_tokens[-1])
                and not scalar
                and i + len(statement_tokens) < len(quote_tokens)
                and re.match(r"\w", quote_tokens[i + len(statement_tokens)])
            )
            for i in range(len(quote_tokens) - len(statement_tokens) + 1)
        ):
            return _reject("relation_unverified")
    return True, ClaimItem(**{**claim.__dict__, "rejection_reason": ""})


def _comparable_value(raw: str) -> str:
    value = _norm_ws(raw)
    # Compare multipliers regardless of grouping and the written unit.
    multiplier = re.fullmatch(r"(\d{1,3}(?:,\d{3})+|\d+)(?:\s*(?:times|倍|×|x))", value, re.I)
    if multiplier:
        return multiplier.group(1).replace(",", "")
    if re.fullmatch(r"-?\d{1,3}(?:,\d{3})+(?:\.\d+)?", value):
        return value.replace(",", "")
    if value in {"图文对", "图文样本对", "图像文本对", "图像文本配对", "image-text pairs",
                 "image-text pair", "(image, text) pairs", "image–text pairs"}:
        return "image-text pair"
    return value


def _claims_conflict(primary_claim: ClaimItem, secondary_claim: ClaimItem) -> bool:
    p_stance = (primary_claim.stance or "").strip().casefold()
    s_stance = (secondary_claim.stance or "").strip().casefold()
    if p_stance == "conflict" or s_stance == "conflict":
        return True
    if p_stance != s_stance:
        return True
    if primary_claim.value is not None and secondary_claim.value is not None:
        if _comparable_value(str(primary_claim.value)) != _comparable_value(str(secondary_claim.value)):
            return True
    return False


async def _cancel_task_safely(task: asyncio.Task[Any]) -> None:
    if not task.done():
        task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def _run_bounded_call(
    coro_fn: Callable[..., Awaitable[Any]],
    *args: Any,
    timeout: float,
) -> tuple[str, Any, int]:
    """执行单次带超时保护的异步调用，超时时确保子任务被取消并等待清理。

    返回 (outcome_state, payload_or_reason, duration_ms)，其中 outcome_state 为
    `"ok"` | `"timeout"` | `"error"`。外部取消 `CancelledError` 直接传播。
    """
    started = time.perf_counter()
    child = asyncio.create_task(coro_fn(*args))
    try:
        res = await asyncio.wait_for(child, timeout=max(0.001, timeout))
        return "ok", res, int((time.perf_counter() - started) * 1000)
    except asyncio.TimeoutError:
        await _cancel_task_safely(child)
        return "timeout", f"调用超时 (>{timeout:.2f}s)", int((time.perf_counter() - started) * 1000)
    except asyncio.CancelledError:
        await _cancel_task_safely(child)
        raise
    except Exception as exc:  # noqa: BLE001
        return "error", f"{type(exc).__name__}: {exc}", int((time.perf_counter() - started) * 1000)


def _merge_usage(raw_usages: dict[str, dict[str, int]]) -> dict[str, Any]:
    totals = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    by_model: dict[str, dict[str, int]] = {}
    for model, u in raw_usages.items():
        slot = by_model.setdefault(model, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0})
        for key in totals:
            val = int(u.get(key, 0) or 0)
            slot[key] += val
            totals[key] += val
    return {"by_model": by_model, "total": totals}


def _provenance_ok_for_quote(claim: ClaimItem, evidence_map: dict[str, EvidenceItem]) -> bool:
    ev_id = (claim.evidence_id or "").strip()
    if not ev_id or ev_id not in evidence_map:
        return False
    ev = evidence_map[ev_id]
    if (claim.source or "").strip() != ev.source.strip() or claim.page != ev.page:
        return False
    q_norm = _norm_ws(claim.quote)
    t_norm = _norm_ws(ev.text)
    return bool(q_norm and q_norm in t_norm)


def _append_quote_note(
    notes: list[dict[str, Any]],
    claim: ClaimItem,
    evidence_map: dict[str, EvidenceItem],
    reason: str,
) -> None:
    if not _provenance_ok_for_quote(claim, evidence_map):
        return
    entry = {
        "evidence_id": claim.evidence_id,
        "source": claim.source,
        "page": claim.page,
        "quote": claim.quote,
        "topic": claim.topic,
        "model": claim.model,
        "reason": reason,
    }
    if not any(
        n["evidence_id"] == entry["evidence_id"] and n["quote"] == entry["quote"] and n["reason"] == entry["reason"]
        for n in notes
    ):
        notes.append(entry)


async def run_deep_review(
    *,
    question: str,
    evidence: list[EvidenceItem],
    primary_fn: ReviewCallable,
    secondary_fn: ReviewCallable,
    recheck_fn: RecheckCallable | None = None,
    merge_fn: MergeCallable | None = None,
    primary_model: str = "deepseek",
    secondary_model: str = "minim4_pending",
    per_call_timeout: float = 5.0,
    overall_timeout: float = 12.0,
    max_total_calls: int = 4,
    review_relations: bool = False,
) -> DeepReviewResult:
    """运行一轮双模型互盲并行审校、严格事实核验与证据约束合并。

    所有调用均只传入不可变副本 `(question, list(evidence))`，互不可见对方草稿；
    严格限制 `max_total_calls`（默认 4，其中 `recheck_fn` 至多触发 1 次、`merge_fn` 至多 1 次）。
    """
    overall_start = time.perf_counter()
    deadline = overall_start + max(0.01, overall_timeout)
    evidence_copy = list(evidence)
    evidence_map = {ev.evidence_id: ev for ev in evidence_copy if ev.evidence_id}

    stages: list[dict[str, Any]] = []
    usage_by_model: dict[str, dict[str, int]] = {}
    degraded_reasons: list[str] = []
    quote_only_notes: list[dict[str, Any]] = []
    total_calls = 0

    if max_total_calls <= 0:
        return DeepReviewResult(
            question=question,
            primary_model=primary_model,
            secondary_model=secondary_model,
            degraded=True,
            degraded_reasons=["调用预算为 0，未执行评审"],
            status="failed",
            stages=[{"stage": "budget_guard", "ok": False, "detail": "max_total_calls<=0"}],
            usage=_merge_usage(usage_by_model),
            total_calls=0,
        )

    # ---- Stage 1: 互盲并发生成 ----
    t_blind = asyncio.create_task(
        _run_bounded_call(
            primary_fn,
            question,
            list(evidence_copy),
            timeout=min(per_call_timeout, overall_timeout),
        )
    )
    tasks: list[tuple[str, str, asyncio.Task[tuple[str, Any, int]]]] = [
        ("primary", primary_model, t_blind),
    ]
    total_calls += 1

    if max_total_calls >= 2:
        t_secondary = asyncio.create_task(
            _run_bounded_call(
                secondary_fn,
                question,
                list(evidence_copy),
                timeout=min(per_call_timeout, overall_timeout),
            )
        )
        tasks.append(("secondary", secondary_model, t_secondary))
        total_calls += 1
    else:
        degraded_reasons.append("预算不足，未调用第二模型")

    outcomes: dict[str, tuple[str, Any, int]] = {}
    overall_timed_out = False
    try:
        remaining = max(0.001, deadline - time.perf_counter())
        _done, pending = await asyncio.wait(
            [t for _, _, t in tasks],
            timeout=remaining,
        )
        if pending:
            overall_timed_out = True
            for p_task in pending:
                await _cancel_task_safely(p_task)
    except asyncio.CancelledError:
        for _, _, t in tasks:
            await _cancel_task_safely(t)
        raise

    for role_name, _model_name, task in tasks:
        if task.done() and not task.cancelled():
            try:
                state, payload, ms = task.result()
            except Exception as exc:  # noqa: BLE001
                state, payload, ms = "error", f"{type(exc).__name__}: {exc}", 0
        else:
            state, payload, ms = "timeout", f"总超时截断 (>{overall_timeout:.2f}s)", int(
                (time.perf_counter() - overall_start) * 1000
            )
        outcomes[role_name] = (state, payload, ms)

    parsed_outputs: dict[str, ModelReviewOutput] = {}
    for role_name, model_name, _ in tasks:
        state, payload, ms = outcomes[role_name]
        if state == "ok":
            try:
                parsed = _coerce_output(payload, model_name)
                parsed_outputs[role_name] = parsed
                usage_by_model[parsed.model] = {
                    k: usage_by_model.get(parsed.model, {}).get(k, 0) + v
                    for k, v in parsed.usage.items()
                }
            except Exception as exc:  # noqa: BLE001
                state = "error"
                payload = f"输出格式异常: {exc}"
        if state != "ok":
            degraded_reasons.append(f"{role_name}({model_name}) {state}: {payload}")
        stages.append(
            {
                "stage": f"blind_{role_name}",
                "model": model_name,
                "status": state,
                "duration_ms": ms,
                "error": "" if state == "ok" else str(payload),
            }
        )

    primary_ok = "primary" in parsed_outputs
    secondary_ok = "secondary" in parsed_outputs

    if not primary_ok and not secondary_ok:
        all_timeout = all(outcomes[r][0] == "timeout" for r in outcomes)
        return DeepReviewResult(
            question=question,
            primary_model=primary_model,
            secondary_model=secondary_model,
            verified_claims=[],
            rejected_claims=[],
            unresolved_conflicts=[],
            quote_only_notes=[],
            merged_summary="",
            degraded=True,
            degraded_reasons=degraded_reasons,
            status="timeout" if (all_timeout or overall_timed_out) else "failed",
            stages=stages,
            usage=_merge_usage(usage_by_model),
            total_calls=total_calls,
        )

    # ---- Stage 2: 严格逐条事实与出处核验（禁止无证据/事实不符的共识晋升）----
    verified_by_role: dict[str, list[ClaimItem]] = {"primary": [], "secondary": []}
    pending = {"primary": [], "secondary": []}
    rejected_claims: list[ClaimItem] = []

    for role_name in ("primary", "secondary"):
        out = parsed_outputs.get(role_name)
        if out is None:
            continue
        for claim in out.claims:
            ok, checked = _verify_claim(claim, evidence_map)
            if ok:
                verified_by_role[role_name].append(checked)
            elif review_relations and checked.rejection_reason == "relation_unverified":
                # A proposal may be inspected by the lead, never used as fallback.
                pending[role_name].append(checked)
                _append_quote_note(quote_only_notes, checked, evidence_map, checked.rejection_reason)
            else:
                rejected_claims.append(checked)
                _append_quote_note(quote_only_notes, checked, evidence_map, checked.rejection_reason)

    stages.append(
        {
            "stage": "evidence_verify",
            "primary_verified": len(verified_by_role["primary"]),
            "secondary_verified": len(verified_by_role["secondary"]),
            "pending_relations": sum(map(len, pending.values())),
            "rejected": len(rejected_claims),
        }
    )

    # ---- Stage 3: 全量同主题冲突检测（跨模型 + 同模型内部多条）与最多 1 次定向复核 ----
    p_by_topic: dict[str, list[ClaimItem]] = {}
    for c in verified_by_role["primary"]:
        t_key = _norm_ws(c.topic)
        if t_key:
            p_by_topic.setdefault(t_key, []).append(c)

    s_by_topic: dict[str, list[ClaimItem]] = {}
    for c in verified_by_role["secondary"]:
        t_key = _norm_ws(c.topic)
        if t_key:
            s_by_topic.setdefault(t_key, []).append(c)

    conflicts: list[ConflictItem] = []
    all_topics = sorted(set(p_by_topic) | set(s_by_topic))
    for topic_key in all_topics:
        p_list = p_by_topic.get(topic_key, [])
        s_list = s_by_topic.get(topic_key, [])
        found_pair: tuple[ClaimItem, ClaimItem, str] | None = None
        for pc in p_list:
            for sc in s_list:
                if _claims_conflict(pc, sc):
                    found_pair = (pc, sc, f"立场/数值结论不一致 ({pc.stance} vs {sc.stance})")
                    break
            if found_pair is not None:
                break
        if found_pair is None:
            for side_name, side_list in (("primary", p_list), ("secondary", s_list)):
                for i in range(len(side_list)):
                    for j in range(i + 1, len(side_list)):
                        if _claims_conflict(side_list[i], side_list[j]):
                            found_pair = (
                                side_list[i],
                                side_list[j],
                                f"{side_name} 内部同主题自相矛盾 ({side_list[i].stance} vs {side_list[j].stance})",
                            )
                            break
                    if found_pair is not None:
                        break
                if found_pair is not None:
                    break
        if found_pair is not None:
            c1, c2, reason = found_pair
            conflicts.append(
                ConflictItem(
                    topic=c1.topic,
                    primary_claim=c1,
                    secondary_claim=c2,
                    reason=reason,
                )
            )

    recheck_verified_by_topic: dict[str, ClaimItem] = {}
    remaining_for_recheck = deadline - time.perf_counter()
    if conflicts and recheck_fn is not None:
        if total_calls >= max_total_calls:
            degraded_reasons.append("冲突复核跳过：已达 max_total_calls 上限")
            stages.append({"stage": "conflict_recheck", "status": "skipped_budget", "conflicts": len(conflicts)})
        elif remaining_for_recheck <= 0.05:
            degraded_reasons.append("冲突复核跳过：剩余总时间不足")
            stages.append({"stage": "conflict_recheck", "status": "skipped_timeout", "conflicts": len(conflicts)})
        else:
            total_calls += 1
            rc_state, rc_payload, rc_ms = await _run_bounded_call(
                recheck_fn,
                question,
                list(evidence_copy),
                list(conflicts),
                timeout=min(per_call_timeout, remaining_for_recheck),
            )
            if rc_state == "ok":
                try:
                    rc_out = _coerce_output(rc_payload, primary_model)
                    usage_by_model[rc_out.model] = {
                        k: usage_by_model.get(rc_out.model, {}).get(k, 0) + v
                        for k, v in rc_out.usage.items()
                    }
                    rc_kept = 0
                    for rc_claim in rc_out.claims:
                        ok, checked = _verify_claim(rc_claim, evidence_map)
                        if ok:
                            t_key = _norm_ws(checked.topic)
                            if t_key:
                                recheck_verified_by_topic.setdefault(t_key, checked)
                                rc_kept += 1
                        else:
                            rejected_claims.append(checked)
                            _append_quote_note(quote_only_notes, checked, evidence_map, checked.rejection_reason)
                    stages.append(
                        {
                            "stage": "conflict_recheck",
                            "status": "ok",
                            "duration_ms": rc_ms,
                            "verified": rc_kept,
                        }
                    )
                except Exception as exc:  # noqa: BLE001
                    degraded_reasons.append(f"conflict_recheck format_error: {exc}")
                    stages.append(
                        {
                            "stage": "conflict_recheck",
                            "status": "error",
                            "duration_ms": rc_ms,
                            "error": str(exc),
                        }
                    )
            else:
                degraded_reasons.append(f"conflict_recheck {rc_state}: {rc_payload}")
                stages.append(
                    {
                        "stage": "conflict_recheck",
                        "status": rc_state,
                        "duration_ms": rc_ms,
                        "error": str(rc_payload),
                    }
                )

    unresolved_conflicts: list[ConflictItem] = []
    resolved_topics: set[str] = set()
    for cf in conflicts:
        t_key = _norm_ws(cf.topic)
        rc_winner = recheck_verified_by_topic.get(t_key)
        if rc_winner is not None:
            cf.resolved_by_recheck = True
            cf.resolution_note = f"定向复核依原文裁决：{rc_winner.statement}"
            resolved_topics.add(t_key)
        else:
            unresolved_conflicts.append(cf)
            _append_quote_note(quote_only_notes, cf.primary_claim, evidence_map, "unresolved_conflict")
            _append_quote_note(quote_only_notes, cf.secondary_claim, evidence_map, "unresolved_conflict")

    # ---- 构建未冲突且已核验的基础集合（绝不包含未决分歧，包括主模型断言）----
    unresolved_topics = {_norm_ws(cf.topic) for cf in unresolved_conflicts}
    base_claims: list[ClaimItem] = []
    seen_topics: set[str] = set()

    for t_key in sorted(resolved_topics):
        base_claims.append(recheck_verified_by_topic[t_key])
        seen_topics.add(t_key)

    # Recheck winners must reach the merger along with uncontested claims.
    primary_clean: list[ClaimItem] = list(base_claims)
    for claim in verified_by_role["primary"]:
        t_key = _norm_ws(claim.topic)
        if t_key and (t_key in unresolved_topics or t_key in seen_topics):
            continue
        primary_clean.append(claim)
        base_claims.append(claim)
        if t_key:
            seen_topics.add(t_key)

    secondary_clean: list[ClaimItem] = []
    for claim in verified_by_role["secondary"]:
        t_key = _norm_ws(claim.topic)
        if t_key and (t_key in unresolved_topics or t_key in resolved_topics):
            continue
        if t_key and t_key in seen_topics:
            # Keep alternate supporting quotes available only to the merger.
            secondary_clean.append(claim)
            continue
        if not t_key and any(
            _norm_ws(m.statement) == _norm_ws(claim.statement) and m.evidence_id == claim.evidence_id
            for m in base_claims
        ):
            continue
        secondary_clean.append(claim)
        base_claims.append(claim)
        if t_key:
            seen_topics.add(t_key)

    # ---- Stage 4: 主模型按证据合并 + 输出再核验 ----
    merged_claims: list[ClaimItem] = list(base_claims)
    remaining_for_merge = deadline - time.perf_counter()
    awaiting = {role: [c for c in claims if _norm_ws(c.topic) not in
                       (resolved_topics | unresolved_topics)] for role, claims in pending.items()}
    if merge_fn is not None and (base_claims or any(awaiting.values())):
        if total_calls >= max_total_calls:
            degraded_reasons.append("merge_skipped_budget: 已达 max_total_calls 上限")
            stages.append({"stage": "primary_merge", "status": "skipped_budget"})
        elif remaining_for_merge <= 0.05:
            degraded_reasons.append("merge_skipped_timeout: 剩余总时间不足")
            stages.append({"stage": "primary_merge", "status": "skipped_timeout"})
        else:
            total_calls += 1
            mg_state, mg_payload, mg_ms = await _run_bounded_call(
                merge_fn,
                question,
                list(evidence_copy),
                primary_clean + awaiting["primary"],
                secondary_clean + awaiting["secondary"],
                list(unresolved_conflicts),
                timeout=min(per_call_timeout, remaining_for_merge),
            )
            if mg_state == "ok":
                try:
                    mg_out = _coerce_output(mg_payload, primary_model)
                    usage_by_model[mg_out.model] = {
                        k: usage_by_model.get(mg_out.model, {}).get(k, 0) + v
                        for k, v in mg_out.usage.items()
                    }
                    mg_verified: list[ClaimItem] = []
                    for mg_claim in mg_out.claims:
                        t_key = _norm_ws(mg_claim.topic)
                        if t_key and t_key in unresolved_topics:
                            rej = ClaimItem(**{**mg_claim.__dict__, "rejection_reason": "unresolved_conflict"})
                            rejected_claims.append(rej)
                            _append_quote_note(quote_only_notes, rej, evidence_map, "unresolved_conflict")
                            continue
                        ok, checked = _verify_claim(mg_claim, evidence_map)
                        if ok:
                            mg_verified.append(checked)
                        else:
                            rejected_claims.append(checked)
                            _append_quote_note(quote_only_notes, checked, evidence_map, checked.rejection_reason)
                            degraded_reasons.append(f"merge_claim_rejected: {checked.rejection_reason}")
                    if review_relations and not mg_out.claims:
                        # A deliberate abstention differs from a malformed response.
                        merged_claims = []
                    elif mg_verified:
                        merged_claims = mg_verified
                    else:
                        degraded_reasons.append("merge_output_unverified: 回退至已核验基线")
                    stages.append(
                        {
                            "stage": "primary_merge",
                            "status": "ok",
                            "duration_ms": mg_ms,
                            "verified": len(mg_verified),
                        }
                    )
                except Exception as exc:  # noqa: BLE001
                    degraded_reasons.append(f"primary_merge format_error: {exc}")
                    stages.append(
                        {
                            "stage": "primary_merge",
                            "status": "error",
                            "duration_ms": mg_ms,
                            "error": str(exc),
                        }
                    )
            else:
                degraded_reasons.append(f"primary_merge {mg_state}: {mg_payload}")
                stages.append(
                    {
                        "stage": "primary_merge",
                        "status": mg_state,
                        "duration_ms": mg_ms,
                        "error": str(mg_payload),
                    }
                )

    summary_parts = [
        f"[{c.source} 第{c.page}页] {c.statement}" if c.page is not None else f"[{c.source}] {c.statement}"
        for c in merged_claims
    ]
    if unresolved_conflicts:
        conflict_notes = "；".join(
            f"{cf.topic}（主:「{cf.primary_claim.quote}」 vs 次:「{cf.secondary_claim.quote}」）"
            for cf in unresolved_conflicts
        )
        summary_parts.append(f"【未决分歧，仅列原文】{conflict_notes}")
    if not merged_claims and quote_only_notes:
        notes_txt = "；".join(
            f"[{n['source']} 第{n['page']}页] 原句：「{n['quote']}」（{n['reason']}）"
            for n in quote_only_notes
        )
        summary_parts.append(f"【未核实，仅保留原文】{notes_txt}")

    merged_summary = "\n".join(summary_parts)

    degraded = bool(degraded_reasons) or overall_timed_out
    if degraded:
        status = "degraded"
    elif not merged_claims:
        status = "unverified"
    else:
        status = "ok"

    stages.append(
        {
            "stage": "merge",
            "verified_claims": len(merged_claims),
            "rejected_claims": len(rejected_claims),
            "unresolved_conflicts": len(unresolved_conflicts),
            "quote_only_notes": len(quote_only_notes),
            "status": status,
        }
    )

    return DeepReviewResult(
        question=question,
        primary_model=primary_model,
        secondary_model=secondary_model,
        verified_claims=merged_claims,
        rejected_claims=rejected_claims,
        unresolved_conflicts=unresolved_conflicts,
        quote_only_notes=quote_only_notes,
        merged_summary=merged_summary,
        degraded=degraded,
        degraded_reasons=degraded_reasons,
        status=status,
        stages=stages,
        usage=_merge_usage(usage_by_model),
        total_calls=total_calls,
    )
