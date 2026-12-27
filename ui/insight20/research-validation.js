/* Research follow-up uses only the current report's attributed evidence. */
(() => {
  "use strict";

  function buildItems(report) {
    const documents = new Map(
      (report.documents || []).map((doc) => [doc.document_id, doc]),
    );
    const evidence = new Map(
      (report.evidence || [])
        .filter((item) => {
          const doc = documents.get(item.document_id);
          return doc && Number.isInteger(item.page) && item.page > 0 &&
            (!doc.pages || item.page <= doc.pages) &&
            typeof item.quote === "string" && item.quote.trim() &&
            typeof item.version_hash === "string" && item.version_hash &&
            item.version_hash === doc.version_hash;
        })
        .map((item) => [item.id, item]),
    );
    const candidates = (report.overview?.limits || []).map((item) => ({
      item,
      origin: "报告中的局限",
    }));
    for (const section of report.review?.sections || []) {
      if (/未来|展望|局限/.test(section.heading || "")) {
        candidates.push({ item: section, origin: "报告转述，待核对作者原意" });
      }
    }
    const seen = new Set();
    const items = [];
    for (const { item, origin } of candidates) {
      if (!item || typeof item.text !== "string" || !item.text.trim() ||
          !Array.isArray(item.evidence_ids) || !item.evidence_ids.length ||
          !item.evidence_ids.every((id) => evidence.has(id))) continue;
      const ids = [...new Set(item.evidence_ids)];
      const identity = JSON.stringify([item.text.trim(), [...ids].sort()]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      items.push({
        text: item.text.trim(),
        origin,
        evidence: ids.map((id) => evidence.get(id)),
        evidence_ids: ids,
      });
    }
    return items;
  }

  const planFields = [
    ["hypothesis", "待验证假设"],
    ["control", "对照与控制变量"],
    ["metrics", "评价指标"],
    ["failure", "假设未获支持的条件"],
    ["invalid", "实验无效或中止条件"],
    ["scope", "结论适用范围"],
  ];
  const parameterFields = [
    ["model", "模型与规模"],
    ["data", "数据集、划分与任务指标"],
    ["hardware", "硬件与可用资源"],
    ["settings", "训练或推理配置与唯一变因"],
    ["tolerance", "质量容差、资源目标及判定规则"],
    ["seeds", "随机种子或固定规则"],
    ["repetitions", "重复次数"],
  ];
  const unsavedPlans = new Map();
  window.addEventListener("beforeunload", (event) => {
    if (unsavedPlans.size) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  function buildExperimentPlan(report, item) {
    const attributed = buildItems(report).find((candidate) =>
      candidate.text === item.text &&
      JSON.stringify([...candidate.evidence_ids].sort()) ===
      JSON.stringify([...(item.evidence_ids || [])].sort()));
    if (!attributed) return null;
    const quote = attributed.evidence.map((source) => source.quote).join("\n");
    const topics = [];
    if (/QLoRA|量化|quantiz/i.test(item.text) && /quantiz|QLORA/i.test(quote)) topics.push("quantization");
    if (/(^|[^A-Za-z])LoRA(?![A-Za-z])/i.test(item.text) && /LoRA|rank|adapter/i.test(quote)) topics.push("adapter");
    if (/Transformer|注意力|attention/i.test(item.text) && /attention/i.test(quote)) topics.push("attention");
    let topic = topics.length === 1 ? topics[0] : "generic";
    if (topic === "adapter" && !/batch|different tasks|merge|absorb/i.test(quote)) topic = "generic";
    const plans = {
      attention: {
        hypothesis: "在选定任务与固定模型配置下，局部受限注意力比全局注意力降低长序列资源开销，且任务质量下降不超过预设容差。",
        control: "比较全局注意力与局部受限注意力；保持层数、隐藏维度、数据划分、序列长度、批大小、精度和运行预算一致，明确窗口范围这一变因。",
        metrics: "记录峰值显存、单步或推理延迟、吞吐及所选任务的质量指标；统一单位并保留每次运行结果。",
        failure: "资源指标未达到预设改善目标，或质量损失超过预设容差时，不支持该假设。",
        scope: "仅解释所选实现、任务、序列长度与硬件上的结果，不能直接外推全部注意力模型。",
      },
      adapter: {
        hypothesis: "同一基座与任务样本下，合并权重与动态选择未合并适配器的多任务批处理，在吞吐或延迟上存在可重复测得的差异。",
        control: "比较合并适配器权重与未合并适配器两种设置；固定基座、适配器、各任务样本、序列长度、批大小、精度和硬件，分别记录单任务与多任务批处理。",
        metrics: "测量相同任务的质量指标、吞吐、延迟分布和峰值显存，同时核查任务是否路由到正确适配器。",
        failure: "两种设置的差异未超出重复运行波动，或无法在相同质量条件下比较时，不支持所提出的性能差异。",
        scope: "仅对选定适配器组合与批处理实现作结论，不把某种实现限制推广为所有LoRA方案的限制。",
      },
      quantization: {
        hypothesis: "在选定模型规模和同一任务配置下，QLoRA比16位LoRA降低峰值显存，任务质量下降不超过预先约定的容差。",
        control: "固定基座、数据划分、训练token预算、秩、优化设置和随机种子，对比QLoRA与16位LoRA。若研究全参数微调等效性，另设同规模16位全参数微调对照，并先确认资源可行性。",
        metrics: "记录峰值显存、训练吞吐、耗时和同一验证集上的任务质量；容差与资源改善目标在运行前确定。",
        failure: "显存未达到预设改善目标，或质量损失超过预设容差时，不支持该假设；缺少全参数对照时，不判断全参数等效性。",
        scope: "小规模预实验只支持该规模与任务上的观察，不能证明33B或65B尺度的全参数微调等效性。",
      },
      generic: {
        hypothesis: "待明确一个可证伪的问题，写清干预变量、预期变化方向与适用条件。",
        control: "待拆分多主题或证据不足的方向，再选择同任务、同数据和同资源条件下的基线。",
        metrics: "待指定主指标、单位、重复运行方式与质量和资源之间的判定规则。",
        failure: "待预先约定何种观察不支持假设，避免只挑选有利结果。",
        scope: "当前条目需先缩小研究问题，不能将多个方向作为一个已验证结论。",
      },
    };
    return {
      ...plans[topic],
      invalid: "资源不足、数据泄漏、任务路由错误或对照条件不一致时，记为中止或无效；资源不足不等于假设被证伪。",
      topic,
      source: "rule_suggestion",
      status: "unverified_proposal",
      evidence_ids: [...attributed.evidence_ids],
      parameters: Object.fromEntries(parameterFields.map(([key]) => [key, ""])),
    };
  }

  function validatePlan(plan) {
    const unresolved = (value) => typeof value !== "string" || !value.trim() || /待核|待确认|待补充|待明确|待拆分|待指定|待预先|未知|TBD/i.test(value);
    const missing = [];
    for (const [key, label] of planFields) if (unresolved(plan[key])) missing.push(label);
    for (const [key, label] of parameterFields) if (unresolved(plan.parameters?.[key])) missing.push(label);
    const repeat = Number(plan.parameters?.repetitions);
    if (!missing.includes("重复次数") && (!Number.isInteger(repeat) || repeat < 1)) missing.push("重复次数应为正整数");
    return {
      missing,
      warnings: repeat === 1 ? ["单次运行无法估计重复运行波动。"] : [],
      status: "unverified_proposal",
    };
  }

  function renderExperiment(card, report, item, key, make) {
    const initial = buildExperimentPlan(report, item);
    if (!initial) return;
    const storageKey = "hj3.insight.experimentPlans";
    let stored = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed;
    } catch { /* An unsaved proposal can still be edited. */ }
    const plan = structuredClone(initial);
    const previous = unsavedPlans.get(key) || stored[key];
    for (const [field] of planFields) {
      if (typeof previous?.[field] === "string") plan[field] = previous[field].slice(0, 6000);
    }
    for (const [field] of parameterFields) {
      if (typeof previous?.parameters?.[field] === "string") plan.parameters[field] = previous.parameters[field].slice(0, 2000);
    }
    const details = make("details", card);
    make("summary", details, "实验方案草稿 · 可编辑建议");
    make("p", details, "以下方案由规则建议生成，尚未执行或证明。来源为本条关联原文，先核对研究问题与资源条件。");
    const form = make("form", details);
    form.noValidate = true;
    for (const [field, label] of planFields) {
      const wrap = make("label", form, label);
      const input = make("textarea", wrap);
      input.setAttribute("aria-label", label);
      input.rows = 3;
      input.maxLength = 6000;
      input.value = plan[field];
      input.addEventListener("input", () => {
        plan[field] = input.value;
        unsavedPlans.set(key, structuredClone(plan));
        savedStatus.textContent = "有未保存修改。";
        refresh();
      });
    }
    make("h4", form, "执行前待确认");
    for (const [field, label] of parameterFields) {
      const wrap = make("label", form, label);
      const input = make("input", wrap);
      input.setAttribute("aria-label", label);
      input.type = field === "repetitions" ? "number" : "text";
      if (field === "repetitions") { input.min = "1"; input.step = "1"; }
      input.maxLength = 2000;
      input.value = plan.parameters[field];
      input.placeholder = "待确认";
      input.addEventListener("input", () => {
        plan.parameters[field] = input.value;
        unsavedPlans.set(key, structuredClone(plan));
        savedStatus.textContent = "有未保存修改。";
        refresh();
      });
    }
    const readiness = make("p", form);
    readiness.setAttribute("role", "status");
    function refresh() {
      const result = validatePlan(plan);
      readiness.textContent = (result.missing.length
        ? "仍待确认 · " + result.missing.join("、")
        : "草稿必填项已补齐，仍需人工确认原文、资源和判定规则。") +
        (result.warnings.length ? " " + result.warnings.join(" ") : "");
    }
    refresh();
    const save = make("button", form, "保存方案草稿");
    save.type = "submit";
    const savedStatus = make("p", form);
    savedStatus.setAttribute("role", "status");
    if (unsavedPlans.has(key)) savedStatus.textContent = "本页保留了未保存修改，请保存方案草稿。";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      try {
        const latest = JSON.parse(localStorage.getItem(storageKey) || "{}");
        if (!latest || typeof latest !== "object" || Array.isArray(latest)) throw new Error("invalid store");
        latest[key] = plan;
        localStorage.setItem(storageKey, JSON.stringify(latest));
        unsavedPlans.delete(key);
        savedStatus.textContent = "方案草稿已保存，实验尚未执行。";
      } catch {
        savedStatus.textContent = "方案暂未保存，请保留本页并自行记录。";
      }
    });
  }

  function render(panel, report, helpers) {
    const { make, evidence: showEvidence } = helpers;
    make("p", panel, "以下是当前报告提出的局限或展望。关联原文仍需核对，验证步骤属于建议，研究假设尚未验证。");
    if (helpers.canRecheck) {
      const recheck = make("button", panel, "重新核对证据并保存新版本");
      recheck.type = "button";
      recheck.disabled = helpers.rechecking;
      recheck.addEventListener("click", helpers.recheck);
      make("p", panel, "此操作不调用模型。原版本和历史缺项保留，尚未生成的内容仍需补查。");
    }
    const items = buildItems(report);
    if (!items.length) {
      make("p", panel, "当前报告没有可追溯的局限或展望。请先补齐报告证据，再形成研究空白。");
      return;
    }
    const storageKey = "hj3.insight.validation";
    let saved = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
    } catch { /* Reading remains available when storage is unavailable. */ }
    const status = make("p", panel);
    status.setAttribute("role", "status");
    const identity = JSON.stringify([
      report.id, report.revision || 0,
      items.map((item) => [item.text, item.evidence.map((source) => [source.id, source.version_hash])]),
    ]);
    for (const [index, item] of items.entries()) {
      const card = make("article", panel, undefined, "iw-result-card");
      make("h3", card, "待验证的研究空白");
      make("small", card, item.origin);
      make("p", card, item.text);
      showEvidence(card, item.evidence_ids);
      make("h4", card, "验证步骤建议 · 尚未验证");
      const steps = [
        "打开关联原页，确认作者讨论的对象、实验条件和限制，记录原文未支持的部分。",
        "将该限制改写为一个可验证的问题，先确认它与当前研究目标相关。",
        "核对所需数据、模型、硬件和评价指标，资源信息缺失时先记为待核验。",
        "记录验证结论与来源，区分得到支持、证据不足和出现反例。",
      ];
      const list = make("ol", card);
      for (const [step, description] of steps.entries()) {
        const row = make("li", list);
        const label = make("label", row, undefined, "iw-check");
        const check = make("input", label);
        check.type = "checkbox";
        const key = identity + ":" + index + ":" + step;
        check.checked = saved[key] === true;
        make("span", label, description);
        check.addEventListener("change", () => {
          saved[key] = check.checked;
          try {
            localStorage.setItem(storageKey, JSON.stringify(saved));
            status.textContent = "核对进度已保存。勾选表示已执行步骤，研究结论仍需证据。";
          } catch {
            status.textContent = "进度暂未保存，请保留本页并自行记录。";
          }
        });
      }
      renderExperiment(card, report, item, identity + ":" + index, make);
    }
  }

  window.HengjianResearchValidation = { buildItems, buildExperimentPlan, validatePlan, render };
})();
