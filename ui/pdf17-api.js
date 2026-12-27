/* ==========================================================================
   PDF17 前端接口适配层、上传预检与权限边界引擎
   兼容浏览器全局 (window.PDF17Api) 与 Node CommonJS (module.exports)
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PDF17Api = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_LIMITS = {
    maxFileBytes: 100 * 1024 * 1024,
    maxBatchFiles: 50,
    allowedExts: ['.pdf'],
  };

  /**
   * 检查当前操作在给定身份与运行模式下的权限。
   * 规则：
   * - 游客禁止入库、删除、替换版本、写标签或分类；
   * - 公网未建立真实多租户隔离前，禁止匿名私人写入，只允许授权管理员/演示账号；
   * - 删除策略：本地默认进 7 天回收站，公网强制二次确认直接清理。
   */
  function evaluatePermission(action, ctx) {
    var c = ctx || {};
    var role = c.userRole || 'guest';
    var runtime = c.runtime || 'public';
    var writeActions = {
      upload: true,
      dedup_resolve: true,
      set_default_version: true,
      delete_paper: true,
      restore_trash: true,
      update_meta: true,
      batch_mutate: true,
      classify_apply: true,
      ocr_enhance_write: true,
      save_temp_material: true,
    };

    if (!writeActions[action]) {
      return { allowed: true, reason: '', deleteMode: runtime === 'local' ? 'trash' : 'permanent' };
    }
    if (runtime === 'local') {
      return {
        allowed: true,
        code: 'OK',
        reason: '',
        deleteMode: 'trash',
        requiresDoubleConfirm: false,
        tempMaterialTTLHours: null,
      };
    }
    if (role === 'guest') {
      return {
        allowed: false,
        code: 'GUEST_FORBIDDEN',
        reason: action === 'save_temp_material'
          ? '游客对话临时材料仅限本次会话浏览，登录后方可手动存入文献库。'
          : '游客模式仅支持只读浏览，请登录后再执行入库或管理操作。',
      };
    }
    if (role !== 'admin' && !c.hasUserIsolation) {
      return {
        allowed: false,
        code: 'PUBLIC_ISOLATION_REQUIRED',
        reason: '公网环境尚未开启独立用户空间隔离，当前仅允许管理员执行写入操作。',
      };
    }
    return {
      allowed: true,
      code: 'OK',
      reason: '',
      deleteMode: 'permanent',
      requiresDoubleConfirm: true,
      tempMaterialTTLHours: c.tempTTLHours || 24,
    };
  }

  /**
   * 从 PDF 头部样本（Uint8Array 或字符串）检查魔数与加密字典。
   */
  function inspectPdfHeaderBytes(bytesOrText) {
    if (!bytesOrText) return { validPdf: true, encrypted: false };
    var text = '';
    if (typeof bytesOrText === 'string') {
      text = bytesOrText;
    } else if (bytesOrText.length !== undefined) {
      for (var i = 0; i < Math.min(bytesOrText.length, 4096); i++) {
        text += String.fromCharCode(bytesOrText[i]);
      }
    }
    var validPdf = text.indexOf('%PDF-') === 0 || text.slice(0, 1024).indexOf('%PDF-') >= 0;
    var encrypted = /\/Encrypt\b/.test(text);
    return { validPdf: validPdf, encrypted: encrypted };
  }

  /**
   * 上传前批量预检：扩展名、空文件、体积、单批数量、魔数及加密状态。
   * 绝不因单个坏文件阻塞整批正常文件。
   */
  function preflightFiles(files, limits) {
    var cfg = Object.assign({}, DEFAULT_LIMITS, limits || {});
    var list = Array.prototype.slice.call(files || []);
    var accepted = [];
    var rejected = [];
    var warnings = [];

    for (var i = 0; i < list.length; i++) {
      var f = list[i] || {};
      var name = String(f.name || '未命名文件');
      var lower = name.toLowerCase();
      var size = Number(f.size || 0);
      var extOk = cfg.allowedExts.some(function (ext) { return lower.endsWith(ext); });

      if (i >= cfg.maxBatchFiles) {
        rejected.push({ file: f, name: name, code: 'BATCH_LIMIT', reason: '超出单批最多 ' + cfg.maxBatchFiles + ' 个文件限制' });
        continue;
      }
      if (!extOk) {
        rejected.push({ file: f, name: name, code: 'INVALID_EXT', reason: '仅支持 PDF 文件' });
        continue;
      }
      if (size <= 0) {
        rejected.push({ file: f, name: name, code: 'EMPTY_FILE', reason: '文件为空（0 字节）' });
        continue;
      }
      if (size > cfg.maxFileBytes) {
        rejected.push({ file: f, name: name, code: 'TOO_LARGE', reason: '超过单文件体积上限' });
        continue;
      }
      if (f.headerBytes !== undefined) {
        var probe = inspectPdfHeaderBytes(f.headerBytes);
        if (!probe.validPdf) {
          rejected.push({ file: f, name: name, code: 'INVALID_PDF_HEADER', reason: '文件头不是有效 PDF（缺少 %PDF-）' });
          continue;
        }
        if (probe.encrypted) {
          rejected.push({ file: f, name: name, code: 'ENCRYPTED_PDF', reason: '检测到加密 PDF，请先解除密码保护后再上传' });
          continue;
        }
      }
      if (size > 40 * 1024 * 1024) {
        warnings.push({ name: name, code: 'LARGE_PDF', reason: '文件较大，解析与入库耗时可能较长' });
      }
      accepted.push(f);
    }

    return { accepted: accepted, rejected: rejected, warnings: warnings };
  }

  function mapLibraryFilterToQuery(filters) {
    var f = filters || {};
    var query = {};
    if (f.q && String(f.q).trim()) query.q = String(f.q).trim();
    if (f.project && String(f.project).trim()) query.project = String(f.project).trim();
    if (f.tag && String(f.tag).trim()) query.tag = String(f.tag).trim();
    if (typeof f.favorite === 'boolean') {
      query.favorite = f.favorite;
    } else if (f.favoriteOnly === true) {
      query.favorite = true;
    }
    if (f.progress) query.progress = f.progress;
    if (f.ocrState) query.ocr_state = f.ocrState;
    if (f.sort) query.sort = f.sort;
    if (f.view) query.view = f.view;
    if (f.inTrash === true) query.in_trash = true;
    return query;
  }

  function normalizeMetaPatch(patch) {
    var p = patch || {};
    var out = {};
    if (p.favorite !== undefined) {
      if (typeof p.favorite !== 'boolean') {
        throw new TypeError('favorite 必须是布尔值 (boolean)');
      }
      out.favorite = p.favorite;
    }
    if (p.reading_progress !== undefined) {
      if (['unread', 'reading', 'done'].indexOf(p.reading_progress) < 0) {
        throw new TypeError('reading_progress 必须是 unread / reading / done');
      }
      out.reading_progress = p.reading_progress;
    }
    if (p.tags !== undefined) {
      if (!Array.isArray(p.tags)) throw new TypeError('tags 必须是字符串数组');
      out.tags = p.tags.map(function (x) { return String(x).trim(); }).filter(Boolean);
    }
    if (p.projects !== undefined) {
      if (!Array.isArray(p.projects)) throw new TypeError('projects 必须是字符串数组');
      out.projects = p.projects.map(function (x) { return String(x).trim(); }).filter(Boolean);
    }
    return out;
  }

  function normalizeHttpError(status, payload) {
    var detail = (payload && (payload.detail || payload.message)) || ('请求失败（HTTP ' + status + '）');
    var code = 'HTTP_' + status;
    if (status === 401) code = 'UNAUTHORIZED';
    else if (status === 403) code = 'FORBIDDEN';
    else if (status === 409) code = 'CONFLICT';
    else if (status === 413) code = 'PAYLOAD_TOO_LARGE';
    else if (status === 429) code = 'RATE_LIMITED';
    var err = new Error(detail);
    err.status = status;
    err.code = code;
    err.payload = payload || null;
    return err;
  }

  function createLibraryClient(fetchImpl, options) {
    var doFetch = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!doFetch) throw new Error('缺少 fetch 实现');
    var baseUrl = (options && options.baseUrl) || '';

    async function requestText(path, init) {
      var resp = await doFetch(baseUrl + path, init);
      var text = typeof resp.text === 'function' ? await resp.text() : '';
      if (!resp.ok) {
        var parsed = { detail: text };
        if (text) {
          try { parsed = JSON.parse(text); } catch (e) { parsed = { detail: text }; }
        }
        throw normalizeHttpError(resp.status, parsed);
      }
      return text;
    }

    async function requestJson(path, init) {
      var resp = await doFetch(baseUrl + path, init);
      var text = typeof resp.text === 'function' ? await resp.text() : '';
      var data = null;
      if (text) {
        try { data = JSON.parse(text); } catch (e) { data = { detail: text }; }
      } else if (typeof resp.json === 'function') {
        try { data = await resp.json(); } catch (e) { data = null; }
      }
      if (!resp.ok) throw normalizeHttpError(resp.status, data);
      return data;
    }

    return {
      getCapabilities: function () {
        return requestJson('/papers/capabilities');
      },
      uploadSingle: async function (formData, signal) {
        var file = formData && formData.get ? formData.get('file') : null;
        if (!file) throw new Error('请选择 PDF 文件');
        var headers = {
          'Content-Type': 'application/pdf',
          'X-Filename': encodeURIComponent(file.name || 'document.pdf'),
          'X-Workspace': (window.hjLogin && window.hjLogin.session) || ''
        };
        var resp = await fetch('/documents/upload', { method: 'POST', headers: headers, credentials: 'same-origin', cache: 'no-store', body: file, signal: signal });
        var text = await resp.text();
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (e) { data = { detail: text }; } }
        if (!resp.ok) throw normalizeHttpError(resp.status, data || {});
        return Object.assign({}, data || {}, { filename: file.name || 'document.pdf', paper_id: data && data.id, version_count: 1, is_default: true, duplicate: { hit: false } });
      },
      resolveDuplicate: function (body) {
        return requestJson('/papers/dedup/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      },
      listVersions: function (workId) {
        return requestJson('/papers/' + encodeURIComponent(workId) + '/versions');
      },
      setDefaultVersion: function (workId, paperId) {
        return requestJson('/papers/' + encodeURIComponent(workId) + '/versions/' + encodeURIComponent(paperId) + '/default', {
          method: 'POST',
        });
      },
      diffVersions: function (baseId, targetId) {
        return requestJson('/papers/versions/diff?base=' + encodeURIComponent(baseId) + '&target=' + encodeURIComponent(targetId));
      },
      summarizeVersionDiff: function (baseId, targetId) {
        return requestJson('/papers/versions/diff/summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base: baseId, target: targetId }),
        });
      },
      listLibrary: function (query) {
        var params = [];
        var q = query || {};
        Object.keys(q).forEach(function (k) {
          if (q[k] !== undefined && q[k] !== null && q[k] !== '') {
            params.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(q[k])));
          }
        });
        return requestJson('/papers/library' + (params.length ? '?' + params.join('&') : ''));
      },
      updateMeta: function (paperId, patch) {
        return requestJson('/papers/' + encodeURIComponent(paperId) + '/meta', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(normalizeMetaPatch(patch)),
        });
      },
      batchAction: function (payload) {
        return requestJson('/papers/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      },
      exportBibtex: function (paperIds) {
        return requestText('/papers/bibtex', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paper_ids: paperIds }),
        });
      },
      suggestClassification: function (paperIds) {
        return requestJson('/papers/classify/suggest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paper_ids: paperIds }),
        });
      },
      applyClassification: function (assignments) {
        return requestJson('/papers/classify/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assignments: assignments }),
        });
      },
      deletePaper: function (paperId, opts) {
        var o = opts || {};
        var mode = o.mode || 'permanent';
        var clearOcr = o.clearOcr === undefined ? '' : ('&clear_ocr=' + String(Boolean(o.clearOcr)));
        return requestJson('/papers/' + encodeURIComponent(paperId) + '?mode=' + encodeURIComponent(mode) + clearOcr, {
          method: 'DELETE',
        });
      },
      restoreFromTrash: function (paperId) {
        return requestJson('/papers/trash/' + encodeURIComponent(paperId) + '/restore', { method: 'POST' });
      },
    };
  }

  return {
    DEFAULT_LIMITS: DEFAULT_LIMITS,
    evaluatePermission: evaluatePermission,
    inspectPdfHeaderBytes: inspectPdfHeaderBytes,
    preflightFiles: preflightFiles,
    mapLibraryFilterToQuery: mapLibraryFilterToQuery,
    normalizeMetaPatch: normalizeMetaPatch,
    normalizeHttpError: normalizeHttpError,
    createLibraryClient: createLibraryClient,
  };
});
