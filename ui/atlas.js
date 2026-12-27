let N = [],
  E = [],
  names = [],
  groups = [],
  titles = [],
  radial = false,
  night = true;
const ctx = c.getContext("2d"),
  tau = Math.PI * 2;
let sel = 0,
  dim = false,
  angle = 0.35,
  tilt = 0.39,
  z = 1,
  X = 0,
  Y = 0,
  pts = [],
  drag,
  timer;
function inspectGroup(g) {
  let box = document.getElementById("groupView");
  box.hidden = false;
  box.innerHTML =
    '<button onclick="this.parentNode.hidden=true">✕</button><b>' +
    titles[g] +
    "</b><br><small>全库引用分组 · 按题名概括，主题可交叉</small><ul></ul>";
  for (let i of groups[g]) {
    let li = document.createElement("li");
    li.textContent = N[i][0];
    li.tabIndex = 0;
    li.onclick = () => {
      sel = i;
      year.value = 2026;
      filterDir = "all";
      home();
    };
    li.onkeydown = (e) => {
      if (e.key === "Enter") li.click();
    };
    box.querySelector("ul").append(li);
  }
  box.closest("aside").scrollTop = 0;
}
sky.onclick = () => {
  night = !night;
  sky.setAttribute("aria-pressed", night);
  sky.textContent = night ? "✦ 星空" : "☼ 纸白";
  c.parentElement.classList.toggle("dark", night);
  draw();
};
let seed = 541,
  rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
  stars = Array.from({ length: 1550 }, () => [rand(), rand(), rand(), rand()]);
let filterDir = "all";
for (let b of document.querySelectorAll("#dirs button"))
  b.onclick = () => {
    filterDir = b.dataset.v;
    draw();
  };
const looksBar = document.getElementById("looks");
let look = "sun";
function setLook(id) {
  look = id;
  for (let b of looksBar.children) b.setAttribute("aria-pressed", b.dataset.style === id);
  draw();
}
for (let b of looksBar.children) b.onclick = () => setLook(b.dataset.style);
function glow(R, stops, dx = 0, dy = 0) {
  let a = ctx.createRadialGradient(dx, dy, 0, 0, 0, R);
  for (let [t, col] of stops) a.addColorStop(t, col);
  ctx.fillStyle = a;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, tau);
  ctx.fill();
}
function circle(R, fill) {
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, tau);
  ctx.fillStyle = fill;
  ctx.fill();
}
function arc(R, from, to, col, width) {
  ctx.beginPath();
  ctx.arc(0, 0, R, from, to);
  ctx.strokeStyle = col;
  ctx.lineWidth = width;
  ctx.stroke();
}
function paint(i, r, color) {
  const active = i === sel,
    R = r * (active ? 0.94 : 0.81),
    bright = night ? "#fffdf3" : "#fffcf2";
  if (look === "sun") {
    glow(R * 3.3, [
      [0, color + "be"],
      [0.23, color + (night ? "85" : "44")],
      [0.5, color + (night ? "31" : "17")],
      [1, color + "00"],
    ]);
    glow(
      R,
      [
        [0, bright],
        [0.3, bright],
        [0.65, night ? color : "#ffffff"],
        [0.94, color],
        [1, color + "c0"],
      ],
      -0.1 * R,
      -0.12 * R,
    );
    if (active || N[i][2] > 0.06) {
      ctx.save();
      ctx.scale(1, 0.048);
      glow(R * (active ? 3.5 : 2.5), [
        [0, bright],
        [0.17, color + "dc"],
        [1, color + "00"],
      ]);
      ctx.restore();
    }
    if (active) {
      arc(1.43 * R, 0.1, 2.8, color, 1.05);
      arc(1.43 * R, Math.PI + 0.1, 6.0, color, 1.05);
      arc(1.72 * R, 0, tau, color + "60", 0.7);
    }
  } else if (look === "planet") {
    glow(R * 1.8, [
      [0, color + "99"],
      [0.48, color + "5a"],
      [1, color + "00"],
    ]);
    let ring = active || N[i][2] > 0.06;
    ctx.save();
    ctx.rotate(-0.35 + 0.14 * Math.sin(i));
    function belt(start) {
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 1.87, R * 0.5, 0, start, start + Math.PI);
      ctx.strokeStyle = color;
      ctx.lineWidth = active ? 1.7 : 0.95;
      ctx.stroke();
    }
    if (ring) belt(Math.PI);
    glow(
      R,
      [
        [0, "#fff9ea"],
        [0.18, color],
        [0.59, color],
        [0.94, night ? "#111f35" : "#263550"],
        [1, color],
      ],
      -R * 0.42,
      -R * 0.42,
    );
    arc(R, 2.6, 5.67, bright + "bd", 0.8);
    if (ring) belt(0);
    if (active) {
      ctx.translate(-1.62 * R, -0.83 * R);
      circle(1.9, bright);
    }
    ctx.restore();
  } else {
    circle(R * 0.86, night ? "#091428" : "#ffffff");
    arc(R * 0.84, 0, tau, color, active ? 2 : 1.4);
    circle(R * (active ? 0.57 : 0.43), color);
    if (active) {
      arc(R * 1.37, 0, tau, color + "cc", 1);
      for (let a = 0; a < 3; a++) {
        ctx.rotate(tau / 3);
        ctx.save();
        ctx.translate(1.37 * R, 0);
        circle(1.45, color);
        ctx.restore();
      }
    }
  }
}
const saved = { N: [], info: [] };
let localMode = false,
  manual = {},
  coords = [],
  moving = null,
  decisions = [],
  base = -1,
  pr = [],
  depth = [],
  limit = 2,
  selection = new Set(),
  edgeInfo = [],
  chosenFrom = [];
const get = (id) => document.getElementById(id),
  escText = (v) =>
    String(v).replace(/[&<>"]/g, (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[x]);
function rankBatch() {
  const roleNames = {
    cornerstone: "基石论文",
    hub: "引用枢纽",
    middle: "关联论文",
    derivative: "边缘衍生",
    isolated: "不连通",
  };
  base = records.findIndex((n) => n.role === "cornerstone");
  decisions = records.map((n) =>
    !n.cites && !n.cited_by ? "孤立论文" : base < 0 ? "未判定" : roleNames[n.role] || "关联论文",
  );
  pr = records.map((n) => n.pagerank);
  N.forEach((n, i) => (n[2] = pr[i]));
  depth = records.map((n) => n.depth);
  limit = Math.max(2, Math.max(...depth) - 1);
  titles = ["基石与枢纽", "关联与衍生", "其他节点"];
  groups = [[], [], [], [], []];
  decisions.forEach((v, i) =>
    groups[["基石论文", "引用枢纽"].includes(v) ? 0 : ["关联论文", "边缘衍生"].includes(v) ? 1 : 2].push(
      i,
    ),
  );
}
function layout() {
  const n = N.length;
  coords = N.map((_, i) => {
    let t = i * 2.39996,
      r = 0.4 * Math.sqrt((i + 0.4) / n);
    return [r * Math.cos(t), r * Math.sin(t)];
  });
  for (let turn = 0; turn < 130; turn++) {
    let force = N.map(() => [0, 0]);
    for (let i = 0; i < n; i++)
      for (let j = 0; j < i; j++) {
        let x = coords[i][0] - coords[j][0],
          y = coords[i][1] - coords[j][1],
          k = 0.0035 / (x * x + y * y + 0.001);
        force[i][0] += k * x;
        force[i][1] += k * y;
        force[j][0] -= k * x;
        force[j][1] -= k * y;
      }
    for (let [i, j] of E)
      for (let a = 0; a < 2; a++) {
        let v = (coords[j][a] - coords[i][a]) * 0.054;
        force[i][a] += v;
        force[j][a] -= v;
      }
    coords.forEach((p, i) =>
      p.forEach(
        (v, a) =>
          (p[a] +=
            Math.max(-0.018, Math.min(0.018, (force[i][a] - v * 0.18) * 0.095)) * (1 - turn / 144)),
      ),
    );
  }
  for (let a = 0; a < 2; a++) {
    let lo = Math.min(...coords.map((p) => p[a])),
      hi = Math.max(...coords.map((p) => p[a]));
    coords.forEach((p) => (p[a] = ((p[a] - lo) / (hi - lo || 1) - 0.5) * (a ? 0.716 : 0.78)));
  }
}
function switchScope(data, label, chosen = []) {
  if (timer) play.click();
  year.value = 2026;
  q.value = "";
  localMode = !!data;
  manual = {};
  edgeInfo = [];
  chosenFrom = chosen;
  if (data) {
    N = data.nodes.map((n) => [n.title || "无标题", null, 0]);
    names = N.map((n) => n[0]);
    let map = new Map(data.nodes.map((n, i) => [n.id, i]));
    E = data.edges.map((e) => [map.get(e.source), map.get(e.target)]);
    edgeInfo = data.edges;
    rankBatch();
    sel = base < 0 ? 0 : base;
  } else {
    ({ N, E, names, groups, titles } = saved);
    records = allRecords;
    originals = [];
    batchNames = [];
    edgeInfo = saved.info;
    sel = 0;
  }
  panelNode=null;
  updateScope();
  get("allScope").classList.toggle("on", !data);
  get("openScope").classList.toggle("on", !!data);
  get("localPanel").hidden = !data;
  get("timeRow").hidden = !!data;
  get("batchCaption").hidden = !data;
  get("batchCaption").textContent = label + "　·　仅计算批内引用";
  get("groupView").hidden = true;

  document.querySelector("aside").scrollTop = 0;
  layout();
  view(space);
}
function selectionUI() {
  get("selectedN").textContent = "已选 " + selection.size + " / 20";
  get("build").disabled = selection.size < 2;
  let word = get("findPaper").value.toLowerCase();
  get("papers").replaceChildren();
  saved.N.forEach((row, i) => {
    if (!allRecords[i]?.copies?.length) return;
    if (!(row[0] + " " + saved.names[i]).toLowerCase().includes(word)) return;
    let l = document.createElement("label"),
      cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selection.has(i);
    cb.disabled = !cb.checked && selection.size >= 20;
    cb.onchange = () => {
      if (cb.checked) selection.add(i);
      else selection.delete(i);
      selectionUI();
    };
    l.append(cb, row[0]);
    get("papers").append(l);
  });
}
let panelNode=null;
function localPanel() {
  if(panelNode===records[sel])return;
  panelNode=records[sel];
  const panel = get("localPanel"),
    derivs = decisions.map((k, i) => (k === "边缘衍生" ? i : -1)).filter((i) => i >= 0);
  let jump = (i) => '<button class=paperJump data-node="' + i + '">' + escText(N[i][0]) + "</button>";
  let info =
    base < 0
      ? "本批无论文被两篇及以上论文引用，不强行判定基石。"
      : jump(base) +
        "<small>批内被引 " +
        E.filter(([a, b]) => b === base).length +
        " 次 · PageRank " +
        pr[base].toFixed(3) +
        "</small>";
  panel.innerHTML =
    "<div class=batchHead>局域分析 <small>" +
    N.length +
    " 篇 · " +
    E.length +
    " 条引用</small></div><b>基石论文</b>" +
    info +
    "<b>边缘衍生 · " +
    derivs.length +
    "</b>" +
    (derivs.map(jump).join("") || "<small>本批没有符合条件的论文</small>") +
    "<details><summary>基石与边缘判定依据</summary>仅使用所选论文内部的直接引用。基石取被引至少 2 次且被引最多的论文，并列时优先 PageRank。边缘衍生须与基石连通，忽略方向的最短距离 ≥ " +
    limit +
    "，且批内被引 ≤ 1。无路径的论文单列。<br>箭头从引用方指向被引用方。</details><hr><b>当前 · " +
    decisions[sel] +
    "</b><small>" +
    (base < 0 ? "无基石" : depth[sel] === null ? "与基石不连通" : "距基石 " + depth[sel] + " 跳") +
    "　·　只描述本批位置</small>";
  panel.querySelectorAll("button").forEach(
    (b) =>
      (b.onclick = () => {
        sel = +b.dataset.node;
        filterDir = "all";
        home();
      }),
  );
}
function draw() {
  if (!N.length) return;
  edgeHits = [];
  let w = c.clientWidth,
    h = c.clientHeight,
    d = exportScale || Math.min(drag ? 1.25 : 2, devicePixelRatio);
  c.width = w * d;
  c.height = h * d;
  ctx.scale(d, d);
  let a = +year.value,
    all = a === 2026;
  yr.textContent = all ? "2026 · 全库" : a;
  let ids = N.map((n, i) => i).filter((i) => all || (N[i][1] && N[i][1] <= a));
  if (!ids.length) {
    list.replaceChildren();
    stats.replaceChildren();
    titleText.textContent = "暂无论文";
    ref.textContent = "";
    pts = [];
    count.textContent = "此年份无已知论文";
    hint.textContent = "请选择其他年份";
    return;
  }
  if (!ids.includes(sel)) sel = ids[0];
  const idSet = new Set(ids);
  let edges = E.filter(([i, j]) => idSet.has(i) && idSet.has(j));
  count.textContent = ids.length + " 篇 · " + edges.length + " 条引用";
  const sourceEdges = edges;
  let out = edges.filter((e) => e[0] === sel).map((e) => e[1]),
    inc = edges.filter((e) => e[1] === sel).map((e) => e[0]),
    common = (i) => sourceEdges.filter(([a, b]) => a === i && out.includes(b)).length;
  let related = ids
    .filter((i) => i !== sel && !out.includes(i) && !inc.includes(i) && common(i) > 0)
    .sort((a, b) => common(b) - common(a))
    .slice(0, 8);
  let rings = [out, related, inc.filter((i) => !out.includes(i))];
  if (radial) {
    ids = [sel, ...rings.flat()];
    edges = edges.filter((e) => e.includes(sel));
    count.textContent = ids.length + " 篇 · " + edges.length + " 条直接引用";
  }
  document.querySelector("#focus").textContent = radial ? "返回立体星团　↗" : "以此为中心　↗";
  looksBar.style.display = dim ? "" : "none";
  let area = document.querySelector(".legend"),
    pal = night
      ? ["#89baff", "#62e3c6", "#c1a4ff", "#99a8be", "#99a8be"]
      : ["#315eb3", "#078579", "#8157a6", "#78869b", "#78869b"],
    outC = night ? "#ffb568" : "#b55a16",
    inC = night ? "#6ce3df" : "#007487",
    group = (i) => groups.findIndex((v) => v.includes(i));
  if (localMode) pal[2] = pal[3];
  let tags = groups.map((a, g) => a.filter((i) => ids.includes(i)).length);
  area.innerHTML =
    localMode && !radial
      ? "金色 · 选中　 蓝色 · 基石与枢纽　 青色 · 关联与衍生　 灰色 · 其他　｜　仅批内统计"
      : radial
        ? "内轨 · 本文引用　 中轨 · 共同参考（最多 8 篇）　 外轨 · 引用本文"
        : groups.length
          ? pal
              .slice(0, 3)
              .map((v, j) =>
                !tags[j]
                  ? ""
                  : '<button style="color:' +
                    v +
                    '" onclick="inspectGroup(' +
                    j +
                    ')">✦ ' +
                    titles[j] +
                    " · " +
                    tags[j] +
                    "</button>",
              )
              .join(" ") + "　灰色 · 孤立论文"
          : "星体大小反映全库 PageRank　·　灰线为其他论文之间的引用";
  if (night) {
    ctx.fillStyle = "#03060e";
    ctx.fillRect(0, 0, w, h);
    if (dim)
      for (let [a, b, r, l] of stars) {
        let x = (((a * w - angle * 11 * r) % w) + w) % w,
          y = (((b * h - tilt * 11 * r) % h) + h) % h;
        ctx.fillStyle = "rgba(201,219,255," + (0.21 + l * 0.64) + ")";
        ctx.beginPath();
        ctx.arc(x, y, 0.35 + r ** 4 * 0.79, 0, tau);
        ctx.fill();
      }
  }
  hint.textContent = dim ? "拖动旋转　·　滚轮缩放　·　双击聚焦" : "拖节点排版 · 拖空白平移";
  document.querySelector("h1").textContent = radial ? "论文轨道" : "全库图谱";
  document.querySelector("#outBtn").textContent = "本文引用 → " + out.length;
  document.querySelector("#inBtn").textContent = "引用本文 ← " + inc.length;
  for (let b of document.querySelectorAll("#dirs button"))
    b.classList.toggle("chosen", b.dataset.v === filterDir);
  let mid = w / 2 + X,
    cy = h * 0.5 + Y,
    S = Math.min(w * 0.49, h * (radial ? 0.495 : 0.586)) * z,
    cam = 2.5;
  let centers = [
    [-0.51, -0.205, -0.13],
    [0.49, -0.22, 0.08],
    [-0.02, 0.319, 0.225],
    [-0.77, 0.42, -0.18],
    [0.78, 0.405, -0.17],
  ];
  // Centre sparse batches instead of reserving three fixed cluster slots.
  let occupied = [0, 1, 2].filter((g) => groups[g].length);
  if (occupied.length === 2) {
    centers[occupied[0]] = [-0.445, -0.065, -0.065];
    centers[occupied[1]] = [0.435, 0.068, 0.045];
  } else if (occupied.length === 1) centers[occupied[0]] = [0, 0, 0.05];
  const clusterScale = occupied.length === 1 ? 1.48 : occupied.length === 2 ? 1.14 : 1;
  const radii = [0.366, 0.34, 0.303].map((v) => v * clusterScale);
  function rot(x, y, v) {
    let u = x * Math.sin(angle) + v * Math.cos(angle);
    return [
      x * Math.cos(angle) - v * Math.sin(angle),
      y * Math.cos(tilt) - u * Math.sin(tilt),
      y * Math.sin(tilt) + u * Math.cos(tilt),
    ];
  }
  function project(x, y, v) {
    let [a, b, d] = rot(x, y, v),
      k = cam / (cam - d);
    return { x: mid + a * S * k, y: cy + b * S * k, k, d };
  }
  function ring(g, t) {
    let r = [0.29, 0.555, 0.735][g],
      an = [0.39, -0.52, 0.19][g];
    return project(r * Math.cos(t), r * Math.sin(t) * Math.cos(an), r * Math.sin(t) * Math.sin(an));
  }
  let back = [],
    front = [];
  function wire(fn, col, major = false) {
    let last = fn(0);
    for (let j = 1; j <= 90; j++) {
      let p = fn((j * tau) / 90);
      (p.d < 0 ? back : front).push([last, p, col, major]);
      last = p;
    }
  }
  function wires(arr) {
    for (let [a, b, col, major] of arr) {
      ctx.strokeStyle = col + (b.d < 0 ? (major ? "39" : "17") : major ? "79" : "35");
      ctx.lineWidth = major ? 1.2 : 0.8;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
  if (radial) {
    rings.forEach((arr, g) => {
      if (arr.length) wire((t) => ring(g, t), [outC, pal[2], inC][g], true);
    });
  } else if (dim)
    centers.slice(0, 3).forEach(([x, y, v], g) => {
      if (!tags[g]) return;
      let r = radii[g],
        p = project(x, y, v),
        R = S * r * p.k;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate([-0.46, 0.52, -0.23][g] + angle * 0.22);
      ctx.scale(1.28, 0.88);
      for (let [u, b, sz] of [
        [0, 0, 1.29],
        [-0.35, 0.1, 0.82],
        [0.48, -0.23, 0.68],
      ]) {
        let fill = ctx.createRadialGradient(u * R, b * R, 0, u * R, b * R, sz * R);
        fill.addColorStop(0, pal[g] + (night ? "28" : "16"));
        fill.addColorStop(1, pal[g] + "00");
        ctx.fillStyle = fill;
        ctx.fillRect((u - sz) * R, (b - sz) * R, sz * R * 2, sz * R * 2);
      }
      ctx.restore();
      for (let j = 0; j < 2; j++) {
        let phi = [-0.38, 0.46, -0.14][g] + j * 0.42;
        wire((t) => {
          let l = r * Math.cos(t) * 1.14,
            m = r * Math.sin(t) * 0.77;
          return project(
            x + l * Math.cos(phi) - m * Math.sin(phi),
            y + l * Math.sin(phi) + m * Math.cos(phi),
            v + r * Math.sin(t) * 0.54 * (j ? 1 : -1),
          );
        }, pal[g]);
      }

    });
  wires(back);
  let maxRank = Math.max(0.000001, ...N.map((a) => a[2]));
  pts = ids.map((i) => {
    let g = group(i),
      j = groups[g].indexOf(i),
      [x, y, v] = centers[g],
      a = j * 2.4 + 0.7 * g,
      b = rings.findIndex((arr) => arr.includes(i)),
      f = (1 - (2 * (j + 0.5)) / groups[g].length) * (g === 2 ? -1 : 1),
      r = (radii[g] || 0) * 0.9,
      rr = Math.sqrt(1 - f * f) * r,
      t = i * 2.39996;
    if (g === 3) {
      x = groups[3].length === 1 ? 0 : (j / (groups[3].length - 1) - 0.5) * 1.27;
      y = occupied.length === 0 ? 0 : 0.506;
      v = 0;
    }
    let pos = manual[i] || coords[i];
    let p = radial
      ? i === sel
        ? project(0, 0, 0)
        : ring(b, (tau * rings[b].indexOf(i)) / rings[b].length + b * 0.41)
      : dim
        ? project(x + rr * Math.cos(a), y + r * f, v + rr * Math.sin(a))
        : { x: mid + pos[0] * w * z, y: cy + pos[1] * h * z, k: 1, d: 0 };
    return {
      i,
      ...p,
      r: (i === sel ? 12 : 4.4 + 7 * Math.sqrt(N[i][2] / maxRank)) * Math.pow(p.k, 1.65),
    };
  });
  let P = Object.fromEntries(pts.map((p) => [p.i, p])),
    visible = edges.filter(
      ([a, b]) => filterDir === "all" || (filterDir === "out" ? a === sel : b === sel),
    );
  for (let [i, j] of visible.sort((a, b) => a.includes(sel) - b.includes(sel))) {
    let p = P[i],
      s = P[j],
      dx = s.x - p.x,
      dy = s.y - p.y,
      L = Math.hypot(dx, dy),
      direct = i === sel || j === sel,
      col = i === sel ? outC : inC;
    if (L < p.r + s.r + 3) continue;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(s.x, s.y);
    edgeHits.push([i, j, p, s]);
    let pos = graphPath.indexOf(i),
      highlight = pos >= 0 && graphPath[pos + 1] === j;
    ctx.strokeStyle = highlight ? "#e4aa46" : direct ? col + "99" : "#607ea22b";
    ctx.lineWidth = highlight ? 3 : direct ? 1.35 : 0.8;
    ctx.stroke();
    if (direct || highlight) {
      if (highlight) col = "#e4aa46";
      let k = i === sel ? 0.62 : 0.4;
      ctx.save();
      ctx.translate(p.x + dx * k, p.y + dy * k);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(-4, 3.7);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-4, -3.7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  wires(front);
  let boxes = [];
  pts.sort((a, b) => a.d - b.d || a.i - b.i);
  for (let { i, x, y, r, k, d } of pts) {
    let color =
      i === sel
        ? night
          ? "#ffd589"
          : "#bd821e"
        : radial
          ? related.includes(i)
            ? pal[2]
            : out.includes(i)
              ? outC
              : inC
          : pal[group(i)];
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha =
      filterDir !== "all" && i !== sel && !(filterDir === "out" ? out : inc).includes(i)
        ? 0.18
        : Math.min(1, 0.93 + d * 0.53);
    if (!dim) {
      circle(r, color);
      if (i === sel) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r + 4, 0, tau);
        ctx.stroke();
      }
    } else if (look !== "old") paint(i, r, color);
    else {
      let halo = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 3);
      halo.addColorStop(0, color + (night ? "ae" : "66"));
      halo.addColorStop(1, color + "00");
      ctx.fillStyle = halo;
      ctx.fillRect(-3 * r, -3 * r, 6 * r, 6 * r);
      ctx.fillStyle = color;
      ctx.beginPath();
      let m = i === sel ? 2 : 1.65;
      ctx.moveTo(0, -r * m);
      for (let j = 0; j < 4; j++) {
        ctx.quadraticCurveTo(0.13 * r, -0.13 * r, r * m, 0);
        ctx.rotate(Math.PI / 2);
      }
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.54, 0, tau);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.3, 0, tau);
      ctx.fill();
      if (i === sel) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.36, 0, tau);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  pts.sort((a, b) => (b.i === sel) - (a.i === sel) || b.d - a.d || a.i - b.i);
  for (let { i, x, y, r, k } of pts) {
    if (
      i !== sel &&
      ((filterDir !== "all" && !(filterDir === "out" ? out : inc).includes(i)) ||
        (drag && dim && k < 1.12))
    )
      continue;
    if (boxes.length >= +density && i !== sel) continue;
    ctx.font = i === sel ? "bold 15px Georgia" : "13px Georgia";
    let raw = N[i][0],
      lines = [""],
      max = i === sel ? 195 : z > 1.25 ? 185 : 148;
    for (let word of raw.split(/ +/)) {
      let n = lines.length - 1,
        next = (lines[n] + " " + word).trim();
      if (ctx.measureText(next).width > max && lines[n]) {
        if (n >= (z > 1.5 ? 3 : 1)) {
          lines[n] += "…";
          break;
        }
        lines.push(word);
      } else lines[n] = next;
    }
    let l = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 10,
      H = lines.length * 16 + 6;
    for (let [u, v] of [
      [x - l / 2, y + r + 7],
      [x - l / 2, y - r - H - 6],
      [x + r + 5, y - H / 2],
      [x - l - r - 5, y - H / 2],
    ]) {
      if (
        u < 0 ||
        u + l > w ||
        v < 49 ||
        v + H > h - 51 ||
        boxes.some(([a, b, m, n]) => u < a + m && u + l > a && v < b + n && v + H > b) ||
        pts.some(
          (p) => p.i !== i && p.x + p.r > u && p.x - p.r < u + l && p.y + p.r > v && p.y - p.r < v + H,
        )
      )
        continue;
      boxes.push([u, v, l, H]);
      ctx.fillStyle = night
        ? i === sel
          ? "#362b1bf0"
          : "#070e1eb0"
        : i === sel
          ? "#fff1d4"
          : "#fffffff2";
      ctx.fillRect(u, v, l, H);
      ctx.fillStyle = night ? (i === sel ? "#ffe0a0" : "#e6efff") : i === sel ? "#875b15" : "#142e50";
      lines.forEach((t, n) => ctx.fillText(t, u + 5, v + 15 + n * 16));
      break;
    }
  }
  if (drag || exportScale) return;
  for (let row of sidebar.children) row.classList.toggle("active", row === sidebar.children[sel]);
  if (localMode) localPanel();
  let links = edges.filter((e) => e.includes(sel));
  ref.style.letterSpacing = "0";
  ref.textContent = localMode
    ? originals.length
      ? "外部论文 · 未入库"
      : "库内论文 · 局部图谱"
    : (N[sel][1] || "年份待核") + " · " + (titles[group(sel)] || "孤立论文");
  selectedPaper();
  stats.innerHTML = ["引用本文", "本文引用", localMode ? "批内 PR" : "全库 PR"]
    .map(
      (t, j) =>
        "<div><small>" +
        t +
        "</small><br><b>" +
        [
          links.filter((e) => e[1] === sel).length,
          links.filter((e) => e[0] === sel).length,
          N[sel][2].toFixed(3),
        ][j] +
        "</b></div>",
    )
    .join("");
  list.replaceChildren();
  for (let [i, j] of links) {
    if ((filterDir === "in" && i === sel) || (filterDir === "out" && j === sel)) continue;
    let n = i === sel ? j : i,
      b = document.createElement("button");
    b.innerHTML =
      i === sel
        ? '<span style="color:#b55a16">本文引用 →</span>'
        : '<span style="color:#007487">引用本文 ←</span>';
    b.append(N[n][0]);
    if (edgeInfo.length) {
      let ev = edgeInfo[E.findIndex((e) => e[0] === i && e[1] === j)];
      if (ev) {
        let note = document.createElement("small");
        note.style.cssText = "display:block;font:12px/1.6 sans-serif;letter-spacing:0";
        note.textContent =
          "匹配依据 · " +
          (ev.match_method || "待核") +
          " · " +
          (ev.reference_title || ev.reference_arxiv_id || "未提取题名");
        b.append(note);
      }
    }
    b.onclick = () => {
      sel = n;
      draw();
    };
    list.append(b);
    let show = document.createElement("button");
    show.textContent = "查看条目与出处 ↗";
    show.className = "evidence";
    show.onclick = () => showEvidence(i, j);
    list.append(show);
  }
  if (!list.children.length) list.textContent = "当前范围内无此方向的直接引用";
  if (radial && filterDir === "all")
    for (let n of related) {
      let b = document.createElement("button");
      b.textContent = "共同引用 " + common(n) + " 篇 · " + N[n][0];
      b.onclick = () => {
        sel = n;
        home();
      };
      list.append(b);
    }
}

function home() {
  X = Y = 0;
  z = 1;
  angle = radial ? 0.16 : 0;
  tilt = radial ? 0.22 : 0.04;
  draw();
}
reset.onclick = () => {
  manual = {};
  home();
};
function view(el) {
  document.querySelector("#groupView").hidden = true;
  filterDir = "all";
  radial = el === orbit;
  dim = el !== flat;
  velocity = [];
  manual = {};
  for (let b of [flat, space, orbit]) b.classList.toggle("on", el === b);
  home();
}
flat.onclick = space.onclick = orbit.onclick = (e) => view(e.target);
document.querySelector("#focus").onclick = () => view(radial ? space : orbit);
c.ondblclick = (e) => {
  let p = near(e);
  if (p) {
    sel = p.i;
    view(orbit);
  }
};
function scale(k) {
  z = Math.min(4, Math.max(0.5, z * k));
  draw();
}
plus.onclick = () => scale(1.2);
minus.onclick = () => scale(0.83);
c.onwheel = (e) => {
  e.preventDefault();
  scale(e.deltaY < 0 ? 1.1 : 0.91);
};
function near(e) {
  let dist = Infinity,
    t = null;
  for (let p of pts) {
    let d = Math.hypot(p.x - e.offsetX, p.y - e.offsetY);
    if (d < dist && d < p.r + 8) {
      dist = d;
      t = p;
    }
  }
  return t;
}
let frame = 0,
  velocity = [];
function relax(steps = 110) {
  cancelAnimationFrame(frame);
  if (dim || !steps || !Object.keys(manual).length) return;
  const force = coords.map(([x, y], i) =>
    manual[i] ? [(x - manual[i][0]) * 0.035, (y - manual[i][1]) * 0.035] : [0, 0],
  );
  for (const [a, b] of E) {
    const p = manual[a] || coords[a],
      q = manual[b] || coords[b];
    const dx = q[0] - p[0],
      dy = q[1] - p[1];
    const rest = Math.hypot(coords[a][0] - coords[b][0], coords[a][1] - coords[b][1]);
    const k = 0.024 * (1 - rest / Math.max(0.001, Math.hypot(dx, dy)));
    force[a][0] += dx * k;
    force[a][1] += dy * k;
    force[b][0] -= dx * k;
    force[b][1] -= dy * k;
  }
  coords.forEach((p, i) => {
    if (moving?.i === i) return;
    const v = (velocity[i] ??= [0, 0]),
      pos = (manual[i] ??= p.slice());
    for (let a = 0; a < 2; a++) {
      v[a] = Math.max(-0.018, Math.min(0.018, 0.76 * v[a] + force[i][a]));
      pos[a] += v[a];
    }
  });
  draw();
  frame = requestAnimationFrame(() => relax(steps - 1));
}
c.onpointerdown = (e) => {
  let p = near(e);
  drag = [e.offsetX, e.offsetY, 0, p?.i];
  moving = !dim ? p : null;
  c.setPointerCapture(e.pointerId);
};
c.onpointermove = (e) => {
  if (!drag) {
    let p = near(e),
      edge = p ? null : edgeAt(e);
    c.title = p ? N[p.i][0] : edge ? N[edge[0]][0] + " → " + N[edge[1]][0] + " · 点击核对出处" : "";
    c.style.cursor = p || edge ? "pointer" : "grab";
    return;
  }
  let dx = e.offsetX - drag[0],
    dy = e.offsetY - drag[1];
  drag = [e.offsetX, e.offsetY, drag[2] + Math.abs(dx) + Math.abs(dy), drag[3]];
  if (moving) {
    let p = manual[moving.i] || coords[moving.i];
    manual[moving.i] = [p[0] + dx / (c.clientWidth * z), p[1] + dy / (c.clientHeight * z)];
    velocity[moving.i] = [0, 0];
    relax();
    return;
  } else if (dim) {
    angle += dx * 0.009;
    tilt += dy * 0.009;
  } else {
    X += dx;
    Y += dy;
  }
  draw();
};
c.onpointercancel = () => {
  moving = drag = null;
  relax();
  draw();
};
c.onpointerup = (e) => {
  if (drag && drag[2] < 5) {
    if (drag[3] != null) sel = drag[3];
    else {
      let edge = edgeAt(e);
      if (edge) showEvidence(...edge);
    }
  }
  moving = drag = null;
  relax();
  draw();
};
year.oninput = () => {
  if (startIndex >= 0) get("traceClear").click();
  draw();
};
density.oninput = draw;
q.oninput = () => {
  if (!q.value) return;
  let i = N.findIndex((n, i) => (n[0] + names[i]).toLowerCase().includes(q.value.toLowerCase()));
  if (i >= 0) {
    year.value = 2026;
    sel = i;
    home();
  } else hint.textContent = "没有匹配的论文";
};
play.onclick = () => {
  if (startIndex >= 0) get("traceClear").click();
  if (timer) {
    clearInterval(timer);
    timer = null;
    play.textContent = "▷ 演化";
    return;
  }
  if (year.value == 2026) year.value = 2016;
  draw();
  play.textContent = "Ⅱ 暂停";
  timer = setInterval(() => {
    year.value++;
    draw();
    if (year.value == 2026) play.click();
  }, 1000);
};
mode.onclick = () => {
  let wide = document.body.classList.toggle("wide");
  mode.textContent = wide ? "切换详情栏" : "切换宽画布";
  draw();
};
window.onresize = draw;
get("toggleNav").onclick = () => {
  document.body.classList.toggle("showNav");
  draw();
};
