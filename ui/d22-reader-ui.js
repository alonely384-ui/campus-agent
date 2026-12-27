/* D22-UI · 衡简阅读器定稿交互接线
   保留真实 reader.html 全部原生能力（PDF.js、relayout、setZoom、中英对照 SSE、悬停翻译、引用跳转、claim-locate、R12.ask），
   仅增量挂载：双主题无损切换、Ctrl+滚轮锚点缩放、空格拖动画布、阅读进度线、三分栏侧边栏、古风书签、框选六项工具条、
   五模式阅读透镜、A 版青铜浑天仪悬浮球，并按 D22ReaderApi 双模持久化。 */
(function (global) {
  'use strict';

  var THEME_KEY = 'hj.reader22.theme.v2';
  var MIN_ZOOM = 0.5;
  var MAX_ZOOM = 2.4;

  var LENS_MODES = [
    { id: 'contribution', label: '核心贡献' },
    { id: 'method', label: '方法拆解' },
    { id: 'experiment', label: '实验验证' },
    { id: 'critique', label: '批判阅读' },
    { id: 'custom', label: '自定义' },
  ];

  var PAPER_NAME = new URLSearchParams(location.search).get('paper') || (typeof PAPER !== 'undefined' ? PAPER : '');

  var $ = function (id) { return document.getElementById(id); };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function showToast(msg) {
    if (typeof toast === 'function') { toast(msg); return; }
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.classList.remove('on'); }, 2200);
  }

  function currentPageNum() {
    if (typeof pageAtViewport === 'function') {
      try {
        var at = pageAtViewport();
        if (at && at.page) return Math.max(1, Number(at.page) || 1);
      } catch (_) {}
    }
    if (typeof state !== 'undefined' && state && state.currentPage) return Math.max(1, Number(state.currentPage) || 1);
    return 1;
  }

  function currentPageFrac() {
    if (typeof pageAtViewport === 'function') {
      try {
        var at = pageAtViewport();
        if (at && Number.isFinite(Number(at.frac))) return clamp(Number(at.frac), 0, 1);
      } catch (_) {}
    }
    return 0;
  }

  function safePaperTitle() {
    var el = $('paperTitle');
    var t = el ? el.textContent.trim() : '';
    return (t && t !== '加载中…') ? t : PAPER_NAME;
  }

  function normalizeRectsForPage(range, pageEl) {
    var pr = pageEl.getBoundingClientRect();
    if (!pr.width || !pr.height) return [];
    var out = [];
    var clientRects = range.getClientRects ? range.getClientRects() : [];
    for (var i = 0; i < clientRects.length; i++) {
      var r = clientRects[i];
      if (r.width < 1 || r.height < 1) continue;
      var x1 = clamp((r.left - pr.left) / pr.width, 0, 1);
      var y1 = clamp((r.top - pr.top) / pr.height, 0, 1);
      var x2 = clamp((r.right - pr.left) / pr.width, 0, 1);
      var y2 = clamp((r.bottom - pr.top) / pr.height, 0, 1);
      if (x2 > x1 && y2 > y1) {
        out.push([
          Math.round(x1 * 10000) / 10000,
          Math.round(y1 * 10000) / 10000,
          Math.round(x2 * 10000) / 10000,
          Math.round(y2 * 10000) / 10000,
        ]);
      }
    }
    return out;
  }

  function isNormalizedRects(rects) {
    if (!Array.isArray(rects) || !rects.length) return false;
    var first = rects[0];
    return Array.isArray(first) && first.length === 4 && first.every(function (n) { return typeof n === 'number' && n >= 0 && n <= 1.0001; });
  }

  function boot() {
    var viewer = $('viewer');
    var pages = $('pages');
    var sidebar = $('sidebar');
    var topbar = document.querySelector('header.topbar');
    var tools = topbar ? topbar.querySelector('.tools') : null;
    if (!viewer || !pages || !topbar || !tools) return;

    document.body.classList.add('d22-ui-ready');

    var api = global.D22ReaderApi.create();
    var bmLib = global.READER22_V2_BOOKMARKS;

    var uiState = {
      theme: (function () {
        try {
          var t = localStorage.getItem(THEME_KEY);
          return t === 'research' ? 'research' : 'comfort';
        } catch (_) {
          return 'comfort';
        }
      })(),
      bmStyle: api.getDefaultBmStyle(),
      sideTab: 'chapters',
      activeFolderFilter: '',
      folders: [],
      items: [],
      bookmarks: [],
      annotations: [],
      lensOpen: false,
      lensMode: 'contribution',
      lensDepth: 'quick',
      lensQuery: '',
      lensSteps: [],
      lensPrev: null,
      lensRun: 0,
      lensActiveIndex: -1,
      lensLastEndpoint: '',
      immMode: false,
      topCollapsed: false,
      spaceDown: false,
      panning: false,
      panStart: null,
      orb: null,
      lastSelection: null,
    };

    // ---- 1. 主题应用（无损切换，不改变阅读位置/倍率/面板） ----
    function applyTheme(theme, persist) {
      uiState.theme = theme === 'research' ? 'research' : 'comfort';
      document.body.classList.toggle('d22-theme-comfort', uiState.theme === 'comfort');
      document.body.classList.toggle('d22-theme-research', uiState.theme === 'research');
      if (persist !== false) {
        try { localStorage.setItem(THEME_KEY, uiState.theme); } catch (_) {}
      }
      var pill = $('d22ThemePill');
      if (pill) {
        pill.textContent = uiState.theme === 'comfort' ? '舒阅版' : '科研版';
        pill.title = '当前：' + (uiState.theme === 'comfort' ? '舒阅版（护眼暖灰）' : '科研版（冷白工作台）') + ' · 点击无损切换';
      }
      var menuTheme = $('d22MenuTheme');
      if (menuTheme) {
        menuTheme.querySelector('span:last-child').textContent = uiState.theme === 'comfort' ? '切至科研版' : '切至舒阅版';
      }
      updateOrbAvoidance();
    }

    // ---- 2. 阅读进度线 & 顶栏折叠小箭头 ----
    var prog = document.createElement('div');
    prog.id = 'd22Progress';
    prog.innerHTML = '<i></i>';
    document.body.appendChild(prog);

    function updateProgress() {
      var max = Math.max(1, viewer.scrollHeight - viewer.clientHeight);
      var pct = clamp((viewer.scrollTop / max) * 100, 0, 100);
      var bar = prog.firstElementChild;
      if (bar) bar.style.width = pct.toFixed(1) + '%';
    }
    viewer.addEventListener('scroll', updateProgress, { passive: true });

    var collapseBtn = document.createElement('button');
    collapseBtn.id = 'd22CollapseBtn';
    collapseBtn.type = 'button';
    collapseBtn.title = '收起/展开顶部工具栏';
    collapseBtn.setAttribute('aria-label', '收起顶部工具栏');
    collapseBtn.textContent = '⌃';
    document.body.appendChild(collapseBtn);

    function setTopCollapsed(flag) {
      uiState.topCollapsed = !!flag;
      document.body.classList.toggle('d22-top-collapsed', uiState.topCollapsed);
      collapseBtn.textContent = uiState.topCollapsed ? '⌄' : '⌃';
      collapseBtn.setAttribute('aria-label', uiState.topCollapsed ? '展开顶部工具栏' : '收起顶部工具栏');
      window.dispatchEvent(new Event('resize'));
    }
    collapseBtn.addEventListener('click', function () {
      if (uiState.immMode) { setImmersive(false); return; }
      setTopCollapsed(!uiState.topCollapsed);
    });

    // ---- 3. 顶栏增强按钮（适宽、双主题切换、同步徽章、舒阅版「更多」菜单） ----
    var fitBtn = document.createElement('button');
    fitBtn.id = 'd22FitBtn';
    fitBtn.type = 'button';
    fitBtn.className = 'd22-btn';
    fitBtn.title = '一键适合宽度';
    fitBtn.textContent = '适宽';
    fitBtn.addEventListener('click', function () { doFitWidth(); });
    tools.appendChild(fitBtn);
    const bookFile=new URLSearchParams(location.search).get('paper');
    if(bookFile)HJ.bookButton(tools.appendChild(document.createElement('button')),{filename:bookFile,title:document.title});

    var themePill = document.createElement('button');
    themePill.id = 'd22ThemePill';
    themePill.type = 'button';
    themePill.className = 'd22-btn';
    themePill.addEventListener('click', function () {
      applyTheme(uiState.theme === 'comfort' ? 'research' : 'comfort', true);
    });
    tools.appendChild(themePill);

    var syncBadge = document.createElement('span');
    syncBadge.id = 'd22SyncBadge';
    syncBadge.className = 'is-guest';
    syncBadge.textContent = '本地';
    syncBadge.title = '当前为访客/本地工作台模式';
    tools.appendChild(syncBadge);

    var moreWrap = document.createElement('div');
    moreWrap.id = 'd22MoreWrap';
    moreWrap.innerHTML =
      '<button type="button" class="d22-btn" id="d22MoreBtn" aria-expanded="false">更多 ▾</button>' +
      '<div id="d22MoreMenu" hidden>' +
      '  <button type="button" id="d22MenuHover"><span>悬停翻译</span><span class="muted">切换</span></button>' +
      '  <button type="button" id="d22MenuEnh"><span>OCR 增强</span><span class="muted">扫描件</span></button>' +
      '  <button type="button" id="d22MenuCol"><span>双栏/单栏切换</span><span class="muted">按栏</span></button>' +
      '  <button type="button" id="d22MenuTwo"><span>双页并排</span><span class="muted">视图</span></button>' +
      '  <button type="button" id="d22MenuLens"><span>阅读透镜</span><span class="muted">5 模式</span></button>' +
      '  <button type="button" id="d22MenuBmAdd"><span>本页插书签</span><span class="muted">+</span></button>' +
      '  <button type="button" id="d22MenuImm"><span>沉浸阅读</span><span class="muted">Esc</span></button>' +
      '  <button type="button" id="d22MenuExport"><span>导出 Markdown</span><span class="muted">↓</span></button>' +
      '  <div class="d22-sep"></div>' +
      '  <div class="d22-mini-label">古风书签材质</div>' +
      '  <div class="d22-style-row" id="d22MenuStyles"></div>' +
      '  <div class="d22-sep"></div>' +
      '  <button type="button" id="d22MenuTheme"><span>切换阅读主题</span><span></span></button>' +
      '  <a href="/ui/"><span>返回对话工作台</span><span>←</span></a>' +
      '</div>';
    tools.appendChild(moreWrap);

    var moreBtn = $('d22MoreBtn');
    var moreMenu = $('d22MoreMenu');
    function closeMore() {
      moreMenu.hidden = true;
      moreBtn.setAttribute('aria-expanded', 'false');
    }
    moreBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = moreMenu.hidden;
      moreMenu.hidden = !open;
      moreBtn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', function (e) {
      if (!moreMenu.hidden && !moreWrap.contains(e.target)) closeMore();
    });

    $('d22MenuHover').addEventListener('click', function () { closeMore(); $('hoverToggle')?.click(); });
    $('d22MenuEnh').addEventListener('click', function () { closeMore(); $('enhToggle')?.click(); });
    $('d22MenuCol').addEventListener('click', function () { closeMore(); $('viewCol')?.click(); });
    $('d22MenuTwo').addEventListener('click', function () { closeMore(); $('viewTwo')?.click(); });
    $('d22MenuLens').addEventListener('click', function () { closeMore(); toggleLens(); });
    $('d22MenuBmAdd').addEventListener('click', function () { closeMore(); addBookmarkAtCurrent(); });
    $('d22MenuImm').addEventListener('click', function () { closeMore(); setImmersive(true); });
    $('d22MenuExport').addEventListener('click', function () { closeMore(); openExportDialog(); });
    $('d22MenuTheme').addEventListener('click', function () { closeMore(); applyTheme(uiState.theme === 'comfort' ? 'research' : 'comfort', true); });

    // ---- 4. 沉浸模式 ----
    var immExit = document.createElement('button');
    immExit.id = 'd22ImmExit';
    immExit.type = 'button';
    immExit.hidden = true;
    immExit.textContent = '退出沉浸阅读 (Esc)';
    immExit.addEventListener('click', function () { setImmersive(false); });
    document.body.appendChild(immExit);

    function setImmersive(on) {
      uiState.immMode = !!on;
      document.body.classList.toggle('d22-immersive', uiState.immMode);
      immExit.hidden = !uiState.immMode;
      window.dispatchEvent(new Event('resize'));
    }

    // ---- 5. 真正 PDF 画布缩放：Ctrl+滚轮鼠标锚点 + 空格拖动画布 + 一键适宽 ----
    function getZoom() {
      return (typeof state !== 'undefined' && state && Number.isFinite(Number(state.zoom))) ? Number(state.zoom) : 1;
    }

    function applyZoomAtPoint(nextZoom, clientX, clientY) {
      var prevZ = getZoom();
      var z = clamp(Math.round(nextZoom * 1000) / 1000, MIN_ZOOM, MAX_ZOOM);
      if (Math.abs(z - prevZ) < 0.001) return;
      var vr = viewer.getBoundingClientRect();
      var ax = clientX != null ? clientX - vr.left : vr.width / 2;
      var ay = clientY != null ? clientY - vr.top : vr.height / 2;
      var ratio = z / prevZ;
      var targetLeft = (viewer.scrollLeft + ax) * ratio - ax;
      var targetTop = (viewer.scrollTop + ay) * ratio - ay;

      if (typeof setZoom === 'function') {
        setZoom(z);
      } else if (typeof state !== 'undefined' && state) {
        state.zoom = z;
        if (typeof relayout === 'function') relayout();
      }
      var zl = $('zoomLabel');
      if (zl) zl.textContent = Math.round(z * 100) + '%';

      requestAnimationFrame(function () {
        viewer.scrollLeft = Math.max(0, targetLeft);
        viewer.scrollTop = Math.max(0, targetTop);
        schedulePageOverlays();
        updateProgress();
      });
    }

    function doFitWidth() {
      if (typeof setViewMode === 'function') {
        setViewMode('fit');
      } else if ($('viewFit')) {
        $('viewFit').click();
      }
      if (typeof setZoom === 'function') setZoom(1);
      var zl = $('zoomLabel');
      if (zl) zl.textContent = '100%';
      requestAnimationFrame(function () {
        viewer.scrollLeft = 0;
        schedulePageOverlays();
        updateProgress();
      });
      showToast('已恢复适合宽度');
    }

    viewer.addEventListener('wheel', function (e) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      var step = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      applyZoomAtPoint(getZoom() * step, e.clientX, e.clientY);
    }, { passive: false });

    function isEditableTarget(el) {
      if (!el) return false;
      var tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (uiState.immMode) setImmersive(false);
        hideSelBar();
        closePopover();
        closeMore();
        return;
      }
      if (e.code === 'Space' && !isEditableTarget(e.target) && !uiState.spaceDown) {
        uiState.spaceDown = true;
        document.body.classList.add('d22-space-pan');
        e.preventDefault();
      }
    });
    document.addEventListener('keyup', function (e) {
      if (e.code === 'Space') {
        uiState.spaceDown = false;
        uiState.panning = false;
        uiState.panStart = null;
        document.body.classList.remove('d22-space-pan', 'd22-space-panning');
      }
    });
    viewer.addEventListener('pointerdown', function (e) {
      if (!uiState.spaceDown) return;
      uiState.panning = true;
      uiState.panStart = { x: e.clientX, y: e.clientY, sl: viewer.scrollLeft, st: viewer.scrollTop };
      document.body.classList.add('d22-space-panning');
      viewer.setPointerCapture && viewer.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    viewer.addEventListener('pointermove', function (e) {
      if (!uiState.panning || !uiState.panStart) return;
      viewer.scrollLeft = uiState.panStart.sl - (e.clientX - uiState.panStart.x);
      viewer.scrollTop = uiState.panStart.st - (e.clientY - uiState.panStart.y);
      e.preventDefault();
    });
    viewer.addEventListener('pointerup', function () {
      uiState.panning = false;
      uiState.panStart = null;
      document.body.classList.remove('d22-space-panning');
    });

    // ---- 6. 左侧栏三分栏：章节 / 书签 / 收藏 ----
    var tabChapters = null;
    var tabBookmarks = null;
    var tabCollection = null;
    if (sidebar) {
      var tabBar = document.createElement('div');
      tabBar.id = 'd22SideTabs';
      tabBar.innerHTML =
        '<button type="button" data-tab="chapters" class="on">章节</button>' +
        '<button type="button" data-tab="bookmarks">书签</button>' +
        '<button type="button" data-tab="collection">收藏</button>';

      tabChapters = document.createElement('div');
      tabChapters.id = 'd22TabChapters';
      while (sidebar.firstChild) {
        tabChapters.appendChild(sidebar.firstChild);
      }

      tabBookmarks = document.createElement('div');
      tabBookmarks.id = 'd22TabBookmarks';
      tabBookmarks.hidden = true;

      tabCollection = document.createElement('div');
      tabCollection.id = 'd22TabCollection';
      tabCollection.hidden = true;

      sidebar.appendChild(tabBar);
      sidebar.appendChild(tabChapters);
      sidebar.appendChild(tabBookmarks);
      sidebar.appendChild(tabCollection);

      tabBar.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-tab]');
        if (!btn) return;
        switchSideTab(btn.dataset.tab);
      });
    }

    function switchSideTab(tab) {
      uiState.sideTab = tab;
      if (!sidebar) return;
      sidebar.querySelectorAll('#d22SideTabs button').forEach(function (b) {
        b.classList.toggle('on', b.dataset.tab === tab);
      });
      if (tabChapters) tabChapters.hidden = tab !== 'chapters';
      if (tabBookmarks) tabBookmarks.hidden = tab !== 'bookmarks';
      if (tabCollection) tabCollection.hidden = tab !== 'collection';
      if (tab === 'bookmarks') renderBookmarksTab();
      if (tab === 'collection') renderCollectionTab();
    }

    function renderStyleButtons(container, onPick) {
      if (!container || !bmLib) return;
      container.innerHTML = '';
      bmLib.STYLES.forEach(function (st) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.style = st.id;
        btn.className = uiState.bmStyle === st.id ? 'on' : '';
        btn.innerHTML = bmLib.renderBookmarkSvg(st.id, true) + '<span>' + escapeHtml(st.name) + '</span>';
        btn.addEventListener('click', function () {
          onPick(st.id);
        });
        container.appendChild(btn);
      });
    }

    function setGlobalBmStyle(styleId) {
      uiState.bmStyle = styleId;
      api.setDefaultBmStyle(styleId);
      // 同步当前论文已有书签材质，确保切换后立即见效
      uiState.bookmarks.forEach(function (bm) {
        bm.style = styleId;
        api.updateBookmark(bm.id, { style: styleId }).catch(function () {});
      });
      // 同步「更多」菜单与侧边栏材质按钮高亮
      renderStyleButtons($('d22MenuStyles'), setGlobalBmStyle);
      if (uiState.sideTab === 'bookmarks') renderBookmarksTab();
      schedulePageOverlays();
      showToast('已切换书签样式：' + ((bmLib && bmLib.STYLE_MAP[styleId] && bmLib.STYLE_MAP[styleId].name) || styleId));
    }
    renderStyleButtons($('d22MenuStyles'), setGlobalBmStyle);

    function renderBookmarksTab() {
      if (!tabBookmarks) return;
      tabBookmarks.innerHTML = '';
      var acts = document.createElement('div');
      acts.className = 'd22-side-actions';
      var addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'd22-side-btn primary';
      addBtn.textContent = '+ 标记当前页';
      addBtn.addEventListener('click', addBookmarkAtCurrent);
      acts.appendChild(addBtn);
      tabBookmarks.appendChild(acts);

      var picker = document.createElement('div');
      picker.className = 'd22-style-picker';
      renderStyleButtons(picker, function (stId) {
        setGlobalBmStyle(stId);
      });
      tabBookmarks.appendChild(picker);

      if (!uiState.bookmarks.length) {
        var empty = document.createElement('div');
        empty.className = 'd22-empty';
        empty.textContent = '暂无书签。点击「标记当前页」或通过青铜浑天仪插入古风书签。';
        tabBookmarks.appendChild(empty);
        return;
      }

      uiState.bookmarks.forEach(function (bm) {
        var card = document.createElement('div');
        card.className = 'd22-list-card';
        var stMeta = (bmLib && bmLib.STYLE_MAP[bm.style]) || { name: '银杏叶' };
        card.innerHTML =
          '<div class="d22-card-head"><span>第 ' + bm.page + ' 页 · ' + escapeHtml(stMeta.name) + '</span><span>' + Math.round((bm.offset || 0) * 100) + '%</span></div>' +
          (bm.title ? '<div><b>' + escapeHtml(bm.title) + '</b></div>' : '') +
          (bm.note ? '<div class="d22-card-note">' + escapeHtml(bm.note) + '</div>' : '') +
          '<div class="d22-card-ops">' +
          '  <button type="button" data-act="go">跳转</button>' +
          '  <button type="button" data-act="cycle">换材质</button>' +
          '  <button type="button" data-act="del" class="del">移除</button>' +
          '</div>';
        card.querySelector('[data-act="go"]').addEventListener('click', function () {
          jumpToBookmark(bm);
        });
        card.querySelector('[data-act="cycle"]').addEventListener('click', function () {
          cycleBookmarkStyle(bm);
        });
        card.querySelector('[data-act="del"]').addEventListener('click', async function () {
          await api.deleteBookmark(bm.id);
          await refreshWorkspace();
          showToast('已移除书签');
        });
        tabBookmarks.appendChild(card);
      });
    }

    function renderCollectionTab() {
      if (!tabCollection) return;
      tabCollection.innerHTML = '';

      var acts = document.createElement('div');
      acts.className = 'd22-side-actions';
      var favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'd22-side-btn primary';
      var isFav = uiState.items.some(function (i) { return i.filename === PAPER_NAME && i.starred; });
      favBtn.textContent = isFav ? '★ 已收藏本篇' : '☆ 收藏本篇';
      favBtn.addEventListener('click', async function () {
        await api.addCollection({ filename: PAPER_NAME, title: safePaperTitle(), starred: !isFav });
        await refreshWorkspace();
        showToast(!isFav ? '已收藏本篇论文' : '已取消星标');
      });
      var expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'd22-side-btn';
      expBtn.textContent = '导出 MD';
      expBtn.addEventListener('click', openExportDialog);
      acts.appendChild(favBtn);
      acts.appendChild(expBtn);
      tabCollection.appendChild(acts);

      if (uiState.folders.length) {
        var chips = document.createElement('div');
        chips.className = 'd22-folder-chips';
        var allChip = document.createElement('button');
        allChip.type = 'button';
        allChip.className = 'd22-folder-chip' + (!uiState.activeFolderFilter ? ' on' : '');
        allChip.textContent = '全部';
        allChip.addEventListener('click', function () { uiState.activeFolderFilter = ''; renderCollectionTab(); });
        chips.appendChild(allChip);
        uiState.folders.forEach(function (f) {
          var c = document.createElement('button');
          c.type = 'button';
          c.className = 'd22-folder-chip' + (uiState.activeFolderFilter === f.id ? ' on' : '');
          c.textContent = f.name + ' (' + f.itemCount + ')';
          c.addEventListener('click', function () { uiState.activeFolderFilter = f.id; renderCollectionTab(); });
          chips.appendChild(c);
        });
        tabCollection.appendChild(chips);
      }

      if (!uiState.annotations.length) {
        var empty = document.createElement('div');
        empty.className = 'd22-empty';
        empty.textContent = '暂无摘录与批注。框选正文文字即可点击 ☆ 收藏或添加页边批注。';
        tabCollection.appendChild(empty);
        return;
      }

      uiState.annotations.forEach(function (ann) {
        var card = document.createElement('div');
        card.className = 'd22-list-card';
        card.innerHTML =
          '<div class="d22-card-head"><span>第 ' + ann.page + ' 页 · ' + (ann.note ? '批注' : '摘录') + '</span></div>' +
          '<div class="d22-card-quote">' + escapeHtml(ann.quote.slice(0, 180)) + (ann.quote.length > 180 ? '…' : '') + '</div>' +
          (ann.note ? '<div class="d22-card-note">' + escapeHtml(ann.note) + '</div>' : '') +
          '<div class="d22-card-ops">' +
          '  <button type="button" data-act="go">定位</button>' +
          '  <button type="button" data-act="edit">批注</button>' +
          '  <button type="button" data-act="del" class="del">删除</button>' +
          '</div>';
        card.querySelector('[data-act="go"]').addEventListener('click', function () {
          if (typeof jumpToPage === 'function') jumpToPage(ann.page);
        });
        card.querySelector('[data-act="edit"]').addEventListener('click', function (ev) {
          openNoteEditor(ann, ev.clientX, ev.clientY);
        });
        card.querySelector('[data-act="del"]').addEventListener('click', async function () {
          await api.deleteAnnotation(ann.id);
          await refreshWorkspace();
          showToast('已删除摘录');
        });
        tabCollection.appendChild(card);
      });
    }

    // ---- 7. 书签增删改与跳页 ----
    async function addBookmarkAtCurrent() {
      if (!PAPER_NAME) return;
      var page = currentPageNum();
      var frac = currentPageFrac();
      await api.addBookmark({
        filename: PAPER_NAME,
        page: page,
        offset: frac,
        title: safePaperTitle().slice(0, 60) + ' · p.' + page,
        style: uiState.bmStyle,
      });
      await refreshWorkspace();
      showToast('已在第 ' + page + ' 页插入书签');
    }

    function jumpToBookmark(bm) {
      if (typeof jumpToPage === 'function') jumpToPage(bm.page);
      if (bm.offset > 0) {
        setTimeout(function () {
          var h = pages.querySelector('.page[data-page="' + bm.page + '"]');
          if (h && typeof r13ScrollViewerToBox === 'function') {
            r13ScrollViewerToBox(bm.page, bm.offset * h.clientHeight);
          }
        }, 280);
      }
    }

    async function cycleBookmarkStyle(bm) {
      var order = ['ginkgo', 'feather', 'bamboo'];
      var idx = order.indexOf(bm.style);
      var next = order[(idx + 1) % order.length];
      await api.updateBookmark(bm.id, { style: next });
      await refreshWorkspace();
      showToast('第 ' + bm.page + ' 页书签已换为「' + ((bmLib && bmLib.STYLE_MAP[next] && bmLib.STYLE_MAP[next].name) || next) + '」');
    }

    // ---- 8. 页面叠加层（仅在书签页显示古风书签；同步绘制淡金收藏/青墨批注与页边墨笔按钮） ----
    var overlayTimer = null;
    function schedulePageOverlays() {
      clearTimeout(overlayTimer);
      overlayTimer = setTimeout(renderPageOverlays, 50);
    }

    function renderPageOverlays() {
      var pageEls = pages.querySelectorAll('.page[data-page]');
      var bmByPage = {};
      uiState.bookmarks.forEach(function (b) {
        if (!bmByPage[b.page]) bmByPage[b.page] = [];
        bmByPage[b.page].push(b);
      });
      var annByPage = {};
      uiState.annotations.forEach(function (a) {
        if (!annByPage[a.page]) annByPage[a.page] = [];
        annByPage[a.page].push(a);
      });

      pageEls.forEach(function (pageEl) {
        var pno = Number(pageEl.dataset.page);
        // 书签：只挂载在有书签的页面
        var oldBmHost = pageEl.querySelector('.d22-page-bookmark-host');
        if (oldBmHost) oldBmHost.remove();
        var bms = bmByPage[pno];
        if (bms && bms.length && bmLib) {
          var host = document.createElement('div');
          host.className = 'd22-page-bookmark-host';
          var el = bmLib.createPageBookmarkEl(bms[0], {
            onClick: function () { cycleBookmarkStyle(bms[0]); },
          });
          host.appendChild(el);
          pageEl.appendChild(host);
        }

        // 高亮与页边墨笔
        var oldAnnLayer = pageEl.querySelector('.d22-annot-layer');
        if (oldAnnLayer) oldAnnLayer.remove();
        var anns = annByPage[pno];
        if (anns && anns.length) {
          var layer = document.createElement('div');
          layer.className = 'd22-annot-layer';
          anns.forEach(function (ann, idx) {
            var topPct = 0.14 + (idx % 6) * 0.12;
            if (isNormalizedRects(ann.rects)) {
              topPct = ann.rects[0][1];
              ann.rects.forEach(function (r) {
                var box = document.createElement('div');
                box.className = ann.note ? 'd22-note-box' : 'd22-fav-box';
                box.style.left = (r[0] * 100) + '%';
                box.style.top = (r[1] * 100) + '%';
                box.style.width = ((r[2] - r[0]) * 100) + '%';
                box.style.height = ((r[3] - r[1]) * 100) + '%';
                layer.appendChild(box);
              });
            }
            if (ann.note) {
              var ink = document.createElement('button');
              ink.type = 'button';
              ink.className = 'd22-ink-btn';
              ink.style.top = clamp(topPct * 100, 4, 92) + '%';
              ink.title = '查看/编辑批注';
              ink.textContent = '笔';
              ink.addEventListener('click', function (ev) {
                ev.stopPropagation();
                openNoteEditor(ann, ev.clientX, ev.clientY);
              });
              layer.appendChild(ink);
            }
          });
          pageEl.appendChild(layer);
        }
      });
    }

    var mo = new MutationObserver(function () {
      schedulePageOverlays();
    });
    mo.observe(pages, { childList: true, subtree: false, attributes: true, attributeFilter: ['data-ready', 'style'] });

    // ---- 9. 浮动弹窗（收藏夹 / 批注编辑） ----
    var popEl = null;
    function closePopover() {
      if (popEl) { popEl.remove(); popEl = null; }
    }
    function positionPopover(el, x, y) {
      var w = 320;
      var left = clamp(x - w / 2, 12, window.innerWidth - w - 12);
      var top = clamp(y + 12, 12, window.innerHeight - 280);
      el.style.left = left + 'px';
      el.style.top = top + 'px';
    }

    async function openFolderPopover(x, y, selInfo) {
      closePopover();
      var folders = await api.listFolders();
      var curItems = await api.listCollection({ filename: PAPER_NAME });
      var curFolderIds = new Set((curItems[0] && curItems[0].folderIds) || []);

      var el = document.createElement('div');
      el.id = 'd22Popover';
      el.innerHTML =
        '<header><span>收藏到文件夹</span><button type="button" data-close>×</button></header>' +
        (selInfo ? '<div class="d22-pop-quote">' + escapeHtml(selInfo.quote.slice(0, 140)) + '</div>' : '') +
        '<div class="d22-folder-list" id="d22PopFolders"></div>' +
        '<div style="display:flex;gap:6px"><input type="text" id="d22NewFolderName" placeholder="新建文件夹名" /><button type="button" class="d22-side-btn" id="d22CreateFolderBtn">新建</button></div>' +
        '<div class="d22-pop-actions"><button type="button" class="d22-side-btn" data-close>取消</button><button type="button" class="d22-side-btn primary" id="d22SaveFolderBtn">保存</button></div>';
      document.body.appendChild(el);
      popEl = el;
      positionPopover(el, x, y);

      var listBox = $('d22PopFolders');
      function paintFolders(rows) {
        listBox.innerHTML = '';
        if (!rows.length) {
          listBox.innerHTML = '<div class="d22-empty" style="padding:4px">保存时将自动归入「默认收藏」</div>';
          return;
        }
        rows.forEach(function (f) {
          var lb = document.createElement('label');
          lb.className = 'd22-chk';
          lb.innerHTML = '<input type="checkbox" value="' + escapeHtml(f.id) + '" ' + (curFolderIds.has(f.id) ? 'checked' : '') + '/> <span>' + escapeHtml(f.name) + '</span>';
          listBox.appendChild(lb);
        });
      }
      paintFolders(folders);

      $('d22CreateFolderBtn').addEventListener('click', async function () {
        var inp = $('d22NewFolderName');
        var name = inp.value.trim();
        if (!name) return;
        var f = await api.createFolder(name);
        if (f && f.id) curFolderIds.add(f.id);
        folders = await api.listFolders();
        inp.value = '';
        paintFolders(folders);
      });

      $('d22SaveFolderBtn').addEventListener('click', async function () {
        var checked = Array.from(listBox.querySelectorAll('input[type="checkbox"]:checked')).map(function (c) { return c.value; });
        await api.addCollection({
          filename: PAPER_NAME,
          title: safePaperTitle(),
          folderIds: checked.length ? checked : undefined,
          starred: true,
        });
        if (selInfo && selInfo.quote) {
          await api.addAnnotation({
            filename: PAPER_NAME,
            page: selInfo.page,
            quote: selInfo.quote,
            rects: selInfo.rects,
            kind: 'fav',
          });
        }
        closePopover();
        await refreshWorkspace();
        showToast('已收藏到文件夹');
      });

      el.querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', closePopover); });
    }

    function openNoteEditor(annOrSel, x, y) {
      closePopover();
      var isExisting = !!annOrSel.id;
      var el = document.createElement('div');
      el.id = 'd22Popover';
      el.innerHTML =
        '<header><span>' + (isExisting ? '编辑页边批注' : '添加页边批注') + ' · p.' + annOrSel.page + '</span><button type="button" data-close>×</button></header>' +
        '<div class="d22-pop-quote">' + escapeHtml(String(annOrSel.quote || '').slice(0, 160)) + '</div>' +
        '<textarea id="d22NoteInput" rows="4" placeholder="写下你的批注或研读笔记…">' + escapeHtml(annOrSel.note || '') + '</textarea>' +
        '<div class="d22-pop-actions">' +
        (isExisting ? '<button type="button" class="d22-side-btn" id="d22DelNoteBtn" style="color:#9c3429;margin-right:auto">删除</button>' : '') +
        '  <button type="button" class="d22-side-btn" data-close>取消</button>' +
        '  <button type="button" class="d22-side-btn primary" id="d22SaveNoteBtn">保存</button>' +
        '</div>';
      document.body.appendChild(el);
      popEl = el;
      positionPopover(el, x, y);

      var ta = $('d22NoteInput');
      ta.focus();

      $('d22SaveNoteBtn').addEventListener('click', async function () {
        var note = ta.value.trim();
        if (isExisting) {
          await api.updateAnnotation(annOrSel.id, { note: note, kind: note ? 'note' : 'fav' });
        } else {
          await api.addAnnotation({
            filename: PAPER_NAME,
            page: annOrSel.page,
            quote: annOrSel.quote,
            note: note,
            rects: annOrSel.rects,
            kind: note ? 'note' : 'fav',
          });
        }
        closePopover();
        await refreshWorkspace();
        showToast('批注已保存');
      });

      if (isExisting) {
        $('d22DelNoteBtn').addEventListener('click', async function () {
          await api.deleteAnnotation(annOrSel.id);
          closePopover();
          await refreshWorkspace();
          showToast('批注已删除');
        });
      }

      el.querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', closePopover); });
    }

    // ---- 10. 框选六项工具条（翻译 / ☆ / 收藏 / 批注 / 追问 / 复制） ----
    var selBar = document.createElement('div');
    selBar.id = 'd22SelBar';
    selBar.hidden = true;
    selBar.innerHTML =
      '<button type="button" data-act="translate" title="原位翻译">翻译</button>' +
      '<button type="button" data-act="star" title="默认收藏并淡金高亮">☆</button>' +
      '<button type="button" data-act="folder" title="选择文件夹收藏">收藏</button>' +
      '<button type="button" data-act="note" title="添加页边批注">批注</button>' +
      '<button type="button" data-act="ask" title="带着选中原文追问">追问</button>' +
      '<button type="button" data-act="copy" title="复制原文">复制</button>';
    document.body.appendChild(selBar);

    function hideSelBar() { selBar.hidden = true; }

    // 防止点击工具条时丢失浏览器原生选区
    selBar.addEventListener('mousedown', function (e) { e.preventDefault(); });

    selBar.addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn || !uiState.lastSelection) return;
      var act = btn.dataset.act;
      var selInfo = uiState.lastSelection;
      var br = selBar.getBoundingClientRect();

      if (act === 'translate') {
        var nativeSelBtn = $('selBtn');
        if (nativeSelBtn) {
          nativeSelBtn.hidden = false;
          nativeSelBtn.click();
        }
        hideSelBar();
        return;
      }
      if (act === 'star') {
        await api.addCollection({ filename: PAPER_NAME, title: safePaperTitle(), starred: true });
        await api.addAnnotation({
          filename: PAPER_NAME,
          page: selInfo.page,
          quote: selInfo.quote,
          rects: selInfo.rects,
          kind: 'fav',
        });
        await refreshWorkspace();
        hideSelBar();
        showToast('已默认收藏（淡金高亮）');
        return;
      }
      if (act === 'folder') {
        hideSelBar();
        await openFolderPopover(br.left + br.width / 2, br.bottom, selInfo);
        return;
      }
      if (act === 'note') {
        hideSelBar();
        openNoteEditor({ page: selInfo.page, quote: selInfo.quote, rects: selInfo.rects, note: '' }, br.left + br.width / 2, br.bottom);
        return;
      }
      if (act === 'ask') {
        hideSelBar();
        if (global.R12 && typeof global.R12.ask === 'function') {
          global.R12.ask(PAPER_NAME, selInfo.page, selInfo.quote);
        } else {
          showToast('当前页未挂载追问入口');
        }
        return;
      }
      if (act === 'copy') {
        try {
          await navigator.clipboard.writeText(selInfo.quote);
          showToast('已复制原文');
        } catch (_) {
          showToast('复制失败，请使用 Ctrl+C');
        }
        hideSelBar();
      }
    });

    document.addEventListener('mouseup', function (e) {
      if (selBar.contains(e.target) || (popEl && popEl.contains(e.target))) return;
      setTimeout(function () {
        var sel = global.getSelection && global.getSelection();
        if (!sel || !sel.rangeCount || sel.isCollapsed) {
          hideSelBar();
          return;
        }
        var range = sel.getRangeAt(0);
        var host = range.startContainer.nodeType === 1
          ? range.startContainer.closest('#pages .page')
          : (range.startContainer.parentElement && range.startContainer.parentElement.closest('#pages .page'));
        var quote = sel.toString().trim();
        if (!host || !quote) {
          hideSelBar();
          return;
        }
        var page = Number(host.dataset.page) || currentPageNum();
        var rects = normalizeRectsForPage(range, host);
        uiState.lastSelection = { page: page, quote: quote, rects: rects };

        var rr = range.getBoundingClientRect();
        var barW = 290;
        var left = clamp((rr.left + rr.right) / 2 - barW / 2, 10, window.innerWidth - barW - 10);
        var top = rr.top > 56 ? rr.top - 44 : rr.bottom + 10;
        selBar.style.left = left + 'px';
        selBar.style.top = clamp(top, 8, window.innerHeight - 46) + 'px';
        selBar.hidden = false;
      }, 20);
    });

    // ---- 11. 五模式阅读透镜面板 ----
    var lensPanel = document.createElement('aside');
    lensPanel.id = 'd22LensPanel';
    lensPanel.hidden = true;
    lensPanel.innerHTML =
      '<div class="d22-lens-head">' +
      '  <div><b>阅读透镜</b> <span class="d22-lens-meta" id="d22LensEndpoint">未运行</span></div>' +
      '  <button type="button" class="d22-side-btn" id="d22LensClose">关闭</button>' +
      '</div>' +
      '<div class="d22-lens-modes" id="d22LensModes"></div>' +
      '<div class="d22-lens-controls">' +
      '  <input type="text" id="d22LensQuery" placeholder="自定义视角 / 关注问题（可选）" />' +
      '  <div class="d22-lens-row">' +
      '    <div class="d22-depth-toggle">' +
      '      <button type="button" data-depth="quick" class="on">速读</button>' +
      '      <button type="button" data-depth="deep">精读</button>' +
      '    </div>' +
      '    <div style="display:flex;gap:4px">' +
      '      <button type="button" class="d22-side-btn" id="d22LensBack" hidden>返回</button>' +
      '      <button type="button" class="d22-side-btn primary" id="d22LensRunBtn">生成导读</button>' +
      '    </div>' +
      '  </div>' +
      '</div>' +
      '<div class="d22-lens-body" id="d22LensBody"><div class="d22-empty">选择视角后点击「生成导读」。原文引句与模型推断分开展示，并支持一键定位高亮。</div></div>' +
      '<div class="d22-lens-foot"><span id="d22LensStatus">就绪</span><span>A · 青铜浑天仪</span></div>';
    document.body.appendChild(lensPanel);

    var lensModesBox = $('d22LensModes');
    LENS_MODES.forEach(function (m) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.mode = m.id;
      b.className = m.id === uiState.lensMode ? 'on' : '';
      b.textContent = m.label;
      b.addEventListener('click', function () {
        uiState.lensMode = m.id;
        lensModesBox.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x.dataset.mode === m.id); });
      });
      lensModesBox.appendChild(b);
    });

    lensPanel.querySelectorAll('.d22-depth-toggle button').forEach(function (b) {
      b.addEventListener('click', function () {
        uiState.lensDepth = b.dataset.depth;
        lensPanel.querySelectorAll('.d22-depth-toggle button').forEach(function (x) { x.classList.toggle('on', x.dataset.depth === uiState.lensDepth); });
      });
    });

    function clearLensMarks() {
      pages.querySelectorAll('.lens20marks').forEach(function (n) { n.remove(); });
    }

    async function highlightLensStep(step) {
      var id = ++uiState.lensRun;
      clearLensMarks();
      if (!step || !step.page || !step.quote) return;
      try {
        var res = await fetch('/paper/' + encodeURIComponent(PAPER_NAME) + '/claim-locate?' + new URLSearchParams({
          page: String(step.page),
          q: String(step.quote),
        }).toString());
        if (!res.ok) return;
        var hit = await res.json();
        if (!hit || !hit.found || !Array.isArray(hit.rects) || !hit.rects.length) return;
        for (var i = 0; i < 40 && id === uiState.lensRun; i++) {
          var h = pages.querySelector('.page[data-page="' + step.page + '"]');
          var rec = (typeof state !== 'undefined' && state && state.rendered) ? state.rendered.get(step.page) : null;
          if (h && rec && h.dataset.ready === '1' && typeof pdfToCss === 'function') {
            var layer = document.createElement('div');
            layer.className = 'claimLayer lens20marks';
            hit.rects.forEach(function (r) {
              var v = rec.viewport;
              var a = pdfToCss(v, r[0], r[1], v.height / v.scale);
              var b = pdfToCss(v, r[2], r[3], v.height / v.scale);
              var mark = document.createElement('div');
              mark.className = 'claimBox';
              mark.style.cssText = 'pointer-events:none;left:' + Math.min(a.x, b.x) + 'px;top:' + Math.min(a.y, b.y) + 'px;width:' + Math.abs(a.x - b.x) + 'px;height:' + Math.abs(a.y - b.y) + 'px';
              layer.appendChild(mark);
            });
            h.appendChild(layer);
            if (typeof scrollElIntoView === 'function' && layer.firstChild) scrollElIntoView(layer.firstChild);
            return;
          }
          await new Promise(function (resolve) { setTimeout(resolve, 60); });
        }
      } catch (_) {}
    }

    async function runLens() {
      if (!PAPER_NAME) return;
      var body = $('d22LensBody');
      var statusEl = $('d22LensStatus');
      var epEl = $('d22LensEndpoint');
      uiState.lensQuery = $('d22LensQuery').value.trim();
      body.innerHTML = '<div class="d22-empty">正在生成导读…</div>';
      statusEl.textContent = '分析中';
      try {
        var result = await api.analyzeLens(PAPER_NAME, {
          mode: uiState.lensMode,
          query: uiState.lensQuery,
          depth: uiState.lensDepth,
          page: currentPageNum(),
        });
        uiState.lensLastEndpoint = result._endpoint || '';
        epEl.textContent = result.ai_used ? '模型筛选' : '原文候选';
        var steps = Array.isArray(result.steps) ? result.steps : [];
        uiState.lensSteps = steps;
        if (!steps.length) {
          body.innerHTML = '<div class="d22-empty">未返回可用导读步骤。</div>';
          statusEl.textContent = '无结果';
          return;
        }
        body.innerHTML = '';
        steps.forEach(function (step, idx) {
          var card = document.createElement('div');
          card.className = 'd22-lens-step';
          card.dataset.idx = String(idx);
          card.innerHTML =
            '<div class="d22-step-title"><span>' + escapeHtml(step.title || ('要点 ' + (idx + 1))) + '</span><span class="d22-step-tag">p.' + (step.page || '?') + '</span></div>' +
            (step.quote ? '<div class="d22-step-quote">原文：' + escapeHtml(step.quote) + '</div>' : '') +
            (step.note ? '<div class="d22-step-note">解读：' + escapeHtml(step.note) + '</div>' : '') +
            '<div class="d22-card-ops" style="display:flex;justify-content:flex-end;gap:6px">' +
            '  <button type="button" class="d22-side-btn" data-jump>定位原文</button>' +
            '</div>';
          card.querySelector('[data-jump]').addEventListener('click', function () {
            if (!uiState.lensPrev) {
              uiState.lensPrev = { page: currentPageNum(), top: viewer.scrollTop };
              $('d22LensBack').hidden = false;
            }
            uiState.lensActiveIndex = idx;
            body.querySelectorAll('.d22-lens-step').forEach(function (el, i) { el.classList.toggle('active', i === idx); });
            if (typeof jumpToPage === 'function' && step.page) jumpToPage(step.page);
            highlightLensStep(step);
          });
          body.appendChild(card);
        });
        statusEl.textContent = '共 ' + steps.length + ' 步 · ' + (result.ai_used ? '模型核对' : '离线候选');
      } catch (err) {
        body.innerHTML = '<div class="d22-empty">获取导读失败：' + escapeHtml(err && err.message || '未知错误') + '</div>';
        statusEl.textContent = '失败';
      }
    }

    $('d22LensRunBtn').addEventListener('click', runLens);
    $('d22LensBack').addEventListener('click', function () {
      uiState.lensRun++;
      clearLensMarks();
      if (uiState.lensPrev) {
        if (typeof jumpToPage === 'function') jumpToPage(uiState.lensPrev.page);
        viewer.scrollTop = uiState.lensPrev.top;
        uiState.lensPrev = null;
      }
      $('d22LensBack').hidden = true;
    });

    function setLensOpen(open) {
      uiState.lensOpen = !!open;
      lensPanel.hidden = !uiState.lensOpen;
      if (uiState.orb && typeof uiState.orb.setActiveAction === 'function') {
        uiState.orb.setActiveAction('lens', uiState.lensOpen);
      }
      updateOrbAvoidance();
    }
    function toggleLens() { setLensOpen(!uiState.lensOpen); }
    $('d22LensClose').addEventListener('click', function () { setLensOpen(false); });

    function updateOrbAvoidance() {
      if (!uiState.orb || typeof uiState.orb.setRightAvoidance !== 'function') return;
      var avoid = 0;
      if (uiState.lensOpen && lensPanel.offsetWidth) {
        avoid = lensPanel.offsetWidth + 18;
      } else {
        var tp = $('transPane');
        if (tp && tp.offsetWidth && getComputedStyle(tp).display !== 'none') {
          avoid = Math.max(avoid, tp.offsetWidth + 12);
        }
      }
      uiState.orb.setRightAvoidance(avoid);
    }

    var tpEl = $('transPane');
    if (tpEl && global.ResizeObserver) {
      new ResizeObserver(updateOrbAvoidance).observe(tpEl);
    }

    // ---- 12. 导出对话框 ----
    var expDlg = document.createElement('dialog');
    expDlg.id = 'd22ExportDlg';
    expDlg.innerHTML =
      '<header><span>导出 Markdown（含回原页链接）</span><button type="button" class="d22-side-btn" id="d22ExpClose">关闭</button></header>' +
      '<div class="d22-exp-body">' +
      '  <div style="display:flex;gap:8px;align-items:center">' +
      '    <button type="button" class="d22-side-btn primary" id="d22ExpCopy">复制 Markdown</button>' +
      '    <button type="button" class="d22-side-btn" id="d22ExpDownload">下载 .md</button>' +
      '    <span id="d22ExpHint" style="font-size:11px;color:var(--d22-muted)"></span>' +
      '  </div>' +
      '  <textarea id="d22ExpText" readonly></textarea>' +
      '</div>';
    document.body.appendChild(expDlg);
    $('d22ExpClose').addEventListener('click', function () { expDlg.close(); });
    $('d22ExpCopy').addEventListener('click', async function () {
      try {
        await navigator.clipboard.writeText($('d22ExpText').value);
        showToast('已复制导出内容');
      } catch (_) {
        showToast('复制失败');
      }
    });
    $('d22ExpDownload').addEventListener('click', function () {
      var blob = new Blob([$('d22ExpText').value], { type: 'text/markdown;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (PAPER_NAME || 'paper') + '-notes.md';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 500);
    });

    async function openExportDialog() {
      var r = await api.exportMarkdown({
        scope: 'paper',
        filename: PAPER_NAME,
        includeTranslation: true,
        includeNotes: true,
        includeAi: false,
        baseUrl: 'reader.html',
      });
      $('d22ExpText').value = r.markdown || '';
      $('d22ExpHint').textContent = api.getState().mode === 'server' ? '来源：/reader22/export' : '来源：本地工作台导出';
      expDlg.showModal();
    }

    // ---- 13. A 版青铜浑天仪挂载 ----
    function mountBronzeOrb() {
      if (!global.HengjianBronzeOrb || uiState.orb) return;
      uiState.orb = global.HengjianBronzeOrb.mount({
        storageKey: 'hj3.orb',
        side: 'right',
        size: 56,
        onAction: function (actionId) {
          if (actionId === 'lens') {
            toggleLens();
            return;
          }
          if (actionId === 'bookmark') {
            addBookmarkAtCurrent();
            return;
          }
          if (actionId === 'excerpt') {
            switchSideTab('collection');
            if (sidebar && sidebar.classList.contains('collapsed')) $('treeToggle')?.click();
            return;
          }
          if (actionId === 'ask') {
            var sel = uiState.lastSelection;
            if (global.R12 && typeof global.R12.ask === 'function') {
              global.R12.ask(PAPER_NAME, sel ? sel.page : currentPageNum(), sel ? sel.quote : '');
            } else {
              showToast('追问入口未挂载');
            }
          }
        },
      });
      updateOrbAvoidance();
    }

    // ---- 14. 数据刷新 ----
    async function refreshWorkspace() {
      if (!PAPER_NAME) return;
      try {
        var res = await Promise.all([
          api.listFolders(),
          api.listCollection({ filename: PAPER_NAME }),
          api.listBookmarks(PAPER_NAME),
          api.listAnnotations(PAPER_NAME),
        ]);
        uiState.folders = res[0] || [];
        uiState.items = res[1] || [];
        uiState.bookmarks = res[2] || [];
        uiState.annotations = res[3] || [];
        if (uiState.sideTab === 'bookmarks') renderBookmarksTab();
        if (uiState.sideTab === 'collection') renderCollectionTab();
        schedulePageOverlays();
      } catch (err) {
        showToast('同步工作台失败：' + (err && err.message || ''));
      }
    }

    // ---- 15. 启动与全局接口暴露 ----
    applyTheme(uiState.theme, false);
    updateProgress();
    mountBronzeOrb();

    api.init().then(function (st) {
      if (st.mode === 'server') {
        syncBadge.textContent = '已同步';
        syncBadge.className = 'is-server';
        syncBadge.title = '已登录 · 使用 /reader22 后端存储';
      } else {
        syncBadge.textContent = '本地';
        syncBadge.className = 'is-guest';
        syncBadge.title = '访客或离线模式 · 使用浏览器本地工作台 (' + (st.fallbackReason || 'local') + ')';
      }
      return refreshWorkspace();
    });

    // 兼容旧 window.hjLens 接口
    global.hjLens = {
      open: function () { setLensOpen(true); },
      close: function () { setLensOpen(false); },
      toggle: toggleLens,
    };

    // 验收与调试接口
    global.__D22_UI__ = {
      api: api,
      getState: function () {
        return {
          paper: PAPER_NAME,
          theme: uiState.theme,
          bmStyle: uiState.bmStyle,
          zoom: getZoom(),
          sideTab: uiState.sideTab,
          lensOpen: uiState.lensOpen,
          lensMode: uiState.lensMode,
          lensDepth: uiState.lensDepth,
          lensLastEndpoint: uiState.lensLastEndpoint,
          immMode: uiState.immMode,
          topCollapsed: uiState.topCollapsed,
          apiState: api.getState(),
          counts: {
            folders: uiState.folders.length,
            items: uiState.items.length,
            bookmarks: uiState.bookmarks.length,
            annotations: uiState.annotations.length,
          },
          orbState: uiState.orb ? uiState.orb.getState() : null,
          scroll: { left: viewer.scrollLeft, top: viewer.scrollTop },
        };
      },
      setTheme: function (t) { applyTheme(t, true); },
      setBmStyle: setGlobalBmStyle,
      switchSideTab: switchSideTab,
      openLens: function () { setLensOpen(true); },
      closeLens: function () { setLensOpen(false); },
      runLens: runLens,
      addBookmarkAtCurrent: addBookmarkAtCurrent,
      refresh: refreshWorkspace,
      fitWidth: doFitWidth,
      openExportDialog: openExportDialog,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
