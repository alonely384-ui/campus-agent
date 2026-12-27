/* 衡简 · 发现页：单栏搜索、每日 / 每周推荐、换一批、按论文推荐与订阅。 */
(function () {
  'use strict';

  var csrfToken = null;
  var mounted = false;
  var state = {
    current: null,
    papers: [],
    paperIndex: new Map(),
    subscriptions: [],
    cadence: 'daily',
    lastMode: 'batch',
    pickers: []
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function splitTerms(raw) {
    return String(raw || '')
      .split(/[,，、;；\n]+/)
      .map(function (item) { return item.trim(); })
      .filter(Boolean)
      .slice(0, 20);
  }

  function safeHttpUrl(raw) {
    var value = String(raw || '').trim();
    if (!value) return '';
    try {
      var url = new URL(value, window.location.origin);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (err) {
      return '';
    }
    return '';
  }

  function formatDate(value) {
    var text = String(value || '').trim();
    if (!text) return '';
    text = text.replace('T', ' ');
    return text.length > 16 ? text.slice(0, 16) : text;
  }

  function setStatus(message, tone) {
    var el = byId('rec22Status');
    if (!el) return;
    el.textContent = message || '';
    el.className = 'disc-status' + (tone === 'error' ? ' is-error' : tone === 'ok' ? ' is-ok' : '');
  }

  function friendlyError(err) {
    var status = Number(err && err.status || 0);
    var code = String(err && err.code || '');
    if (status === 403 && (code === 'registered_required' || code === 'auth_required')) {
      return '登录后即可保存自己的推荐与订阅。';
    }
    if (status === 401) return '请先登录后再试。';
    if (status === 429) return '操作有点频繁，请稍后再试。';
    if (!status) return '网络似乎有点慢，请稍后再试。';
    return '暂时无法完成，请稍后再试。';
  }

  async function refreshCsrf() {
    csrfToken = null;
    try {
      var resp = await window.fetch('/account18/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!resp.ok) return null;
      var data = await resp.json();
      if (data && typeof data.csrf_token === 'string' && data.csrf_token) {
        csrfToken = data.csrf_token;
      }
    } catch (err) {
      csrfToken = null;
    }
    return csrfToken;
  }

  async function api(path, method, body) {
    method = method || 'GET';
    var headers = {};
    if (method !== 'GET') {
      await refreshCsrf();
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    }
    var opts = {
      method: method,
      headers: headers,
      credentials: 'same-origin',
      cache: 'no-store'
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var resp = await window.fetch('/recommend22' + path, opts);
    var text = await resp.text();
    var data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (err) { data = { detail: text }; }
    }
    if (!resp.ok) {
      var error = new Error('request_failed');
      error.status = resp.status;
      error.code = data && data.code ? String(data.code) : '';
      try { console.debug('discover22 request failed', path, error.status, error.code); } catch (e) {}
      throw error;
    }
    return data || {};
  }

  /* ---------- 论文候选：三处选择器共用标题 / 编号索引 ---------- */

  function normalizePaperQuery(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/\bv\d+(?:\.\d+)?\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function paperMeta(paperId) {
    return state.paperIndex.get(String(paperId || '')) || {};
  }

  function optionTitle(option) {
    if (!option) return '';
    var meta = paperMeta(option.value); if (meta.title && /^\d{4}\.\d+/.test(option.text)) option.text=meta.title;
    var title = String(meta.title || meta.filename || meta.arxiv_id || '').trim();
    if (title) return title;
    var text = String(option.textContent || '').replace(/\s*\((?:v\d+|未标注)\)\s*$/i, '').trim();
    return text || String(option.value || '');
  }

  function optionSub(option) {
    if (!option || !String(option.value || '').trim()) return '';
    var meta = paperMeta(option.value); if (meta.title && /^\d{4}\.\d+/.test(option.text)) option.text=meta.title;
    var bits = [];
    var arxiv = String(meta.arxiv_id || '').trim().replace(/v\d+$/i, '');
    if (arxiv && optionTitle(option).toLowerCase().indexOf(arxiv.toLowerCase()) === -1) bits.push(arxiv);
    if (meta.year) bits.push(String(meta.year));
    return bits.join(' · ');
  }

  function optionSearchBlob(option) {
    var meta = paperMeta(option.value); if (meta.title && /^\d{4}\.\d+/.test(option.text)) option.text=meta.title;
    return normalizePaperQuery([
      option.textContent,
      option.value,
      meta.title,
      meta.arxiv_id,
      meta.filename,
      meta.paper_id
    ].join(' '));
  }

  function selectedOption(control) {
    var select = control.select;
    if (!select || select.selectedIndex < 0) return null;
    return select.options[select.selectedIndex] || null;
  }

  function selectedLabel(control) {
    var option = selectedOption(control);
    if (!option || !String(option.value || '').trim()) return '';
    return optionTitle(option);
  }

  function closePicker(control) {
    if (!control) return;
    control.open = false;
    control.filterText = '';
    if (control.picker) control.picker.classList.remove('is-open');
    if (control.menu) control.menu.hidden = true;
    if (control.input) control.input.setAttribute('aria-expanded', 'false');
  }

  function renderPickerMenu(control, rawFilter) {
    if (!control || !control.menu) return;
    var query = normalizePaperQuery(rawFilter);
    var options = Array.prototype.slice.call(control.select.options).filter(function (option) {
      if (!query) return true;
      if (!String(option.value || '').trim()) return false;
      return optionSearchBlob(option).indexOf(query) !== -1;
    });
    control.items = options;
    if (!options.length) {
      control.menu.innerHTML = '<div class="disc-picker-empty">没有找到匹配的论文</div>';
      return;
    }
    control.menu.innerHTML = options.map(function (option) {
      var value = String(option.value || '');
      var title = value ? optionTitle(option) : String(option.textContent || '').trim();
      var sub = optionSub(option);
      return '<button type="button" class="disc-picker-option" role="option" data-value="' + esc(value) + '">' +
        '<span class="disc-pick-title">' + esc(title) + '</span>' +
        (sub ? '<span class="disc-pick-sub">' + esc(sub) + '</span>' : '') +
        '</button>';
    }).join('');
    Array.prototype.forEach.call(control.menu.querySelectorAll('.disc-picker-option'), function (btn) {
      btn.addEventListener('mousedown', function (event) { event.preventDefault(); });
      btn.addEventListener('click', function () {
        choosePickerValue(control, btn.getAttribute('data-value') || '');
      });
    });
  }

  function openPicker(control) {
    if (!control) return;
    state.pickers.forEach(function (other) {
      if (other !== control && other.open) closePicker(other);
    });
    control.open = true;
    control.filterText = '';
    if (control.picker) control.picker.classList.add('is-open');
    if (control.menu) control.menu.hidden = false;
    if (control.input) control.input.setAttribute('aria-expanded', 'true');
    renderPickerMenu(control, '');
  }

  function choosePickerValue(control, value) {
    if (!control) return;
    var target = null;
    for (var i = 0; i < control.select.options.length; i++) {
      if (String(control.select.options[i].value || '') === String(value || '')) {
        target = control.select.options[i];
        break;
      }
    }
    if (!target) return;
    control.select.value = String(target.value || '');
    control.input.value = String(target.value || '').trim() ? optionTitle(target) : '';
    try { control.select.dispatchEvent(new Event('change', { bubbles: true })); } catch (err) {}
    closePicker(control);
  }

  function syncPickerFromSelect(control, force) {
    if (!control) return;
    if (force || document.activeElement !== control.input) {
      control.input.value = selectedLabel(control);
    }
    if (control.open) {
      renderPickerMenu(control, document.activeElement === control.input ? control.filterText : '');
    }
  }

  function initPicker(spec) {
    var select = byId(spec.id);
    var input = byId(spec.inputId);
    var menu = byId(spec.menuId);
    if (!select || !input || !menu) return;
    var picker = input.closest ? input.closest('.disc-picker') : null;
    var control = {
      select: select,
      input: input,
      menu: menu,
      picker: picker,
      open: false,
      filterText: '',
      items: []
    };
    input.addEventListener('focus', function () {
      openPicker(control);
      // 让用户可以直接覆盖当前显示，同时仍保留原有选项。
      try { input.select(); } catch (err) {}
    });
    input.addEventListener('input', function () {
      control.open = true;
      control.filterText = input.value;
      if (control.picker) control.picker.classList.add('is-open');
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      renderPickerMenu(control, input.value);
    });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closePicker(control);
        syncPickerFromSelect(control, true);
        input.blur();
        return;
      }
      if (event.key === 'Enter') {
        var query = normalizePaperQuery(input.value);
        if (!query) return;
        var match = null;
        var items = control.items || [];
        for (var i = 0; i < items.length; i++) {
          if (String(items[i].value || '').trim() && optionSearchBlob(items[i]).indexOf(query) !== -1) {
            match = items[i];
            break;
          }
        }
        if (!match && control.open && items.length && String(items[0].value || '').trim()) {
          match = items[0];
        }
        if (match) {
          event.preventDefault();
          choosePickerValue(control, match.value);
        }
      }
    });
    input.addEventListener('blur', function () {
      setTimeout(function () {
        if (picker && picker.contains(document.activeElement)) return;
        closePicker(control);
        syncPickerFromSelect(control, true);
      }, 130);
    });
    select.addEventListener('change', function () {
      syncPickerFromSelect(control, true);
    });
    if (typeof MutationObserver !== 'undefined') {
      var observer = new MutationObserver(function () {
        syncPickerFromSelect(control, false);
      });
      observer.observe(select, { childList: true, subtree: true, characterData: true });
    }
    state.pickers.push(control);
    syncPickerFromSelect(control, true);
  }

  function initPickers() {
    if (state.pickers.length) return;
    [
      { id: 'rec22Paper', inputId: 'rec22PaperSearch', menuId: 'rec22PaperMenu' },
      { id: 'r14RefPaper', inputId: 'r14RefPaperSearch', menuId: 'r14RefPaperMenu' },
      { id: 'r14RecPaper', inputId: 'r14RecPaperSearch', menuId: 'r14RecPaperMenu' }
    ].forEach(initPicker);
    document.addEventListener('click', function (event) {
      state.pickers.forEach(function (control) {
        if (!control.open) return;
        var box = control.input.closest ? control.input.closest('.disc-picker') : null;
        if (!box || !box.contains(event.target)) {
          closePicker(control);
          syncPickerFromSelect(control, true);
        }
      });
    });
  }

  let currentRange=null;
  HJ.selector(byId('rec22PaperSearch').closest('.disc-picker'),g=>{currentRange=g;fillPaperSelect('rec22Paper','选择一篇论文',true)});
  function fillPaperSelect(selectId, placeholder, force) {
    var select = byId(selectId);
    if (!select) return;
    if (!force && select.options.length > 1) return;
    select.innerHTML = '';
    select.add(new Option(placeholder, ''));
    state.papers.forEach(function (paper) {
      var id = String(paper.paper_id || paper.id || '').trim();
      if (!id) return;
      if(selectId==='rec22Paper'&&currentRange&&!currentRange.files.includes(HJ.resolveFile(paper)))return;
      var title = String(paper.title || paper.filename || paper.arxiv_id || id).trim();
      select.add(new Option(title, id));
    });
    select.value = '';
  }

  /* ---------- 结果渲染 ---------- */

  function itemKey(item) {
    return String(item && (item.key || item.id || item.url || item.title) || '');
  }

  function itemTitle(item) {
    var title = String(item && item.title || '未命名论文');
    var url = safeHttpUrl(item && item.url);
    if (!url && item && item.open_access) url = safeHttpUrl(item.open_access.pdf_url);
    if (!url && item && Array.isArray(item.source_links) && item.source_links[0]) {
      url = safeHttpUrl(item.source_links[0].url);
    }
    if (!url) return esc(title);
    return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(title) + '</a>';
  }

  function authorLine(item) {
    var authors = item && item.authors;
    if (Array.isArray(authors) && authors.length) {
      return String(authors[0]) + (authors.length > 1 ? ' 等' : '');
    }
    if (typeof authors === 'string' && authors.trim()) return authors.trim();
    return '';
  }

  function renderCard(item, projectId) {
    var key = itemKey(item);
    const book={id:item.arxiv_id||key,title:item.title||key,url:safeHttpUrl(item.url||item.open_access?.pdf_url||item.source_links?.[0]?.url)};
    var title = itemTitle(item);
    var authors = authorLine(item);
    var tags = Array.isArray(item.tags) ? item.tags.slice(0, 2) : [];
    var sentences = Array.isArray(item.reason_sentences) ? item.reason_sentences.slice(0, 2) : [];
    if (!sentences.length && item.reason) sentences = [String(item.reason)];
    var metaParts = [];
    if (item.year) metaParts.push('<span class="disc-year">' + esc(String(item.year)) + '</span>');
    if (authors) metaParts.push('<span class="disc-author">' + esc(authors) + '</span>');
    if (item.ambiguous) metaParts.push('<span class="disc-warn">同名论文，请核对作者与年份</span>');
    if (tags.length) {
      metaParts.push('<span class="disc-tags">' + tags.map(function (tag) {
        return '<span class="disc-tag">' + esc(tag) + '</span>';
      }).join('') + '</span>');
    }
    var vote = String(item.feedback || 'none');
    var project = projectId || '';
    var voteHtml = '';
    if (key) {
      voteHtml = '<div class="disc-feedback">' +
        '<button type="button" class="disc-vote-btn' + (vote === 'up' ? ' on' : '') + '" data-rec22-vote="up" data-rec22-key="' + esc(key) + '" data-rec22-project="' + esc(project) + '" aria-pressed="' + (vote === 'up' ? 'true' : 'false') + '">♡ 感兴趣</button>' +
        '<button type="button" class="disc-vote-btn' + (vote === 'down' ? ' on' : '') + '" data-rec22-vote="down" data-rec22-key="' + esc(key) + '" data-rec22-project="' + esc(project) + '" aria-pressed="' + (vote === 'down' ? 'true' : 'false') + '">不太相关</button>' +
        '</div>';
    }
    var note = item.reason_source === 'ai_inference' ? '智能整理，供参考' : '';
    return '<article class="disc-card" data-rec22-key="' + esc(key) + '">' +
      '<h3 class="disc-card-title">' + title + '</h3>' +
      (metaParts.length ? '<div class="disc-card-meta">' + metaParts.join('') + '</div>' : '') +
      (sentences.length ? '<div class="disc-reasons">' + sentences.map(function (line) {
        return '<p>' + esc(line) + '</p>';
      }).join('') + '</div>' : '') +
      '<div class="disc-card-footer">' +
        (note ? '<span class="disc-card-note">' + esc(note) + '</span>' : '<span></span>') +
        '<button type="button" data-shelf-rec="'+esc(JSON.stringify(book))+'">＋ 书架</button>' + voteHtml +
      '</div>' +
      '</article>';
  }

  function renderClue(clue) {
    var tags = Array.isArray(clue.tags) ? clue.tags.slice(0, 2) : [];
    var lines = Array.isArray(clue.reason_sentences) ? clue.reason_sentences.slice(0, 2) : [];
    if (!lines.length && clue.reason) lines = [String(clue.reason)];
    return '<details class="disc-clue">' +
      '<summary>' + esc(clue.title || '未命名论文') + '</summary>' +
      (lines.length ? '<p>' + esc(lines.join(' ')) + '</p>' : '') +
      (tags.length ? '<div class="disc-tags" style="margin-top:6px">' + tags.map(function (tag) {
        return '<span class="disc-tag">' + esc(tag) + '</span>';
      }).join('') + '</div>' : '') +
      '</details>';
  }

  function resultTitle() {
    if (state.lastMode === 'search') return '搜索结果';
    if (state.lastMode === 'paper') return '相关论文';
    return state.cadence === 'weekly' ? '本周推荐' : '今日推荐';
  }

  function updateResultTitle() {
    var title = byId('rec22ResultTitle');
    if (title) title.textContent = resultTitle();
  }

  function resultMessage(payload, mode) {
    var status = String(payload && payload.status || '');
    if (status === 'ok') {
      var base = mode === 'search' ? '已为你找到这些论文。' : mode === 'paper' ? '已整理出相关论文。' : '已准备了一批新推荐。';
      var degraded = payload.search && payload.search.degraded;
      return base + (degraded ? ' 部分来源没有响应，结果可能不完整。' : '');
    }
    if (status === 'no_results') return '暂时没有更多合适的论文，换个关键词试试。';
    if (status === 'timeout') return '这次检索有点慢，请稍后再试。';
    return '暂时无法获取最新推荐，请稍后再试。';
  }

  function renderPayload(payload, mode) {
    state.current = payload || {};
    state.lastMode = mode || state.lastMode || 'batch';
    updateResultTitle();
    var items = Array.isArray(payload.items) ? payload.items : [];
    var inLibrary = Array.isArray(payload.in_library) ? payload.in_library : [];
    var mainItems = items.filter(function (item) { return !item.title_only; });
    var clues = Array.isArray(payload.title_only_clues) ? payload.title_only_clues.slice() : [];
    var seen = {};
    clues.forEach(function (clue) { seen[itemKey(clue)] = true; });
    items.filter(function (item) { return item.title_only && !seen[itemKey(item)]; }).forEach(function (item) {
      clues.push({
        key: itemKey(item),
        title: item.title,
        tags: item.tags || [],
        reason_sentences: item.reason_sentences || [],
        reason: item.reason || ''
      });
    });

    var status = String(payload.status || '');
    var emptyText = status === 'no_results'
      ? '没有找到更合适的新论文。换个关键词，或稍后再试。'
      : status === 'timeout' || status === 'error'
        ? '这次没有拿到推荐，请稍后再试。'
        : '还没有推荐。点击“换一批”，或在上方输入主题开始搜索。';

    var itemsBox = byId('rec22Items');
    if (itemsBox) {
      itemsBox.innerHTML = mainItems.length
        ? mainItems.map(function (item) { return renderCard(item, payload.project_id || ''); }).join('')
        : '<div class="disc-empty">' + esc(emptyText) + '</div>';
    }
    var libGroup = byId('rec22InLibGroup');
    var libBox = byId('rec22InLib');
    if (libGroup && libBox) {
      libGroup.hidden = !inLibrary.length;
      libBox.innerHTML = inLibrary.map(function (item) { return renderCard(item, payload.project_id || ''); }).join('');
    }
    var clueGroup = byId('rec22ClueGroup');
    var clueBox = byId('rec22TitleOnly');
    var clueCount = byId('rec22ClueCount');
    if (clueGroup && clueBox) {
      clueGroup.hidden = !clues.length;
      if (!clues.length) clueGroup.open = false;
      clueBox.innerHTML = clues.map(renderClue).join('');
      if (clueCount) clueCount.textContent = clues.length ? '（' + clues.length + '）' : '';
    }
    var count = byId('rec22Count');
    if (count) count.textContent = mainItems.length ? mainItems.length + ' 篇' : '';
    var batchInfo = byId('rec22BatchInfo');
    if (batchInfo) {
      var topics = payload.batch && Array.isArray(payload.batch.topics) ? payload.batch.topics : [];
      batchInfo.textContent = topics.length ? '本期主题：' + topics.slice(0, 3).join(' · ') : '';
    }
  }

  function resetResultView() {
    state.current = null;
    updateResultTitle();
    var itemsBox = byId('rec22Items');
    if (itemsBox) itemsBox.innerHTML = '<div class="disc-empty">还没有推荐。点击“换一批”，或在上方输入主题开始搜索。</div>';
    var libGroup = byId('rec22InLibGroup');
    if (libGroup) libGroup.hidden = true;
    var clueGroup = byId('rec22ClueGroup');
    if (clueGroup) { clueGroup.hidden = true; clueGroup.open = false; }
    var count = byId('rec22Count');
    if (count) count.textContent = '';
    var batchInfo = byId('rec22BatchInfo');
    if (batchInfo) batchInfo.textContent = '';
  }

  /* ---------- 订阅 ---------- */

  function subscriptionStatusLabel(status) {
    if (status === 'ok') return '有新内容';
    if (status === 'no_results') return '暂无新内容';
    if (status === 'timeout') return '更新超时，已保留上次内容';
    if (status === 'error') return '暂时无法更新';
    return '等待更新';
  }

  function renderSubscriptions(items) {
    state.subscriptions = Array.isArray(items) ? items : [];
    var box = byId('rec22Subs');
    if (!box) return;
    if (!state.subscriptions.length) {
      box.innerHTML = '<div class="disc-empty">还没有订阅。输入主题或选择论文后，可以保存为每日或每周订阅。</div>';
      return;
    }
    box.innerHTML = state.subscriptions.map(function (sub) {
      var status = String(sub.last_status || 'idle');
      var keywords = Array.isArray(sub.keywords) ? sub.keywords : [];
      var history = Array.isArray(sub.history) ? sub.history.slice(-2).reverse() : [];
      var name = sub.name || keywords[0] || (sub.cadence === 'weekly' ? '每周订阅' : '每日订阅');
      var meta = [];
      if (keywords.length) meta.push('主题：' + keywords.join('、'));
      if (sub.next_run) meta.push('下次更新：' + formatDate(sub.next_run));
      var historyHtml = history.length
        ? '<div class="disc-sub-history">' + history.map(function (entry) {
            return '· ' + esc(formatDate(entry.run_at)) + ' ' + esc(subscriptionStatusLabel(entry.status));
          }).join('<br>') + '</div>'
        : '';
      return '<div class="disc-sub-card">' +
        '<div class="disc-sub-head">' +
          '<span class="disc-sub-name">' + esc(name) + '</span>' +
          '<span class="disc-tag">' + (sub.cadence === 'weekly' ? '每周' : '每日') + '</span>' +
          '<span class="disc-tag">' + esc(subscriptionStatusLabel(status)) + '</span>' +
        '</div>' +
        (meta.length ? '<div class="disc-sub-meta">' + esc(meta.join(' · ')) + '</div>' : '') +
        historyHtml +
        '<div class="disc-sub-actions">' +
          '<button type="button" class="disc-btn disc-btn-small" data-rec22-sub-run="' + esc(sub.subscription_id) + '" data-rec22-sub-period="' + esc(sub.cadence || 'daily') + '">立即更新</button>' +
        '</div>' +
        '</div>';
    }).join('');
  }

  async function loadSubscriptions() {
    var projectInput = byId('rec22Project');
    var project = projectInput ? projectInput.value.trim() : '';
    try {
      var res = await api('/subscriptions' + (project ? '?project_id=' + encodeURIComponent(project) : ''), 'GET');
      renderSubscriptions(res.items || []);
    } catch (err) {
      var box = byId('rec22Subs');
      if (box) box.innerHTML = '<div class="disc-empty">' + esc(friendlyError(err)) + '</div>';
    }
  }

  /* ---------- 初始化与推荐动作 ---------- */

  function currentLimit() {
    var select = byId('rec22Limit');
    var value = parseInt(select && select.value || '12', 10);
    return value === 24 || value === 50 ? value : 12;
  }

  function syncCadenceUI() {
    var hidden = byId('rec22Cadence');
    if (hidden) hidden.value = state.cadence;
    var tabs = document.querySelectorAll('[data-rec22-cadence]');
    Array.prototype.forEach.call(tabs, function (tab) {
      var on = tab.getAttribute('data-rec22-cadence') === state.cadence;
      tab.classList.toggle('on', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function setCadence(cadence, refresh) {
    state.cadence = cadence === 'weekly' ? 'weekly' : 'daily';
    syncCadenceUI();
    if (refresh) void buildRecommendations('batch');
    else updateResultTitle();
  }

  async function loadBootstrap() {
    setStatus('正在整理推荐…', '');
    try {
      var boot = await api('/bootstrap?limit=12', 'GET');
      state.papers = Array.isArray(boot.papers) ? boot.papers : [];
      state.paperIndex = new Map();
      state.papers.forEach(function (paper) {
        var id = String(paper.paper_id || paper.id || '').trim();
        if (id) state.paperIndex.set(id, paper);
      });
      var projectList = byId('rec22ProjectList');
      if (projectList) {
        projectList.innerHTML = (boot.projects || []).map(function (project) {
          return '<option value="' + esc(project) + '"></option>';
        }).join('');
      }
      fillPaperSelect('rec22Paper', '选择一篇论文', true);
      fillPaperSelect('r14RefPaper', '选择论文', true);
      fillPaperSelect('r14RecPaper', '不限论文', true);
      state.pickers.forEach(function (control) { syncPickerFromSelect(control, false); });
      renderSubscriptions(boot.subscriptions || []);
      var rec = boot.recommendations || {};
      if (rec.status && rec.status !== 'no_cache') {
        renderPayload(rec, 'batch');
        var focus = /^#recommend-(\d+)$/.exec(location.hash);
        if(focus) {
          var card=byId('rec22Items')?.children[Number(focus[1])];
          if(card){card.tabIndex=-1;card.focus();card.scrollIntoView({block:'center'});}
        }
        setStatus(resultMessage(rec, 'batch'), rec.status === 'ok' ? 'ok' : rec.status === 'no_results' ? '' : 'error');
      } else {
        resetResultView();
        setStatus('输入想了解的论文或主题，或点“换一批”开始发现。', '');
      }
    } catch (err) {
      resetResultView();
      setStatus(friendlyError(err), 'error');
    }
  }

  function setBusy(busy) {
    ['rec22BuildBtn', 'rec22NextBatchBtn', 'rec22PaperRecBtn'].forEach(function (id) {
      var btn = byId(id);
      if (btn) btn.disabled = !!busy;
    });
  }

  async function buildRecommendations(mode) {
    mode = mode || 'batch';
    if (mode === 'search') {
      var input = byId('rec22Query');
      if (!input || !input.value.trim()) mode = 'batch';
    }
    var pid = '';
    if (mode === 'paper') {
      var paperSelect = byId('rec22Paper');
      pid = paperSelect ? String(paperSelect.value || '').trim() : '';
      if (!pid) {
        setStatus('请先选择一篇论文。', 'error');
        var paperSearch = byId('rec22PaperSearch');
        if (paperSearch) paperSearch.focus();
        return;
      }
    }
    var body = { batch: mode==='batch' ? (window.hjRound=(window.hjRound||0)+1) : 0, limit: currentLimit(), use_cache: false, request_ai: false };
    if (mode === 'search') {
      var query = byId('rec22Query').value.trim();
      body.query = query;
      body.keywords = splitTerms(query);
      body.include_all_library = false;
    } else if (mode === 'paper') {
      body.paper_ids = [pid];
      body.include_all_library = false;
    } else {
      body.include_all_library = true;
      body.query = '';
      body.keywords = [];
    }
    state.lastMode = mode;
    updateResultTitle();
    setBusy(true);
    setStatus(mode === 'search' ? '正在寻找相关论文…' : mode === 'paper' ? '正在围绕这篇论文整理推荐…' : '正在准备新的推荐…', '');
    try {
      var payload = await api('/recommendations', 'POST', body);
      renderPayload(payload, mode);
      var tone = payload.status === 'ok' ? 'ok' : payload.status === 'no_results' ? '' : 'error';
      setStatus(resultMessage(payload, mode), tone);
    } catch (err) {
      setStatus(friendlyError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  window.addEventListener("hj-recommendation-ai", function(event){renderPayload(event.detail, "search");});
  async function saveSubscription() {
    var query = (byId('rec22Query') && byId('rec22Query').value || '').trim();
    var project = (byId('rec22Project') && byId('rec22Project').value || '').trim();
    var paperId = (byId('rec22Paper') && byId('rec22Paper').value || '').trim();
    if (!query && !project && !paperId) {
      setStatus('先输入主题、填写项目或选择一篇论文，再保存订阅。', 'error');
      return;
    }
    var body = {
      name: query || project || '论文推荐订阅',
      project_id: project,
      paper_ids: paperId ? [paperId] : [],
      keywords: splitTerms(query),
      categories: [],
      cadence: state.cadence,
      limit: currentLimit(),
      enabled: true
    };
    try {
      var saved = await api('/subscriptions', 'POST', body);
      var cadenceLabel = saved.cadence === 'weekly' ? '每周' : '每日';
      setStatus('已保存为' + cadenceLabel + '订阅。', 'ok');
      if (project) await loadSubscriptions();
      else if (saved && saved.subscription_id) await loadSubscriptions();
    } catch (err) {
      setStatus(friendlyError(err), 'error');
    }
  }

  async function runSubscription(subscriptionId, period) {
    try {
      var result = await api('/subscriptions/run', 'POST', {
        subscription_id: subscriptionId,
        period: period || ''
      });
      var tone = result.status === 'ok' ? 'ok' : result.status === 'no_results' ? '' : 'error';
      var message = result.status === 'ok'
        ? '订阅已更新。'
        : result.status === 'no_results'
          ? '这次没有新的推荐。'
          : result.status === 'timeout'
            ? '更新超时了，已保留上次内容。'
            : '这次没能更新订阅，请稍后再试。';
      setStatus(message, tone);
      await loadSubscriptions();
    } catch (err) {
      setStatus(friendlyError(err), 'error');
    }
  }

  async function runDueSubscriptions() {
    try {
      var result = await api('/subscriptions/run-due', 'POST', {});
      var count = Number(result.count || 0);
      setStatus(count ? '已更新 ' + count + ' 个到期订阅。' : '暂时没有需要更新的订阅。', 'ok');
      await loadSubscriptions();
    } catch (err) {
      setStatus(friendlyError(err), 'error');
    }
  }

  async function sendVote(button) {
    var key = button.getAttribute('data-rec22-key') || '';
    var vote = button.getAttribute('data-rec22-vote') || '';
    var project = button.getAttribute('data-rec22-project') || '';
    if (!key) return;
    var existing = null;
    ['items', 'in_library'].forEach(function (field) {
      var list = state.current && Array.isArray(state.current[field]) ? state.current[field] : [];
      list.forEach(function (item) {
        if (itemKey(item) === key) existing = item;
      });
    });
    var currentVote = existing && existing.feedback ? String(existing.feedback) : 'none';
    var nextVote = currentVote === vote ? '' : vote;
    try {
      var res = await api('/feedback', 'POST', { project_id: project, key: key, vote: nextVote });
      var savedVote = String(res.vote || nextVote || 'none');
      ['items', 'in_library'].forEach(function (field) {
        var list = state.current && Array.isArray(state.current[field]) ? state.current[field] : [];
        list.forEach(function (item) {
          if (itemKey(item) === key) item.feedback = savedVote || 'none';
        });
      });
      if (state.current) renderPayload(state.current, state.lastMode);
      setStatus(savedVote === 'none' ? '已取消反馈。' : '已记下你的偏好。', 'ok');
    } catch (err) {
      setStatus(friendlyError(err), 'error');
    }
  }

  function bindEvents() {
    var form = byId('rec22SearchForm');
    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var query = byId('rec22Query') && byId('rec22Query').value.trim();
        void buildRecommendations(query ? 'search' : 'batch');
      });
    }
    var nextBtn = byId('rec22NextBatchBtn');
    if (nextBtn) nextBtn.addEventListener('click', function () { void buildRecommendations('batch'); });
    var paperBtn = byId('rec22PaperRecBtn');
    if (paperBtn) paperBtn.addEventListener('click', function () { void buildRecommendations('paper'); });
    var saveBtn = byId('rec22SaveSubBtn');
    if (saveBtn) saveBtn.addEventListener('click', function () { void saveSubscription(); });
    var dueBtn = byId('rec22RunDueBtn');
    if (dueBtn) dueBtn.addEventListener('click', function () { void runDueSubscriptions(); });

    var root = byId('r14Root') || document;
    root.addEventListener('click', function (event) {
      var target = event.target && event.target.closest ? event.target.closest('button') : null;
      if (!target) return;
      if (target.classList.contains('disc-tab') && target.hasAttribute('data-rec22-cadence')) {
        setCadence(target.getAttribute('data-rec22-cadence'), true);
        return;
      }
      if (target.classList.contains('disc-vote-btn')) {
        void sendVote(target);
        return;
      }
      if (target.hasAttribute('data-rec22-sub-run')) {
        void runSubscription(
          target.getAttribute('data-rec22-sub-run') || '',
          target.getAttribute('data-rec22-sub-period') || ''
        );
      }
    });

    var subDrawer = byId('rec22SubDrawer');
    if (subDrawer) {
      subDrawer.addEventListener('toggle', function () {
        if (subDrawer.open) void loadSubscriptions();
      });
    }
  }

  function mountDiscover22() {
    if (mounted) return;
    if (!byId('rec22Panel')) return;
    mounted = true;
    bindEvents();
    initPickers();
    syncCadenceUI();
    void loadBootstrap();
  }

  window.Recommend22Discover = {
    mount: mountDiscover22,
    refresh: loadSubscriptions
  };

  if (document.readyState === 'loading' && !byId('rec22Panel')) {
    document.addEventListener('DOMContentLoaded', mountDiscover22);
  } else {
    mountDiscover22();
  }
})();


