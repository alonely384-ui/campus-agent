'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const storageKey = 'campus-local-study-v1';
  let papers = [], result = null, available = false;
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(storageKey) || '{}') || {}; } catch (_) {}
  const normalized = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '');
  function save() {
    saved = {source: $('paper').value, question: $('question').value, search: $('paperSearch').value, result};
    try { sessionStorage.setItem(storageKey, JSON.stringify(saved)); } catch (_) {}
  }
  let range=null;
 const rangeSelect=HJ.selector($('paperSearch'),g=>{if(!g&&!range)return;range=g;renderPapers(g&&!g.files.includes($('paper').value)?'':$('paper').value);invalidateResult()});
  const pick=document.createElement('button');pick.className='hj-book-btn';pick.textContent='从书架选择';pick.type='button';rangeSelect.after(pick);
 pick.onclick=()=>HJ.pick({range:rangeSelect.value,selected:$('paper').value?[$('paper').value]:[],done:([file],name)=>{rangeSelect.value=name;range=HJ.range(name);$('paperSearch').value='';renderPapers(file);invalidateResult()}});
 function renderPapers(selected) {
    const query = normalized($('paperSearch').value);
    const matches = papers.filter(paper => (!range||range.files.includes(paper.filename))&&normalized(paper.title + ' ' + paper.filename).includes(query));
    const visible = matches.slice(), current = papers.find(paper => (!range||range.files.includes(paper.filename))&&paper.filename === selected);
    if (current && !visible.includes(current)) visible.unshift(current);
    $('paper').replaceChildren(new Option('请选择论文', ''));
    visible.forEach(paper => $('paper').add(new Option(`${paper.title} · ${paper.filename}`, paper.filename)));
    $('paper').value = current ? selected : '';
    $('paperCount').textContent = query ? `匹配 ${matches.length} 篇${current && !matches.includes(current) ? '，已选论文仍保留' : ''}` : `共 ${matches.length} 篇论文`;
  }
  function renderResult(data) {
    $('meta').textContent = `${data.model} · 本地生成 · ${data.seconds}秒 · 云端调用 ${data.cloud_calls}次`;
    $('draft').textContent = data.draft; $('note').textContent = data.note || '';
    $('excerpts').replaceChildren();
    (Array.isArray(data.excerpts) ? data.excerpts : []).slice(0, 6).forEach(item => {
      const block = document.createElement('blockquote');
      const text = document.createElement('p'); text.textContent = item.quote;
      const link = document.createElement('a');
      link.href = `reader.html?paper=${encodeURIComponent(item.source)}&page=${encodeURIComponent(item.page)}`;
      link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = `${item.source} · 第${item.page}页，打开原文 ↗`;
      link.setAttribute('aria-label', `${item.source} 第${item.page}页，在新标签打开原文`);
      block.append(text, link); $('excerpts').append(block);
    });
    $('result').hidden = false;
  }
  function invalidateResult() {
    result = null; $('result').hidden = true; $('error').textContent = '';
    if (available) $('status').textContent = '选篇或问题已更新，可开始本地研读';
    save();
  }
  async function load() {
    try {
      const [stateResponse, libraryResponse] = await Promise.all([fetch('/local-study/status'), fetch('/papers/files?meta=true')]);
      if (!stateResponse.ok || !libraryResponse.ok) throw new Error('无法读取模型状态或论文库，请刷新重试');
      const [state, library] = await Promise.all([stateResponse.json(), libraryResponse.json()]);
      papers = (library.files || []).map(item => typeof item === 'string' ? {filename: item, title: item} : item);
      const preferred = new URLSearchParams(location.search).get('paper');
      const source = preferred || saved.source || '', canRestore = !preferred || preferred === saved.source;
      $('question').value = canRestore && typeof saved.question === 'string' ? saved.question : '';
      $('paperSearch').value = canRestore && typeof saved.search === 'string' ? saved.search : '';
      renderPapers(source);
      available = state.available;
      $('status').textContent = available ? `本地模型 ${state.model} 已就绪` : '本地模型未就绪，请在服务电脑上启动 Ollama';
      $('run').disabled = !available;
      if (canRestore && $('paper').value && saved.result && typeof saved.result.draft === 'string') {
        result = saved.result; renderResult(result);
        if (available) $('status').textContent = '已恢复上次研读，可继续查看原文或重新提问';
      }
    } catch (error) { $('error').textContent = error.message; }
  }
  $('paperSearch').addEventListener('input', () => { renderPapers($('paper').value); save(); });
  $('paper').addEventListener('change', invalidateResult);
  $('question').addEventListener('input', invalidateResult);
  $('studyForm').addEventListener('submit', async event => {
    event.preventDefault();
    const question = $('question').value.trim(), source = $('paper').value;
    if (!available || !question || !source) return;
    result = null; save();
    ['run', 'paper', 'paperSearch', 'question'].forEach(id => { $(id).disabled = true; });
    $('error').textContent = ''; $('result').hidden = true;
    $('status').textContent = '正在检索论文并由本地模型生成，请稍候…';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 100000);
    try {
      const response = await fetch('/local-study', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({source, question}), signal: controller.signal});
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '请求失败，请稍后重试');
      result = data; renderResult(result); save();
      $('status').textContent = '本地研读完成，原文将在新标签打开';
    } catch (error) {
      $('error').textContent = error.name === 'AbortError' ? '等待超时，请稍后重试' : error.message;
      $('status').textContent = '本次研读未完成，问题已保留';
    } finally {
      clearTimeout(timer);
      ['paper', 'paperSearch', 'question'].forEach(id => { $(id).disabled = false; });
      $('run').disabled = !available;
    }
  });
  load();
})();

