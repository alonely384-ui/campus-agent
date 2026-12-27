/* D22 guest/offline reading workspace (browser-local storage, no network). */
(function (global) {
  'use strict';
  const DEFAULT_FOLDER = '默认收藏';
  class WorkspaceError extends Error {
    constructor(code, message) { super(message || code); this.name = 'WorkspaceError'; this.code = code; }
  }
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const nowIso = () => new Date().toISOString();
  const newId = (prefix) => `${prefix}_${(global.crypto && global.crypto.randomUUID ? global.crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2))}`;
  function cleanFilename(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text || text.length > 240 || /[\\/:]/.test(text) || text === '.' || text === '..') throw new WorkspaceError('invalid_filename', '文件名无效');
    return text;
  }
  function cleanName(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text || text.length > 80 || /[\r\n\t]/.test(text)) throw new WorkspaceError('invalid_folder_name', '文件夹名称无效');
    return text;
  }
  function cleanPage(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) throw new WorkspaceError('invalid_page', '页码必须是正整数');
    return n;
  }
  function cleanOffset(value) {
    const n = Number(value == null ? 0 : value);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new WorkspaceError('invalid_offset', '页内位置必须在 0 到 1 之间');
    return Math.round(n * 1e6) / 1e6;
  }
  function cleanIds(values) {
    if (values == null) return [];
    if (!Array.isArray(values)) throw new WorkspaceError('invalid_ids', 'ids 必须是数组');
    return [...new Set(values.map((x) => String(x || '').trim()).filter(Boolean))];
  }
  function readerBacklink(filename, page, quote, baseUrl) {
    const base = baseUrl || 'reader.html';
    const params = [['paper', String(filename)], ['page', String(Math.max(1, Number(page) || 1))]];
    if (quote) params.push(['hl', '1'], ['q', String(quote).trim().slice(0, 400)]);
    const query = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    return `${base}${base.includes('?') ? '&' : '?'}${query}`;
  }
  function blockquote(text) {
    return String(text || '').split(/\r?\n/).map((line) => `> ${line}`).join('\n');
  }
  function renderReaderExportMarkdown(records, options) {
    const opts = options || {};
    const comments = opts.aiComments || {};
    const lines = ['# 阅读收集导出', ''];
    if (opts.label) lines.push(`- 范围：${opts.label}`);
    lines.push(`- 导出时间：${nowIso()}`, '- 说明：原文为逐字摘录；译文、备注与可选 AI 解读单独标注；出处链接可回到原文页。', '');
    if (!records.length) { lines.push('_当前范围没有可导出的收藏、书签或批注。_'); return lines.join('\n') + '\n'; }
    let currentFile = null;
    for (const rec of records) {
      const filename = String(rec.filename || '');
      const title = String(rec.paperTitle || rec.title || filename);
      if (filename !== currentFile) {
        currentFile = filename;
        lines.push(`## ${title.replace(/\s+/g, ' ')}`, `- 文件：\`${filename}\``, '');
      }
      if (rec.kind === 'item') {
        lines.push('### 收藏信息', '', `- 星标：${rec.starred ? '是' : '否'}`, `- 文件夹：${(rec.folderNames || []).join('、') || '未归入文件夹'}`, '');
        continue;
      }
      const page = Math.max(1, Number(rec.page) || 1);
      if (rec.kind === 'bookmark') {
        lines.push(`### 第 ${page} 页 · 书签（页内位置 ${Math.round((Number(rec.offset) || 0) * 100)}%）`, '');
        if (rec.title) lines.push(`- 标题：${String(rec.title).replace(/\s+/g, ' ')}`);
        lines.push(`- 出处：[打开 PDF 第 ${page} 页](${readerBacklink(filename, page, '', opts.baseUrl)})`);
        if (opts.includeNotes !== false && rec.note) lines.push('', '**备注**', '', String(rec.note).trim());
        lines.push('');
        continue;
      }
      lines.push(`### 第 ${page} 页 · 批注`, '', '**原文**', '', blockquote(rec.quote), '');
      lines.push(`- 出处：[打开 PDF 第 ${page} 页并定位原文](${readerBacklink(filename, page, rec.quote, opts.baseUrl)})`);
      if (opts.includeTranslation !== false && String(rec.translation || '').trim()) lines.push('', '**译文**', '', String(rec.translation).trim());
      if (opts.includeNotes !== false && String(rec.note || '').trim()) lines.push('', '**备注**', '', String(rec.note).trim());
      if (opts.includeAi && comments[rec.id]) lines.push('', '**AI 解读（可选，非原文，需结合原文核对）**', '', String(comments[rec.id]).trim());
      lines.push('');
    }
    return lines.join('\n').trimEnd() + '\n';
  }
  class ReaderWorkspace22 {
    constructor(options) {
      const opts = options || {};
      this.storage = opts.storage || (global.localStorage || null);
      if (!this.storage || typeof this.storage.getItem !== 'function') throw new WorkspaceError('storage_unavailable', '浏览器本地存储不可用');
      this.storageKey = opts.storageKey || 'hj.reader.workspace.v2';
      this.clock = typeof opts.clock === 'function' ? opts.clock : nowIso;
    }
    _load() {
      try {
        const parsed = JSON.parse(this.storage.getItem(this.storageKey) || '{}');
        return {
          folders: Array.isArray(parsed.folders) ? parsed.folders : [],
          items: Array.isArray(parsed.items) ? parsed.items : [],
          bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
          annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
        };
      } catch (_) { return { folders: [], items: [], bookmarks: [], annotations: [] }; }
    }
    _save(state) {
      try { this.storage.setItem(this.storageKey, JSON.stringify(state)); }
      catch (_) { throw new WorkspaceError('storage_quota', '浏览器存储空间不足，未保存'); }
    }
    _ensureDefaultFolder(state, now) {
      let folder = state.folders.find((f) => f.name === DEFAULT_FOLDER);
      if (!folder) { folder = { id: newId('fld'), name: DEFAULT_FOLDER, createdAt: now, updatedAt: now }; state.folders.push(folder); }
      return folder;
    }
    _folderNames(state, ids) { return (ids || []).map((id) => (state.folders.find((f) => f.id === id) || {}).name).filter(Boolean); }
    _itemPayload(state, item) { return { ...clone(item), folderIds: [...item.folderIds], folderNames: this._folderNames(state, item.folderIds) }; }
    createFolder(name) {
      const state = this._load(); const clean = cleanName(name); const found = state.folders.find((f) => f.name === clean);
      if (found) return clone(found);
      const row = { id: newId('fld'), name: clean, createdAt: this.clock(), updatedAt: this.clock() }; state.folders.push(row); this._save(state); return clone(row);
    }
    listFolders() {
      const state = this._load();
      return state.folders.map((f) => ({ ...clone(f), itemCount: state.items.filter((i) => i.folderIds.includes(f.id)).length }));
    }
    deleteFolder(folderId) {
      const state = this._load(); const id = String(folderId || ''); const idx = state.folders.findIndex((f) => f.id === id);
      if (idx < 0) throw new WorkspaceError('folder_not_found', '文件夹不存在');
      state.folders.splice(idx, 1); state.items.forEach((i) => { i.folderIds = i.folderIds.filter((x) => x !== id); }); this._save(state); return { id, deleted: true };
    }
    addToCollection(filename, options) {
      const opts = options || {}; const file = cleanFilename(filename); const state = this._load(); const now = this.clock();
      let folderIds = cleanIds(opts.folderIds); if (!folderIds.length) folderIds = [this._ensureDefaultFolder(state, now).id];
      for (const fid of folderIds) if (!state.folders.some((f) => f.id === fid)) throw new WorkspaceError('folder_not_found', '文件夹不存在');
      let item = state.items.find((i) => i.filename === file);
      if (!item) { item = { id: newId('item'), filename: file, title: String(opts.title || file).trim() || file, starred: opts.starred === undefined ? true : !!opts.starred, folderIds: [], createdAt: now, updatedAt: now }; state.items.push(item); }
      else { if (opts.title != null) item.title = String(opts.title).trim() || item.title; if (opts.starred != null) item.starred = !!opts.starred; item.updatedAt = now; }
      item.folderIds = [...new Set([...item.folderIds, ...folderIds])]; item.updatedAt = now; this._save(state); return this._itemPayload(state, item);
    }
    setItemFolders(filename, folderIds) {
      const file = cleanFilename(filename); const state = this._load(); const item = state.items.find((i) => i.filename === file);
      if (!item) throw new WorkspaceError('item_not_found', '收藏条目不存在');
      const wanted = cleanIds(folderIds); for (const fid of wanted) if (!state.folders.some((f) => f.id === fid)) throw new WorkspaceError('folder_not_found', '文件夹不存在');
      item.folderIds = wanted; item.updatedAt = this.clock(); this._save(state); return this._itemPayload(state, item);
    }
    setStar(filename, starred) {
      const file = cleanFilename(filename); const state = this._load(); const item = state.items.find((i) => i.filename === file);
      if (!item) throw new WorkspaceError('item_not_found', '收藏条目不存在'); item.starred = starred == null ? !item.starred : !!starred; item.updatedAt = this.clock(); this._save(state); return this._itemPayload(state, item);
    }
    removeFromCollection(filename, folderId) {
      const file = cleanFilename(filename); const state = this._load(); const idx = state.items.findIndex((i) => i.filename === file);
      if (idx < 0) throw new WorkspaceError('item_not_found', '收藏条目不存在');
      if (folderId) { state.items[idx].folderIds = state.items[idx].folderIds.filter((x) => x !== folderId); }
      else state.items.splice(idx, 1);
      this._save(state); return { filename: file, folderId: folderId || null, removed: true };
    }
    listCollection(options) {
      const opts = options || {}; const state = this._load(); let rows = state.items.slice();
      if (opts.folderId) rows = rows.filter((i) => i.folderIds.includes(opts.folderId));
      if (opts.starredOnly) rows = rows.filter((i) => i.starred);
      if (opts.filename) rows = rows.filter((i) => i.filename === opts.filename);
      rows.sort((a, b) => (Number(b.starred) - Number(a.starred)) || String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.filename.localeCompare(b.filename));
      return rows.map((r) => this._itemPayload(state, r));
    }
    addBookmark(filename, options) {
      const opts = options || {}; const file = cleanFilename(filename); const state = this._load(); const now = this.clock();
      const row = { id: newId('bmk'), filename: file, page: cleanPage(opts.page), offset: cleanOffset(opts.offset == null ? 0 : opts.offset), title: String(opts.title || '').trim(), note: String(opts.note || '').trim(), createdAt: now, updatedAt: now };
      state.bookmarks.push(row); this._save(state); return clone(row);
    }
    updateBookmark(id, patch) {
      const state = this._load(); const row = state.bookmarks.find((x) => x.id === id); if (!row) throw new WorkspaceError('bookmark_not_found', '书签不存在'); const p = patch || {};
      if (p.page != null) row.page = cleanPage(p.page); if (p.offset != null) row.offset = cleanOffset(p.offset); if (p.title != null) row.title = String(p.title).trim(); if (p.note != null) row.note = String(p.note).trim();
      row.updatedAt = this.clock(); this._save(state); return clone(row);
    }
    deleteBookmark(id) { const state = this._load(); const i = state.bookmarks.findIndex((x) => x.id === id); if (i < 0) throw new WorkspaceError('bookmark_not_found', '书签不存在'); state.bookmarks.splice(i, 1); this._save(state); return { id, deleted: true }; }
    listBookmarks(options) { const opts = options || {}; const state = this._load(); return state.bookmarks.filter((b) => !opts.filename || b.filename === opts.filename).sort((a, b) => a.filename.localeCompare(b.filename) || a.page - b.page || a.offset - b.offset).map(clone); }
    addAnnotation(filename, options) {
      const opts = options || {}; const file = cleanFilename(filename); const quote = String(opts.quote || '').trim(); if (!quote) throw new WorkspaceError('invalid_quote', '原文摘录不能为空');
      const state = this._load(); const now = this.clock();
      const row = { id: newId('ann'), filename: file, page: cleanPage(opts.page), quote, translation: String(opts.translation || '').trim(), note: String(opts.note || '').trim(), startOffset: opts.startOffset == null ? null : Number(opts.startOffset), endOffset: opts.endOffset == null ? null : Number(opts.endOffset), rects: Array.isArray(opts.rects) ? clone(opts.rects) : [], createdAt: now, updatedAt: now };
      state.annotations.push(row); this._save(state); return clone(row);
    }
    updateAnnotation(id, patch) {
      const state = this._load(); const row = state.annotations.find((x) => x.id === id); if (!row) throw new WorkspaceError('annotation_not_found', '批注不存在'); const p = patch || {};
      if (p.page != null) row.page = cleanPage(p.page); if (p.quote != null) { const q = String(p.quote).trim(); if (!q) throw new WorkspaceError('invalid_quote', '原文摘录不能为空'); row.quote = q; }
      if (p.translation != null) row.translation = String(p.translation).trim(); if (p.note != null) row.note = String(p.note).trim(); if (p.rects != null) row.rects = clone(p.rects);
      row.updatedAt = this.clock(); this._save(state); return clone(row);
    }
    deleteAnnotation(id) { const state = this._load(); const i = state.annotations.findIndex((x) => x.id === id); if (i < 0) throw new WorkspaceError('annotation_not_found', '批注不存在'); state.annotations.splice(i, 1); this._save(state); return { id, deleted: true }; }
    listAnnotations(options) { const opts = options || {}; const state = this._load(); return state.annotations.filter((a) => !opts.filename || a.filename === opts.filename).sort((a, b) => a.filename.localeCompare(b.filename) || a.page - b.page || String(a.createdAt).localeCompare(String(b.createdAt))).map(clone); }
    migrateLegacyNotes(options) {
      const opts = options || {};
      const legacyKey = String(opts.legacyKey || 'hj.paper.notes.v1');
      let raw;
      try { raw = JSON.parse(this.storage.getItem(legacyKey) || '[]'); }
      catch (_) { return { source: legacyKey, total: 0, added: 0, skipped: 0, invalid: 0, preserved: true, reason: 'unreadable_legacy_data' }; }
      const notes = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.notes) ? raw.notes : []);
      const state = this._load();
      const fingerprint = (file, page, text) => [file, page, text].join('\u0001');
      const seen = new Set(state.annotations.map((a) => fingerprint(String(a.filename || ''), Math.max(1, Number(a.page) || 1), String(a.quote || '').trim())));
      const legacyIds = new Set(state.annotations.map((a) => String(a.legacy_id || '').trim()).filter(Boolean));
      const legacyFps = new Set(state.annotations.map((a) => String(a.legacy_fp || '').trim()).filter(Boolean));
      const now = this.clock();
      let added = 0, skipped = 0, invalid = 0;
      for (const item of notes) {
        if (!item || typeof item !== 'object') { invalid += 1; continue; }
        const rawFile = String(item.file || item.filename || item.paper || item.source || '').replace(/^.*[\\/]/, '').trim();
        let file = '';
        try { file = cleanFilename(rawFile); } catch (_) { invalid += 1; continue; }
        const quote = String(item.text || item.quote || item.content || '').trim();
        if (!quote) { invalid += 1; continue; }
        const pageNumber = Number(item.page);
        const page = Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : 1;
        const legacyId = String(item.id || item.note_id || '').trim();
        const key = fingerprint(file, page, quote);
        const legacyFp = key;
        if (seen.has(key) || (legacyId && legacyIds.has(legacyId)) || legacyFps.has(legacyFp)) { skipped += 1; continue; }
        const row = {
          id: newId('ann'), filename: file, page, quote,
          translation: String(item.translation || item.trans || '').trim(),
          note: String(item.note || '').trim(),
          startOffset: item.startOffset == null ? null : Number(item.startOffset),
          endOffset: item.endOffset == null ? null : Number(item.endOffset),
          rects: Array.isArray(item.rects) ? clone(item.rects) : [],
          createdAt: String(item.createdAt || item.created_at || now), updatedAt: now,
          legacy_id: legacyId, legacy_title: String(item.title || '').trim(), legacy_source: legacyKey, legacy_fp: legacyFp
        };
        state.annotations.push(row);
        seen.add(key);
        if (legacyId) legacyIds.add(legacyId);
        if (legacyFp) legacyFps.add(legacyFp);
        added += 1;
      }
      if (added) this._save(state);
      return { source: legacyKey, total: notes.length, added, skipped, invalid, preserved: true };
    }
    exportMarkdown(scope, options) {
      const opts = options || {}; const state = this._load(); const key = String(scope || 'paper').toLowerCase(); let records = []; let label = '';
      const itemMap = new Map(state.items.map((i) => [i.filename, i]));
      const paperTitle = (file) => (itemMap.get(file) || {}).title || file;
      const itemRecord = (item) => ({ kind: 'item', id: item.id, filename: item.filename, title: item.title, paperTitle: item.title, starred: item.starred, folderIds: item.folderIds.slice(), folderNames: this._folderNames(state, item.folderIds), createdAt: item.createdAt });
      const bookmarkRecord = (b) => ({ ...clone(b), kind: 'bookmark', paperTitle: paperTitle(b.filename) });
      const annotationRecord = (a) => ({ ...clone(a), kind: 'annotation', paperTitle: paperTitle(a.filename) });
      if (key === 'paper') {
        const file = cleanFilename(opts.filename); const item = itemMap.get(file); if (item) records.push(itemRecord(item));
        records.push(...state.bookmarks.filter((b) => b.filename === file).map(bookmarkRecord), ...state.annotations.filter((a) => a.filename === file).map(annotationRecord)); label = `论文 \`${file}\``;
      } else if (key === 'folder') {
        const folder = state.folders.find((f) => f.id === opts.folderId); if (!folder) throw new WorkspaceError('folder_not_found', '文件夹不存在'); label = `文件夹「${folder.name}」`;
        const items = state.items.filter((i) => i.folderIds.includes(folder.id)); items.forEach((i) => records.push(itemRecord(i))); const files = new Set(items.map((i) => i.filename));
        records.push(...state.bookmarks.filter((b) => files.has(b.filename)).map(bookmarkRecord), ...state.annotations.filter((a) => files.has(a.filename)).map(annotationRecord));
      } else if (key === 'selection') {
        const ids = cleanIds(opts.ids); if (!ids.length) throw new WorkspaceError('ids_required', '选区不能为空'); label = `选区 ${ids.length} 项`;
        for (const id of ids) {
          const ann = state.annotations.find((x) => x.id === id); if (ann) { records.push(annotationRecord(ann)); continue; }
          const bm = state.bookmarks.find((x) => x.id === id); if (bm) { records.push(bookmarkRecord(bm)); continue; }
          const item = state.items.find((x) => x.id === id); if (item) { records.push(itemRecord(item)); continue; }
          throw new WorkspaceError('selection_not_found', '选区记录不存在');
        }
      } else throw new WorkspaceError('invalid_scope', 'scope 只能是 paper/folder/selection');
      if (key !== 'selection') { const order = { item: 0, bookmark: 1, annotation: 2 }; records.sort((a, b) => String(a.filename).localeCompare(String(b.filename)) || order[a.kind] - order[b.kind] || Number(a.page || 0) - Number(b.page || 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))); }
      return renderReaderExportMarkdown(records, { ...opts, label });
    }
  }
  const api = { ReaderWorkspace22, WorkspaceError, renderReaderExportMarkdown, readerBacklink };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.ReaderWorkspace22 = ReaderWorkspace22;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));