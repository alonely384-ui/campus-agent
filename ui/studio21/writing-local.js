/* HengjianStudio21 · 本地写作能力（离线可用，不调用模型，不访问服务器）
 * 1.6.2 架构图：一句话描述 -> SVG 框图 + 可复制 Mermaid 文本
 * 1.6.3 数据可视化：浏览器内解析 CSV -> 自动选型 -> ECharts 配置 / 图注 / 三线表数据
 * 说明：全部为确定性规则生成，用于演示路径与初稿草图，不代表 AI 生成结论。
 */
(function (global) {
  'use strict';

  var MAX_ROWS = 5000;
  var CHART_KINDS = ['line', 'bar', 'scatter', 'radar', 'pie'];

  function escapeXml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    var text = String(value == null ? '' : value).trim().replace(/,/g, '').replace(/%$/, '');
    if (!text) return NaN;
    if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) return NaN;
    return Number(text);
  }

  /* ------------------------------ CSV ------------------------------ */

  function parseCsv(text) {
    var source = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    if (!source.trim()) throw new Error('CSV 内容为空');
    var sample = source.split(/\r?\n/).filter(function (line) { return line.trim(); }).slice(0, 12).join('\n');
    var counts = [
      [',', (sample.match(/,/g) || []).length],
      ['\t', (sample.match(/\t/g) || []).length],
      [';', (sample.match(/;/g) || []).length],
    ].sort(function (a, b) { return b[1] - a[1]; });
    var delimiter = counts[0][1] > 0 ? counts[0][0] : ',';

    var rows = [];
    var row = [];
    var cell = '';
    var quoted = false;
    for (var i = 0; i < source.length; i++) {
      var ch = source[i];
      if (quoted) {
        if (ch === '"') {
          if (source[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; }
        } else {
          cell += ch;
        }
        continue;
      }
      if (ch === '"') { quoted = true; continue; }
      if (ch === delimiter) { row.push(cell); cell = ''; continue; }
      if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
      if (ch === '\r') continue;
      cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }

    var cleaned = rows
      .map(function (r) { return r.map(function (c) { return String(c).trim(); }); })
      .filter(function (r) { return r.some(function (c) { return c !== ''; }); });
    if (cleaned.length < 2) throw new Error('CSV 至少需要一行表头与一行数据');
    var columns = cleaned[0].map(function (name, index) { return name || ('列 ' + (index + 1)); });
    var total = cleaned.length - 1;
    var body = cleaned.slice(1, 1 + MAX_ROWS);
    return { columns: columns, rows: body, total: total, truncated: total > body.length };
  }

  function profile(table) {
    var numeric = [];
    var categorical = [];
    table.columns.forEach(function (name, index) {
      var values = [];
      table.rows.forEach(function (row) {
        var value = row[index] == null ? '' : String(row[index]);
        if (value !== '') values.push(value);
      });
      var numbers = values.map(toNumber).filter(function (v) { return Number.isFinite(v); });
      var threshold = Math.max(1, Math.ceil(values.length * 0.8));
      if (values.length && numbers.length >= threshold) numeric.push(index);
      else categorical.push(index);
    });
    return { numeric: numeric, categorical: categorical, rows: table.rows.length };
  }

  /* 与旧版 chart.choose_chart 同一套规则：单调数值列当自变量，类别列上 x 轴，全数值多列才考虑雷达图。 */
  function chooseChart(table, info) {
    var numeric = info.numeric;
    var categorical = info.categorical;
    var rows = info.rows;
    var axis = -1;
    for (var k = 0; k < numeric.length; k++) {
      var column = numeric[k];
      var series = table.rows.map(function (row) { return toNumber(row[column]); }).filter(function (v) { return Number.isFinite(v); });
      if (series.length < 3) continue;
      var unique = {};
      series.forEach(function (v) { unique[v] = true; });
      var ratio = Object.keys(unique).length / series.length;
      var increasing = true;
      var decreasing = true;
      for (var i = 1; i < series.length; i++) {
        if (series[i] < series[i - 1]) increasing = false;
        if (series[i] > series[i - 1]) decreasing = false;
      }
      if ((increasing || decreasing) && ratio > 0.8) { axis = column; break; }
    }
    if (axis >= 0 && numeric.length >= 2) {
      return { kind: 'line', x: axis, y: numeric.filter(function (c) { return c !== axis; }) };
    }
    if (categorical.length && numeric.length >= 2) {
      return { kind: rows > 12 ? 'line' : 'bar', x: categorical[0], y: numeric.slice(0, 6) };
    }
    if (numeric.length >= 3 && !categorical.length) {
      return { kind: 'radar', x: -1, y: numeric.slice(0, 6) };
    }
    if (numeric.length >= 2) {
      return { kind: 'scatter', x: numeric[0], y: [numeric[1]] };
    }
    if (numeric.length === 1) {
      var x = categorical.length ? categorical[0] : -1;
      return { kind: (x >= 0 && rows > 12) ? 'line' : 'bar', x: x, y: [numeric[0]] };
    }
    if (categorical.length) return { kind: 'pie', x: categorical[0], y: [] };
    return { kind: 'bar', x: -1, y: [] };
  }

  function fitKind(info, kind) {
    var numeric = info.numeric;
    var categorical = info.categorical;
    if (kind === 'pie') {
      var x = categorical.length ? categorical[0] : 0;
      return { kind: 'pie', x: x, y: numeric.length === 1 ? [numeric[0]] : [] };
    }
    if (kind === 'radar') {
      if (!numeric.length) throw new Error('雷达图至少需要一列数值');
      return { kind: 'radar', x: -1, y: numeric.slice(0, 6) };
    }
    if (kind === 'scatter') {
      if (numeric.length < 2) throw new Error('散点图需要两列数值');
      return { kind: 'scatter', x: numeric[0], y: [numeric[1]] };
    }
    if (!numeric.length) throw new Error('CSV 中没有找到数值列，无法生成折线图或柱状图');
    return { kind: kind, x: categorical.length ? categorical[0] : -1, y: numeric.slice(0, 8) };
  }

  function columnValues(table, index, asNumber) {
    return table.rows.map(function (row) {
      var value = row[index] == null ? '' : row[index];
      return asNumber ? toNumber(value) : String(value);
    });
  }

  function buildOption(table, spec, title) {
    var headline = title ? { text: title, left: 'center', top: 6, textStyle: { fontSize: 14, fontWeight: 'normal' } } : undefined;
    if (spec.kind === 'pie') {
      var labels = columnValues(table, spec.x, false);
      var pieData = [];
      if (spec.y && spec.y.length) {
        var pieValues = columnValues(table, spec.y[0], true);
        labels.forEach(function (label, index) {
          if (Number.isFinite(pieValues[index])) pieData.push({ name: label || ('行 ' + (index + 1)), value: pieValues[index] });
        });
      } else {
        var counts = {};
        var order = [];
        labels.forEach(function (label) {
          if (!(label in counts)) { counts[label] = 0; order.push(label); }
          counts[label] += 1;
        });
        pieData = order.map(function (name) { return { name: name, value: counts[name] }; });
      }
      return {
        title: headline,
        tooltip: { trigger: 'item' },
        legend: { bottom: 4 },
        series: [{ type: 'pie', radius: ['32%', '62%'], center: ['50%', '52%'], data: pieData }],
      };
    }
    if (spec.kind === 'radar') {
      var indicators = spec.y.map(function (index) {
        var values = columnValues(table, index, true).filter(function (v) { return Number.isFinite(v); });
        return { name: table.columns[index], max: Math.max(1, Math.max.apply(null, values.concat([0]))) };
      });
      var nameColumn = table.columns.length > spec.y.length ? 0 : -1;
      var data = table.rows.slice(0, 10).map(function (row, i) {
        var rec = { value: spec.y.map(function (index) { return toNumber(row[index]); }) };
        if (nameColumn >= 0 && table.columns.indexOf(table.columns[nameColumn]) >= 0) rec.name = String(row[nameColumn] == null ? ('行 ' + (i + 1)) : row[nameColumn]);
        return rec;
      });
      return {
        title: headline,
        tooltip: {},
        legend: { bottom: 4 },
        radar: { indicator: indicators, radius: '62%', center: ['50%', '56%'] },
        series: [{ type: 'radar', data: data }],
      };
    }
    if (spec.kind === 'scatter') {
      var xs = columnValues(table, spec.x, true);
      var ys = columnValues(table, spec.y[0], true);
      var points = [];
      for (var i = 0; i < xs.length; i++) {
        if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) points.push([xs[i], ys[i]]);
      }
      return {
        title: headline,
        tooltip: { trigger: 'item' },
        grid: { left: 60, right: 28, top: title ? 60 : 30, bottom: 46 },
        xAxis: { type: 'value', name: table.columns[spec.x], nameLocation: 'middle', nameGap: 28 },
        yAxis: { type: 'value', name: table.columns[spec.y[0]] },
        series: [{ type: 'scatter', symbolSize: 10, data: points }],
      };
    }
    var categories = spec.x >= 0 ? columnValues(table, spec.x, false) : table.rows.map(function (_, i) { return String(i + 1); });
    var stacked = spec.kind === 'line';
    return {
      title: headline,
      tooltip: { trigger: 'axis' },
      legend: { top: title ? 30 : 6, type: 'scroll' },
      grid: { left: 60, right: 28, top: title ? 68 : 46, bottom: 52 },
      xAxis: { type: 'category', data: categories, axisLabel: { interval: 0, rotate: categories.length > 6 ? 20 : 0 } },
      yAxis: { type: 'value' },
      series: spec.y.map(function (index) {
        return {
          name: table.columns[index],
          type: stacked ? 'line' : 'bar',
          smooth: stacked,
          data: columnValues(table, index, true),
        };
      }),
    };
  }

  function buildCaption(table, spec, note) {
    var kindName = { line: '折线图', bar: '柱状图', scatter: '散点图', radar: '雷达图', pie: '饼图' }[spec.kind] || spec.kind;
    var xName = spec.x >= 0 ? table.columns[spec.x] : '';
    var yNames = (spec.y || []).map(function (index) { return table.columns[index]; });
    var detail;
    if (spec.kind === 'pie') detail = kindName + '，按「' + xName + '」统计各类别出现次数';
    else if (spec.kind === 'radar') detail = kindName + '，维度为「' + yNames.join('、') + '」，逐行对比';
    else if (spec.kind === 'scatter') detail = kindName + '，横轴「' + xName + '」，纵轴「' + yNames[0] + '」';
    else detail = kindName + '，横轴「' + (xName || '序号') + '」，纵轴「' + yNames.join('、') + '」';
    var head = String(note || '').trim().replace(/[。.;；]+$/, '');
    var rows = '共 ' + table.rows.length + ' 行数据' + (table.truncated ? '（原始 ' + table.total + ' 行，仅取前 ' + table.rows.length + ' 行）' : '');
    return (head ? head + '。' : '') + detail + '；' + rows + '；由写作工作台本地规则解析 CSV 生成，非模型生成。';
  }

  function chart(csvText, options) {
    options = options || {};
    var table = parseCsv(csvText);
    var info = profile(table);
    var spec = chooseChart(table, info);
    var wanted = String(options.kind || '').trim();
    if (wanted === 'radar3d') wanted = 'radar';
    if (wanted && CHART_KINDS.indexOf(wanted) >= 0) spec = fitKind(info, wanted);
    var option = buildOption(table, spec, String(options.note || '').slice(0, 60));
    var head = table.rows.slice(0, 8).map(function (row) {
      var record = {};
      table.columns.forEach(function (name, index) { record[name] = row[index] == null ? '' : row[index]; });
      return record;
    });
    return {
      ok: true,
      source: 'local-rule',
      columns: table.columns,
      head: head,
      rows: table.rows.length,
      total: table.total,
      option: option,
      caption: buildCaption(table, spec, options.note || ''),
      caption_suspect_numbers: [],
      spec: {
        kind: spec.kind,
        x: spec.x >= 0 ? table.columns[spec.x] : '',
        y: (spec.y || []).map(function (index) { return table.columns[index]; }),
      },
    };
  }

  /* ------------------------------ 1.6.2 架构图 ------------------------------ */

  function splitSteps(desc) {
    var text = String(desc || '').replace(/\r?\n+/g, '；').trim();
    var title = '';
    var colon = text.search(/[：:]/);
    if (colon > 0 && colon <= 24) {
      title = text.slice(0, colon).trim();
      text = text.slice(colon + 1).trim();
    }
    var steps = [];
    text.split(/[；;。！!？?]|->|→|⇒|=>/).forEach(function (part) {
      part.split(/[，,、]/).forEach(function (piece) {
        var clean = piece.trim()
          .replace(/^(?:然后交给|最后交给|然后|接着|最后|首先|先是|先|再|之后|随后|最终|并且|同时|交给|需要检索时走|需要检索时|如果需要|否则)/, '')
          .trim();
        if (clean) steps.push(clean);
      });
    });
    return { title: title || '系统结构示意', steps: steps };
  }

  function wrapLabel(label, width) {
    var text = String(label);
    if (text.length <= width) return [text];
    if (text.length <= width * 2) return [text.slice(0, width), text.slice(width)];
    return [text.slice(0, width), text.slice(width, width * 2 - 1) + '…'];
  }

  function diagram(desc, kind) {
    var parsed = splitSteps(desc);
    var steps = parsed.steps.slice(0, 8);
    if (!steps.length) throw new Error('请先描述系统结构，例如：一个 RAG 系统：提问 → 检索 → 重排 → 生成');
    var styles = {
      graphviz: { box: '#f5f6f8', stroke: '#374151', text: '#111827', font: "'Segoe UI', 'Microsoft YaHei', sans-serif" },
      tikz: { box: '#ffffff', stroke: '#1f2937', text: '#111827', font: "Georgia, 'Songti SC', serif" },
      matplotlib: { box: '#eef7ee', stroke: '#2f6f3e', text: '#173a1f', font: "'Segoe UI', 'Microsoft YaHei', sans-serif" },
    };
    var style = styles[kind] || { box: '#eef4ff', stroke: '#2f5fa8', text: '#13305e', font: "'Segoe UI', 'Microsoft YaHei', sans-serif" };

    var boxW = 208;
    var boxH = 60;
    var gapX = 46;
    var gapY = 44;
    var pad = 26;
    var titleH = 50;
    var perRow = steps.length <= 4 ? steps.length : Math.ceil(steps.length / 2);
    var rowCount = Math.ceil(steps.length / perRow);
    var width = pad * 2 + perRow * boxW + (perRow - 1) * gapX;
    var height = titleH + rowCount * boxH + (rowCount - 1) * gapY + pad;
    var positions = steps.map(function (label, index) {
      var rowIndex = Math.floor(index / perRow);
      var inRow = index % perRow;
      var columnIndex = rowIndex % 2 === 0 ? inRow : (perRow - 1 - inRow);
      return { x: pad + columnIndex * (boxW + gapX), y: titleH + rowIndex * (boxH + gapY) };
    });

    var body = [];
    body.push('<rect x="0" y="0" width="' + width + '" height="' + height + '" fill="#ffffff"/>');
    body.push('<text x="' + (pad) + '" y="32" font-size="17" font-weight="600" fill="' + style.text + '" font-family="' + style.font + '">' + escapeXml(parsed.title) + '</text>');
    body.push('<defs><marker id="hjAh" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + style.stroke + '"/></marker></defs>');

    steps.forEach(function (label, index) {
      var pos = positions[index];
      var lines = wrapLabel(label, 12);
      body.push('<rect x="' + pos.x + '" y="' + pos.y + '" width="' + boxW + '" height="' + boxH + '" rx="12" fill="' + style.box + '" stroke="' + style.stroke + '" stroke-width="1.4"/>');
      body.push('<circle cx="' + (pos.x + 16) + '" cy="' + (pos.y + 16) + '" r="10" fill="' + style.stroke + '"/>');
      body.push('<text x="' + (pos.x + 16) + '" y="' + (pos.y + 20) + '" font-size="11" text-anchor="middle" fill="#ffffff" font-family="' + style.font + '">' + (index + 1) + '</text>');
      lines.forEach(function (line, lineIndex) {
        var ty = pos.y + boxH / 2 + 8 + (lineIndex - (lines.length - 1) / 2) * 18;
        body.push('<text x="' + (pos.x + boxW / 2) + '" y="' + ty + '" font-size="13.5" text-anchor="middle" fill="' + style.text + '" font-family="' + style.font + '">' + escapeXml(line) + '</text>');
      });
    });

    for (var i = 0; i < steps.length - 1; i++) {
      var from = positions[i];
      var to = positions[i + 1];
      if (from.y === to.y) {
        var sx = to.x > from.x ? from.x + boxW : from.x;
        var ex = to.x > from.x ? to.x : to.x + boxW;
        var cy = from.y + boxH / 2;
        body.push('<line x1="' + sx + '" y1="' + cy + '" x2="' + ex + '" y2="' + cy + '" stroke="' + style.stroke + '" stroke-width="1.5" marker-end="url(#hjAh)"/>');
      } else {
        var midY = from.y + boxH + gapY / 2;
        var x1 = from.x + boxW / 2;
        var x2 = to.x + boxW / 2;
        body.push('<path d="M' + x1 + ',' + (from.y + boxH) + ' L' + x1 + ',' + midY + ' L' + x2 + ',' + midY + ' L' + x2 + ',' + to.y + '" fill="none" stroke="' + style.stroke + '" stroke-width="1.5" marker-end="url(#hjAh)"/>');
      }
    }

    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' + escapeXml(parsed.title) + '">' + body.join('') + '</svg>';

    var mermaid = ['%% 由写作工作台按描述拆分生成（本地规则，非模型输出）', 'flowchart LR'];
    steps.forEach(function (label, index) {
      mermaid.push('  N' + (index + 1) + '["' + label.replace(/"/g, '#quot;') + '"]');
    });
    for (var j = 0; j < steps.length - 1; j++) mermaid.push('  N' + (j + 1) + ' --> N' + (j + 2));

    var code = mermaid.join('\n');
    var format = 'Mermaid';
    if (kind === 'graphviz') {
      format = 'Graphviz DOT';
      var dot = ['digraph architecture {','  rankdir=TB;', '  node [shape=box,style="rounded",fontname="Microsoft YaHei"];'];
      steps.forEach(function (s, i) {
        dot.push('  n' + i + ' [label=' + JSON.stringify(s) + '];');
        if (i) dot.push('  n' + (i - 1) + ' -> n' + i + ';');
      });
      code = dot.concat('}').join('\n');
    } else if (kind === 'tikz') {
      format = 'TikZ · XeLaTeX';
      var tex = ['\\documentclass{article}', '\\usepackage{xeCJK}', '\\IfFontExistsTF{Microsoft YaHei}{\\setCJKmainfont{Microsoft YaHei}}{\\setCJKmainfont{FandolSong-Regular.otf}}', '\\usepackage{tikz}', '\\pagestyle{empty}', '\\begin{document}', '\\centering', '\\begin{tikzpicture}'];
      var escaped = {'\\':'\\textbackslash{}','~':'\\textasciitilde{}','^':'\\textasciicircum{}'};
      steps.forEach(function (s, i) {
        var safe = s.replace(/[\\%$#_{}&~^]/g,function (ch) {return escaped[ch] || '\\' + ch;});
        tex.push('\\node[draw,rounded corners,text width=10cm,align=center,minimum height=1cm] (n' + i + ') at (0,' + (-2*i) + ') {' + safe + '};');
        if (i) tex.push('\\draw[->] (n' + (i-1) + ') -- (n' + i + ');');
      });
      code = tex.concat('\\end{tikzpicture}', '\\end{document}').join('\n');
    } else if (kind === 'matplotlib') {
      format = 'Matplotlib';
      code = ['import matplotlib.pyplot as plt','import textwrap',
        'plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "Noto Sans CJK SC", "SimHei", "DejaVu Sans"]',
        'labels = ' + JSON.stringify(steps), 'n = len(labels)',
        'fig, ax = plt.subplots(figsize=(8, 1.5*n))', 'ax.set(xlim=(0, 1), ylim=(0, n))', 'ax.axis("off")',
        'for i, label in enumerate(labels):', '    y = n - i - 0.5',
        '    ax.text(.5, y, textwrap.fill(label, 26), ha="center", va="center", parse_math=False, bbox=dict(boxstyle="round,pad=.7", fc="#eff5ff", ec="#304a68"))',
        '    if i: ax.annotate("", (.5, y+.28), (.5, y+.72), arrowprops=dict(arrowstyle="->"))',
        'fig.savefig("architecture.svg", bbox_inches="tight")'].join('\n');
    } else if (kind === 'local-svg') {
      format = 'Mermaid';
    }

    return {
      ok: true,
      source: 'local-rule',
      code: code,
      image_url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
      bytes: svg.length,
      steps: steps,
      note: steps.length + ' 个步骤 · SVG 预览 · ' + format + ' 源码',
    };
  }

  var SAMPLE_CSV = [
    '配置,准确率(%),平均延迟(ms),显存(GB)',
    '基线 Base,71.2,120,16.0',
    '基线 + 重排,78.5,135,16.0',
    '本文方法,82.1,140,18.5',
    '本文方法 + 蒸馏,80.4,96,12.0',
  ].join('\n');

  var api = {
    version: 1,
    parseCsv: parseCsv,
    profile: profile,
    chooseChart: chooseChart,
    chart: chart,
    diagram: diagram,
    SAMPLE_CSV: SAMPLE_CSV,
  };
  global.HengjianWritingLocal = api;

  function wireSampleButton() {
    var button = document.getElementById('csvSampleBtn');
    var box = document.getElementById('csvText');
    var note = document.getElementById('chartNote');
    var status = document.getElementById('stChart');
    if (!button || !box) return;
    button.addEventListener('click', function () {
      box.value = SAMPLE_CSV;
      if (note && !note.value.trim()) note.value = '示例数据：四种配置的准确率、平均延迟与显存对比';
      if (status) { status.textContent = '已载入示例 CSV，点击「生成图表与图注」继续。'; status.className = 'st-status ok'; }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireSampleButton);
  else wireSampleButton();
})(window);