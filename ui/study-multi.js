(() => {
  "use strict";
  const base = location.pathname.includes("/v3/ui/") ? "/v3" : "";
  const state = {
    mode: "single",
    documents: [],
    selected: new Set(),
    matrix: false,
    loading: false,
  };
  const key = "hj3.study.multi";
  const byId = (id) => document.getElementById(id);
  const registered = () =>
    !!window.hjLogin?.session && window.hjLogin.guest === false;
  let ready = false;
  let controller = null;
  function status(text) {
    if (ready) byId("s90MultiStatus").textContent = text;
  }
  function save() {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ ids: [...state.selected], matrix: state.matrix }),
      );
    } catch {
      status("选文已保留在当前页面，浏览器存储暂不可用。");
    }
  }
  function usable(row) {
    return (
      /^[a-f0-9]{32}$/.test(String(row.document_id || "")) &&
      row.parse_status === "ready"
    );
  }
  function selected() {
    return state.documents.filter(
      (row) => state.selected.has(row.document_id) && usable(row),
    );
  }
  const views = new Map();
  let activeView = "single";
  function switchView() {
    const next = state.mode === "single" ? "single" : "group:" + selected().map(r=>r.document_id).join(",");
    if(next===activeView)return;
    const chat=byId("chat"),input=byId("q");
    const saved=views.get(next);
    views.delete(next);
    views.set(activeView,{nodes:Array.from(chat.childNodes),draft:input.value});
    if(views.size>10) views.delete([...views.keys()].find(k=>k!=="single"));
    chat.replaceChildren(...(saved?.nodes||[]));
    input.value=saved?.draft||"";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    document.body.classList.toggle("has-conv",!!chat.childElementCount);
    activeView=next;
  }
  function setMode(mode) {
    if (controller) return;
    if(mode!==state.mode && byId("cloudDocument")?.disabled)return;
    const changing = state.mode !== mode;
    state.mode = mode;
    const model=byId('modelProfile');
    if(changing && model?.value==='deep'){
      model.value='default';
      model.dispatchEvent(new Event('change',{bubbles:true}));
    }
    switchView();
    document.body.classList.toggle("s90-multi", mode === "multiple");
    byId("s90MultiPanel").hidden = mode !== "multiple";
    for (const b of document.querySelectorAll("[data-s90-mode]")) {
      const active = b.dataset.s90Mode === mode;
      b.setAttribute("aria-pressed", String(active));
    }
    if (mode === "multiple" && !state.documents.length && !state.loading)
      refresh();
  }
  function add(tag, parent, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }
  function render() {
    switchView();
    const list = byId("s90MultiDocuments"),
      chips = byId("s90MultiSelected");
    list.replaceChildren();
    chips.replaceChildren();
    const query = byId("s90MultiSearch").value.trim().toLowerCase();
    let count = 0;
    for (const row of state.documents) {
      if (![row.title, row.filename].join(" ").toLowerCase().includes(query))
        continue;
      count++;
      const label = add("label", list),
        checkbox = add("input", label),
        text = add("span", label);
      checkbox.type = "checkbox";
      checkbox.value = row.document_id;
      checkbox.checked = state.selected.has(row.document_id);
      checkbox.disabled = state.loading || !!controller || !usable(row);
      add("strong", text, row.title || row.filename || "未命名 PDF");
      add(
        "small",
        text,
        usable(row)
          ? row.pages
            ? (row.public ? "文献库 · " : "我的上传 · ") + row.pages + " 页"
            : "文本已就绪"
          : row.detail || "文本未就绪，暂不能选择",
      );
      checkbox.onchange = () => {
        if (checkbox.checked && state.selected.size >= 8) {
          checkbox.checked = false;
          status("最多选择 8 篇，请先移除一篇。");
          return;
        }
        if (checkbox.checked) state.selected.add(row.document_id);
        else state.selected.delete(row.document_id);
        save();
        render();
        status(
          "已选 " + state.selected.size + " 篇，可开始提问或继续调整选文。",
        );
      };
    }
    if (!count)
      add(
        "p",
        list,
        state.documents.length
          ? "没有匹配的论文。"
          : "暂无可读论文，请上传 PDF 后刷新。",
      );
    for (const [index,row] of selected().entries()) {
      const b = add("button", chips, (index+1)+". "+(row.title || row.filename) + " ×");
      b.type = "button";
      b.setAttribute("aria-label", "移除 " + (row.title || row.filename));
      b.onclick = () => {
        if (controller) return;
        state.selected.delete(row.document_id);
        save();
        render();
      };
    }
    byId("s90MultiCount").textContent = state.selected.size + " / 8";
    byId("s90MultiRefresh").disabled = state.loading || !!controller;
    byId("s90MultiMatrix").disabled = state.loading || !!controller;
    byId("s90MultiMatrix").checked = state.matrix;
    renderMatrix();
  }
  function renderMatrix() {
    const root = byId("s90MultiMatrixPreview");
    root.replaceChildren();
    root.hidden = !state.matrix;
    if (!state.matrix) return;
    add("p", root, "按问题确定比较项。每格展示原文摘录与页码；缺证据保留空项，实验条件需核对后比较。");
  }
  async function refresh() {
    if (!registered()) {
      status("多篇研读需要注册账户，请先登录后选择库内论文。");
      return;
    }
    if (state.loading || controller) return;
    state.loading = true;
    render();
    status("正在加载文献库和我的上传…");
    try {
      const response = await fetch(base + "/study/documents", {
          credentials: "same-origin",
          cache: "no-store",
        }),
        data = await response.json().catch(() => ({}));
      if (!response.ok)
        throw Error(
          typeof data.detail === "string"
            ? data.detail
            : "材料加载失败（" + response.status + "）",
        );
      if (!Array.isArray(data.documents))
        throw Error("材料列表格式无效，请刷新重试。");
      state.documents = data.documents.filter(
        (row) =>
          row &&
          /^[a-f0-9]{32}$/.test(String(row.document_id || "")),
      );
      const valid = new Set(
          state.documents.filter(usable).map((row) => row.document_id),
        ),
        before = state.selected.size;
      state.selected = new Set(
        [...state.selected].filter((id) => valid.has(id)),
      );
      save();
      status(
        before !== state.selected.size
          ? "部分所选材料已不可用，已移除，请重新确认。"
          : "选择 2–8 篇论文，可用「第一篇」「第二篇」连续追问。",
      );
    } catch (error) {
      state.documents = [];
      state.selected.clear();
      save();
      status(error.message + " 当前选文已清空，刷新后重新选择。");
    } finally {
      state.loading = false;
      render();
    }
  }
  function prepareRequest() {
    if (!registered()) throw Error("请使用注册账户登录后选择论文。");
    if (state.loading) throw Error("论文列表正在加载，请稍后。");
    const rows = selected();
    if (rows.length < 2 || rows.length > 8)
      throw Error("请选择 2–8 篇文本就绪的论文。");
    const question = byId("q").value.trim();
    if (!question) throw Error("请输入问题。");
    if (question.length > 4000) throw Error("问题请控制在 4000 字以内。");
    const picker=byId('modelProfile');
    const dual=picker?.value==='deep';
    if(dual && picker.selectedOptions[0]?.disabled)throw Error("当前双模型不可用，请切回 DeepSeek。");
    const request = {
      ...(dual?{dual_review:true}:{}),
      document_ids: rows.map((row) => row.document_id),
      question,
      comparison: state.matrix,
    };
    if (state.matrix) {
      request.comparison_format = "matrix";
      request.comparison_preset = byId("s90ComparisonPreset").value;
      if (request.comparison_preset === "custom") {
        request.comparison_dimensions = [...new Set(byId("s90ComparisonDimensions").value.split(/[，,\n]/).map(x => x.trim()).filter(Boolean))];
        if (!request.comparison_dimensions.length || request.comparison_dimensions.length > 5 || request.comparison_dimensions.some(x => x.length > 40))
          throw Error("请输入1–5项比较维度，以逗号分隔，每项不超过40字。");
      }
    }
    return request;
  }
  function node(role, text) {
    document.body.classList.add("has-conv");
    const result = add("div", byId("chat"), text);
    result.className = "msg " + role;
    return result;
  }
  function sourceLink(parent, source) {
    const url = new URL("reader.html", location.href);
    const paper = state.documents.find(row => row.document_id === source.document_id);
    url.search = new URLSearchParams({paper: paper?.reader_filename || source.document_id + ".pdf", page: String(source.page),
      ...(source.quote && source.quote.length<=600 ? {q:source.quote,exact:"1",strictPage:"1",hl:"1"} : {})});
    if (!paper?.public) url.searchParams.set("document",source.document_id);
    const link = add("a", parent, source.title + " · PDF第" + source.page + "页 · " + source.id);
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener";
    link.className = "cloud-evidence";
  }
  function drawMatrix(parent, matrix) {
    if(matrix.review_status)add("p",parent,matrix.review_status);
    const root = add("section", parent);
    root.className = "s90-matrix-result";
    add("h3", root, matrix.partial ? "逐项对比 · 部分证据待补" : "逐项对比 · 原文已绑定");
    add("p", root, "以下为原文摘录，语义和实验可比性仍需核对。缺项不代表论文未报告。");
    const wrap = add("div", root);
    wrap.className = "s90-multi-table";
    wrap.tabIndex = 0;
    wrap.setAttribute("aria-label", "论文逐项对比表，可横向滚动");
    const table = add("table", wrap), head = add("tr", add("thead", table));
    add("th", head, "比较项");
    for (const doc of matrix.documents) add("th", head, doc.title);
    const body = add("tbody", table);
    for (const dimension of matrix.dimensions) {
      const row = add("tr", body);
      add("th", row, dimension);
      for (const doc of matrix.documents) {
        const cell = matrix.cells.find(c => c.document_id === doc.document_id && c.dimension === dimension);
        const td = add("td", row);
        if (cell?.status !== "evidence_found") {
          add("p", td, cell?.reason==="dual_disagreement" ? "两路摘录或实验条件不同，请核对原文" : cell?.status === "needs_review" ? "待核对 · 未展示未通过校验的内容" : "当前未提取到该项证据");
          for(const alt of cell?.alternatives||[]){
            add("p",td,alt.provider+" · "+alt.value);
            if(alt.condition)add("small",td,"条件原文："+alt.condition);
            for(const source of alt.evidence)sourceLink(td,source);
          }
          continue;
        }
        add("p", td, cell.value);
        if (cell.condition) add("small", td, "条件原文：" + cell.condition);
        for (const source of cell.evidence) {
          sourceLink(td, {...source,quote: cell.value && source.quote.replace(/\s+/g," ").includes(cell.value.replace(/\s+/g," ")) ? cell.value : source.quote});
          const details = add("details", td);
          add("summary", details, "查看支持原句");
          add("blockquote", details, source.quote);
        }
      }
    }
    for (const warning of matrix.warnings || []) add("p", root, warning.dimension + "：" + warning.message);
  }
  function busy(on) {
    byId("send").disabled = on;
    byId("stop").hidden = !on;
    for (const button of document.querySelectorAll("[data-s90-mode]")) button.disabled = on;
    for (const id of ["s90ComparisonPreset", "s90ComparisonDimensions", "s90MultiHistory"]) byId(id).disabled = on;
    render();
  }
  function headers() {
    return {"Content-Type": "application/json", "X-Workspace": window.hjLogin?.session || ""};
  }
  async function post(path, body, signal) {
    const response = await fetch(base + path, {method: "POST", credentials: "same-origin", headers: headers(), body: JSON.stringify(body), signal});
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw Error(typeof data.detail === "string" ? data.detail : data.detail?.message || "请求失败（" + response.status + "）");
    }
    return response;
  }
  async function restoreHistory() {
    if (controller) return;
    try {
      if (!registered()) throw Error("请先登录注册账户。");
      const ids = selected().map(row => row.document_id);
      if (ids.length < 2) throw Error("请先选择至少两篇论文。");
      controller = new AbortController();busy(true);status("正在恢复本组选文的历史…");
      const response = await post("/study/history-multiple", {document_ids: ids}, controller.signal);
      const data = await response.json();
      byId("chat").replaceChildren();
      for (const row of data.history || []) {
        node("user", row.question);
        const result = node("bot", "");
        if (row.matrix) drawMatrix(result, row.matrix);
        else {
          add("div", result, row.answer).style.whiteSpace="pre-wrap";
          for (const source of row.evidence || []) sourceLink(result, source);
        }
      }
      status(data.history?.length ? "已恢复本组选文历史。" : "本组选文暂无历史。");
    } catch (error) { status(error.name === "AbortError" ? "已停止恢复历史。" : error.message); }
    finally { controller = null;busy(false); }
  }
  async function submit() {
    if (controller) return;
    let request, text, result, timer, timedOut = false;
    try {
      request = prepareRequest();
      controller = new AbortController();busy(true);
      byId("s90MultiPicker").open = false;
      status("正在提交所选论文…");
      byId("q").value="";
      byId("q").dispatchEvent(new Event("input",{bubbles:true}));
      node("user", request.question);result = node("bot", "");text = add("div", result);
      text.className = "s90-multi-answer";
      text.style.whiteSpace="pre-wrap";
      result.scrollIntoView({block:"nearest"});
      let completed = false, terminal = false, hasMatrix = false, buffer = "";
      const arm = () => { clearTimeout(timer);timer = setTimeout(() => { timedOut = true;controller?.abort(); }, 90000); };
      arm();
      const response = await post("/study/ask-multiple", request, controller.signal);
      if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw Error("服务未返回研读事件流。");
      const reader = response.body.getReader(), decoder = new TextDecoder();
      const consume = frame => {
        if (terminal) return;
        let event = "message";const dataLines = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (!dataLines.length) return;
        const data = JSON.parse(dataLines.join("\n"));
        if (event === "meta") status((data.review?"DeepSeek 与 Gemini 独立核验中。":"")+(data.history_turns_used ? "已接续本组 "+data.history_turns_used+" 轮对话，" : "")+(data.retrieval_mode==="per_paper"?"正在逐篇检索…":"正在研读所选论文…"));
        if (event === "phase") status(data.message);
        if (event === "matrix") { hasMatrix = true;drawMatrix(result, data);text.hidden = true; }
        if (event === "evidence" && !request.comparison) for (const source of data.items || []) sourceLink(result, source);
        if (event === "delta") text.textContent += data.text || "";
        if (event === "done") {
          terminal = true;completed = true;
          result.scrollIntoView({block:"start"});
          if(data.review_status)status(data.review_status+(data.partial?" · 部分材料待核对":""));
          else status(!request.comparison ? (data.partial?"本次只引用了部分论文，可继续追问其他论文。":"可继续追问，例如「第二篇的方法有什么局限？」") : data.partial ? "回答完成，部分比较项缺少证据，请核对原文。" : "回答完成，点击各项来源核对原文。");
        }
        if (event === "error") { terminal = true;throw Error(data.message || "生成失败。"); }
      };
      try {
        while (true) {
          const part = await reader.read();
          buffer += decoder.decode(part.value || new Uint8Array(), {stream: !part.done});
          buffer = buffer.replace(/\r\n/g, "\n");
          let index;
          while ((index = buffer.indexOf("\n\n")) >= 0) { consume(buffer.slice(0, index));buffer = buffer.slice(index + 2); }
          if (terminal) break;
          if (part.done) { if (buffer.trim()) consume(buffer);break; }
          arm();
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (!completed) throw Error("连接中断，回答未完成；问题和选文已保留。");
      if (hasMatrix) text.replaceChildren();
    } catch (error) {
      const message = error.name === "AbortError" ? (timedOut ? "等待超时，已停止接收，问题与选文已保留。" : "已停止接收，已有内容保留，本次请求可能已记账。") : error.message;
      status(message);
      if (result) add("p", result, message);
      if(request&&!byId("q").value)byId("q").value=request.question;
    } finally {
      clearTimeout(timer);controller = null;
      if (ready) busy(false);
    }
  }
  // Register before the existing single-paper capture handler, preserving it in single mode.
  window.addEventListener(
    "click",
    (event) => {
      if (state.mode !== "multiple") return;
      const target = event.target.closest?.("#send,#stop,#newChat");
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (target.id === "send") submit();
      else if (target.id === "stop") controller?.abort();
      else if (target.id === "newChat") {
        if (controller) return;
        byId("chat").replaceChildren();
        byId("q").value = "";
        status("问题已清空，所选材料和对比选项保留。");
      }
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (
        state.mode === "multiple" &&
        event.target === byId("q") &&
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        submit();
      }
    },
    true,
  );
  function mount() {
    const cloud = document.querySelector(".study-cloud");
    if (!cloud) return;
    const mode = document.createElement("section");
    mode.className = "s90-study-mode";
    mode.setAttribute("aria-label", "研读范围");
    mode.innerHTML =
      '<button type="button" data-s90-mode="single" aria-pressed="true">单篇研读</button><button type="button" data-s90-mode="multiple" aria-pressed="false">多篇研读</button>';
    cloud.before(mode);
    const panel = document.createElement("section");
    panel.id = "s90MultiPanel";
    panel.className = "s90-multi-panel";
    panel.hidden = true;
    panel.innerHTML =
      '<div class="s90-multi-heading"><h2>多篇问答</h2><span id="s90MultiCount">0 / 8</span><a href="reading.html#upload">去上传 PDF ↗</a><button type="button" id="s90MultiRefresh">刷新材料</button><button type="button" id="s90MultiHistory">恢复本组历史</button></div><div id="s90MultiSelected" class="s90-multi-chips"></div><details id="s90MultiPicker" open><summary>从文献库选择论文</summary><input id="s90MultiSearch" type="search" aria-label="搜索多篇材料" placeholder="搜索标题或文件名"><div id="s90MultiDocuments" class="s90-multi-documents"></div></details><label class="s90-multi-check"><input id="s90MultiMatrix" type="checkbox">同时生成逐项对比表</label><label class="s90-comparison-controls">比较维度 <select id="s90ComparisonPreset"><option value="auto">按问题自动确定</option><option value="architecture">架构演进</option><option value="experiment">实验条件与结果</option><option value="custom">自定义</option></select></label><input id="s90ComparisonDimensions" hidden placeholder="例如：参数规模，上下文长度" aria-label="自定义比较维度"><div class="s90-comparison-examples"><button type="button" data-qa="这几篇论文主要讲了什么？">逐篇概述</button><button type="button" data-qa="它们的方法有什么区别？">方法区别</button><button type="button" data-question="比较所选论文的参数规模与上下文长度。">参数与上下文</button><button type="button" data-question="比较所选论文的架构组成与LayerNorm位置变化。">架构与归一化</button><button type="button" data-question="核查各篇的训练硬件、数据集和指标，说明哪些条件需核对后才能比较。">实验条件</button></div><div id="s90MultiMatrixPreview" hidden></div><p id="s90MultiStatus" role="status" aria-live="polite">请选择 2–8 篇文本就绪的论文，建议先选3篇。</p>';
    mode.after(panel);
    const research = add("button",panel.querySelector(".s90-comparison-examples"),"执行研究任务");
    const prompts=[
      ["综述提纲","梳理所选论文的方法、结果和局限，生成综述提纲"],
      ["追踪引用","这些论文之间有哪些引用关系？"],
      ["查找局限","逐篇列出局限与未来工作"],
      ["方向探索","找出 Transformer 后续改进方向，并提供可核实的出处"]
    ];
    for(const [label,sample] of prompts){
      const btn=document.createElement("button");
      btn.type="button";btn.textContent=label;
      btn.onclick=()=>{byId("q").value=sample;byId("q").focus();status("可修改问题，再点击执行研究任务");};
      research.before(btn);
    }
    const planLabel = document.createElement("label");
    const usePlanner = document.createElement("input");
    usePlanner.type = "checkbox";
    usePlanner.id = "useModelPlanner";
    planLabel.append(usePlanner, " 模型规划（仅发送问题与检索词，使用 1 次研读额度）");
    research.before(planLabel);
    research.type="button";
    research.id="exploreSelected";
    research.onclick=async()=>{
      if(controller) return;
      const ids=selected().map(row=>row.document_id);
      if(ids.length<2) return status("请先选择 2–8 篇论文");
      const question=byId("q").value.trim() || prompts[0][1];
      controller=new AbortController();
      busy(true);
      node("user",question);
      const result=node("bot","");
      try {
        const response=await post("/study/selection/research",{question,document_ids:ids,model_planning:usePlanner.checked},controller.signal);
        const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer="",finished=false;
        const log=[];
        const names=Object.fromEntries(selected().map(r=>[r.document_id,r.title||r.filename]));
        while(true){
          const chunk=await reader.read();
          if(chunk.done) break;
          buffer+=chunk.value;
          const lines=buffer.split("\n");
          buffer=lines.pop();
          for(const line of lines){
            if(!line) continue;
            const data=JSON.parse(line);
            if(data.error) throw Error(data.error);
            status(data.step);
            log.push(data.step+" · "+data.count+(data.modes?" · "+JSON.stringify(data.modes):""));
            add("small",result,data.step+" · "+data.count+"　");
            if(!data.findings) continue;
            finished=true;
            add("h3",result,(data.task||"方向探索")+" · "+(data.status==="insufficient"?"证据不足":data.status==="partial"?"部分覆盖":"原文已回查"));
            if(data.planner) add("p",result,data.planner+" · 规划请求 "+data.model_calls+" 次 · 原文由本地工具回查");
            add("p",result,data.warning);
            const exportButton=add("button",result,"导出原文与核查记录");
            exportButton.type="button";
            exportButton.onclick=()=>{
              const report=[question,data.warning,"",...log,""];
              for(const [i,src] of data.findings.entries()){
                report.push("R"+(i+1)+" · "+src.topic+" · "+src.title+" · PDF 第 "+src.page+" 页",
                  src.quote,"文档 SHA256 "+src.version_hash,"");
              }
              for(const e of data.graph)report.push(names[e.from]+" → "+names[e.to]+" · PDF 第 "+e.page+" 页");
              for(const gap of data.gaps||[])report.push("待核对 · "+gap.title+" · "+gap.topic);
              const url=URL.createObjectURL(new Blob(["\uFEFF"+report.join("\n")],{type:"text/plain;charset=utf-8"}));
              const a=document.createElement("a");a.download="衡简-研究记录.txt";a.href=url;a.click();
              setTimeout(()=>URL.revokeObjectURL(url),30000);
            };
            if(data.gaps?.length){
              const missing=add("details",result,"");
              add("summary",missing,"未找到直接证据 · "+data.gaps.length+" 项");
              for(const item of data.gaps)add("p",missing,item.title+" · "+item.topic);
            }
            if(data.status==="insufficient") add("p",result,"可用材料不足以跨篇比较");
            for(const t of data.comparison||[]) add("p",result,t.topic+" · "+t.count+" 篇"+(t.refs?" · "+t.refs.join("、"):"")+(t.unit_mismatch?" · 单位或量纲表达不同，未直接比较":"")+(t.numeric_difference?" · 数值不同，需核对实验设置":"")+(t.different?" · 条件存在差异":"")+(t.mixed?"，原文有不同倾向，请核对实验条件":""));
            for(const [i,src] of data.findings.entries()){
              add("h4",result,src.topic+" · "+src.title);
              if(src.measurement) add("strong",result,src.measurement.value+" "+src.measurement.unit);
              add("blockquote",result,src.quote);
              sourceLink(result,{...src,id:"R"+(i+1)});
            }
            if(!data.gaps?.length&&data.missing.length&&data.task!=="引用链") add("p",result,"未找到相关原句："+data.missing.join("、"));
            if(data.task==="引用链"&&!data.graph.length)add("p",result,"未在选文间识别到明确的文后引用。");
            if(data.graph.length){
              const details=add("details",result,"");
              if(data.task==="引用链")details.open=true;
              add("summary",details,"文后引用关系 · "+data.graph.length);
              for(const e of data.graph)sourceLink(details,{title:names[e.from]+" → "+names[e.to],document_id:e.from,page:e.page,quote:"",id:"参考文献"});
            }
          }
        }
        result.scrollIntoView({block:"start"});
        status(finished?"已完成原文回查 · 请核对实验条件":"任务中断，未完成回查");
      }catch(e){status(e.name==="AbortError"?"任务已停止":e.message)}
      finally{controller=null;busy(false)}
    };
    ready = true;
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "{}");
      state.selected = new Set(
        (Array.isArray(saved.ids) ? saved.ids : [])
          .filter((id) => typeof id === "string" && /^[a-f0-9]{32}$/.test(id))
          .slice(0, 8),
      );
      state.matrix = saved.matrix === true;
    } catch {}
    for (const b of mode.querySelectorAll("[data-s90-mode]"))
      b.onclick = () => {
        if (!byId("stop").hidden) {
          byId("cloudStatus").textContent =
            "请先停止当前单篇回答，再切换研读范围。";
          return;
        }
        setMode(b.dataset.s90Mode);
      };
    byId("s90MultiSearch").oninput = render;
    byId("s90MultiRefresh").onclick = refresh;
    byId("s90MultiHistory").onclick = restoreHistory;
    byId("s90ComparisonPreset").onchange = () => {
      byId("s90ComparisonDimensions").hidden = byId("s90ComparisonPreset").value !== "custom";
    };
    for(const b of panel.querySelectorAll("[data-qa]")) b.onclick=()=>{
      if(controller)return;
      byId("q").value=b.dataset.qa;
      state.matrix=false;save();render();byId("q").focus();
    };
    for (const button of panel.querySelectorAll("[data-question]")) button.onclick = () => {
      if (controller) return;
      byId("q").value = button.dataset.question;
      state.matrix = true;save();render();byId("q").focus();
    };
    byId("s90MultiMatrix").onchange = (e) => {
      state.matrix = e.target.checked;
      save();
      renderMatrix();
    };
    window.SprintMulti = {
      get mode() {
        return state.mode;
      },
      prepareRequest,
      prepareValidation() {
        const data = prepareRequest();
        return {
          mode: "multiple",
          document_ids: data.document_ids,
          question: data.question,
        };
      },
      refresh,
    };
    render();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
