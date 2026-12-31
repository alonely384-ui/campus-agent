const sidebar = document.querySelector("#readingList");
let records = [],
  allRecords = [],
  originals = [],
  urls = new Map(),
  graphPath = [],
  edgeHits = [],
  batchNames = [],
  startIndex = -1;
function nodeFile(i) {
  return records[i]?.copies?.[0] || "";
}
function readerURL(file, page = 0) {
  if (!file) return "";
  if (originals.length) {
    const pdf = originals.find((x) => x.name === file);
    if (!pdf) return "";
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(pdf));
    return urls.get(file) + (page ? "#page=" + page : "");
  }
  return "reader.html?paper=" + encodeURIComponent(file) + (page ? "&page=" + page : "");
}
function readingLink(file, title, page = 0) {
  let link = document.createElement("a"),
    url = readerURL(file, page);
  if (url) link.href = url;
  link.textContent = title;
  link.target = "_blank";
  link.rel = "noopener";
  link.title = url ? "打开原文 · " + title : "原文不可用";
  return link;
}
function sidebarRender() {
  sidebar.replaceChildren();
  records.forEach((n, i) => {
    let row = document.createElement("div"),
      focusBtn = document.createElement("button");
    focusBtn.textContent = "◎";
    focusBtn.title = "定位到图谱节点";
    focusBtn.setAttribute("aria-label", "定位 " + n.title);
    focusBtn.onclick = () => {
      sel = i;
      year.value = year.max;
      filterDir = "all";
      home();
    };
    row.append(readingLink(nodeFile(i), n.title), focusBtn);
    sidebar.append(row);
  });
}
function updateScope() {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  graphPath = [];
  startIndex = -1;
  edgeHits = [];
  get("routeStatus").textContent = "";
  get("trace").textContent = "选为起点";
  get("traceClear").hidden = true;
  get("routePanel").hidden = true;

  sidebarRender();
  renderRankings();
}
function directed(from, to) {
  let prev = new Map([[from, null]]),
    queue = [from];
  for (let v of queue) {
    if (v === to) break;
    for (let [a, b] of E)
      if (a === v && !prev.has(b)) {
        prev.set(b, v);
        queue.push(b);
      }
  }
  if (!prev.has(to)) return [];
  let result = [];
  for (let v = to; v !== null; v = prev.get(v)) result.unshift(v);
  return result;
}
get("trace").onclick = () => {
  if (!N.length) return;
  if (timer) play.click();
  const msg = get("routeStatus");
  if (startIndex < 0) {
    startIndex = sel;
    get("trace").textContent = "到当前论文";
    get("traceClear").hidden = false;
    msg.textContent = "起点 · " + N[sel][0] + "。请选择另一篇作为终点。";
    return;
  }
  if (startIndex === sel) {
    msg.textContent = "请选择不同的终点论文";
    return;
  }
  graphPath = directed(startIndex, sel);
  if (!graphPath.length) {
    msg.textContent =
      "未找到由起点指向终点的引用链。" +
      (directed(sel, startIndex).length ? "反方向有路径，可交换起点和终点。" : "");
    draw();
    return;
  }
  year.value = year.max;
  filterDir = "all";
  if (radial) view(flat);
  msg.replaceChildren("有向最短路径 · " + (graphPath.length - 1) + " 跳");
  graphPath.forEach((v, j) => {
    let b = document.createElement("button");
    b.textContent = (j ? "→ " : "") + N[v][0];
    b.onclick = () => {
      sel = v;
      draw();
    };
    msg.append(b);
  });
  draw();
};
get("traceClear").onclick = () => {
  updateScope();
  draw();
};
async function showEvidence(i, j) {
  const e = edgeInfo[E.findIndex(([a, b]) => a === i && b === j)] || {};
  const p = get("routePanel");
  p.hidden = false;
  const close = document.createElement("button");
  close.textContent = "关闭 ×";
  close.onclick = () => (p.hidden = true);
  let title = document.createElement("b");
  title.textContent = "引用依据";
  let from = document.createElement("p");
  from.textContent = N[i][0] + " → " + N[j][0];
  let info = document.createElement("p");
  info.textContent =
    { manual:"已人工确认", title_exact: "题名一致", title_fuzzy: "题名近似，建议核验", arxiv: "arXiv 编号匹配" }[
      e.match_method
    ] || "引用记录";
  let raw = document.createElement("blockquote");
  raw.textContent = e.reference_title || e.reference_arxiv_id || "未保存参考文献条目";
  let file = e.source_file || nodeFile(i);
  const link = readingLink(
    file,
    e.reference_page ? "查看第 " + e.reference_page + " 页条目" : "阅读引用方原文",
    e.reference_page,
  );
  p.replaceChildren(close, title, from, info, raw, link);
  p.closest("aside").scrollTop = 0;
  if (originals.length || !file) return;
  const params = new URLSearchParams({
    reference: "true",
    q: e.reference_title || N[j][0],
    arxiv: e.reference_arxiv_id || records[j]?.arxiv_id || "",
  });
  for (const copy of new Set([file, ...(records[i]?.copies || [])])) {
    try {
      const hit = await jsonFetch("/paper/" + encodeURIComponent(copy) + "/claim-locate?" + params);
      if (!link.isConnected) return;
      if (!hit.found) continue;
      const exact = readingLink(copy, "查看第 " + hit.page + " 页 · " + (hit.matched==="arxiv" ? "arXiv 编号" : "参考文献题名"), hit.page);
      if (hit.rect) exact.href += "&rect=" + hit.rect.join(",");
      if (hit.rects?.length > 1) for(const line of hit.rects) exact.href += "&line=" + line.join(",");
      link.replaceWith(exact);
      return;
    } catch {}
  }
}

let currentPaper;
function selectedPaper() {
  if (currentPaper === records[sel]) return;
  currentPaper = records[sel];
  markRank();
  get("routePanel").hidden = true;
  const file = nodeFile(sel),
    actions = get("readerActions");
  actions.replaceChildren(readingLink(file, "阅读原文 ↗"));
  get("titleText").replaceChildren(readingLink(file, N[sel][0]));
  if (!originals.length) {
    if(file){
      const save=document.createElement("button");
      save.textContent="加入书架";
      save.onclick=async()=>{await HJ.init();HJ.saveBooks([HJ.paper(file)])};
      actions.append(save);
    }
    return;
  }
  const pdf = originals.find((x) => x.name === file);
  if (!pdf) return;
  const add = document.createElement("button");
  add.textContent = "加入文献库";
  add.onclick = () => {
    const tab = window.open("library.html", "_blank");
    if (!tab) return;
    const timer = setInterval(() => {
      if (tab.closed) return clearInterval(timer);
      const input = tab.document.getElementById("fileInput");
      if (!input || tab.document.readyState !== "complete") return;
      clearInterval(timer);
      const data = new DataTransfer();
      data.items.add(pdf);
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, 200);
    setTimeout(() => clearInterval(timer), 10000);
  };
  actions.append(add);
  for (const [heading, page] of currentPaper.outline || [])
    actions.append(readingLink(file, heading + " · " + page, page));
}
function edgeAt(e) {
  let best = 5,
    found = null;
  for (let [i, j, p, q] of edgeHits) {
    const x = q.x - p.x,
      y = q.y - p.y,
      t = ((e.offsetX - p.x) * x + (e.offsetY - p.y) * y) / (x * x + y * y);
    if (t < 0.06 || t > 0.94) continue;
    const d = Math.hypot(e.offsetX - p.x - x * t, e.offsetY - p.y - y * t);
    if (d < best) {
      best = d;
      found = [i, j];
    }
  }
  return found;
}
get("exportPNG").onclick = () => {
  if (!pts.length) return;
  const scale = Math.min(3, 4096 / Math.max(c.clientWidth, c.clientHeight + 94)),
    out = document.createElement("canvas");
  const w = c.clientWidth,
    h = c.clientHeight;
  out.width = Math.round(w * scale);
  out.height = Math.round((h + 94) * scale);
  const dest = out.getContext("2d");
  dest.scale(scale, scale);
  dest.fillStyle = night ? "#03060e" : "white";
  dest.fillRect(0, 0, w, h + 94);
  try {
    exportScale = scale;
    draw();
    dest.drawImage(c, 0, 45, w, h);
  } finally {
    exportScale = 0;
    draw();
  }
  dest.fillStyle = night ? "#d4e3fa" : "#142b4f";
  dest.font = "bold 16px sans-serif";
  dest.fillText(
    "衡简 · " + (localMode ? "局域图谱" : "全库图谱") + "   " + count.textContent,
    18,
    28,
    w - 36,
  );
  dest.font = "13px sans-serif";
  dest.fillText(
    "选中  " +
      N[sel][0] +
      "   ·   箭头指向被引论文   ·   " +
      (localMode ? "仅批内统计" : yr.textContent),
    18,
    h + 62,
    w - 36,
  );
  dest.fillText(document.querySelector(".legend").textContent, 18, h + 83, w - 36);
  out.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "衡简-引用图谱.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  });
};
let exportScale = 0;
async function jsonFetch(url, opts) {
  let r = await fetch(url, opts),
    data = await r.json();
  if (!r.ok) throw Error(typeof data.detail === "string" ? data.detail : "请求失败，请检查权限和文件");
  return data;
}
async function submitBatch(files, chosen) {
  let note = get("uploadNote"),
    buttons = [...get("picker").querySelectorAll("button")];
  if (files.length > 20 || files.length === 1) {
    note.textContent = "请选择 2–20 份文件";
    return;
  }
  if (!files.length && chosen.length < 2) {
    note.textContent = "请至少选择两篇论文";
    return;
  }
  note.textContent = "正在解析参考文献，生成批内图谱…";
  buttons.forEach((b) => (b.disabled = true));
  try {
    let data,
      names = chosen.map((i) => allRecords[i].copies[0]);
    if (files.length) {
      let fd = new FormData();
      files.forEach((f) => fd.append("files", f));
      data = await jsonFetch("/graph/local/upload", { method: "POST", body: fd });
    } else
      data = await jsonFetch("/graph/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filenames: names }),
      });
    if (!data.nodes?.length) throw Error("未生成有效节点");
    originals = files;
    document.getElementById("pendingEdges")?.remove();
    batchNames = names;
    records = data.nodes;
    switchScope(data, files.length ? "临时上传" : "库内勾选", chosen);
    if (data.pending?.length) {
      const review=document.createElement("details"), heading=document.createElement("summary");
      review.id="pendingEdges";
      heading.textContent="待确认引用 · "+data.pending.length+" 条近似匹配";
      review.append(heading);
      for (const edge of data.pending) {
        const row=document.createElement("div"), btn=document.createElement("button");
        row.dataset.file=edge.source_file;
        row.dataset.page=edge.reference_page;
        row.append(readingLink(edge.source_file,"核对第 "+edge.reference_page+" 页",edge.reference_page),
          " → "+data.nodes[Number(edge.target)].title+" · "+edge.reference_title);
        btn.textContent="确认引用";
        btn.onclick=()=>{
          if (records !== data.nodes) return;
          data.edges.push({...edge,match_method:"manual"});
          row.remove();
          switchScope(data,"临时上传",[]);
          for (const other of review.querySelectorAll("[data-file]"))
            other.querySelector("a").href=readerURL(other.dataset.file,Number(other.dataset.page));
          heading.textContent='待确认引用 · '+(review.childElementCount-1)+' 条近似匹配';
          if(review.childElementCount===1) review.remove();
        };
        row.append(btn);
        review.append(row);
      }
      get("starBoard").before(review);
    }
    get("picker").close();
    get("pdfs").value = "";
    note.textContent = "";
  } catch (e) {
    note.textContent = e.message;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    selectionUI();
  }
}
get("openScope").onclick = () => {
  selection = new Set(chosenFrom);
  get("findPaper").value = "";
  selectionUI();
  get("picker").showModal();
};
get("findPaper").oninput = selectionUI;
get("clearBatch").onclick = () => {
  selection.clear();
  selectionUI();
};
get("pick20").onclick = () => {
  selection = new Set(
    allRecords
      .map((n, i) => (n.copies?.length ? i : -1))
      .filter((i) => i >= 0)
      .slice(0, 20),
  );
  selectionUI();
};
get("build").onclick = () => submitBatch([], Array.from(selection));
get("upload").onclick = () => {
  let f = Array.from(get("pdfs").files);
  if (f.length) submitBatch(f, []);
  else get("uploadNote").textContent = "请先选择文件";
};
get("allScope").onclick = () => {
  document.getElementById("pendingEdges")?.remove();
  if (!saved.N.length) {
    get("openScope").click();
    return;
  }
  switchScope(null, "");
};
let filteredAtlas=false;
function markRank(){
  get("starRows").querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(+b.dataset.node===sel)));
}
function renderRankings(){
  const tabs=get("starTabs"), rows=get("starRows"), scoped=filteredAtlas&&!localMode;
  const incoming=records.map(()=>0), outgoing=records.map(()=>0);
  for(const [a,b] of E){incoming[b]++;outgoing[a]++}
  const metrics=[
    ["cited_by","被引","有多少篇论文直接引用它。"],
    ["pagerank","PageRank","被高影响力论文引用时权重更高。"],
    ["betweenness","桥接","衡量论文在最短引用路径中的中介作用。"]
  ];
  if(!localMode&&!scoped)metrics.unshift(["cornerstone","基石","按被引、PageRank、桥接分位加权，权重分别为 45%、40%、15%。"]);
  const role={cornerstone:"基石",hub:"枢纽",bridge:"桥接",foundation:"基础",fringe:"边缘",isolated:"孤立"};
  tabs.replaceChildren();
  for(const [key,label,help] of metrics){
    const tab=document.createElement("button");
    tab.textContent=label;tab.dataset.metric=key;tabs.append(tab);
    tab.onclick=()=>{
      for(const b of tabs.children)b.setAttribute("aria-pressed",String(tab===b));
      const globalScore=scoped&&key!=="cited_by";
      get("starRule").textContent=(localMode?"批内":globalScore?"所选论文 · 全库指标":scoped?"范围内":"全库")+" · "+help;
      rows.replaceChildren();
      const ranked=records.map((n,i)=>({i,n,value:key==="cited_by"?incoming[i]:n[key]}))
        .filter(({i,value})=>Number.isFinite(value)&&(incoming[i]+outgoing[i]>0))
        .sort((a,b)=>b.value-a.value||incoming[b.i]-incoming[a.i]||a.i-b.i);
      if(!ranked.length||!ranked[0].value){rows.textContent="当前范围暂无可区分的排名。";return}
      for(const {i,n,value} of ranked.slice(0,10)){
        const b=document.createElement("button"),name=document.createElement("span"),score=document.createElement("b");
        b.dataset.node=i;b.title=n.title;
        name.textContent=n.title;
        score.textContent=key==="cited_by"?String(value):value.toFixed(4);
        const tag=document.createElement("small");
        tag.textContent=localMode?decisions[i]:scoped?"被引 "+incoming[i]:role[n.role]||"关联";
        b.append(name,tag,score);
        b.onclick=()=>{
          sel=i;year.value=year.max;q.value="";filterDir="all";get("groupView").hidden=true;
          home();markRank();document.querySelector("aside").scrollTop=0;
        };
        rows.append(b);
      }
      markRank();
    };
  }
  tabs.firstChild.click();
}
async function boot() {
  try {
    let raw = await jsonFetch("/graph");
    allRecords = raw.nodes || [];
    if (!allRecords.length) {
      let rows = await jsonFetch("/papers");
      allRecords = (Array.isArray(rows) ? rows : rows.papers || rows.items || [])
        .filter((p) => p.filename)
        .map((p) => ({ title: p.title || p.filename, copies: [p.filename] }));
    }
    const query=new URLSearchParams(location.search), projectName=query.get('project');
    if(HJ.context)await HJ.init();
    filteredAtlas=!!(HJ.context||projectName||query.has('selection'));
    if(filteredAtlas){
      const files=HJ.context?HJ.range(HJ.context)?.files:projectName?JSON.parse(localStorage.getItem('hj3.projects')||'[]').find(p=>p.name===projectName)?.files:JSON.parse(sessionStorage.getItem('hj3.atlasSelection')||'[]');
      const scopeFiles=new Set(files||[]);
      allRecords=allRecords.filter(n=>n.copies?.some(f=>scopeFiles.has(f))).map(n=>({...n,copies:n.copies.filter(f=>scopeFiles.has(f))}));
      const covered=new Set(allRecords.flatMap(n=>n.copies));
      if([...scopeFiles].some(f=>!covered.has(f))){
        const meta=await jsonFetch('/papers/files?meta=true');
        for(const item of meta.files||[]){
          const f=typeof item==='string'?item:item.filename;
          if(scopeFiles.has(f)&&!covered.has(f)){
            allRecords.push({id:'unlinked:'+f,title:item.title||f,copies:[f],isolated:true,pagerank:0});
            covered.add(f);
          }
        }
      }
      const scopeBtn=document.getElementById('allScope');
      scopeBtn.textContent=(projectName||'已选文献')+' · 返回全库';
      scopeBtn.addEventListener('click',e=>{e.stopImmediatePropagation();location.href='atlas.html'},true);
      if(!allRecords.length)throw Error('此范围暂无可展示的引用节点，请返回全库或选择其他文献');
    }
    saved.N = allRecords.map((n) => [
      n.title,
      n.arxiv_id && /^\d{4}\./.test(n.arxiv_id)
        ? (+n.arxiv_id.slice(0, 2) > 89 ? 1900 : 2000) + Number(n.arxiv_id.slice(0, 2))
        : null,
      n.pagerank || 0,
    ]);
    saved.names = allRecords.map((n) => n.arxiv_id || "");
    let indices = new Map(allRecords.map((n, i) => [n.id, i]));
    saved.info = (raw.edges || []).filter((e) => indices.has(e.source) && indices.has(e.target));
    saved.E = saved.info.map((e) => [indices.get(e.source), indices.get(e.target)]);
    Object.assign(saved, (({groups,titles})=>({groups,titles}))(HJ.groupGraph(allRecords)));
    if (!saved.N.length) throw Error("暂无图谱。可直接上传 PDF。");
    if (!raw.ready) get("statusMsg").textContent = "全库引用缓存尚未生成，可勾选论文重建局域图谱。";
    switchScope(null, "");
    setLook("sun");
  } catch (e) {
    get("statusMsg").textContent = e.message;
    get("openScope").click();
  }
}

get("demo").onclick = () => {
  get("pick20").click();
  get("build").click();
};
boot();
