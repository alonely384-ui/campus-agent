(()=>{
const post=(path,data)=>fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Workspace':window.hjLogin?.session||''},body:JSON.stringify(data)});
async function checked(r){if(!r.ok){let d=await r.json().catch(()=>({}));throw Error(d.detail||d.error||'请求失败，请重试');}return r;}
    const discQueryEl = document.getElementById('discQuery');
    const discGoEl = document.getElementById('discGo');
    const discStatusEl = document.getElementById('discStatus');
    const refPaperEl = document.getElementById('refPaper');
    const refLimitEl = document.getElementById('refLimit');
    const refMinEl = document.getElementById('refMin');
    const refGoEl = document.getElementById('refGo');
    const refStatusEl = document.getElementById('refStatus');
    const refListEl = document.getElementById('refList');
    const recListEl = document.getElementById('recList');
    const recUpdatedEl = document.getElementById('recUpdated');
    const recRefreshEl = document.getElementById('recRefresh');
    const recOfflineEl = document.getElementById('recOffline');
    // 强制刷新被拒（未登录）时的提示条，与"抓取失败退回过期缓存"的提示条分开，
    // 免得把"权限不足"说成"没连上网"。
    const recDelayedEl = document.getElementById('recDelayed');
    const recPeriodEl = document.getElementById('recPeriod');
    const recSchedEl = document.getElementById('recSched');

    function escapeHtml(text) {
      return String(text == null ? '' : text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    async function loadSchedule() {
      try {
        const d = await (await fetch('/provincial/schedule')).json();
        if (!d || d.mode === 'off') {
          recSchedEl.textContent = '定时刷新：未开启';
          return;
        }
        const next = d.next_run ? d.next_run.replace('T', ' ').slice(5, 16) : '—';
        const last = d.last_run ? d.last_run.replace('T', ' ').slice(5, 16) : '';
        recSchedEl.textContent = `定时刷新：${d.mode === 'weekly' ? '每周一' : '每日'} ${String(d.hour).padStart(2, '0')}:00`
          + `，下次 ${next}` + (last ? `（上次 ${last}）` : '') + (d.last_error ? `，上次失败：${d.last_error}` : '');
      } catch (e) {
        recSchedEl.textContent = '';
      }
    }

    function fmtTime(text) {
      if (!text) return '还没刷新过';
      const t = String(text).replace('T', ' ');
      return '上次刷新：' + t.slice(0, 19);
    }

    async function loadRefPapers() {
      try {
        // meta=true 让后端带上标题：用户认论文名，不认 1706.03762v1.pdf 这种文件名
        const d = await (await fetch('/papers/files?meta=true')).json();
        const files = d.files || d.papers || [];
        refPaperEl.innerHTML = files.filter(f=>f.readable!==false).map(f => {
          const name = typeof f === 'string' ? f : (f.filename || '');
          const title = typeof f === 'string' ? f : (f.title || name);
          // value 仍是文件名（后端按它找文件与 arXiv 号），只有显示文字是标题
          return `<option value="${escapeHtml(name)}">${escapeHtml(title)}</option>`;
        }).join('');
      } catch (e) {
        refPaperEl.innerHTML = '<option value="">加载失败</option>';
      }
    }


async function downloadByName(){
 const query=discQueryEl.value.trim();
 if(!query||discGoEl.disabled)return;
 discGoEl.disabled=true;discStatusEl.textContent='正在从 arXiv 获取论文…';
 try{
   const res=await checked(await post('/provincial/pdf',{query}));
   const filename=res.headers.get('X-Arxiv')+'.pdf';
   const saved=await checked(await fetch('/documents/upload',{method:'POST',headers:{'Content-Type':'application/pdf','X-Workspace':window.hjLogin.session,'X-Filename':encodeURIComponent(filename)},body:await res.blob()}));
   const {id}=await saved.json();
   const a=document.createElement('a');a.href='reader.html?document='+encodeURIComponent(id)+'&paper='+encodeURIComponent(id)+'.pdf';a.textContent='打开原文';
   discStatusEl.textContent=filename+' 已存入我的上传。';discStatusEl.append(a);
 }catch(e){discStatusEl.textContent=e.message;}finally{discGoEl.disabled=false;}
}
    async function loadReferencePlan() {
      const filename = refPaperEl.value;
      if (!filename) { refStatusEl.textContent = '先选一篇论文。'; return; }
      refGoEl.disabled = true;
      refListEl.innerHTML = '';
      refStatusEl.textContent = '正在取引用关系、并逐条生成推荐理由…';
      try {
        const qs = new URLSearchParams({
          limit: String(Number(refLimitEl.value) || 5),
          min_cites: String(Number(refMinEl.value) || 2),
        });
const resp=await post('/provincial/references',{paper:filename,...Object.fromEntries(qs)});
        const d = await resp.json();
        if (!resp.ok) throw new Error(d.detail || ('HTTP ' + resp.status));
        const items = d.items || [];
        if (!items.length) {
          refStatusEl.textContent =
            `没有符合条件的参考文献（候选 ${d.candidates || 0} 篇，正文引用要 ≥${d.min_cites} 次）。` +
            '可以把这个阈值调小再试。';
          return;
        }
        refStatusEl.textContent = `共 ${d.candidates} 篇候选，按正文引用次数取前 ${items.length} 篇。` +
          '点右侧「下载」才会入库。';
        renderReferencePlan(items);
      } catch (e) {
        refStatusEl.textContent = '获取推荐失败：' + e.message;
      } finally {
        refGoEl.disabled = false;
      }
    }

    function renderReferencePlan(items) {
      window.__refItems = items;
      refListEl.innerHTML = items.map((it, i) => {
        const title = escapeHtml(it.title || it.arxiv_id);
        const link = String(it.url).startsWith('https://') ? `<a href="${escapeHtml(it.url)}" target="_blank" rel="noopener">${title}</a>` : title;
        const meta = [
          `<span>arXiv ${escapeHtml(it.arxiv_id)}</span>`,
          it.year ? `<span>${it.year}</span>` : '',
          `<span class="score">正文引用 ${it.cites} 次</span>`,
          it.cited_by ? `<span>S2 被引 ${it.cited_by}</span>` : '',
        ].filter(Boolean).join('');
        const btn = false
          ? '<button class="btn-sm" disabled title="库里已有这篇">已在库</button>'
          : `<button class="btn-sm btn-primary" data-ref-down="${i}">下载</button>`;
        return `<div class="rec-row" data-idx="${i}">
          <div class="rec-title">${link}</div>
          <div class="rec-reason">${escapeHtml(it.reason || '')}</div>
          <div class="rec-meta">${meta}<span class="act">${btn}</span></div>
        </div>`;
      }).join('');
      refListEl.querySelectorAll('[data-ref-down]').forEach(btn => {
        btn.addEventListener('click', () => downloadOneReference(btn));
      });
    }


async function downloadOneReference(btn){
 const item=window.__refItems[Number(btn.dataset.refDown)];
 discQueryEl.value=item.arxiv_id||item.title;
 discQueryEl.scrollIntoView({block:'center'});
 await downloadByName();
}
    function renderRecs(payload) {
      recUpdatedEl.textContent = fmtTime(payload.updated_at);
      recUpdatedEl.dataset.updated = payload.updated_at || recUpdatedEl.dataset.updated || '';
      if (payload.offline) {
        recOfflineEl.hidden = false;
        recOfflineEl.textContent = '这次没能连上 arXiv / Semantic Scholar，下面显示的是上次抓到的结果' +
          (payload.detail ? `（${payload.detail}）` : '') + '。';
      } else {
        recOfflineEl.hidden = true;
      }
      const items = payload.items || [];
      if (!items.length) {
        recListEl.innerHTML = '<div class="empty">还没有推荐。点上面的「刷新」抓一轮。</div>';
        return;
      }
      recListEl.innerHTML = items.map(item => {
        const key = escapeHtml(item.key || item.arxiv_id || '');
        const title = escapeHtml(item.title || '');
        const link = item.arxiv_id ? `https://arxiv.org/abs/${encodeURIComponent(item.arxiv_id)}` : (item.url || '');
        const code = item.github
          ? `<a href="${escapeHtml(item.github)}" target="_blank" rel="noopener" style="color:var(--success)">代码</a>`
          : '无代码';
        const cited = (item.cited_by || []).join('、');
        const upOn = item.vote === 'up' ? ' on' : '';
        const downOn = item.vote === 'down' ? ' on' : '';
        const isRecent = item.source === 'recent';
        const srcTag = isRecent
          ? '<span class="rec-src recent" title="arXiv 近期上架，还没有人引用它，靠主题相似度选出来的">新上架</span>'
          : '<span class="rec-src cited" title="它引用了你库里的论文">引用扩展</span>';
        return `<div class="rec-row" data-key="${key}" data-arxiv="${escapeHtml(item.arxiv_id || '')}">
          <div class="rec-title">${srcTag}${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener" data-open="1">${title}</a>` : title}</div>
          <div class="rec-reason">${escapeHtml(item.reason || '')}</div>
          <div class="rec-meta">
            <span class="score">${(item.score || 0).toFixed(3)}</span>
            <span>${escapeHtml(item.arxiv_id || '无 arXiv 号')}</span>
            <span>${item.year || '?'}</span>
            <span title="${escapeHtml(cited)}">引用库内 ${(item.cited_by || []).length} 篇</span>
            <span>最像：${escapeHtml((item.topic_of || '—').slice(0, 36))}</span>
            <span>${code}</span>
            <span class="act">
              <button class="vote-btn${upOn}" data-vote="up" title="有用，以后多推这类">👍</button>
              <button class="vote-btn down${downOn}" data-vote="down" title="不感兴趣，降权">👎</button>
              <button class="btn-sm" data-get="1" title="把这个 arXiv 论文下载入库">下载入库</button>
            </span>
          </div>
        </div>`;
      }).join('');

      recListEl.querySelectorAll('.rec-row').forEach(row => {
        row.querySelectorAll('[data-vote]').forEach(btn => {
          btn.addEventListener('click', () => voteRec(row.dataset.key, btn.dataset.vote));
        });
        const getBtn = row.querySelector('[data-get]');
        if (getBtn) {
          getBtn.addEventListener('click', async () => {
            const target = row.dataset.arxiv || row.querySelector('.rec-title a')?.textContent.trim()||row.querySelector('.rec-title').lastChild.textContent.trim();
            discQueryEl.value = target;
            discQueryEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await downloadByName();
          });
        }
      });
    }

    async function loadRecs() {
      try {
const d=await (await checked(await fetch('/provincial/recommendations'))).json();
        renderRecs(d);
        loadSchedule();
      } catch (e) {
        recListEl.innerHTML = `<div class="empty">读取推荐失败：${escapeHtml(e.message)}</div>`;
      }
    }

async function refreshRecs(){
 recRefreshEl.disabled=true;recDelayedEl.hidden=true;
 try{await checked(await post('/provincial/refresh',{period:recPeriodEl.value}));await loadRecs();}
 catch(e){recDelayedEl.hidden=false;recDelayedEl.textContent=e.message;}
 finally{recRefreshEl.disabled=false;}
}
async function voteRec(key,vote){
 try{await checked(await post('/recommend22/feedback',{key,vote}));await loadRecs();}
 catch(e){recDelayedEl.hidden=false;recDelayedEl.textContent=e.message;}
}

    discGoEl.addEventListener('click', downloadByName);
    discQueryEl.addEventListener('keydown', e => { if (e.key === 'Enter') downloadByName(); });
    refGoEl.addEventListener('click', loadReferencePlan);
    recRefreshEl.addEventListener('click', refreshRecs);

    Promise.all([loadRefPapers(), loadRecs()]);
})();