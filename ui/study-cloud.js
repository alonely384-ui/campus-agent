(() => {
  'use strict';
  const base = location.pathname.includes('/v3/ui/') ? '/v3' : '';
  const el = id => document.getElementById(id);
  const input = el('q'), chat = el('chat'), sendButton = el('send'), stopButton = el('stop');
  if (!input || !chat || !sendButton) return;
  let controller = null, documents = [], currentSession = null, restoring = false;
  chat.replaceChildren();
  const panel = document.createElement('section');
  panel.className = 'study-cloud';
  panel.innerHTML = '<label>从文献库选择 <select id="cloudDocument"><option value="">正在加载论文…</option></select></label><button type="button" id="cloudRefresh">刷新</button><button type="button" id="cloudUpload">上传 PDF</button><input id="cloudPdf" type="file" accept=".pdf,application/pdf" hidden><label hidden style="display:none">历史会话 <select id="cloudHistory"><option value="">选择历史会话</option></select></label><button type="button" id="cloudNew">清屏</button><p id="cloudStatus" role="status" aria-live="polite">单篇云端研读 · DeepSeek 🐋</p>';
  chat.before(panel);
  const select = el('cloudDocument'), history = el('cloudHistory'), status = el('cloudStatus');
  const versions=document.createElement('span');
  el('cloudNew').after(versions);
  function versionButton(){
    versions.replaceChildren();
    if(/^[a-f0-9]{32}$/.test(select.value)) window.hjVersions(versions,select.value);
  }
  select.addEventListener('change',versionButton);
  new MutationObserver(versionButton).observe(select,{childList:true});
  function show(text) { status.textContent = text; }
  function registered() { return !!window.hjLogin?.session && window.hjLogin.guest === false; }
  function headers() { return {'Content-Type':'application/json','X-Workspace':window.hjLogin?.session || ''}; }
  async function json(path, options = {}) {
    const response = await fetch(base + path, {credentials:'same-origin',cache:'no-store',...options});
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(typeof body.detail === 'string' ? body.detail : '请求失败（' + response.status + '）');
    return body;
  }
  function message(role, text) {
    const node = document.createElement('div');node.className = 'msg ' + (role === 'user' ? 'user' : 'bot');
    node.textContent = text || '';chat.append(node);document.body.classList.add('has-conv');return node;
  }
  // Historical answers store chunks rather than the verified sentence.
  // Prefer verbatim answer spans. For translated claims require a unique
  // sentence with a shared technical term, never a chunk prefix.
  function citationFocus(item,answer){
    const text=(item.quote||'').replace(/\s+/g,' ').trim();
    const matches=[];
    for(const m of answer.matchAll(/\[(E\d+)\]/g)){
      if(m[1]!==item.id)continue;
      const claim=answer.slice(0,m.index).replace(/^【结论】[^\n]*\n/,'').split(/】|\[E\d+\]（[^）]*）/).pop().trim().replace(/\s+/g,' ');
      const tokens=claim.match(/[A-Za-z][\w-]{4,}/g)||[];
      const sentences=text.split(/(?<=[.!?。！？])\s+/);
      if(claim.length>=16 && text.includes(claim))matches.push(claim);
      else for(const term of tokens){
        const hits=sentences.filter(s=>s.toLowerCase().includes(term.toLowerCase()) && !s.includes('@'));
        if(hits.length===1 && hits[0].length>=24){matches.push(hits[0]);break}
      }
    }
    return [...new Set(matches)].slice(0,5);
  }
  function sources(node,items,id,answer='',anchors={}){
    if(!items.length)return;
    const doc=documents.find(d=>(d.document_id||d.id)===id);
    const source=doc?.reader_filename||(doc?.public?doc.filename:id+'.pdf');
    ProvincialCore.renderEvidence(node,items.map((e,i)=>({...e,rank:i+1,focus:anchors[e.id] || (/\[E\d+\]/.test(answer)?citationFocus(e,answer):undefined),text:e.quote||'',source,channels:e.channels||['原文']})));
    if(!doc?.public)node.querySelectorAll('a.ev-open').forEach(a=>a.href+='&document='+encodeURIComponent(id));
  }
  function busy(on) {
    sendButton.disabled = on || !registered();stopButton.hidden = !on;select.disabled = on;history.disabled = on;
    el('cloudNew').disabled = on;el('cloudPdf').disabled=on;el('cloudUpload').disabled = on;el('cloudRefresh').disabled = on;
  }
  async function loadDocuments(preferred) {
    const data = await json('/study/documents');documents = data.documents || data.files || [];
    if (!Array.isArray(documents)) throw Error('论文列表格式无效');
    documents=documents.filter(row=>row && /^[a-f0-9]{32}$/.test(String(row.document_id || row.id || '')));
    const previous = preferred || select.value;select.replaceChildren(new Option('请选择一篇论文', ''));
    const groups = new Map();
    for (const row of documents) { const id = row.document_id || row.id;if (id == null) continue;const option=new Option((row.title || row.filename || String(id))+(row.parse_status && row.parse_status !== 'ready' ? ' · '+(row.detail || row.parse_status) : ''),String(id));option.disabled=row.parse_status !== 'ready';const groupName = row.public ? '文献库' : '我的上传';
      if (!groups.has(groupName)) {
        const group=document.createElement('optgroup');group.label=groupName;
        groups.set(groupName,group);select.append(group);
      }
      option.title=row.filename || option.text;
      groups.get(groupName).append(option);
    }
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
    show(documents.length ? '可直接选择库内论文，也可上传自己的 PDF' : '暂无可用论文，请上传 PDF');
  }
  async function loadHistory() {
    history.replaceChildren(new Option('选择论文恢复历史', ''));
    for (const row of documents) history.add(new Option(row.title || row.filename || String(row.document_id || row.id), String(row.document_id || row.id)));
  }
  async function restore() {
    const id = history.value;if (!id || controller) return;
    restoring = true;busy(true);show('正在恢复服务端历史…');
    try {
      const data = await json('/study/history/' + encodeURIComponent(id));
      if (!Array.isArray(data.history)) throw Error('历史消息格式无效');
      chat.replaceChildren();select.value = String(data.document_id || id);
      for (const row of data.history) {
        message('user',row.question || '');const node = message('assistant','');ProvincialCore.renderAnswer(node,row.answer||'');
        sources(node,row.evidence||[],id,row.answer||'');
      }
      show(data.history.length ? '已恢复上次对话' : '试着问「主要内容讲了什么」或「实验如何验证结论」');
    } catch (error) { show(error.message); } finally { restoring = false;busy(false); }
  }
  async function send() {
    if (controller || restoring) return;
    if (!registered()) { show('请使用注册账户登录后研读，游客可浏览公开展示');return; }
    const question = input.value.trim();if (!question) { show('请输入问题');return; }
    if (question.length > 4000) { show('问题请控制在 4000 字以内');return; }
    if(!select.value && /^(你好|您好|hi|hello)[!！。 ]*$/i.test(question)){message('user',question);message('assistant','你好！从文献库选择一篇论文或上传 PDF，就可以开始研读。');input.value='';return;}
    if (!select.value) { show('请先选择一篇论文');select.focus();return; }
    const selected=documents.find(row=>String(row.document_id || row.id)===select.value);
    if(!selected || selected.parse_status!=='ready'){show('请选择有可读原文的论文');return;}
    const dual = model?.value === 'deep';
    if(dual && (model.selectedOptions[0]?.disabled || document.body.classList.contains('s90-multi'))){
      show('当前无法使用双模型核验，请切回 DeepSeek。');return;
    }
    const request = {document_id:select.value,question,dual_review:dual};
    controller = new AbortController();busy(true);show('正在提交单篇研读请求…');
    message('user',question);const node = message('assistant','');const stream=ProvincialCore.streamAnswer(node);let answer='',proof=[],roles=[],roleStatus='';node.scrollIntoView({block:'nearest'});input.value = '';
    let completed = false, terminal = false, timer;
    const armTimeout = () => { clearTimeout(timer);timer = setTimeout(() => { show('等待响应超时，已停止接收');controller?.abort(); },90000); };
    armTimeout();
    try {
      const response = await fetch(base + '/study/ask', {method:'POST',credentials:'same-origin',headers:headers(),body:JSON.stringify(request),signal:controller.signal});
      if (!response.ok) { const error = await response.json().catch(() => ({}));throw Error(typeof error.detail === 'string' ? error.detail : '研读请求失败（' + response.status + '）'); }
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw Error('服务未返回研读事件流');
      const reader = response.body.getReader(), decoder = new TextDecoder();let buffer = '';
      function consume(frame) {
        if (terminal) return;
        let event = 'message';const lines = [];
        for (const line of frame.split('\n')) { if (line.startsWith('event:')) event = line.slice(6).trim();else if (line.startsWith('data:')) lines.push(line.slice(5).trimStart()); }
        if (!lines.length) return;
        let data;try { data = JSON.parse(lines.join('\n')); } catch { throw Error('研读事件格式无效'); }
        event = data.type || event;
        if (event === 'meta') { currentSession = data.session_id || currentSession;show(['table_alignment','metric_disagreement'].includes(data.retrieval_mode)?'正在核对 PDF 原文…':data.review?(data.history_turns_used?'接续最近 '+data.history_turns_used+' 轮问答，':'')+'DeepSeek 与 Gemini 正在独立核对原文…':'DeepSeek 🐋 正在研读…'); }
        if(event==='phase')show(data.message);
        if(event==='status')roleStatus=data.text;
        if(event==='roles')roles=data.items||[];
        if(event==='evidence')proof.push(...(data.evidence||data.items||[data]));
        if(event==='delta'){answer+=data.text||data.delta||data.content||'';stream.push(answer);}
        if(event==='done'){
          completed=terminal=true;
          if(data.greeting){stream.stop();node.textContent=answer;show('可以继续提问');node.scrollIntoView({block:'nearest'});return;}
          if(data.anchors)proof.sort((a,b)=>Number(!!data.anchors[b.id])-Number(!!data.anchors[a.id]));
          stream.finish();stream.foldRoles(roles,roleStatus);sources(node,proof,select.value,answer,data.anchors);
          show(data.review_status || (data.greeting?'可以继续提问':data.cached?'依据本篇精华卡与首页摘要':data.truncated?'已达到回答长度上限':'研读完成'));
          node.scrollIntoView({block:'start'});
        }
        if (event === 'error') { terminal = true;throw Error(data.message || data.detail || '云端研读失败'); }
      }
      while (true) {
        const part = await reader.read();buffer += decoder.decode(part.value || new Uint8Array(),{stream:!part.done});buffer = buffer.replace(/\r\n/g,'\n');
        let index;while ((index = buffer.indexOf('\n\n')) >= 0) { consume(buffer.slice(0,index));buffer = buffer.slice(index + 2); }
        if (terminal) { await reader.cancel();break; }
        if (part.done) { if (buffer.trim()) consume(buffer);break; }armTimeout();
      }
      if (!completed) throw Error('连接已中断，回答尚未完成');
      await loadHistory().catch(() => show('回答完成，历史列表刷新失败，可稍后重试'));
    } catch (error) { show(error.name === 'AbortError' ? '已停止接收，已有内容已保留，服务端可能仍在处理' : error.message);stream.stop();if(!answer)node.textContent=status.textContent;else stream.finish();if(!input.value)input.value=question; }
    finally { clearTimeout(timer);controller = null;busy(false);input.focus(); }
  }
  function reset() { if (controller) return;currentSession = null;chat.replaceChildren();show('显示已清空，服务端仍保留此论文历史'); }
  history.onchange = restore;select.onchange = () => { history.value=select.value;if(select.value)restore();else {chat.replaceChildren();show('请选择一篇论文');} };
  el('cloudNew').onclick = reset;el('cloudRefresh').onclick = () => loadDocuments().then(loadHistory).catch(error => show(error.message));
  el('cloudUpload').onclick = () => { if (!registered()) { show('请登录注册账户后上传');return; }el('cloudPdf').click(); };
  el('cloudPdf').onchange = async () => {
    const file = el('cloudPdf').files[0];if (!file) return;
    busy(true);show('正在上传 PDF…');
    try {
      if (!file.size || file.size > 32*1024*1024 || !/\.pdf$/i.test(file.name)) throw Error('请选择不超过 32 MiB 的非空 PDF');
      const result = await json('/documents/upload', {method:'POST',headers:{'Content-Type':'application/pdf','X-Workspace':window.hjLogin?.session || '','X-Filename':encodeURIComponent(file.name)},body:file});
      await loadDocuments(String(result.id));versionButton();await loadHistory();currentSession = null;chat.replaceChildren();show((result.duplicate?'已在个人库中，复用原文':result.related?.length?'发现可能的其他版本，已独立保存':'上传完成，已选择论文')+(['native','indexed'].includes(result.ocr)?'':' · 存在未识别页面'));
    } catch (error) { show(error.message); } finally { busy(false);el('cloudPdf').value = ''; }
  };
  // Handle before the release account gate and legacy send/upload handlers.
  window.addEventListener('click', event => {
    const target = event.target.closest?.('#send,#stop,#pickFiles,#newChat,#cloudPdf');if (!target) return;
    if (target.id === 'cloudPdf') { event.stopImmediatePropagation();return; }
    event.preventDefault();event.stopImmediatePropagation();
    if (target.id === 'send') send();else if (target.id === 'stop') controller?.abort();else if (target.id === 'newChat') reset();else el('cloudUpload').click();
  },true);
  window.addEventListener('keydown',event => { if (event.target === input && event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault();event.stopImmediatePropagation();send(); } },true);
  const model = el('modelProfile');if (model) { model.replaceChildren(new Option('🐋 DeepSeek · default · deepseek-chat','default'));model.value = 'default';model.disabled = true; }
  if(model && registered()){
    const opt = new Option('DeepSeek + Gemini · 独立核验','deep');
    opt.disabled=true;model.add(opt);
    json('/study/dual-status').then(data=>{
      opt.disabled=!data.available;
      model.disabled=false;
    }).catch(()=>{opt.disabled=true;});
    model.addEventListener('change',()=>{
      const multi=document.body.classList.contains('s90-multi');
      const label=model.value==='deep'?'问题、相关历史和原文片段将发送给 DeepSeek 与 Gemini，每题 2 次，启用复审时最多 4 次。':'DeepSeek';
      if(multi)el('s90MultiStatus').textContent=label;
      else show(label);
    });
  }
  const scope = el('chatScope');if (scope) { scope.replaceChildren(new Option('单篇研读','single'));scope.value = 'single';scope.disabled = true; }
  window.StudyCloud = {send,refresh:loadDocuments};
  if(!registered()){select.replaceChildren(new Option('登录后选择库内论文',''));sendButton.disabled=true;show('游客可浏览公开展示，上传与云端研读请先登录注册账户');const link=document.createElement('a');link.href=base+'/';link.textContent='注册或登录';panel.append(link);return;}
  Promise.allSettled([loadDocuments().then(loadHistory)]).then(results => { const failures = results.filter(row => row.status === 'rejected');if (failures.length) show(failures.map(row => row.reason.message).join('；')); });
})();
