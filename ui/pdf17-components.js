/* ==========================================================================
   PDF17 可复用前端组件与状态机（原型与正式页面共用，零第三方依赖）
   兼容浏览器全局 (window.PDF17Components) 与 Node CommonJS (module.exports)
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PDF17Components = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function escHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------
   * 1. 上传队列（多入口/文件夹批量、单项状态、取消/重试/恢复，不做复杂任务中心）
   * ------------------------------------------------------------------ */
  function UploadQueueStore() {
    this.items = [];
    this._seq = 0;
  }

  UploadQueueStore.prototype.enqueue = function (files, sourceEntry) {
    var list = Array.prototype.slice.call(files || []);
    var added = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i] || {};
      this._seq += 1;
      var item = {
        id: 'uq_' + this._seq,
        file: f,
        name: String(f.name || '未命名.pdf'),
        relativePath: String(f.webkitRelativePath || f.relativePath || f.name || ''),
        size: Number(f.size || 0),
        sourceEntry: sourceEntry || 'picker',
        state: 'queued', // queued | uploading | ocr_queued | done | failed | cancelled | rejected
        error: '',
        paperId: '',
        duplicate: null,
        abortController: null,
      };
      this.items.push(item);
      added.push(item);
    }
    return added;
  };

  UploadQueueStore.prototype.markRejected = function (id, reason) {
    var it = this._find(id);
    if (!it) return null;
    it.state = 'rejected';
    it.error = reason || '预检未通过';
    return it;
  };

  UploadQueueStore.prototype.startUpload = function (id, controller) {
    var it = this._find(id);
    if (!it || (it.state !== 'queued' && it.state !== 'failed')) return null;
    it.state = 'uploading';
    it.error = '';
    it.abortController = controller || null;
    return it;
  };

  UploadQueueStore.prototype.cancel = function (id) {
    var it = this._find(id);
    if (!it) return false;
    if (it.state !== 'queued' && it.state !== 'uploading') return false;
    if (it.abortController && typeof it.abortController.abort === 'function') {
      it.abortController.abort();
    }
    it.state = 'cancelled';
    it.error = '已由用户取消';
    it.abortController = null;
    return true;
  };

  UploadQueueStore.prototype.complete = function (id, resp) {
    var it = this._find(id);
    if (!it) return null;
    var r = resp || {};
    it.paperId = r.paper_id || '';
    it.duplicate = (r.duplicate && r.duplicate.hit) ? r.duplicate : null;
    it.state = r.ocr_queued ? 'ocr_queued' : 'done';
    it.abortController = null;
    return it;
  };

  UploadQueueStore.prototype.fail = function (id, message) {
    var it = this._find(id);
    if (!it) return null;
    if (it.state === 'cancelled') return it;
    it.state = 'failed';
    it.error = message || '上传失败';
    it.abortController = null;
    return it;
  };

  UploadQueueStore.prototype.retry = function (id) {
    var it = this._find(id);
    if (!it || (it.state !== 'failed' && it.state !== 'cancelled')) return null;
    it.state = 'queued';
    it.error = '';
    return it;
  };

  UploadQueueStore.prototype.summary = function () {
    var s = { total: this.items.length, queued: 0, uploading: 0, ocr_queued: 0, done: 0, failed: 0, cancelled: 0, rejected: 0 };
    this.items.forEach(function (it) { if (s[it.state] !== undefined) s[it.state] += 1; });
    return s;
  };

  UploadQueueStore.prototype._find = function (id) {
    for (var i = 0; i < this.items.length; i++) {
      if (this.items[i].id === id) return this.items[i];
    }
    return null;
  };

  /* ------------------------------------------------------------------
   * 2. 去重与多版本对比视图模型（选择前不毁旧版；v7 推荐新版；支持共存）
   * ------------------------------------------------------------------ */
  function buildDedupDecisionModel(uploadResp) {
    var r = uploadResp || {};
    var dup = r.duplicate || {};
    if (!dup.hit) return null;
    var newVer = r.version_label || '新版';
    var oldVer = dup.existing_version_label || '旧版';
    var modeMap = { text: '文字版', ocr: '扫描 OCR 版', hybrid: '混合版' };
    var newMode = modeMap[r.content_mode] || '未知';
    var oldMode = modeMap[dup.existing_content_mode] || '未知';
    var coexistReason = (r.content_mode && dup.existing_content_mode && r.content_mode !== dup.existing_content_mode)
      ? ('不同形态可共存（' + oldMode + ' + ' + newMode + '）')
      : '同论文多版本可同时保留（日常检索使用默认版，历史引用不漂移）';

    return {
      workId: r.work_id || '',
      newPaperId: r.paper_id || '',
      existingPaperId: dup.existing_paper_id || '',
      newVersion: newVer,
      existingVersion: oldVer,
      newModeLabel: newMode,
      existingModeLabel: oldMode,
      matchType: dup.match_type || 'similarity',
      reason: dup.reason || '检测到相同或高度相似文献',
      recommendedAction: dup.recommended_action || 'keep_new',
      coexistAllowed: dup.coexist_allowed !== false,
      coexistHint: coexistReason,
      oldPreservedUntilChosen: true,
      diffReady: false,
      aiSummaryReady: false,
    };
  }

  function renderDedupBannerHtml(model) {
    if (!model) return '';
    return [
      '<div class="p17-dedup-card" data-work-id="' + escHtml(model.workId) + '">',
      '  <div><strong>发现重复或同源版本</strong>：已有 <span class="p17-badge p17-badge-old">' + escHtml(model.existingVersion) + ' · ' + escHtml(model.existingModeLabel) + '</span>，新上传 <span class="p17-badge p17-badge-default">' + escHtml(model.newVersion) + ' · ' + escHtml(model.newModeLabel) + '</span></div>',
      '  <div class="p17-dedup-reason">' + escHtml(model.reason) + ' · ' + escHtml(model.coexistHint) + '</div>',
      '  <div class="p17-dedup-actions">',
      '    <button type="button" data-action="keep_new">保留新版（推荐 · 设为默认）</button>',
      '    <button type="button" data-action="keep_both">两版都留（共存）</button>',
      '    <button type="button" data-action="keep_old">仅保留旧版</button>',
      '    <button type="button" data-action="diff_versions">程序对比结构差异</button>',
      '    <button type="button" data-action="ai_diff_summary">AI 概括差异（按需）</button>',
      '  </div>',
      '</div>',
    ].join('\n');
  }

  /* ------------------------------------------------------------------
   * 3. 文献库列表/卡片状态、多维筛选、多项目引用、BibTeX 与 AI 分类确认队列
   * ------------------------------------------------------------------ */
  function LibraryViewState(initialPapers) {
    this.papers = Array.isArray(initialPapers) ? initialPapers.slice() : [];
    this.viewMode = 'list'; // list | card
    this.filters = { q: '', project: '', tag: '', favoriteOnly: false, progress: '', ocrState: '', inTrash: false };
    this.selectedIds = [];
    this.pendingClassifications = {}; // paperId -> { suggested_bucket, suggested_tags, reason, approved }
  }

  LibraryViewState.prototype.setViewMode = function (mode) {
    this.viewMode = mode === 'card' ? 'card' : 'list';
    return this.viewMode;
  };

  LibraryViewState.prototype.setFilter = function (patch) {
    Object.assign(this.filters, patch || {});
    return this.filteredPapers();
  };

  LibraryViewState.prototype.filteredPapers = function () {
    var f = this.filters;
    var q = String(f.q || '').trim().toLowerCase();
    return this.papers.filter(function (p) {
      if (Boolean(p.in_trash) !== Boolean(f.inTrash)) return false;
      if (f.favoriteOnly && !p.favorite) return false;
      if (f.progress && p.reading_progress !== f.progress) return false;
      if (f.ocrState && p.ocr_state !== f.ocrState) return false;
      if (f.project && (!Array.isArray(p.projects) || p.projects.indexOf(f.project) < 0)) return false;
      if (f.tag && (!Array.isArray(p.tags) || p.tags.indexOf(f.tag) < 0)) return false;
      if (q) {
        var hay = [p.title, (p.authors || []).join(' '), (p.tags || []).join(' '), p.version_label].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  };

  LibraryViewState.prototype.toggleSelect = function (paperId) {
    var idx = this.selectedIds.indexOf(paperId);
    if (idx >= 0) this.selectedIds.splice(idx, 1);
    else this.selectedIds.push(paperId);
    return this.selectedIds.slice();
  };

  LibraryViewState.prototype.attachToProject = function (paperId, projectName) {
    var name = String(projectName || '').trim();
    if (!name) return null;
    for (var i = 0; i < this.papers.length; i++) {
      if (this.papers[i].paper_id === paperId) {
        var projs = Array.isArray(this.papers[i].projects) ? this.papers[i].projects : [];
        if (projs.indexOf(name) < 0) projs.push(name);
        this.papers[i].projects = projs;
        return this.papers[i];
      }
    }
    return null;
  };

  LibraryViewState.prototype.stageAiSuggestions = function (suggestions) {
    var self = this;
    (suggestions || []).forEach(function (s) {
      if (!s || !s.paper_id) return;
      self.pendingClassifications[s.paper_id] = {
        paper_id: s.paper_id,
        suggested_bucket: s.suggested_bucket || '',
        suggested_tags: Array.isArray(s.suggested_tags) ? s.suggested_tags.slice() : [],
        reason: s.reason || '',
        approved: false,
      };
    });
    return this.pendingClassifications;
  };

  LibraryViewState.prototype.confirmAiSuggestion = function (paperId) {
    var item = this.pendingClassifications[paperId];
    if (!item) return null;
    item.approved = true;
    for (var i = 0; i < this.papers.length; i++) {
      if (this.papers[i].paper_id === paperId) {
        this.papers[i].bucket = item.suggested_bucket || this.papers[i].bucket;
        var merged = (this.papers[i].tags || []).slice();
        item.suggested_tags.forEach(function (t) { if (merged.indexOf(t) < 0) merged.push(t); });
        this.papers[i].tags = merged;
        return this.papers[i];
      }
    }
    return null;
  };

  LibraryViewState.prototype.exportSelectedBibtex = function () {
    var selected = this.papers.filter(function (p) { return this.selectedIds.indexOf(p.paper_id) >= 0; }, this);
    return selected.map(function (p) {
      var firstAuthor = ((p.authors && p.authors[0]) || 'Unknown').split(/\s+/).slice(-1)[0].replace(/[^a-zA-Z0-9]/g, '') || 'Paper';
      var yr = p.year || '2026';
      var key = firstAuthor + yr + '_' + String(p.paper_id || 'id').slice(0, 6);
      return [
        '@article{' + key + ',',
        '  title = {' + (p.title || p.filename || 'Untitled') + '},',
        '  author = {' + ((p.authors || []).join(' and ') || 'Unknown') + '},',
        '  year = {' + yr + '},',
        '  note = {version=' + (p.version_label || 'v1') + '}',
        '}',
      ].join('\n');
    }).join('\n\n');
  };

  /* ------------------------------------------------------------------
   * 4. 删除与本地 7 天回收站 / 公网二次确认状态机
   * ------------------------------------------------------------------ */
  function DeleteFlowController(runtime) {
    this.runtime = runtime === 'local' ? 'local' : 'public';
    this.pending = null;
  }

  DeleteFlowController.prototype.prepare = function (paper, ocrCachePreview) {
    var p = paper || {};
    var ocr = ocrCachePreview || { shared_by_others: false, clearable_bytes: 0 };
    var isLocal = this.runtime === 'local';
    this.pending = {
      paperId: p.paper_id || '',
      title: p.title || p.filename || '',
      projectCount: Array.isArray(p.projects) ? p.projects.length : 0,
      mode: isLocal ? 'trash' : 'permanent',
      retentionDays: isLocal ? 7 : 0,
      requiresDoubleConfirm: !isLocal,
      confirmStep: isLocal ? 1 : 0,
      sharedOcrProtected: Boolean(ocr.shared_by_others),
      clearOcrDefault: !ocr.shared_by_others,
    };
    return this.pending;
  };

  DeleteFlowController.prototype.advancePublicConfirm = function () {
    if (!this.pending) return false;
    this.pending.confirmStep += 1;
    return this.pending.confirmStep >= 2;
  };

  DeleteFlowController.prototype.canExecute = function () {
    if (!this.pending) return false;
    return this.pending.requiresDoubleConfirm ? this.pending.confirmStep >= 2 : this.pending.confirmStep >= 1;
  };

  return {
    escHtml: escHtml,
    UploadQueueStore: UploadQueueStore,
    buildDedupDecisionModel: buildDedupDecisionModel,
    renderDedupBannerHtml: renderDedupBannerHtml,
    LibraryViewState: LibraryViewState,
    DeleteFlowController: DeleteFlowController,
  };
});
