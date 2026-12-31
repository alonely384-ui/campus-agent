(() => {
  "use strict";
  const $ = (id) => document.getElementById(id),
    root = $("insightWorkbench");
  if (!root) return;
  $("iwResults").after($("iwFitness"), $("iwHistory"));
  const base = location.pathname.includes("/v3/ui/") ? "/v3" : "";
  const state = {
    documents: [],
    selected: new Set(),
    report: null,
    review: null,
    demo: false,
    tab: "overview",
    controller: null,
    dirty: false,
    loadingHistory: false,
  };
  const fields = {
    goal: "iwGoal",
    project_id: "iwProject",
    purpose: "iwPurpose",
    basis: "iwBasis",
    deadline: "iwDeadline",
    compute: "iwCompute",
    data: "iwData",
  };
  const lastReportKey = "hj3.insight.lastReport";
  const draftKey = "hj3.insight.task",
    progressKey = "hj3.insight.progress";
  function make(tag, parent, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    parent?.append(node);
    return node;
  }
  function button(parent, text, action) {
    const b = make("button", parent, text);
    b.type = "button";
    b.onclick = action;
    return b;
  }
  function show(text) {
    $("iwStatus").textContent = text;
  }
  function registered() {
    return !!window.hjLogin?.session && window.hjLogin.guest === false;
  }
  function readLocal(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) || fallback;
    } catch {
      return fallback;
    }
  }
  function saveLocal(key, data) {
    try {
      localStorage.setItem(key, JSON.stringify(data));
      return true;
    } catch {
      show("浏览器存储不可用，进度暂未保存");
      return false;
    }
  }
  function task() {
    const conditions = {};
    for (const key of ["purpose", "basis", "deadline", "compute", "data"])
      conditions[key] = $(fields[key]).value.trim();
    return {
      project_id: $("iwProject").value.trim() || "research-task",
      goal: $("iwGoal").value.trim(),
      conditions,
      document_ids: [...state.selected],
    };
  }
  function saveDraft() {
    saveLocal(draftKey, task());
    $("iwDraftState").textContent = registered()
      ? "任务草稿已保存"
      : "任务草稿仅保留当前体验";
  }
  function restoreDraft() {
    const saved = readLocal(draftKey, {});
    for (const [key, id] of Object.entries(fields))
      if (saved[key] !== undefined || saved.conditions?.[key] !== undefined)
        $(id).value = saved[key] ?? saved.conditions[key];
    state.selected = new Set(
      Array.isArray(saved.document_ids) ? saved.document_ids : [],
    );
  }
  async function api(path, options = {}) {
    const response = await fetch(base + path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: {
        ...(options.body
          ? {
              "Content-Type": "application/json",
              "X-Workspace": window.hjLogin?.session || "",
            }
          : {}),
        ...options.headers,
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data.detail;
      throw Error(
        typeof detail === "string"
          ? detail
          : detail?.message ||
              data.message ||
              "请求失败（" + response.status + "）",
      );
    }
    return data;
  }
  function setBusy(on) {
    root.setAttribute("aria-busy", String(on));
    for (const id of [
      "iwAnalyze",
      "iwPickMany",
      "iwDemoLoad",
      "iwReloadDocuments",
      "iwHistoryLoad",
    ])
      $(id).disabled = on;
    $("iwStop").hidden = !on;
    for (const control of $("iwTaskForm").querySelectorAll("input,textarea"))
      control.disabled = on;
    for (const b of $("iwPanel").querySelectorAll("button,input,textarea"))
      b.disabled = on;
    for (const b of root.querySelectorAll("[data-tab]")) b.disabled = on;
    $("iwExport").disabled = on || !state.report;
    renderDocuments();
  }
  async function run(label, work) {
    if (state.controller) return;
    const ctl = new AbortController();
    state.controller = ctl;
    setBusy(true);
    show(label);
    try {
      return await work(ctl.signal);
    } catch (error) {
      show(
        error.name === "AbortError"
          ? "已停止等待。服务端可能继续处理，可稍后查看历史结果。"
          : error.message,
      );
    } finally {
      state.controller = null;
      setBusy(false);
      if (state.tab === "review" && state.report) renderReview();
      if (state.tab === "research" && state.report) render();
    }
  }
  function docId(doc) {
    return String(doc.document_id || doc.id || "");
  }
  function available(doc) {
    if (doc.parse_status !== "ready") return false;
    // 论文库已有论文（public/...）与本人上传（32 位十六进制 id）都可直接选用。
    if (doc.public === true) return /^public\/.+/.test(docId(doc));
    return /^[a-f0-9]{32}$/.test(docId(doc));
  }
  function pickedNames(){
    $("iwPickMany").disabled=!!state.controller;
    $("iwPickedNames").textContent=state.documents.filter(d=>state.selected.has(docId(d))).map(d=>d.title||d.filename).join(" · ");
  }
  $("iwPickMany").onclick=()=>{
    const rows=state.documents.filter(available).map(d=>({id:docId(d),title:d.title||d.filename,name:(d.public?"文献库 · ":"我的上传 · ")+d.filename}));
    window.hjPickMany(rows,[...state.selected],20,ids=>{
      state.selected=new Set(ids);
      $("iwDocumentSearch").value="";
      renderDocuments();saveDraft();
      show(ids.length?"已选 "+ids.length+" 篇，点击生成研究路线。":"请选择论文。");
      $("iwAnalyze").scrollIntoView({block:"center"});
    });
  };
  function renderDocuments() {
    pickedNames();
    const box = $("iwDocuments");
    box.replaceChildren();
    const q = $("iwDocumentSearch").value.trim().toLowerCase();
    let count = 0;
    for (const doc of state.documents) {
      if (![doc.title, doc.filename].join(" ").toLowerCase().includes(q))
        continue;
      count++;
      const label = make("label", box, undefined, "iw-document"),
        check = make("input", label);
      check.type = "checkbox";
      check.value = docId(doc);
      check.checked = state.selected.has(check.value);
      check.disabled = !available(doc) || !!state.controller;
      const body = make("span", label);
      make("span", body, doc.title || doc.filename || "未命名 PDF");
      make(
        "small",
        body,
        available(doc)
          ? (doc.public ? "论文库 · " : "") +
            (doc.pages ? doc.pages + " 页" : "可研读")
          : doc.detail || "尚无可用文本，暂不能选择",
      );
      check.onchange = () => {
        if (check.checked && state.selected.size >= 20) {
          check.checked = false;
          show("一次最多选择 20 篇 PDF");
          return;
        }
        if (check.checked) state.selected.add(check.value);
        else state.selected.delete(check.value);
        pickedNames();
        $("iwSelected").textContent = state.selected.size + " / 20";
        saveDraft();
      };
    }
    if (!count)
      make(
        "p",
        box,
        state.documents.length
          ? "没有匹配的材料。"
          : "暂无可用材料，请前往阅读中心上传 PDF。",
      );
    $("iwSelected").textContent = state.selected.size + " / 20";
  }
  async function loadDocuments() {
    if (!registered()) {
      state.documents = [];
      renderDocuments();
      show("请使用注册账户登录后选择自己的 PDF；可以先查看人工示范。");
      return;
    }
    const data = await api("/insight/documents");
    if (!Array.isArray(data.documents)) throw Error("材料列表格式无效");
    const files=new Map();
    for(const d of data.documents){
      const key=d.public?d.filename:docId(d);
      if(!files.has(key)||state.selected.has(docId(d)))files.set(key,d);
    }
    state.documents = [...files.values()];
    const known = new Set(state.documents.filter(available).map(docId));
    state.selected = new Set([...state.selected].filter((id) => known.has(id)));
    renderDocuments();
  }
  function reportDoc(id) {
    return (
      (state.report?.documents || []).find((d) => docId(d) === String(id)) ||
      state.documents.find((d) => docId(d) === String(id))
    );
  }
  function readerUrl(id, page = 1, provided) {
    if (provided) {
      try {
        const url = new URL(provided, location.href);
        if (
          url.origin === location.origin &&
          url.pathname.endsWith("/reader.html")
        ) {
          url.searchParams.set("page", String(page));
          return url.href;
        }
      } catch {}
    }
    const doc = reportDoc(id);
    if (state.demo && !doc?.reader_url) return null;
    const url = new URL("../reader.html", location.href);
    url.search = new URLSearchParams({
      paper: doc?.reader_filename || String(id) + ".pdf",
      page: String(page),
    });
    if (/^[a-f0-9]{32}$/.test(String(id))) url.searchParams.set("document", id);
    return url.href;
  }
  function linkReader(parent, text, id, page, provided) {
    const url = readerUrl(id, page, provided);
    if (!url) {
      make("small", parent, "示范 PDF 阅读链接待提供");
      return;
    }
    const a = make("a", parent, text);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
  }
  function evidence(parent, ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    const found = ids
      .map((id) =>
        (state.report.evidence || []).find((e) => String(e.id) === String(id)),
      )
      .filter(Boolean);
    if (!found.length) return;
    const details = make("details", parent, undefined, "iw-evidence");
    const preview = make("div", parent, undefined, "iw-proof-preview");
    make(
      "blockquote",
      preview,
      found[0].quote.length > 160
        ? found[0].quote.slice(0, 160) + "…"
        : found[0].quote,
    );
    linkReader(
      preview,
      "依据 · 第 " + found[0].page + " 页",
      found[0].document_id,
      Number(found[0].page) || 1,
      found[0].reader_url || reportDoc(found[0].document_id)?.reader_url,
    );
    parent.insertBefore(preview, details);
    make("summary", details, "展开完整原文（" + found.length + " 条）");
    for (const item of found) {
      const box = make("div", details);
      make("blockquote", box, item.quote || "");
      linkReader(
        box,
        (item.title || "原文") + " · 第 " + item.page + " 页",
        item.document_id,
        Number(item.page) || 1,
        item.reader_url || reportDoc(item.document_id)?.reader_url,
      );
      if (item.version_hash)
        make("small", box, " · 版本 " + String(item.version_hash).slice(0, 12));
    }
  }
  function card(parent, title, text, ids) {
    const box = make("article", parent, undefined, "iw-result-card");
    if (title) make("h3", box, title);
    if (text) make("p", box, text);
    evidence(box, ids);
    return box;
  }
  function listCards(parent, title, items) {
    if (!Array.isArray(items) || !items.length) return;
    make("h3", parent, title);
    for (const item of items)
      card(
        parent,
        null,
        typeof item === "string"
          ? item
          : item.text || item.description || item.meaning || item.name,
        item.evidence_ids,
      );
  }
  function fitness(data = state.report?.fitness) {
    const box = $("iwFitness");
    box.replaceChildren();
    box.hidden = !data;
    if (!data) return;
    const labels = {
      coherent: "这组材料能否一起回答你的问题？",
      split: "这组材料能否一起回答你的问题？",
      insufficient: "这组材料能否一起回答你的问题？",
    };
    make("h3", box, labels[data.level] || "材料适配提示");
    make(
      "p",
      box,
      {
        coherent: "词项提示可共同组织，仍需结合原文判断。",
        split: "词项提示存在多个方向，可调整材料或坚持分析。",
        insufficient: "现有材料证据不足，请补充或检查材料。",
      }[data.level] || "请核对材料与研究目标。",
    );
    make("p", box, data.explanation || "");
    for (const warning of data.warnings || [])
      make(
        "p",
        box,
        typeof warning === "string" ? warning : warning.text || warning.message,
      );
    for (const group of data.groups || [])
      make("p", box, (group.name || "材料组") + " · " + (group.reason || ""));
    if (data.level !== "coherent" && !state.demo)
      button(box, "仍按这些材料分析", () => {
        $("iwForce").checked = true;
        analyze();
      });
  }
  function renderOverview() {
    const parent = $("iwPanel"),
      data = state.report.overview || {};
    nextAction(
      parent,
      [...(state.report.reading_plan || [])].sort((a, b) => a.order - b.order),
    );
    card(
      parent,
      "这组材料在研究什么",
      data.problem || "报告尚未提供研究问题。",
      data.problem_evidence_ids,
    );
    const grid = make("div", parent, undefined, "iw-grid");
    for (const item of data.terms || [])
      card(grid, item.term, item.meaning, item.evidence_ids);
    for (const item of data.routes || [])
      card(grid, item.name, item.description, item.evidence_ids);
    listCards(parent, "共同认识", data.consensus);
    listCards(parent, "争议与不同结论", data.disagreements);
    listCards(parent, "已有证据的边界", data.limits);
    const coverage = state.report.coverage || [];
    if (coverage.length) {
      const details = make("details", parent);
      make("summary", details, "逐篇材料采用情况（" + coverage.length + "）");
      for (const item of coverage)
        make(
          "p",
          details,
          (item.title || item.document_id) +
            " · " +
            (item.status || "状态待提供") +
            " · " +
            (item.reason || ""),
        );
    }
  }
  function progressId(item) {
    return (
      String(state.report.project_id || state.report.id || "demo") +
      ":" +
      item.document_id
    );
  }
  function planEvidence(item) {
    const ids = [
      ...new Set([
        ...(item.evidence_ids || []),
        ...(item.focus || []).flatMap((f) => f.evidence_ids || []),
      ]),
    ];
    return ids.length
      ? ids
      : (state.report.evidence || [])
          .filter(
            (e) =>
              e.document_id === item.document_id &&
              e.page === item.focus?.[0]?.page,
          )
          .map((e) => e.id);
  }
  function nextAction(parent, plan, prefix = "") {
    if (!plan.length)
      return card(
        parent,
        "阅读路线待核实",
        "当前报告尚无可用阅读计划，请查看待核项。",
      );
    const progress = readLocal(progressKey, {}),
      item = plan.find((row) => state.demo || !progress[progressId(row)]);
    const box = card(parent, item ? "从这里开始" : "阅读计划已完成", null);
    box.classList.add("iw-reading-next");
    if (!item) {
      const b = button(box, "去方法对比", () => switchTab("methods"));
      b.className = "iw-primary";
      return box;
    }
    make(
      "h3",
      box,
      (item.order ? "第 " + item.order + " 篇 · " : "") +
        (item.title || "论文"),
    );
    make(
      "p",
      box,
      "为何读 · " + (item.reason || "当前报告未提供阅读理由，请核对原文。"),
    );
    const focus = item.focus?.[0],
      page = focus?.page || 1;
    if (focus?.question)
      make("p", box, "第 " + page + " 页 · " + focus.question);
    const actions = make("div", box, undefined, "iw-actions");
    linkReader(
      actions,
      prefix
        ? prefix + "第 " + (item.order || 1) + " 篇 · 第 " + page + " 页"
        : "打开第 " + page + " 页",
      item.document_id,
      page,
      item.reader_url || reportDoc(item.document_id)?.reader_url,
    );
    const primary = actions.querySelector("a");
    if (primary) primary.className = "iw-primary";
    if (state.tab !== "reading")
      button(actions, "查看完整阅读路线", () => switchTab("reading"));
    evidence(box, planEvidence(item));
    return box;
  }
  function renderPending() {
    const box = $("iwPending"),
      items = state.report?.pending_verification || [];
    box.replaceChildren();
    box.hidden = !items.length;
    if (!items.length) return;
    make("h3", box, "仍待核实 · " + items.length + " 项");
    make(
      "p",
      box,
      (items[0].field || "条目") +
        " · " +
        (items[0].reason || "缺少足够原文依据，请保留判断。"),
    );
    if (items.length > 1) {
      const details = make("details", box);
      make("summary", details, "查看全部待核项");
      for (const item of items)
        make(
          "p",
          details,
          (item.field || "条目") + " · " + (item.reason || ""),
        );
    }
  }
  function renderReading() {
    const parent = $("iwPanel"),
      plan = [...(state.report.reading_plan || [])].sort(
        (a, b) => a.order - b.order,
      );
    if (!plan.length) {
      make("p", parent, "当前报告尚无阅读计划。");
      return;
    }
    if (state.demo) {
      const guide = card(parent, "人工示范导读", null),
        steps = make("ol", guide);
      make("li", steps, "看研究目标与适用范围");
      make("li", steps, "打开第 1 篇指定页，核对阅读理由与原文");
      const last = make("li", steps, "复制目标与条件，改用自己的 PDF");
      button(last, "复制到自己的任务", copyDemo);
    }
    nextAction(parent, plan);
    const progress = readLocal(progressKey, {});
    for (const item of plan) {
      const box = card(
          parent,
          (item.order ? item.order + " · " : "") + (item.title || "论文"),
          item.reason,
        ),
        row = make("div", box, undefined, "iw-step");
      linkReader(
        row,
        "打开 PDF ↗",
        item.document_id,
        item.focus?.[0]?.page || 1,
        item.reader_url || reportDoc(item.document_id)?.reader_url,
      );
      const label = make("label", row, undefined, "iw-check"),
        check = make("input", label);
      check.type = "checkbox";
      check.checked = !!progress[progressId(item)];
      check.disabled = state.demo;
      make(
        "span",
        label,
        state.demo ? "复制为自己的任务后记录进度" : "我已完成这篇阅读",
      );
      check.onchange = () => {
        const next = readLocal(progressKey, {});
        next[progressId(item)] = check.checked;
        if (saveLocal(progressKey, next))
          show("阅读进度已保存到当前账号工作区");
        for (const old of parent.querySelectorAll(".iw-reading-next"))
          old.remove();
        nextAction(box, plan, "下一篇：");
      };
      if (item.prerequisites?.length)
        make(
          "p",
          box,
          "先备知识 · " +
            (Array.isArray(item.prerequisites)
              ? item.prerequisites.join("、")
              : item.prerequisites),
        );
      for (const focus of item.focus || []) {
        const line = make("div", box);
        make("p", line, "第 " + focus.page + " 页 · " + focus.question);
        linkReader(
          line,
          "定位这一页 ↗",
          item.document_id,
          focus.page,
          item.reader_url || reportDoc(item.document_id)?.reader_url,
        );
        evidence(line, focus.evidence_ids);
      }
      if (item.checkpoint) make("p", box, "读后自检 · " + item.checkpoint);
    }
  }
  function renderEvolution() {
    const parent = $("iwPanel");
    make("p", parent, "时间先后、论文引用和推断关系分别标注。");
    const line = make("div", parent, undefined, "iw-timeline");
    for (const item of state.report.evolution || []) {
      const box = card(
        line,
        (item.year || "年份未报告") + " · " + item.title,
        item.problem,
        item.evidence_ids,
      );
      const names = {
        citation: "有引用关系",
        chronology: "仅按时间排列",
        inference: "推断关系，需核对",
      };
      make("small", box, names[item.relation_type] || "关系未说明");
      make("p", box, "变化 · " + (item.change || "未报告"));
      make("p", box, "局限 · " + (item.limitation || "未报告"));
    }
    if (!line.children.length)
      make("p", line, "当前材料尚不足以形成技术演进脉络。");
  }
  function renderMethods() {
    const parent = $("iwPanel"),
      data = state.report.comparison || {};
    for (const text of data.caveats || []) make("p", parent, text);
    const firstEvidence = (data.rows || []).find(
      (row) => row.evidence_ids?.length,
    );
    if (firstEvidence) evidence(parent, firstEvidence.evidence_ids);
    make("p", parent, "数据集、硬件和评价条件不同的结果不能直接排名。");
    const wrap = make("div", parent, undefined, "iw-table-wrap"),
      table = make("table", wrap),
      head = make("tr", make("thead", table));
    const columns = [
      ["title", "论文"],
      ["goal", "目标"],
      ["method", "方法"],
      ["dataset", "数据集"],
      ["hardware", "硬件"],
      ["metrics", "指标"],
      ["result", "结果"],
      ["cost", "成本"],
      ["limitations", "局限"],
    ];
    for (const [, label] of columns) make("th", head, label);
    const body = make("tbody", table);
    for (const item of data.rows || []) {
      const row = make("tr", body);
      for (const [key] of columns) {
        const cell = make(
          "td",
          row,
          item[key] === undefined || item[key] === ""
            ? "未报告"
            : typeof item[key] === "string"
              ? item[key]
              : JSON.stringify(item[key]),
        );
        if (
          item[key] === undefined ||
          item[key] === "" ||
          item[key] === "未报告"
        )
          cell.classList.add("iw-unreported");
        if (key === "title") evidence(cell, item.evidence_ids);
      }
    }
  }
  function renderReview() {
    const parent = $("iwPanel");
    parent.replaceChildren();
    const review = state.review || {
      title: "综述",
      sections: [],
      references: [],
    };
    const title = make("label", parent, "综述标题"),
      titleInput = make("input", title);
    titleInput.value = review.title || "";
    titleInput.disabled = state.demo;
    titleInput.oninput = () => {
      review.title = titleInput.value;
      state.dirty = true;
    };
    for (const [index, item] of (review.sections || []).entries()) {
      const section = make("section", parent, undefined, "iw-review-section"),
        line = make("div", section, undefined, "iw-section-head"),
        heading = make("input", line);
      heading.setAttribute("aria-label", "章节标题 " + (index + 1));
      heading.value = item.heading || "";
      heading.disabled = state.demo;
      heading.oninput = () => {
        item.heading = heading.value;
        state.dirty = true;
      };
      const regenerate = button(line, "仅重生这一段", () =>
        regenerateSection(index),
      );
      regenerate.disabled = state.demo || !!state.controller;
      const editor = make("textarea", section);
      editor.setAttribute("aria-label", item.heading || "综述段落");
      editor.value = item.text || "";
      editor.disabled = state.demo || !!state.controller;
      editor.oninput = () => {
        item.text = editor.value;
        state.dirty = true;
      };
      evidence(section, item.evidence_ids);
    }
    const actions = make("div", parent, undefined, "iw-actions");
    const save = button(actions, "保存新版本", saveReview);
    save.disabled = state.demo || !!state.controller;
    if (state.demo)
      make(
        "p",
        parent,
        "人工示范为只读，复制任务后用自己的 PDF 生成可编辑综述。",
      );
    else
      make(
        "p",
        parent,
        state.dirty
          ? "有未保存修改。局部重生前请先保存。"
          : "保存将新建版本，原结果仍保留在历史中。",
      );
    make("h3", parent, "参考文献");
    for (const ref of review.references || [])
      make("p", parent, ref.title || ref.document_id);
  }
  function switchTab(tab) {
    state.tab = tab;
    for (const b of root.querySelectorAll("[data-tab]")) {
      b.setAttribute("aria-selected", String(b.dataset.tab === tab));
      b.tabIndex = b.dataset.tab === tab ? 0 : -1;
    }
    $("iwPanel").setAttribute("aria-labelledby", "iwTab-" + tab);
    render();
  }
  function render() {
    const panel = $("iwPanel");
    panel.replaceChildren();
    if (!state.report) {
      const last = registered() ? readLocal(lastReportKey, null) : null;
      make("h3", panel, last ? "继续上次研究任务" : "从任务草稿继续");
      make("p", panel, "保留的目标与选文在左侧，可继续分析或恢复服务端历史。");
      if (last?.id) button(panel, "继续上次结果", () => restoreReport(last.id));
      button(panel, "查看历史结果", loadHistory);
      return;
    }
    ({
      overview: renderOverview,
      reading: renderReading,
      evolution: renderEvolution,
      methods: renderMethods,
      review: renderReview,
      research: () => window.HengjianResearchValidation.render(panel, state.report, {
        make, evidence, recheck: recheckEvidence,
        canRecheck: registered() && !state.demo,
        rechecking: !!state.controller,
      }),
    })[state.tab]();
  }
  function accept(data, demo = false) {
    const report = data.report || data;
    if (!report || !report.id)
      throw Error("报告缺少编号，请从历史确认生成结果");
    state.report = report;
    state.review = structuredClone(
      report.review || { title: "", sections: [], references: [] },
    );
    state.demo = demo;
    state.dirty = false;
    if (!demo) {
      $("iwGoal").value = report.goal || "";
      if (report.project_id) $("iwProject").value = report.project_id;
      for (const key of ["purpose", "basis", "deadline", "compute", "data"])
        $(fields[key]).value = report.conditions?.[key] || "";
      if (Array.isArray(report.documents)) {
        const ids = new Set(state.documents.filter(available).map(docId));
        state.selected = new Set(
          report.documents.map(docId).filter((id) => ids.has(id)),
        );
      }
      renderDocuments();
      saveDraft();
      saveLocal(lastReportKey, {
        id: report.id,
        project_id: report.project_id,
      });
    }
    root.classList.add("iw-has-report");
    renderPending();
    $("iwResultTitle").textContent =
      report.goal || report.review?.title || "研究结果";
    $("iwReportSource").textContent = demo
      ? "人工核验示范 · " + (report.created_at || "日期待提供")
      : "个人研究结果" +
        (report.status === "partial" ? " · 部分待核" : "") +
        " · " +
        (report.created_at || "");
    $("iwExport").disabled = false;
    fitness();
    render();
  }
  async function recheckEvidence() {
    if (!state.report || state.demo || !registered()) return;
    if (state.dirty) {
      show("请先保存综述修改，再重新核对证据。");
      return;
    }
    await run("正在重新核对原文与数值条件…", async (signal) => {
      const result = await api("/insight/reports/" + encodeURIComponent(state.report.id) + "/recheck", {
        method: "POST", body: JSON.stringify({}), signal,
      });
      accept(result);
      show("证据核对已保存为新版本，历史缺项保留，请继续核对原文。");
    });
  }
  async function analyze() {
    if (!registered()) {
      show("请使用注册账户登录后生成研究结果。");
      return;
    }
    if (state.dirty) {
      show("请先保存当前综述修改，再生成新结果。");
      return;
    }
    const payload = task();
    if (!payload.document_ids.length || payload.document_ids.length > 20) {
      show("请选择 1 至 20 篇可研读的论文（论文库已有论文或本人上传的 PDF）。");
      return;
    }
    if ($("iwForce").checked) payload.force = true;
    saveDraft();
    const groups = Math.ceil(payload.document_ids.length / 4);
    if (groups > 1) {
      if (!window.confirm("每 4 篇一批，最后汇总。此次最多调用模型 " + (groups + 1) +
        " 次，按实际调用计费。已完成的批次会保留 24 小时，按相同条件继续可复用。是否生成？")) return;
      payload.staged = true;
    }
    await run("正在核对材料并生成研究路线，请保留此页。", async (signal) => {
      let data;
      for (let i = 0; i <= groups; i++) {
        if (signal.aborted) return;
        try {
          data = await api("/insight/analyze", {
            method: "POST", body: JSON.stringify(payload), signal,
          });
        } catch (err) {
          if (!payload.staged || signal.aborted || err.message.includes("保留")) throw err;
          throw Error(err.message + " 已完成批次保留 24 小时，按相同条件再次生成可继续。");
        }
        if (data.status !== "progress") break;
        if (!payload.staged || !data.task_key || i === groups)
          throw Error("进度异常，已停止后续调用。");
        payload.resume_key = data.task_key;
        show("已保存 " + data.completed + "/" + data.groups + " 批，共 " +
          data.papers + "/" + data.total + " 篇。" +
          (data.completed === data.groups ? "正在汇总…" : "正在检索下一批…"));
      }
      if (
        data.status === "invalid" ||
        data.valid === false ||
        (!data.id && !data.report?.id)
      ) {
        fitness(data.fitness);
        show(
          data.message ||
            data.detail ||
            data.fitness?.explanation ||
            "材料尚不满足分析条件",
        );
        return;
      }
      accept(data);
      $("iwDemo").hidden = true;
      show(
        state.report.status === "partial"
          ? "研究结果已生成，部分内容仍待核实，请查看缺项与原文证据。"
          : "研究结果已生成，请先查看材料采用情况与适配提示。",
      );
    });
  }
  async function loadDemo() {
    if (state.dirty) {
      show("请先保存综述修改再查看示范。");
      return;
    }
    await run("正在加载人工核验示范…", async (signal) => {
      const data = await api("/insight/demo", { signal });
      accept(data, true);
      const banner = $("iwDemo");
      banner.replaceChildren();
      banner.hidden = false;
      make("strong", banner, "人工核验示范");
      make(
        "span",
        banner,
        " · " + (data.scope || "仅演示标明的论文与证据，不代表实时 AI 生成"),
      );
      button(banner, "复制到自己的任务", copyDemo);
      show("正在查看人工示范，可按阅读路线打开原文。");
    });
  }
  function copyDemo() {
    if (!state.demo || !state.report) return;
    const report = state.report;
    $("iwGoal").value = report.goal || "";
    $("iwProject").value = "demo-copy";
    for (const key of ["purpose", "basis", "deadline", "compute", "data"])
      $(fields[key]).value = report.conditions?.[key] || "";
    state.selected.clear();
    $("iwForce").checked = false;
    $("iwHistory").hidden = true;
    state.report = null;
    state.review = null;
    state.demo = false;
    $("iwDemo").hidden = true;
    $("iwExport").disabled = true;
    $("iwResultTitle").textContent = "示范已复制，请选择自己的 PDF";
    $("iwReportSource").textContent = "个人任务 · demo-copy";
    $("iwFitness").hidden = true;
    renderDocuments();
    saveDraft();
    render();
    show("已复制目标与条件。请选择论文库已有论文或自己的 PDF，示范文件未加入个人材料。");

    root.classList.remove("iw-has-report");
    $("iwPending").hidden = true;
    $("iwDocumentSearch").scrollIntoView({ block: "center" });
    $("iwDocumentSearch").focus();
  }
  async function loadHistory() {
    if (!registered()) {
      show("登录后可查看自己的历史结果。");
      return;
    }
    await run("正在读取历史结果…", async (signal) => {
      const data = await api(
        "/insight/history?project_id=" + encodeURIComponent(task().project_id),
        { signal },
      );
      if (!Array.isArray(data.items)) throw Error("历史结果格式无效");
      const box = $("iwHistory");
      box.replaceChildren();
      box.hidden = false;
      make("h2", box, "历史结果");
      if (!data.items.length) make("p", box, "这个任务还没有历史结果。");
      for (const item of data.items) {
        const row = make("div", box, undefined, "iw-history-row");
        make(
          "span",
          row,
          (item.goal || item.title || item.id) +
            " · " +
            (item.created_at || ""),
        );
        button(row, "恢复", () => restoreReport(item.id));
      }
      show("历史结果已加载。");
    });
  }
  async function restoreReport(id) {
    if (state.dirty) {
      show("请先保存当前修改再恢复历史。");
      return;
    }
    await run("正在恢复历史结果…", async (signal) => {
      accept(
        await api("/insight/reports/" + encodeURIComponent(id), { signal }),
      );
      $("iwDemo").hidden = true;
      show("历史版本已恢复，证据保持原版本。");
    });
  }
  async function saveReview() {
    if (state.demo || !state.report || !registered()) return;
    await run("正在保存新的综述版本…", async (signal) => {
      const data = await api(
        "/insight/reports/" + encodeURIComponent(state.report.id) + "/revision",
        {
          method: "POST",
          body: JSON.stringify({
            review: state.review,
            reason: "用户编辑综述",
          }),
          signal,
        },
      );
      accept(data);
      show("综述新版本已保存，原版本保留。");
    });
  }
  async function regenerateSection(index) {
    if (state.demo || !state.report || !registered()) return;
    if (state.dirty) {
      show("请先保存当前修改，再重生单个段落。");
      return;
    }
    await run("正在重生成所选段落，其余段落保持原版本…", async (signal) => {
      accept(
        await api(
          "/insight/reports/" +
            encodeURIComponent(state.report.id) +
            "/regenerate-section",
          {
            method: "POST",
            body: JSON.stringify({ section_index: index }),
            signal,
          },
        ),
      );
      show("所选段落已重生为新版本。");
    });
  }
  function exportReview() {
    if (!state.report) return;
    const review = state.review || {};
    const lines = [
      "# " + (review.title || "研究综述"),
      "",
      state.demo ? "人工核验示范，非实时生成。" : "报告 " + state.report.id,
      "",
    ];
    for (const item of review.sections || [])
      lines.push("## " + item.heading, "", item.text || "", "");
    lines.push(
      "## 参考文献",
      "",
      ...(review.references || []).map(
        (ref, index) => index + 1 + ". " + (ref.title || ref.document_id),
      ),
      "",
      "## 原文证据",
      "",
      ...(state.report.evidence || []).map(
        (e) =>
          "[" +
          e.id +
          "] " +
          (e.title || e.document_id) +
          "，PDF 第 " +
          e.page +
          " 页\n> " +
          String(e.quote || "").replace(/\n/g, "\n> "),
      ),
    );
    const blob = new Blob([lines.join("\n")], {
        type: "text/markdown;charset=utf-8",
      }),
      url = URL.createObjectURL(blob),
      a = make("a", document.body);
    a.href = url;
    a.download =
      "研究综述-" +
      String(state.report.id).replace(/[^a-zA-Z0-9_-]/g, "_") +
      ".md";
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    show(
      state.dirty ? "已导出当前编辑内容，尚未保存到服务端。" : "综述已导出。",
    );
  }
  $("iwTaskForm").onsubmit = (e) => {
    e.preventDefault();
    analyze();
  };
  $("iwStop").onclick = () => state.controller?.abort();
  $("iwDemoLoad").onclick = loadDemo;
  $("iwHistoryLoad").onclick = loadHistory;
  $("iwReloadDocuments").onclick = () =>
    loadDocuments()
      .then(() => show("材料列表已刷新。"))
      .catch((e) => show(e.message));
  $("iwDocumentSearch").oninput = renderDocuments;
  $("iwExport").onclick = exportReview;
  for (const b of root.querySelectorAll("[data-tab]")) {
    b.onclick = () => switchTab(b.dataset.tab);
    b.onkeydown = (e) => {
      const tabs = [...root.querySelectorAll("[data-tab]")],
        i = tabs.indexOf(b);
      let next;
      if (e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
      if (e.key === "ArrowLeft")
        next = tabs[(i + tabs.length - 1) % tabs.length];
      if (next) {
        e.preventDefault();
        next.click();
        next.focus();
      }
    };
  }
  for (const id of Object.values(fields))
    $(id).addEventListener("input", saveDraft);
  $("iwStatistics").ontoggle = async () => {
    if (!$("iwStatistics").open || $("iwStatistics").dataset.loaded) return;
    try {
      const data = await api("/graph"),
        box = $("iwStatisticsBody");
      box.replaceChildren();
      make(
        "p",
        box,
        "全库引用图谱 · " +
          (data.nodes?.length || 0) +
          " 篇论文 · " +
          (data.edges?.length || 0) +
          " 条引用",
      );
      const metricGrid = make("div", box, undefined, "iw-grid");
      for (const [key, title] of [
        ["cited_by", "被引次数"],
        ["pagerank", "PageRank"],
        ["betweenness", "桥接中心性"],
      ]) {
        const ranking = make("section", metricGrid);
        make("h3", ranking, title);
        const list = make("ol", ranking);
        for (const row of [...(data.nodes || [])]
          .filter((row) => Number.isFinite(Number(row[key])))
          .sort((a, b) => Number(b[key]) - Number(a[key]))
          .slice(0, 10))
          make("li", list, (row.title || row.id) + " · " + row[key]);
        if (!list.children.length) make("p", ranking, "暂无该指标数据");
      }
      const a = make("a", box, "打开引用星图 ↗");
      a.href = "../atlas.html";
      $("iwStatistics").dataset.loaded = "true";
    } catch (error) {
      $("iwStatisticsBody").textContent =
        "统计暂不可用，重新展开可重试。" + error.message;
    }
  };
  window.addEventListener("beforeunload", (e) => {
    if (state.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  restoreDraft();
  loadDocuments()
    .catch((error) => {
      show(error.message);
      $("iwDocuments").textContent = "材料加载失败，请点击刷新材料重试。";
    })
    .then(() => {
      const saved = readLocal(draftKey, {}),
        last = registered() ? readLocal(lastReportKey, null) : null;
      if (
        registered() &&
        (saved.goal || saved.document_ids?.length || last?.id)
      ) {
        render();
        show("已恢复上次任务草稿，可继续上次结果或查看历史。");
      } else return loadDemo();
    });
})();
