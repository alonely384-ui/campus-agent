"""AG-DEEP13：双模型互盲协作与证据核验核心全离线单元测试（含 Codex R2 全部反例，0 网络、0 真实密钥）。"""

from __future__ import annotations

import asyncio
import pytest


@pytest.mark.parametrize("quote,statement", [
    ("The base model uses 8 heads and the large model uses 16 heads.", "The base model uses 16 heads."),
    ("基础模型使用8个头，大模型使用16个头。", "基础模型使用16个头。"),
    ("Model A has accuracy 80% and recall 90%.", "Model A has accuracy 90%."),
    ("Model | heads\nbase | 8\nlarge | 16", "base | 16"),
    ("Model A takes 8 hours; Model B takes 16 hours.", "Model A takes 16 hours."),
    ("For base, latency is 8 ms; for large, latency is 16 ms.", "For base, latency is 16 ms."),
])
def test_numeric_relation_swap_is_not_verified(quote, statement):
    from deep_review import _verify_claim
    ev = EvidenceItem("e", "a.pdf", 4, quote)
    claim = ClaimItem("c", "metric", statement, "e", "a.pdf", 4, quote)
    assert _verify_claim(claim, {"e": ev})[0] is False


@pytest.mark.asyncio
async def test_false_consensus_and_merge_cannot_reassign_existing_value():
    ev = EvidenceItem("e", "a.pdf", 4,
                      "The base model uses 8 heads and the large model uses 16 heads.")
    def claim(statement, quote=ev.text):
        return ClaimItem("c", "heads", statement, "e", "a.pdf", 4, quote)
    async def wrong(*args):
        return ModelReviewOutput(claims=[claim("The base model uses 16 heads.")])
    result = await run_deep_review(question="base heads?", evidence=[ev],
                                   primary_fn=wrong, secondary_fn=wrong)
    assert not result.verified_claims
    assert result.status == "unverified"
    assert all(c.rejection_reason == "relation_unverified" for c in result.rejected_claims)
    assert ev.text in result.merged_summary
    assert "The base model uses 16 heads." not in result.merged_summary
    async def correct(*args):
        return ModelReviewOutput(claims=[claim("The base model uses 8 heads")])
    result = await run_deep_review(question="base heads?", evidence=[ev],
                                   primary_fn=correct, secondary_fn=correct, merge_fn=wrong)
    assert all(c.statement == "The base model uses 8 heads" for c in result.verified_claims)
    assert any(c.rejection_reason == "relation_unverified" for c in result.rejected_claims)


def test_numeric_relation_extracts_and_conservative_paraphrase():
    from deep_review import _verify_claim
    text = "The base model uses 8 heads and the large model uses 16 heads."
    ev = EvidenceItem("e", "a.pdf", 4, text)
    def check(statement, quote=text):
        return _verify_claim(ClaimItem("c", "heads", statement, "e", "a.pdf", 4, quote), {"e": ev})
    assert check("The base model uses 8 heads")[0]
    assert check("the large model uses 16 heads.")[0]
    assert not check("基础模型使用8个头")[0]  # Translation needs semantic verification.
    assert not check("The base model uses 16 heads", "16 heads")[0]
    assert not check("The base model uses 8 heads and the large model uses 16")[0]  # Truncated unit.

from deep_review import (
    ClaimItem,
    EvidenceItem,
    ModelReviewOutput,
    run_deep_review,
)


def _sample_evidence() -> list[EvidenceItem]:
    return [
        EvidenceItem(
            evidence_id="ev1",
            source="1706.03762v7.pdf",
            page=3,
            text="In this work, we employ h = 8 parallel attention layers, and d_model = 512.",
        ),
        EvidenceItem(
            evidence_id="ev2",
            source="1706.03762v7.pdf",
            page=7,
            text="We trained our models on one machine with 8 NVIDIA P100 GPUs for 12 hours.",
        ),
    ]


@pytest.mark.asyncio
async def test_1_blind_parallel_execution_and_no_draft_leakage():
    """场景 1：双模型互盲并发执行，彼此看不到对方输入与草稿。"""
    ev = _sample_evidence()
    seen_args: dict[str, tuple[str, list[EvidenceItem]]] = {}
    entered = []
    release = asyncio.Event()

    async def primary_fn(q: str, items: list[EvidenceItem]) -> ModelReviewOutput:
        seen_args["primary"] = (q, items)
        entered.append("primary")
        if len(entered) == 2:
            release.set()
        await asyncio.wait_for(release.wait(), timeout=1.0)
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem(
                    claim_id="p1",
                    topic="d_model",
                    statement="d_model = 512",
                    evidence_id="ev1",
                    source="1706.03762v7.pdf",
                    page=3,
                    quote="d_model = 512",
                    stance="512",
                )
            ],
            usage={"prompt_tokens": 100, "completion_tokens": 30, "total_tokens": 130},
        )

    async def secondary_fn(q: str, items: list[EvidenceItem]) -> ModelReviewOutput:
        seen_args["secondary"] = (q, items)
        entered.append("secondary")
        if len(entered) == 2:
            release.set()
        await asyncio.wait_for(release.wait(), timeout=1.0)
        return ModelReviewOutput(
            model="minim4_pending",
            claims=[
                ClaimItem(
                    claim_id="s1",
                    topic="gpu_count",
                    statement="8 NVIDIA P100 GPUs for 12 hours",
                    evidence_id="ev2",
                    source="1706.03762v7.pdf",
                    page=7,
                    quote="8 NVIDIA P100 GPUs for 12 hours",
                    stance="8_p100",
                )
            ],
            usage={"prompt_tokens": 90, "completion_tokens": 25, "total_tokens": 115},
        )

    result = await run_deep_review(
        question="模型的 d_model 与训练 GPU 配置是什么？",
        evidence=ev,
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
    )
    assert len(entered) == 2
    assert seen_args["primary"] == seen_args["secondary"]
    assert seen_args["primary"][1] == ev
    assert result.primary_model == "deepseek"
    assert result.secondary_model == "minim4_pending"
    assert result.status == "ok"
    assert len(result.verified_claims) == 2
    assert result.total_calls == 2
    assert result.usage["total"]["total_tokens"] == 245


@pytest.mark.asyncio
async def test_2_codex_probe_false_consensus_h16_on_h8_must_reject():
    """Codex 阻塞反例：原文写 h = 8，双模型都答 h = 16 / value='16'，必须拒绝且仅保留原文。"""
    ev = EvidenceItem("e", "a.pdf", 4, "We use h = 8 parallel attention heads.")

    async def fake(*args, **kwargs):
        return ModelReviewOutput(
            claims=[
                ClaimItem("c", "heads", "h = 16", "e", "a.pdf", 4, ev.text, value="16")
            ]
        )

    result = await run_deep_review(
        question="h?",
        evidence=[ev],
        primary_fn=fake,
        secondary_fn=fake,
    )
    assert result.verified_claims == []
    assert result.status == "unverified"
    assert result.status != "ok"
    assert len(result.rejected_claims) == 2
    assert all(c.rejection_reason == "numeric_mismatch" for c in result.rejected_claims)
    assert "h = 16" not in result.merged_summary
    assert "We use h = 8 parallel attention heads." in result.merged_summary
    assert result.quote_only_notes and result.quote_only_notes[0]["quote"] == ev.text


@pytest.mark.asyncio
async def test_3_factual_decimals_signs_units_negation_conditions_and_uncertain():
    """R2 事实核验全边界：小数点、负号、单位量级、否定极性、条件范围、不确定回退。"""
    evs = [
        EvidenceItem("e_dec", "p.pdf", 1, "Threshold is 0.2 and bias = -0.5, scale 8 million tokens."),
        EvidenceItem("e_time", "p.pdf", 2, "Training takes 12 hours on base model; we do not use bias."),
        EvidenceItem("e_upper", "p.pdf", 3, "At most 4 layers are frozen for big model."),
    ]

    async def primary_fn(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("bad_dec", "t", "Threshold is 2", "e_dec", "p.pdf", 1, evs[0].text, value="2"),
                ClaimItem("bad_sign", "t", "bias = 0.5", "e_dec", "p.pdf", 1, evs[0].text, value="0.5"),
                ClaimItem("bad_scale", "t", "scale 8 billion", "e_dec", "p.pdf", 1, evs[0].text),
                ClaimItem("bad_unit", "t", "takes 12 days", "e_time", "p.pdf", 2, evs[1].text),
                ClaimItem("bad_neg", "t", "we use bias", "e_time", "p.pdf", 2, evs[1].text),
                ClaimItem("bad_cond", "t", "at least 4 layers on base", "e_upper", "p.pdf", 3, evs[2].text),
                ClaimItem("unc", "t", "Threshold is 0.2", "e_dec", "p.pdf", 1, evs[0].text, stance="uncertain"),
                # 多数值证据的正例使用连续原文。改写降级另有专用测试。
                ClaimItem("good_dec", "th", "Threshold is 0.2 and bias = -0.5", "e_dec", "p.pdf", 1, evs[0].text),
                ClaimItem("good_time", "tm", "训练 12 小时 on base", "e_time", "p.pdf", 2, "Training takes 12 hours on base model"),
            ],
        )

    async def secondary_fn(q, items):
        return ModelReviewOutput(model="minim4_pending", claims=[])

    result = await run_deep_review(
        question="check factual bounds",
        evidence=evs,
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
    )
    assert [c.claim_id for c in result.verified_claims] == ["good_dec", "good_time"]
    reasons = {c.claim_id: c.rejection_reason for c in result.rejected_claims}
    assert reasons["bad_dec"] == "numeric_mismatch"
    assert reasons["bad_sign"] == "numeric_mismatch"
    assert reasons["bad_scale"] == "unit_mismatch"
    assert reasons["bad_unit"] == "unit_mismatch"
    assert reasons["bad_neg"] == "negation_mismatch"
    assert reasons["bad_cond"] == "condition_mismatch"
    assert reasons["unc"] == "uncertain_claim"


@pytest.mark.asyncio
async def test_4_rejects_fabricated_evidence_id_source_page_and_quote():
    """场景 4：伪造/错配 evidence_id、source、page 或原文不存在的 quote 全部拦截。"""
    ev = _sample_evidence()

    async def primary_fn(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("x1", "t1", "d_model = 512", "nonexistent_ev", "1706.03762v7.pdf", 3, "d_model = 512"),
                ClaimItem("x2", "t2", "d_model = 512", "ev1", "other.pdf", 3, "d_model = 512"),
                ClaimItem("x3", "t3", "d_model = 512", "ev1", "1706.03762v7.pdf", 99, "d_model = 512"),
                ClaimItem("x4", "t4", "d_model = 4096", "ev1", "1706.03762v7.pdf", 3, "d_model = 4096"),
            ],
        )

    async def secondary_fn(q, items):
        return ModelReviewOutput(
            model="minim4_pending",
            claims=[
                ClaimItem("ok1", "d_model", "d_model = 512", "ev1", "1706.03762v7.pdf", 3, "d_model = 512"),
            ],
        )

    result = await run_deep_review(
        question="核对字段",
        evidence=ev,
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
    )
    assert [c.claim_id for c in result.verified_claims] == ["ok1"]
    reasons = {c.claim_id: c.rejection_reason for c in result.rejected_claims}
    assert reasons == {
        "x1": "unknown_evidence_id",
        "x2": "source_mismatch",
        "x3": "page_mismatch",
        "x4": "quote_not_found",
    }


@pytest.mark.asyncio
async def test_5_unresolved_conflict_never_puts_primary_in_verified_claims():
    """未决分歧绝对不得将主模型断言放入 verified_claims，即使未提供或复核失败。"""
    ev = EvidenceItem("e1", "a.pdf", 2, "Model A achieves 28.4 BLEU while Model B achieves 27.9 BLEU.")

    async def primary_fn(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("p1", "bleu", "28.4 BLEU", "e1", "a.pdf", 2, ev.text, stance="28.4"),
            ],
        )

    async def secondary_fn(q, items):
        return ModelReviewOutput(
            model="minim4_pending",
            claims=[
                ClaimItem("s1", "bleu", "27.9 BLEU", "e1", "a.pdf", 2, ev.text, stance="27.9"),
            ],
        )

    async def recheck_fn(q, items, conflicts):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("r1", "bleu", "100 BLEU", "e1", "a.pdf", 2, ev.text, stance="conflict"),
            ],
        )

    result = await run_deep_review(
        question="BLEU 是多少？",
        evidence=[ev],
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
        recheck_fn=recheck_fn,
    )
    assert result.verified_claims == []
    assert len(result.unresolved_conflicts) == 1
    assert result.unresolved_conflicts[0].topic == "bleu"
    assert result.status == "unverified"
    assert "未决分歧，仅列原文" in result.merged_summary


@pytest.mark.asyncio
async def test_6_merge_reverify_max_recheck_once_and_budget_degradation():
    """测试主模型 merge_fn 再核验（篡改数值被拦截降级）、补查最多 1 次与总预算不足显式降级。"""
    ev = _sample_evidence()
    recheck_calls = 0

    async def primary_fn(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("p1", "heads", "8 parallel attention layers", "ev1", "1706.03762v7.pdf", 3, ev[0].text, stance="8"),
                ClaimItem("p2", "gpus", "8 NVIDIA P100 GPUs", "ev2", "1706.03762v7.pdf", 7, ev[1].text, stance="8"),
            ],
        )

    async def secondary_fn(q, items):
        return ModelReviewOutput(
            model="minim4_pending",
            claims=[
                ClaimItem("s1", "heads", "8 parallel attention layers", "ev1", "1706.03762v7.pdf", 3, ev[0].text, stance="other"),
            ],
        )

    async def recheck_fn(q, items, conflicts):
        nonlocal recheck_calls
        recheck_calls += 1
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("r1", "heads", "h = 8", "ev1", "1706.03762v7.pdf", 3, ev[0].text, stance="8"),
            ],
        )

    async def corrupt_merge_fn(q, items, p_clean, s_clean, unres):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                # 合并阶段捏造 16，再核验必须拦截！
                ClaimItem("m_bad", "heads", "h = 16", "ev1", "1706.03762v7.pdf", 3, ev[0].text, value="16"),
            ],
        )

    res_recheck = await run_deep_review(
        question="heads and gpus?",
        evidence=ev,
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
        recheck_fn=recheck_fn,
        merge_fn=corrupt_merge_fn,
        max_total_calls=4,
    )
    assert recheck_calls == 1
    assert res_recheck.total_calls == 4
    assert res_recheck.degraded is True
    assert any("merge_claim_rejected" in r for r in res_recheck.degraded_reasons)
    # 合并被拒后安全回退到已核验集合（不含 h=16）
    assert "h = 16" not in res_recheck.merged_summary
    assert {c.topic for c in res_recheck.verified_claims} == {"heads", "gpus"}

    # 预算设为 3：2 盲 + 1 recheck 已满，merge_fn 不得触发且显式降级
    merge_called = False

    async def should_not_run(*args):
        nonlocal merge_called
        merge_called = True
        return ModelReviewOutput(model="deepseek")

    res_budget = await run_deep_review(
        question="heads and gpus?",
        evidence=ev,
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
        recheck_fn=recheck_fn,
        merge_fn=should_not_run,
        max_total_calls=3,
    )
    assert merge_called is False
    assert res_budget.total_calls == 3
    assert res_budget.degraded is True
    assert any("merge_skipped_budget" in r for r in res_budget.degraded_reasons)


@pytest.mark.asyncio
async def test_7_single_and_overall_timeout_cancel_cleanup():
    """单侧超时降级 + 双侧失败/总超时强制取消清理后台任务，不泄露悬空协程。"""
    ev = _sample_evidence()
    secondary_cancelled = asyncio.Event()

    async def primary_fn(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("p1", "d_model", "d_model = 512", "ev1", "1706.03762v7.pdf", 3, "d_model = 512"),
            ],
        )

    async def hanging_secondary(q, items):
        try:
            await asyncio.sleep(5.0)
            return ModelReviewOutput(model="minim4_pending")
        except asyncio.CancelledError:
            secondary_cancelled.set()
            raise

    res_single = await run_deep_review(
        question="d_model?",
        evidence=ev,
        primary_fn=primary_fn,
        secondary_fn=hanging_secondary,
        per_call_timeout=0.05,
        overall_timeout=1.0,
    )
    assert secondary_cancelled.is_set()
    assert res_single.degraded is True
    assert res_single.status == "degraded"
    assert [c.claim_id for c in res_single.verified_claims] == ["p1"]

    # 双侧总超时
    p_cancelled = False
    s_cancelled = False

    async def slow_primary(q, items):
        nonlocal p_cancelled
        try:
            await asyncio.sleep(5.0)
            return ModelReviewOutput(model="deepseek")
        except asyncio.CancelledError:
            p_cancelled = True
            raise

    async def slow_secondary(q, items):
        nonlocal s_cancelled
        try:
            await asyncio.sleep(5.0)
            return ModelReviewOutput(model="minim4_pending")
        except asyncio.CancelledError:
            s_cancelled = True
            raise

    res_both = await run_deep_review(
        question="timeout",
        evidence=ev,
        primary_fn=slow_primary,
        secondary_fn=slow_secondary,
        per_call_timeout=2.0,
        overall_timeout=0.06,
    )
    assert p_cancelled and s_cancelled
    assert res_both.degraded is True
    assert res_both.status == "timeout"
    assert res_both.verified_claims == []


@pytest.mark.asyncio
async def test_8_valid_merge_and_both_sides_runtime_error():
    """正常 merge_fn 合并通过再核验，双侧抛异常返回 failed 安全空结果。"""
    ev = _sample_evidence()

    async def primary_fn(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("p1", "d_model", "d_model = 512", "ev1", "1706.03762v7.pdf", 3, "d_model = 512"),
            ],
        )

    async def secondary_fn(q, items):
        return ModelReviewOutput(
            model="minim4_pending",
            claims=[
                ClaimItem("s1", "gpus", "8 NVIDIA P100 GPUs", "ev2", "1706.03762v7.pdf", 7, "8 NVIDIA P100 GPUs"),
            ],
        )

    async def good_merge_fn(q, items, p_clean, s_clean, unres):
        assert len(p_clean) == 1 and len(s_clean) == 1 and unres == []
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("m1", "d_model", "d_model = 512", "ev1", "1706.03762v7.pdf", 3, "d_model = 512"),
                ClaimItem("m2", "gpus", "8 NVIDIA P100 GPUs", "ev2", "1706.03762v7.pdf", 7, "8 NVIDIA P100 GPUs"),
            ],
            usage={"prompt_tokens": 50, "completion_tokens": 20, "total_tokens": 70},
        )

    res_ok = await run_deep_review(
        question="summary",
        evidence=ev,
        primary_fn=primary_fn,
        secondary_fn=secondary_fn,
        merge_fn=good_merge_fn,
    )
    assert res_ok.status == "ok"
    assert res_ok.degraded is False
    assert [c.claim_id for c in res_ok.verified_claims] == ["m1", "m2"]
    assert res_ok.total_calls == 3
    assert res_ok.usage["total"]["total_tokens"] == 70

    async def boom(*args):
        raise RuntimeError("offline")

    res_fail = await run_deep_review(
        question="fail",
        evidence=ev,
        primary_fn=boom,
        secondary_fn=boom,
    )
    assert res_fail.status == "failed"
    assert res_fail.degraded is True
    assert res_fail.verified_claims == []
    assert res_fail.merged_summary == ""


@pytest.mark.asyncio
async def test_9_r3_entity_scientific_nxm_scale_drop_and_multi_claim_conflict():
    """R3 深度对抗反例：型号偷换(V100/P100)、科学计数法(1e-3/1e-4)、NxM(32x32/16x16)、量级/%剥离、同主题二条冲突、merge.summary 防偷渡。"""
    evs = [
        EvidenceItem("e1", "a.pdf", 7, "We trained on 8 NVIDIA P100 GPUs."),
        EvidenceItem("e2", "b.pdf", 2, "Using lr = 1e-4 on 16x16 patches with GPT-3."),
        EvidenceItem("e3", "c.pdf", 1, "Model has 8 billion parameters and 50% accuracy."),
        EvidenceItem("e4", "d.pdf", 4, "We test 8 heads and 16 heads across ablations."),
    ]

    async def bad_primary(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[
                ClaimItem("b1", "hw", "8 NVIDIA V100 GPUs", "e1", "a.pdf", 7, evs[0].text),
                ClaimItem("b2", "lr", "lr = 1e-3", "e2", "b.pdf", 2, evs[1].text),
                ClaimItem("b3", "patch", "32x32 patches", "e2", "b.pdf", 2, evs[1].text),
                ClaimItem("b4", "model", "GPT-4 model", "e2", "b.pdf", 2, evs[1].text),
                ClaimItem("b5", "scale", "Model scale is 8 and score is 50", "e3", "c.pdf", 1, evs[2].text),
                ClaimItem("ok1", "ok_lr", "lr = 1e-4 on 16x16 patches with GPT-3", "e2", "b.pdf", 2, evs[1].text),
                ClaimItem("ok2", "ok_scale", "Model has 8 billion parameters and 50% accuracy", "e3", "c.pdf", 1, evs[2].text),
            ],
        )

    async def empty_secondary(q, items):
        return ModelReviewOutput(model="minim4_pending", claims=[])

    async def smuggling_merge(q, items, p_clean, s_clean, unres):
        return ModelReviewOutput(
            model="deepseek",
            claims=list(p_clean),
            summary="FAKE h = 999 smuggled in summary",
        )

    res = await run_deep_review(
        question="r3 check",
        evidence=evs,
        primary_fn=bad_primary,
        secondary_fn=empty_secondary,
        merge_fn=smuggling_merge,
    )
    assert [c.claim_id for c in res.verified_claims] == ["ok1", "ok2"]
    assert "999" not in res.merged_summary
    reasons = {c.claim_id: c.rejection_reason for c in res.rejected_claims}
    assert reasons["b1"] == "entity_mismatch"
    assert reasons["b2"] == "numeric_mismatch"
    assert reasons["b3"] == "numeric_mismatch"
    assert reasons["b4"] == "entity_mismatch"
    assert reasons["b5"] == "unit_mismatch"

    async def p_heads(q, items):
        return ModelReviewOutput(
            model="deepseek",
            claims=[ClaimItem("p1", "heads", "8 heads", "e4", "d.pdf", 4, evs[3].text, stance="8")],
        )

    async def s_heads(q, items):
        return ModelReviewOutput(
            model="minim4_pending",
            claims=[
                ClaimItem("s1", "heads", "8 heads", "e4", "d.pdf", 4, evs[3].text, stance="8"),
                ClaimItem("s2", "heads", "16 heads", "e4", "d.pdf", 4, evs[3].text, stance="16"),
            ],
        )

    res_cf = await run_deep_review(
        question="heads?",
        evidence=[evs[3]],
        primary_fn=p_heads,
        secondary_fn=s_heads,
    )
    assert res_cf.verified_claims == []
    assert len(res_cf.unresolved_conflicts) == 1
    assert res_cf.status == "unverified"
