/* D22-UI 双模数据适配层（window.D22ReaderApi）
   - 注册/已登录会话：走 /reader22/*（带 X-CSRF-Token，严格匹配 d22_read_api.py 的 extra="forbid" 契约）
   - 访客或后端未挂载（404 / 401 / 403 guest_local_only）：自动降级到 window.ReaderWorkspace22（localStorage: hj.reader.workspace.v2）
   - 绝不向请求体传 owner/user_id */
(function (global) {
  'use strict';

  var BM_STYLE_KEY = 'hj.reader22.bmStyle.v2';
  var BM_STYLE_MAP_KEY = 'hj.reader22.bmStylesMap.v2';
  var ANN_KIND_MAP_KEY = 'hj.reader22.annKindsMap.v2';

  function readJsonMap(key) {
    try {
      var v = JSON.parse(global.localStorage.getItem(key) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch (_) {
      return {};
    }
  }
  function writeJsonMap(key, obj) {
    try { global.localStorage.setItem(key, JSON.stringify(obj || {})); } catch (_) {}
  }

  function getCookie(name) {
    try {
      var m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (_) {
      return '';
    }
  }

  function normFolder(f) {
    if (!f) return null;
    return {
      id: String(f.id || ''),
      name: String(f.name || ''),
      itemCount: Number(f.item_count != null ? f.item_count : (f.itemCount || 0)),
      createdAt: f.created_at || f.createdAt || '',
      updatedAt: f.updated_at || f.updatedAt || '',
    };
  }

  function normItem(it) {
    if (!it) return null;
    return {
      id: String(it.id || ''),
      filename: String(it.filename || ''),
      title: String(it.title || it.filename || ''),
      starred: !!it.starred,
      folderIds: Array.isArray(it.folder_ids) ? it.folder_ids.slice() : (Array.isArray(it.folderIds) ? it.folderIds.slice() : []),
      folderNames: Array.isArray(it.folder_names) ? it.folder_names.slice() : (Array.isArray(it.folderNames) ? it.folderNames.slice() : []),
      createdAt: it.created_at || it.createdAt || '',
      updatedAt: it.updated_at || it.updatedAt || '',
    };
  }

  function normBookmark(b, styleMap, defaultStyle) {
    if (!b) return null;
    var id = String(b.id || '');
    var style = (styleMap && styleMap[id]) || defaultStyle || 'ginkgo';
    return {
      id: id,
      filename: String(b.filename || ''),
      page: Math.max(1, Number(b.page) || 1),
      offset: Number.isFinite(Number(b.offset)) ? Math.max(0, Math.min(1, Number(b.offset))) : 0,
      title: String(b.title || ''),
      note: String(b.note || ''),
      style: style,
      createdAt: b.created_at || b.createdAt || '',
      updatedAt: b.updated_at || b.updatedAt || '',
    };
  }

  function normAnnotation(a, kindMap) {
    if (!a) return null;
    var id = String(a.id || '');
    var note = String(a.note || '');
    var kind = (kindMap && kindMap[id]) || (note.trim() ? 'note' : 'fav');
    return {
      id: id,
      filename: String(a.filename || ''),
      page: Math.max(1, Number(a.page) || 1),
      quote: String(a.quote || ''),
      translation: String(a.translation || ''),
      note: note,
      kind: kind,
      startOffset: a.start_offset != null ? Number(a.start_offset) : (a.startOffset != null ? Number(a.startOffset) : null),
      endOffset: a.end_offset != null ? Number(a.end_offset) : (a.endOffset != null ? Number(a.endOffset) : null),
      rects: Array.isArray(a.rects) ? a.rects : [],
      createdAt: a.created_at || a.createdAt || '',
      updatedAt: a.updated_at || a.updatedAt || '',
    };
  }

  function createApi(opts) {
    var options = opts || {};
    var state = {
      mode: 'guest', // 'server' | 'guest'
      initialized: false,
      user: null,
      csrfToken: '',
      fallbackReason: '',
      reader22Mounted: null,
    };

    var localWs = null;
    var legacyMigrated = false;
    function getLocalWs() {
      if (!localWs) {
        if (!global.ReaderWorkspace22) {
          throw new Error('ReaderWorkspace22 未加载');
        }
        localWs = new global.ReaderWorkspace22({ storageKey: options.storageKey || 'hj.reader.workspace.v2' });
      }
      return localWs;
    }
    function ensureLegacyMigration() {
      if (legacyMigrated) return;
      try {
        var ws = getLocalWs();
        if (ws && typeof ws.migrateLegacyNotes === 'function') {
          state.legacyMigration = ws.migrateLegacyNotes();
          legacyMigrated = true;
        }
      } catch (_) {}
    }

    function getDefaultBmStyle() {
      try {
        var s = global.localStorage.getItem(BM_STYLE_KEY);
        return (s === 'ginkgo' || s === 'feather' || s === 'bamboo') ? s : 'ginkgo';
      } catch (_) {
        return 'ginkgo';
      }
    }

    function setDefaultBmStyle(styleId) {
      if (styleId !== 'ginkgo' && styleId !== 'feather' && styleId !== 'bamboo') return;
      try { global.localStorage.setItem(BM_STYLE_KEY, styleId); } catch (_) {}
    }

    function setBmStyle(bookmarkId, styleId) {
      var m = readJsonMap(BM_STYLE_MAP_KEY);
      m[String(bookmarkId)] = styleId;
      writeJsonMap(BM_STYLE_MAP_KEY, m);
    }

    function setAnnKind(annId, kind) {
      var m = readJsonMap(ANN_KIND_MAP_KEY);
      m[String(annId)] = kind;
      writeJsonMap(ANN_KIND_MAP_KEY, m);
    }

    async function fetchJson(url, reqOpts) {
      var o = reqOpts || {};
      var method = (o.method || 'GET').toUpperCase();
      var headers = Object.assign({ Accept: 'application/json' }, o.headers || {});
      if (o.body !== undefined) headers['Content-Type'] = 'application/json';
      if (method !== 'GET' && method !== 'HEAD') {
        var tok = state.csrfToken || getCookie('csrf_token') || getCookie('hj_csrf') || '';
        if (tok) headers['X-CSRF-Token'] = tok;
      }
      var res = await fetch(url, {
        method: method,
        headers: headers,
        credentials: 'same-origin',
        cache: o.cache || 'no-store',
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      });
      var data = null;
      try { data = await res.json(); } catch (_) {}
      if (!res.ok) {
        var err = new Error((data && data.detail && (data.detail.message || data.detail)) || ('HTTP ' + res.status));
        err.status = res.status;
        err.code = data && data.detail && data.detail.code ? String(data.detail.code) : '';
        err.data = data;
        throw err;
      }
      return data;
    }

    function shouldFallback(err) {
      if (!err) return false;
      if (err.status === 404 || err.status === 401 || err.status === 405) return true;
      if (err.status === 403 && err.code === 'guest_local_only') return true;
      return false;
    }

    async function init() {
      if (state.initialized) return state;
      try {
        var me = await fetchJson('/account18/me', { cache: 'no-store' });
        var isGuest = !me || me.authenticated === false || me.is_guest === true || me.role === 'guest' || (!me.user && !me.username && !me.user_id && !me.id && !me.account);
        var tok = (me && (me.csrf_token || me.csrfToken)) || getCookie('csrf_token') || getCookie('hj_csrf') || '';
        state.csrfToken = tok ? String(tok) : '';
        if (isGuest) {
          state.mode = 'guest';
          state.user = me || { role: 'guest' };
          state.fallbackReason = 'guest_session';
        } else {
          state.user = me;
          // 探测 /reader22 是否挂载
          try {
            await fetchJson('/reader22/folders', { cache: 'no-store' });
            state.mode = 'server';
            state.reader22Mounted = true;
            state.fallbackReason = '';
          } catch (probeErr) {
            if (shouldFallback(probeErr)) {
              state.mode = 'guest';
              state.reader22Mounted = probeErr.status !== 404;
              state.fallbackReason = probeErr.status === 404 ? 'reader22_unmounted' : (probeErr.code || ('http_' + probeErr.status));
            } else {
              state.mode = 'guest';
              state.reader22Mounted = false;
              state.fallbackReason = 'probe_error';
            }
          }
        }
      } catch (e) {
        state.mode = 'guest';
        state.user = { role: 'guest' };
        state.fallbackReason = 'account_probe_failed';
      }
      ensureLegacyMigration();
      state.initialized = true;
      return state;
    }

    async function withFallback(serverFn, localFn) {
      await init();
      if (state.mode !== 'server') return localFn();
      try {
        return await serverFn();
      } catch (err) {
        if (shouldFallback(err)) {
          state.mode = 'guest';
          state.fallbackReason = err.code || ('http_' + err.status);
          return localFn();
        }
        throw err;
      }
    }

    // ---- 文件夹 ----
    async function listFolders() {
      return withFallback(
        async function () {
          var r = await fetchJson('/reader22/folders');
          return (r.folders || []).map(normFolder).filter(Boolean);
        },
        function () {
          return getLocalWs().listFolders().map(normFolder).filter(Boolean);
        }
      );
    }

    async function createFolder(name) {
      return withFallback(
        async function () {
          var r = await fetchJson('/reader22/folders', { method: 'POST', body: { name: String(name || '').trim() } });
          return normFolder(r);
        },
        function () {
          return normFolder(getLocalWs().createFolder(name));
        }
      );
    }

    async function deleteFolder(folderId) {
      return withFallback(
        async function () {
          return fetchJson('/reader22/folders/' + encodeURIComponent(folderId), { method: 'DELETE' });
        },
        function () {
          return getLocalWs().deleteFolder(folderId);
        }
      );
    }

    // ---- 论文收藏 ----
    async function listCollection(query) {
      var q = query || {};
      return withFallback(
        async function () {
          var p = new URLSearchParams();
          if (q.folderId) p.set('folder_id', q.folderId);
          if (q.starredOnly) p.set('starred_only', 'true');
          if (q.filename) p.set('filename', q.filename);
          var qs = p.toString();
          var r = await fetchJson('/reader22/collection' + (qs ? '?' + qs : ''));
          return (r.items || []).map(normItem).filter(Boolean);
        },
        function () {
          return getLocalWs().listCollection({
            folderId: q.folderId || undefined,
            starredOnly: !!q.starredOnly,
            filename: q.filename || undefined,
          }).map(normItem).filter(Boolean);
        }
      );
    }

    async function addCollection(payload) {
      var p = payload || {};
      return withFallback(
        async function () {
          var body = { filename: String(p.filename || '') };
          if (p.title !== undefined) body.title = String(p.title || '');
          if (p.folderIds !== undefined) body.folder_ids = p.folderIds;
          if (p.starred !== undefined) body.starred = !!p.starred;
          var r = await fetchJson('/reader22/collection', { method: 'POST', body: body });
          return normItem(r);
        },
        function () {
          return normItem(getLocalWs().addToCollection(p.filename, {
            title: p.title,
            folderIds: p.folderIds,
            starred: p.starred,
          }));
        }
      );
    }

    async function patchCollection(filename, patch) {
      var p = patch || {};
      return withFallback(
        async function () {
          var body = {};
          if (p.folderIds !== undefined) body.folder_ids = p.folderIds;
          if (p.starred !== undefined) body.starred = !!p.starred;
          var r = await fetchJson('/reader22/collection/' + encodeURIComponent(filename), { method: 'PATCH', body: body });
          return normItem(r);
        },
        function () {
          var ws = getLocalWs();
          var row = null;
          if (p.folderIds !== undefined) row = ws.setItemFolders(filename, p.folderIds);
          if (p.starred !== undefined) row = ws.setStar(filename, p.starred);
          return normItem(row);
        }
      );
    }

    async function deleteCollection(filename, folderId) {
      return withFallback(
        async function () {
          var qs = folderId ? '?folder_id=' + encodeURIComponent(folderId) : '';
          return fetchJson('/reader22/collection/' + encodeURIComponent(filename) + qs, { method: 'DELETE' });
        },
        function () {
          return getLocalWs().removeFromCollection(filename, folderId);
        }
      );
    }

    // ---- 书签 ----
    async function listBookmarks(filename) {
      var styleMap = readJsonMap(BM_STYLE_MAP_KEY);
      var def = getDefaultBmStyle();
      return withFallback(
        async function () {
          var qs = filename ? '?filename=' + encodeURIComponent(filename) : '';
          var r = await fetchJson('/reader22/bookmarks' + qs);
          return (r.bookmarks || []).map(function (b) { return normBookmark(b, styleMap, def); }).filter(Boolean);
        },
        function () {
          return getLocalWs().listBookmarks({ filename: filename || undefined }).map(function (b) { return normBookmark(b, styleMap, def); }).filter(Boolean);
        }
      );
    }

    async function addBookmark(payload) {
      var p = payload || {};
      var style = p.style || getDefaultBmStyle();
      return withFallback(
        async function () {
          var body = {
            filename: String(p.filename || ''),
            page: Math.max(1, Number(p.page) || 1),
            offset: Number.isFinite(Number(p.offset)) ? Math.max(0, Math.min(1, Number(p.offset))) : 0,
            title: String(p.title || ''),
            note: String(p.note || ''),
          };
          var r = await fetchJson('/reader22/bookmarks', { method: 'POST', body: body });
          if (r && r.id) setBmStyle(r.id, style);
          return normBookmark(r, readJsonMap(BM_STYLE_MAP_KEY), style);
        },
        function () {
          var r = getLocalWs().addBookmark(p.filename, {
            page: p.page,
            offset: p.offset,
            title: p.title,
            note: p.note,
          });
          if (r && r.id) setBmStyle(r.id, style);
          return normBookmark(r, readJsonMap(BM_STYLE_MAP_KEY), style);
        }
      );
    }

    async function updateBookmark(bookmarkId, patch) {
      var p = patch || {};
      if (p.style) setBmStyle(bookmarkId, p.style);
      return withFallback(
        async function () {
          var body = {};
          if (p.page !== undefined) body.page = Math.max(1, Number(p.page) || 1);
          if (p.offset !== undefined) body.offset = Math.max(0, Math.min(1, Number(p.offset)));
          if (p.title !== undefined) body.title = String(p.title);
          if (p.note !== undefined) body.note = String(p.note);
          if (!Object.keys(body).length) {
            return normBookmark({ id: bookmarkId }, readJsonMap(BM_STYLE_MAP_KEY), p.style || getDefaultBmStyle());
          }
          var r = await fetchJson('/reader22/bookmarks/' + encodeURIComponent(bookmarkId), { method: 'PATCH', body: body });
          return normBookmark(r, readJsonMap(BM_STYLE_MAP_KEY), p.style || getDefaultBmStyle());
        },
        function () {
          var wsPatch = {};
          if (p.page !== undefined) wsPatch.page = p.page;
          if (p.offset !== undefined) wsPatch.offset = p.offset;
          if (p.title !== undefined) wsPatch.title = p.title;
          if (p.note !== undefined) wsPatch.note = p.note;
          var r = Object.keys(wsPatch).length ? getLocalWs().updateBookmark(bookmarkId, wsPatch) : { id: bookmarkId };
          return normBookmark(r, readJsonMap(BM_STYLE_MAP_KEY), p.style || getDefaultBmStyle());
        }
      );
    }

    async function deleteBookmark(bookmarkId) {
      return withFallback(
        async function () {
          return fetchJson('/reader22/bookmarks/' + encodeURIComponent(bookmarkId), { method: 'DELETE' });
        },
        function () {
          return getLocalWs().deleteBookmark(bookmarkId);
        }
      );
    }

    // ---- 批注 / 摘录高亮 ----
    async function listAnnotations(filename) {
      var kindMap = readJsonMap(ANN_KIND_MAP_KEY);
      return withFallback(
        async function () {
          var qs = filename ? '?filename=' + encodeURIComponent(filename) : '';
          var r = await fetchJson('/reader22/annotations' + qs);
          return (r.annotations || []).map(function (a) { return normAnnotation(a, kindMap); }).filter(Boolean);
        },
        function () {
          return getLocalWs().listAnnotations({ filename: filename || undefined }).map(function (a) { return normAnnotation(a, kindMap); }).filter(Boolean);
        }
      );
    }

    async function addAnnotation(payload) {
      var p = payload || {};
      var kind = p.kind || (String(p.note || '').trim() ? 'note' : 'fav');
      return withFallback(
        async function () {
          var body = {
            filename: String(p.filename || ''),
            page: Math.max(1, Number(p.page) || 1),
            quote: String(p.quote || '').trim(),
            translation: String(p.translation || ''),
            note: String(p.note || ''),
          };
          if (p.startOffset != null) body.start_offset = Math.max(0, Math.floor(Number(p.startOffset)));
          if (p.endOffset != null) body.end_offset = Math.max(0, Math.floor(Number(p.endOffset)));
          if (Array.isArray(p.rects) && p.rects.length) body.rects = p.rects;
          var r = await fetchJson('/reader22/annotations', { method: 'POST', body: body });
          if (r && r.id) setAnnKind(r.id, kind);
          return normAnnotation(r, readJsonMap(ANN_KIND_MAP_KEY));
        },
        function () {
          var r = getLocalWs().addAnnotation(p.filename, {
            page: p.page,
            quote: p.quote,
            translation: p.translation,
            note: p.note,
            startOffset: p.startOffset,
            endOffset: p.endOffset,
            rects: p.rects,
          });
          if (r && r.id) setAnnKind(r.id, kind);
          return normAnnotation(r, readJsonMap(ANN_KIND_MAP_KEY));
        }
      );
    }

    async function updateAnnotation(annId, patch) {
      var p = patch || {};
      if (p.kind) setAnnKind(annId, p.kind);
      return withFallback(
        async function () {
          var body = {};
          if (p.page !== undefined) body.page = Math.max(1, Number(p.page) || 1);
          if (p.quote !== undefined) body.quote = String(p.quote).trim();
          if (p.translation !== undefined) body.translation = String(p.translation);
          if (p.note !== undefined) body.note = String(p.note);
          if (p.startOffset !== undefined) body.start_offset = p.startOffset;
          if (p.endOffset !== undefined) body.end_offset = p.endOffset;
          if (p.rects !== undefined) body.rects = p.rects;
          var r = await fetchJson('/reader22/annotations/' + encodeURIComponent(annId), { method: 'PATCH', body: body });
          return normAnnotation(r, readJsonMap(ANN_KIND_MAP_KEY));
        },
        function () {
          var r = getLocalWs().updateAnnotation(annId, p);
          return normAnnotation(r, readJsonMap(ANN_KIND_MAP_KEY));
        }
      );
    }

    async function deleteAnnotation(annId) {
      return withFallback(
        async function () {
          return fetchJson('/reader22/annotations/' + encodeURIComponent(annId), { method: 'DELETE' });
        },
        function () {
          return getLocalWs().deleteAnnotation(annId);
        }
      );
    }

    // ---- 导出 ----
    async function exportMarkdown(payload) {
      var p = payload || {};
      return withFallback(
        async function () {
          var body = {
            scope: String(p.scope || 'paper'),
            include_translation: p.includeTranslation !== false,
            include_notes: p.includeNotes !== false,
            include_ai: !!p.includeAi,
            base_url: p.baseUrl || 'reader.html',
          };
          if (p.filename) body.filename = p.filename;
          if (p.folderId) body.folder_id = p.folderId;
          if (Array.isArray(p.ids)) body.ids = p.ids;
          if (p.aiComments) body.ai_comments = p.aiComments;
          return fetchJson('/reader22/export', { method: 'POST', body: body });
        },
        function () {
          var md = getLocalWs().exportMarkdown(p.scope || 'paper', {
            filename: p.filename,
            folderId: p.folderId,
            ids: p.ids,
            includeTranslation: p.includeTranslation !== false,
            includeNotes: p.includeNotes !== false,
            includeAi: !!p.includeAi,
            aiComments: p.aiComments,
            baseUrl: p.baseUrl || 'reader.html',
          });
          return { markdown: md, scope: p.scope || 'paper' };
        }
      );
    }

    // ---- 透镜 ----
    async function analyzeLens(filename, opts) {
      var o = opts || {};
      await init();
      var params = new URLSearchParams({
        mode: String(o.mode || 'contribution'),
        query: String(o.query || ''),
        depth: String(o.depth || 'quick'),
      });
      if (o.page != null) params.set('page', String(o.page));
      if (o.reanalyze) params.set('reanalyze', 'true');
      if (o.cachedOnly) params.set('cached_only', 'true');
      if (o.limit != null) params.set('limit', String(o.limit));
      var qs = params.toString();
      if (state.mode === 'server') {
        try {
          var r = await fetchJson('/reader22/paper/' + encodeURIComponent(filename) + '/lens?' + qs);
          return Object.assign({ _endpoint: '/reader22/lens' }, r);
        } catch (err) {
          if (!shouldFallback(err)) throw err;
        }
      }
      var fallbackRes = await fetchJson('/paper/' + encodeURIComponent(filename) + '/lens?' + new URLSearchParams({
        mode: String(o.mode || 'contribution'),
        query: String(o.query || ''),
      }).toString());
      return Object.assign({ _endpoint: '/paper/lens' }, fallbackRes);
    }

    // ---- 模型偏好 ----
    async function getModel() {
      await init();
      if (state.mode !== 'server') {
        return { mode: 'guest', current: 'default', available: false };
      }
      try {
        return await fetchJson('/reader22/model');
      } catch (err) {
        if (shouldFallback(err)) return { mode: 'guest', current: 'default', available: false };
        throw err;
      }
    }

    async function setModel(body) {
      await init();
      if (state.mode !== 'server') {
        throw new Error('访客模式仅使用默认阅读器配置');
      }
      var allowed = { profile: String(body.profile || 'default') };
      if (body.custom_base_url) allowed.custom_base_url = String(body.custom_base_url);
      if (body.custom_model) allowed.custom_model = String(body.custom_model);
      if (body.custom_api_key) allowed.custom_api_key = String(body.custom_api_key);
      return fetchJson('/reader22/model', { method: 'POST', body: allowed });
    }

    return {
      init: init,
      getState: function () { return Object.assign({}, state); },
      getDefaultBmStyle: getDefaultBmStyle,
      setDefaultBmStyle: setDefaultBmStyle,
      listFolders: listFolders,
      createFolder: createFolder,
      deleteFolder: deleteFolder,
      listCollection: listCollection,
      addCollection: addCollection,
      patchCollection: patchCollection,
      deleteCollection: deleteCollection,
      listBookmarks: listBookmarks,
      addBookmark: addBookmark,
      updateBookmark: updateBookmark,
      deleteBookmark: deleteBookmark,
      listAnnotations: listAnnotations,
      addAnnotation: addAnnotation,
      updateAnnotation: updateAnnotation,
      deleteAnnotation: deleteAnnotation,
      exportMarkdown: exportMarkdown,
      analyzeLens: analyzeLens,
      getModel: getModel,
      setModel: setModel,
    };
  }

  global.D22ReaderApi = {
    create: createApi,
    BM_STYLE_KEY: BM_STYLE_KEY,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
