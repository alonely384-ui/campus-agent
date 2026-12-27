/* 自动生成，请勿手改。执行 npm run build:fe 重新生成 */
(function (global) {
  'use strict';
  var factories = {
  "./pdf17-types": function (require, module, exports) {
"use strict";
/**
 * PDF17 文献库与版本管理前后端接口类型契约
 * 严格对齐 codex-dev（app/main.py, app/library.py, app/library_meta.py, app/versions.py）
 */
Object.defineProperty(exports, "__esModule", { value: true });

  },
  "./pdf17-api": function (require, module, exports) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_LIMITS = void 0;
exports.evaluatePermission = evaluatePermission;
exports.inspectPdfHeaderBytes = inspectPdfHeaderBytes;
exports.preflightFiles = preflightFiles;
exports.mapLibraryFilterToQuery = mapLibraryFilterToQuery;
exports.normalizeMetaPatch = normalizeMetaPatch;
exports.normalizeVersionDiff = normalizeVersionDiff;
exports.normalizeHttpError = normalizeHttpError;
exports.createLibraryClient = createLibraryClient;
exports.DEFAULT_LIMITS = {
    maxFileBytes: 100 * 1024 * 1024,
    maxBatchFiles: 50,
    allowedExts: ['.pdf'],
};
const WRITE_ACTIONS = new Set([
    'upload',
    'dedup_resolve',
    'set_default_version',
    'delete_paper',
    'restore_trash',
    'update_meta',
    'batch_mutate',
    'classify_apply',
    'ocr_enhance_write',
    'save_temp_material',
]);
function evaluatePermission(action, ctx) {
    const c = ctx || {};
    const role = c.userRole || 'guest';
    const runtime = c.runtime || 'public';
    if (!WRITE_ACTIONS.has(action)) {
        return { allowed: true, code: 'OK', reason: '', deleteMode: runtime === 'local' ? 'trash' : 'permanent' };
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
        tempMaterialTTLHours: c.tempTTLHours ?? 24,
    };
}
function inspectPdfHeaderBytes(bytesOrText) {
    if (!bytesOrText)
        return { validPdf: true, encrypted: false };
    let text = '';
    if (typeof bytesOrText === 'string') {
        text = bytesOrText;
    }
    else {
        const limit = Math.min(bytesOrText.length, 4096);
        for (let i = 0; i < limit; i++) {
            const byte = bytesOrText[i];
            if (byte !== undefined)
                text += String.fromCharCode(byte);
        }
    }
    const validPdf = text.indexOf('%PDF-') === 0 || text.slice(0, 1024).indexOf('%PDF-') >= 0;
    const encrypted = /\/Encrypt\b/.test(text);
    return { validPdf, encrypted };
}
function preflightFiles(files, limits) {
    const cfg = {
        maxFileBytes: limits?.maxFileBytes ?? exports.DEFAULT_LIMITS.maxFileBytes,
        maxBatchFiles: limits?.maxBatchFiles ?? exports.DEFAULT_LIMITS.maxBatchFiles,
        allowedExts: limits?.allowedExts ?? exports.DEFAULT_LIMITS.allowedExts,
    };
    const list = Array.isArray(files) ? files : [];
    const accepted = [];
    const rejected = [];
    const warnings = [];
    for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (!f)
            continue;
        const name = String(f.name || '未命名文件');
        const lower = name.toLowerCase();
        const size = Number(f.size || 0);
        const extOk = cfg.allowedExts.some((ext) => lower.endsWith(ext));
        if (i >= cfg.maxBatchFiles) {
            rejected.push({ file: f, name, code: 'BATCH_LIMIT', reason: `超出单批最多 ${cfg.maxBatchFiles} 个文件限制` });
            continue;
        }
        if (!extOk) {
            rejected.push({ file: f, name, code: 'INVALID_EXT', reason: '仅支持 PDF 文件' });
            continue;
        }
        if (size <= 0) {
            rejected.push({ file: f, name, code: 'EMPTY_FILE', reason: '文件为空（0 字节）' });
            continue;
        }
        if (size > cfg.maxFileBytes) {
            rejected.push({ file: f, name, code: 'TOO_LARGE', reason: '超过单文件体积上限' });
            continue;
        }
        if (f.headerBytes !== undefined) {
            const probe = inspectPdfHeaderBytes(f.headerBytes);
            if (!probe.validPdf) {
                rejected.push({ file: f, name, code: 'INVALID_PDF_HEADER', reason: '文件头不是有效 PDF（缺少 %PDF-）' });
                continue;
            }
            if (probe.encrypted) {
                rejected.push({ file: f, name, code: 'ENCRYPTED_PDF', reason: '检测到加密 PDF，请先解除密码保护后再上传' });
                continue;
            }
        }
        if (size > 40 * 1024 * 1024) {
            warnings.push({ name, code: 'LARGE_PDF', reason: '文件较大，解析与入库耗时可能较长' });
        }
        accepted.push(f);
    }
    return { accepted, rejected, warnings };
}
/**
 * 严格映射前端筛选状态到 codex-dev GET /papers/library 查询参数：
 * - UI 侧 favoriteOnly === true -> favorite: true
 * - UI 侧 favoriteOnly === false -> 省略 favorite，避免把 false 当成"只看未收藏"
 */
function mapLibraryFilterToQuery(filters) {
    const f = filters || {};
    const query = {};
    if (f.q && f.q.trim())
        query.q = f.q.trim();
    if (f.project && f.project.trim())
        query.project = f.project.trim();
    if (f.tag && f.tag.trim())
        query.tag = f.tag.trim();
    if (typeof f.favorite === 'boolean') {
        query.favorite = f.favorite;
    }
    else if (f.favoriteOnly === true) {
        query.favorite = true;
    }
    if (f.progress)
        query.progress = f.progress;
    if (f.ocrState)
        query.ocr_state = f.ocrState;
    if (f.sort)
        query.sort = f.sort;
    if (f.view)
        query.view = f.view;
    if (f.inTrash === true)
        query.in_trash = true;
    return query;
}
/**
 * 校验 PATCH /papers/{id}/meta 载荷：
 * 对齐 codex-dev app/library_meta.py:152，favorite 必须是严格布尔值。
 */
function normalizeMetaPatch(patch) {
    const out = {};
    if (patch.favorite !== undefined) {
        if (typeof patch.favorite !== 'boolean') {
            throw new TypeError('favorite 必须是布尔值 (boolean)');
        }
        out.favorite = patch.favorite;
    }
    if (patch.reading_progress !== undefined) {
        if (!['unread', 'reading', 'done'].includes(patch.reading_progress)) {
            throw new TypeError('reading_progress 必须是 unread / reading / done');
        }
        out.reading_progress = patch.reading_progress;
    }
    if (patch.tags !== undefined) {
        if (!Array.isArray(patch.tags))
            throw new TypeError('tags 必须是字符串数组');
        out.tags = patch.tags.map((x) => String(x).trim()).filter(Boolean);
    }
    if (patch.projects !== undefined) {
        if (!Array.isArray(patch.projects))
            throw new TypeError('projects 必须是字符串数组');
        out.projects = patch.projects.map((x) => String(x).trim()).filter(Boolean);
    }
    return out;
}
function normalizeVersionDiff(raw) {
    const base = raw?.base;
    const target = raw?.target;
    return {
        workId: String(raw?.work_id || ''),
        basePaperId: String(base?.paper_id || ''),
        targetPaperId: String(target?.paper_id || ''),
        baseVersion: String(base?.version_label || '旧版'),
        targetVersion: String(target?.version_label || '新版'),
        changed: Boolean(raw?.changed),
        countsDelta: (raw?.counts && raw.counts.delta) || {},
        sectionsAdded: Array.isArray(raw?.sections?.added) ? raw.sections.added : [],
        sectionsRemoved: Array.isArray(raw?.sections?.removed) ? raw.sections.removed : [],
        sectionsChanged: Array.isArray(raw?.sections?.changed) ? raw.sections.changed : [],
        abstractChanged: Boolean(raw?.abstract?.changed),
        abstractBasePreview: String(raw?.abstract?.base_preview || ''),
        abstractTargetPreview: String(raw?.abstract?.target_preview || ''),
    };
}
function normalizeHttpError(status, payload) {
    const p = payload && typeof payload === 'object' ? payload : null;
    const detail = String((p && (p.detail || p.message)) || `请求失败（HTTP ${status}）`);
    let code = `HTTP_${status}`;
    if (status === 401)
        code = 'UNAUTHORIZED';
    else if (status === 403)
        code = 'FORBIDDEN';
    else if (status === 409)
        code = 'CONFLICT';
    else if (status === 413)
        code = 'PAYLOAD_TOO_LARGE';
    else if (status === 429)
        code = 'RATE_LIMITED';
    const err = new Error(detail);
    err.status = status;
    err.code = code;
    err.payload = payload || null;
    return err;
}
function createLibraryClient(fetchImpl, options) {
    const baseUrl = options?.baseUrl || '';
    async function requestText(path, init) {
        const resp = await fetchImpl(baseUrl + path, init);
        const text = typeof resp.text === 'function' ? await resp.text() : '';
        if (!resp.ok) {
            let parsed = { detail: text };
            if (text) {
                try {
                    parsed = JSON.parse(text);
                }
                catch {
                    parsed = { detail: text };
                }
            }
            throw normalizeHttpError(resp.status, parsed);
        }
        return text;
    }
    async function requestJson(path, init) {
        const resp = await fetchImpl(baseUrl + path, init);
        const text = typeof resp.text === 'function' ? await resp.text() : '';
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            }
            catch {
                data = { detail: text };
            }
        }
        else if (typeof resp.json === 'function') {
            try {
                data = await resp.json();
            }
            catch {
                data = null;
            }
        }
        if (!resp.ok)
            throw normalizeHttpError(resp.status, data);
        return data;
    }
    return {
        getCapabilities() {
            return requestJson('/papers/capabilities');
        },
        async uploadSingle(formData, signal) {
            const file = formData && formData.get ? formData.get('file') : null;
            if (!file) throw new Error('请选择 PDF 文件');
            const headers = {
                'Content-Type': 'application/pdf',
                'X-Filename': encodeURIComponent(file.name || 'document.pdf'),
                'X-Workspace': (window.hjLogin && window.hjLogin.session) || '',
            };
            const resp = await fetchImpl(baseUrl + '/documents/upload', { method: 'POST', headers, credentials: 'same-origin', cache: 'no-store', body: file, signal });
            const text = typeof resp.text === 'function' ? await resp.text() : '';
            let data = null;
            if (text) { try { data = JSON.parse(text); } catch { data = { detail: text }; } }
            if (!resp.ok) throw normalizeHttpError(resp.status, data || {});
            return Object.assign({}, data || {}, { filename: file.name || 'document.pdf', paper_id: data && data.id, version_count: 1, is_default: true, duplicate: { hit: false } });
        },
        resolveDuplicate(body) {
            return requestJson('/papers/dedup/resolve', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
        },
        listVersions(workId) {
            return requestJson(`/papers/${encodeURIComponent(workId)}/versions`);
        },
        setDefaultVersion(workId, paperId) {
            return requestJson(`/papers/${encodeURIComponent(workId)}/versions/${encodeURIComponent(paperId)}/default`, { method: 'POST' });
        },
        diffVersions(baseId, targetId, workId) {
            const prefix = workId ? `/papers/${encodeURIComponent(workId)}/versions/diff` : '/papers/versions/diff';
            return requestJson(`${prefix}?base=${encodeURIComponent(baseId)}&target=${encodeURIComponent(targetId)}`);
        },
        summarizeVersionDiff(baseId, targetId, workId) {
            const path = workId ? `/papers/${encodeURIComponent(workId)}/versions/diff/summary` : '/papers/versions/diff/summary';
            return requestJson(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ base: baseId, target: targetId }),
            });
        },
        listLibrary(query) {
            const params = [];
            const q = query || {};
            Object.keys(q).forEach((k) => {
                const v = q[k];
                if (v !== undefined && v !== null && v !== '') {
                    params.push(`${encodeURIComponent(String(k))}=${encodeURIComponent(String(v))}`);
                }
            });
            return requestJson(`/papers/library${params.length ? '?' + params.join('&') : ''}`);
        },
        listTrash() {
            return requestJson('/papers/trash');
        },
        updateMeta(paperId, patch) {
            const safePatch = normalizeMetaPatch(patch);
            return requestJson(`/papers/${encodeURIComponent(paperId)}/meta`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(safePatch),
            });
        },
        batchAction(payload) {
            return requestJson('/papers/batch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
        },
        exportBibtex(paperIds) {
            return requestText('/papers/bibtex', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ paper_ids: paperIds }),
            });
        },
        suggestClassification(paperIds) {
            return requestJson('/papers/classify/suggest', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ paper_ids: paperIds }),
            });
        },
        applyClassification(assignments) {
            return requestJson('/papers/classify/apply', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ assignments }),
            });
        },
        deletePaper(paperId, opts) {
            const o = opts || {};
            const mode = o.mode || 'permanent';
            const clearOcr = o.clearOcr === undefined ? '' : `&clear_ocr=${String(Boolean(o.clearOcr))}`;
            return requestJson(`/papers/${encodeURIComponent(paperId)}?mode=${encodeURIComponent(mode)}${clearOcr}`, {
                method: 'DELETE',
            });
        },
        restoreFromTrash(paperId) {
            return requestJson(`/papers/trash/${encodeURIComponent(paperId)}/restore`, { method: 'POST' });
        },
    };
}

  },
  "./pdf17-components": function (require, module, exports) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DeleteFlowController = exports.LibraryViewState = exports.UploadQueueStore = void 0;
exports.escHtml = escHtml;
exports.buildDedupDecisionModel = buildDedupDecisionModel;
exports.renderDedupBannerHtml = renderDedupBannerHtml;
const pdf17_api_1 = require("./pdf17-api");
function escHtml(val) {
    return String(val == null ? '' : val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
class UploadQueueStore {
    constructor() {
        this.items = [];
        this.seq = 0;
    }
    enqueue(files, sourceEntry = 'picker') {
        const added = [];
        for (const f of files || []) {
            this.seq += 1;
            const item = {
                id: `uq_${this.seq}`,
                file: f,
                name: String(f.name || '未命名.pdf'),
                relativePath: String(f.webkitRelativePath || f.relativePath || f.name || ''),
                size: Number(f.size || 0),
                sourceEntry,
                state: 'queued',
                error: '',
                paperId: '',
                duplicate: null,
                abortController: null,
            };
            this.items.push(item);
            added.push(item);
        }
        return added;
    }
    markRejected(id, reason) {
        const it = this.find(id);
        if (!it)
            return null;
        it.state = 'rejected';
        it.error = reason || '预检未通过';
        return it;
    }
    startUpload(id, controller) {
        const it = this.find(id);
        if (!it || (it.state !== 'queued' && it.state !== 'failed'))
            return null;
        it.state = 'uploading';
        it.error = '';
        it.abortController = controller || null;
        return it;
    }
    cancel(id) {
        const it = this.find(id);
        if (!it || (it.state !== 'queued' && it.state !== 'uploading'))
            return false;
        if (it.abortController && typeof it.abortController.abort === 'function') {
            it.abortController.abort();
        }
        it.state = 'cancelled';
        it.error = '已由用户取消';
        it.abortController = null;
        return true;
    }
    complete(id, resp) {
        const it = this.find(id);
        if (!it)
            return null;
        const r = resp || {};
        it.paperId = r.paper_id || '';
        it.duplicate = r.duplicate && r.duplicate.hit ? r.duplicate : null;
        it.state = r.ocr_queued ? 'ocr_queued' : 'done';
        it.abortController = null;
        return it;
    }
    fail(id, message) {
        const it = this.find(id);
        if (!it)
            return null;
        if (it.state === 'cancelled')
            return it;
        it.state = 'failed';
        it.error = message || '上传失败';
        it.abortController = null;
        return it;
    }
    retry(id) {
        const it = this.find(id);
        if (!it || (it.state !== 'failed' && it.state !== 'cancelled'))
            return null;
        it.state = 'queued';
        it.error = '';
        return it;
    }
    summary() {
        const s = {
            total: this.items.length,
            queued: 0,
            uploading: 0,
            ocr_queued: 0,
            done: 0,
            failed: 0,
            cancelled: 0,
            rejected: 0,
        };
        for (const it of this.items)
            s[it.state] += 1;
        return s;
    }
    find(id) {
        return this.items.find((it) => it.id === id) || null;
    }
}
exports.UploadQueueStore = UploadQueueStore;
const MODE_LABELS = {
    text: '文字版',
    ocr: '扫描 OCR 版',
    hybrid: '混合版',
};
function buildDedupDecisionModel(uploadResp) {
    const r = uploadResp || {};
    const dup = r.duplicate;
    if (!dup || !dup.hit)
        return null;
    const newVer = r.version_label || '新版';
    const oldVer = dup.existing_version_label || '旧版';
    const newMode = (r.content_mode && MODE_LABELS[r.content_mode]) || '未知';
    const oldMode = (dup.existing_content_mode && MODE_LABELS[dup.existing_content_mode]) || '未知';
    const coexistHint = r.content_mode && dup.existing_content_mode && r.content_mode !== dup.existing_content_mode
        ? `不同形态可共存（${oldMode} + ${newMode}）`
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
        coexistHint,
        oldPreservedUntilChosen: true,
        canSwitchDefault: Boolean(r.paper_id && dup.existing_paper_id && r.paper_id !== dup.existing_paper_id),
        defaultVersionLabel: r.is_default ? newVer : oldVer,
        diffReady: false,
        aiSummaryReady: false,
    };
}
function renderDedupBannerHtml(model) {
    if (!model)
        return '';
    return [
        `<div class="p17-dedup-card" data-work-id="${escHtml(model.workId)}">`,
        `  <div><strong>发现重复或同源版本</strong>：已有 <span class="p17-badge p17-badge-old">${escHtml(model.existingVersion)} · ${escHtml(model.existingModeLabel)}</span>，新上传 <span class="p17-badge p17-badge-default">${escHtml(model.newVersion)} · ${escHtml(model.newModeLabel)}</span></div>`,
        `  <div class="p17-dedup-reason">${escHtml(model.reason)} · ${escHtml(model.coexistHint)} · 当前默认检索：<strong class="p17-default-ver-label">${escHtml(model.defaultVersionLabel)}</strong></div>`,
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
class LibraryViewState {
    constructor(initialPapers = []) {
        this.viewMode = 'list';
        this.filters = {
            q: '',
            project: '',
            tag: '',
            favoriteOnly: false,
            progress: '',
            ocrState: '',
            inTrash: false,
        };
        this.selectedIds = [];
        this.pendingClassifications = {};
        this.papers = initialPapers.slice();
    }
    setViewMode(mode) {
        this.viewMode = mode === 'card' ? 'card' : 'list';
        return this.viewMode;
    }
    setFilter(patch) {
        Object.assign(this.filters, patch || {});
        return this.filteredPapers();
    }
    toApiQuery() {
        return (0, pdf17_api_1.mapLibraryFilterToQuery)({ ...this.filters, view: this.viewMode });
    }
    filteredPapers() {
        const f = this.filters;
        const q = f.q.trim().toLowerCase();
        return this.papers.filter((p) => {
            if (Boolean(p.in_trash) !== Boolean(f.inTrash))
                return false;
            if (f.favoriteOnly && !p.favorite)
                return false;
            if (f.progress && p.reading_progress !== f.progress)
                return false;
            if (f.ocrState && p.ocr_state !== f.ocrState)
                return false;
            if (f.project && (!Array.isArray(p.projects) || !p.projects.includes(f.project)))
                return false;
            if (f.tag && (!Array.isArray(p.tags) || !p.tags.includes(f.tag)))
                return false;
            if (q) {
                const hay = [p.title, ...(p.authors || []), ...(p.tags || []), p.version_label].join(' ').toLowerCase();
                if (!hay.includes(q))
                    return false;
            }
            return true;
        });
    }
    toggleSelect(paperId) {
        const idx = this.selectedIds.indexOf(paperId);
        if (idx >= 0)
            this.selectedIds.splice(idx, 1);
        else
            this.selectedIds.push(paperId);
        return this.selectedIds.slice();
    }
    attachToProject(paperId, projectName) {
        const name = projectName.trim();
        if (!name)
            return null;
        const p = this.papers.find((item) => item.paper_id === paperId);
        if (!p)
            return null;
        if (!Array.isArray(p.projects))
            p.projects = [];
        if (!p.projects.includes(name))
            p.projects.push(name);
        return p;
    }
    /**
     * 轻量项目集合跨功能范围传递：返回指定项目关联的文献 paper_id 与文件名（用于问答/图谱/写作范围传入）。
     */
    getProjectPaperScope(projectName) {
        const name = projectName.trim();
        const matched = this.papers.filter((p) => !p.in_trash && Array.isArray(p.projects) && p.projects.includes(name));
        return {
            project: name,
            paperIds: matched.map((p) => p.paper_id),
            filenames: matched.map((p) => p.filename),
        };
    }
    stageAiSuggestions(suggestions) {
        for (const s of suggestions || []) {
            if (!s || !s.paper_id)
                continue;
            this.pendingClassifications[s.paper_id] = {
                paper_id: s.paper_id,
                suggested_bucket: s.suggested_bucket || '',
                suggested_tags: Array.isArray(s.suggested_tags) ? s.suggested_tags.slice() : [],
                reason: s.reason || '',
                approved: false,
            };
        }
        return this.pendingClassifications;
    }
    confirmAiSuggestion(paperId) {
        const item = this.pendingClassifications[paperId];
        if (!item)
            return null;
        item.approved = true;
        const p = this.papers.find((row) => row.paper_id === paperId);
        if (!p)
            return null;
        if (item.suggested_bucket)
            p.bucket = item.suggested_bucket;
        const merged = (p.tags || []).slice();
        for (const t of item.suggested_tags) {
            if (!merged.includes(t))
                merged.push(t);
        }
        p.tags = merged;
        return p;
    }
    exportSelectedBibtex() {
        const selected = this.papers.filter((p) => this.selectedIds.includes(p.paper_id));
        return selected
            .map((p) => {
            const firstAuthorParts = ((p.authors && p.authors[0]) || 'Unknown').split(/\s+/);
            const lastWord = (firstAuthorParts[firstAuthorParts.length - 1] || 'Paper').replace(/[^a-zA-Z0-9]/g, '') || 'Paper';
            const yr = p.year || '2026';
            const key = `${lastWord}${yr}_${String(p.paper_id || 'id').slice(0, 6)}`;
            return [
                `@article{${key},`,
                `  title = {${p.title || p.filename || 'Untitled'}},`,
                `  author = {${(p.authors || []).join(' and ') || 'Unknown'}},`,
                `  year = {${yr}},`,
                `  note = {version=${p.version_label || 'v1'}}`,
                '}',
            ].join('\n');
        })
            .join('\n\n');
    }
}
exports.LibraryViewState = LibraryViewState;
class DeleteFlowController {
    constructor(runtime = 'public') {
        this.pending = null;
        this.runtime = runtime === 'local' ? 'local' : 'public';
    }
    prepare(paper, ocrCachePreview) {
        const p = paper || {};
        const ocr = ocrCachePreview || { shared_by_others: false };
        const isLocal = this.runtime === 'local';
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
    }
    advancePublicConfirm() {
        if (!this.pending)
            return false;
        this.pending.confirmStep += 1;
        return this.pending.confirmStep >= 2;
    }
    canExecute() {
        if (!this.pending)
            return false;
        return this.pending.requiresDoubleConfirm ? this.pending.confirmStep >= 2 : this.pending.confirmStep >= 1;
    }
}
exports.DeleteFlowController = DeleteFlowController;

  },
  "./pdf17-account": function (require, module, exports) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatRoleLabel = formatRoleLabel;
exports.formatQuotaSummary = formatQuotaSummary;
exports.createAccountClient = createAccountClient;
const pdf17_api_1 = require("./pdf17-api");
function formatRoleLabel(role) {
    const labels = {
        guest: '访客',
        registered: '注册用户',
        judge: '评委',
        admin: '管理员',
        user: '注册用户',
    };
    return labels[role] || '访客';
}
function formatQuotaSummary(session) {
    if (!session || !session.has_session || !session.quota) {
        return '未建立会话 · 登录后可使用个人隔离库与临时材料';
    }
    const q = session.quota;
    const fmt = (b) => (b.personal_exempt ? '免个人限额' : `${b.personal_remaining}/${b.personal_limit ?? 0} 次`);
    const base = `今日剩余：普通 ${fmt(q.normal)} · 深度 ${fmt(q.deep)}（受全站预算上限约束：普通 ${q.normal.global_remaining}/${q.normal.global_limit}，深度 ${q.deep.global_remaining}/${q.deep.global_limit}）`;
    if (!session.authenticated) {
        return `${base} · 访客仅限问答，不能上传或入库`;
    }
    return base;
}
function createAccountClient(fetchImpl, options) {
    const base = (options?.baseUrl || '') + '/account18';
    let csrfToken = null;
    async function req(path, method = 'GET', body) {
        const headers = {};
        if (method !== 'GET' && csrfToken) {
            headers['X-CSRF-Token'] = csrfToken;
        }
        let payloadBody;
        if (body instanceof FormData) {
            payloadBody = body;
        }
        else if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            payloadBody = JSON.stringify(body);
        }
        const resp = await fetchImpl(base + path, {
            method,
            headers,
            credentials: 'same-origin',
            cache: 'no-store',
            body: payloadBody,
        });
        const text = typeof resp.text === 'function' ? await resp.text() : '';
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            }
            catch {
                data = { detail: text };
            }
        }
        else if (typeof resp.json === 'function') {
            try {
                data = await resp.json();
            }
            catch {
                data = null;
            }
        }
        if (!resp.ok) {
            if (resp.status === 401)
                csrfToken = null;
            throw (0, pdf17_api_1.normalizeHttpError)(resp.status, data);
        }
        if (data && typeof data === 'object' && 'csrf_token' in data) {
            const tok = data.csrf_token;
            csrfToken = typeof tok === 'string' && tok ? tok : null;
        }
        return data;
    }
    return {
        getCsrfToken() {
            return csrfToken;
        },
        clearCsrfToken() {
            csrfToken = null;
        },
        async probeMe() {
            try {
                const session = await req('/me');
                return { available: true, session };
            }
            catch (err) {
                const status = err?.status;
                if (status === 404) {
                    return { available: false, session: null };
                }
                throw err;
            }
        },
        me() {
            return req('/me');
        },
        register(username, password) {
            return req('/register', 'POST', { username, password });
        },
        login(username, password) {
            return req('/login', 'POST', { username, password });
        },
        guest() {
            return req('/guest', 'POST');
        },
        async logout() {
            const out = await req('/logout', 'POST');
            csrfToken = null;
            return out;
        },
        listLibrary(query) {
            const params = [];
            const q = query || {};
            if (q.q && q.q.trim())
                params.push(`q=${encodeURIComponent(q.q.trim())}`);
            if (typeof q.favorite === 'boolean')
                params.push(`favorite=${String(q.favorite)}`);
            if (q.project && q.project.trim())
                params.push(`project=${encodeURIComponent(q.project.trim())}`);
            if (q.tag && q.tag.trim())
                params.push(`tag=${encodeURIComponent(q.tag.trim())}`);
            if (q.progress && q.progress.trim())
                params.push(`progress=${encodeURIComponent(q.progress.trim())}`);
            return req(`/library${params.length ? '?' + params.join('&') : ''}`);
        },
        listTemporary() {
            return req('/temporary');
        },
        uploadTemporary(formData) {
            return req('/temporary/upload', 'POST', formData);
        },
        uploadPersonal(formData) {
            return req('/library/upload', 'POST', formData);
        },
        ingestTemporary(temporaryId, meta) {
            const body = { temporary_id: temporaryId };
            if (meta) {
                Object.assign(body, (0, pdf17_api_1.normalizeMetaPatch)(meta));
            }
            return req('/library/ingest', 'POST', body);
        },
        updatePersonalMeta(documentId, patch) {
            return req(`/library/${encodeURIComponent(documentId)}/meta`, 'PATCH', (0, pdf17_api_1.normalizeMetaPatch)(patch));
        },
        deletePersonal(documentId) {
            return req(`/library/${encodeURIComponent(documentId)}`, 'DELETE');
        },
        listProjects() {
            return req('/projects');
        },
        downloadUrl(documentId) {
            return `${base}/library/${encodeURIComponent(documentId)}/download`;
        },
    };
}

  },
  "./r14-types": function (require, module, exports) {
"use strict";
/**
 * R14（1.4 文献发现）前后端接口类型契约
 * 严格对齐 codex/dev/R14/HTTP.md (v1)
 */
Object.defineProperty(exports, "__esModule", { value: true });

  },
  "./r14-api": function (require, module, exports) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveInterestScopeKey = resolveInterestScopeKey;
exports.clearLegacyGlobalInterest = clearLegacyGlobalInterest;
exports.evaluatePublicDownloadPermission = evaluatePublicDownloadPermission;
exports.detectSearchKind = detectSearchKind;
exports.stripForbiddenUserField = stripForbiddenUserField;
exports.loadInterestProfile = loadInterestProfile;
exports.saveInterestProfile = saveInterestProfile;
exports.createR14Client = createR14Client;
exports.canDownloadItem = canDownloadItem;
exports.sortRecommendationsByScore = sortRecommendationsByScore;
const pdf17_api_1 = require("./pdf17-api");
const LEGACY_INTEREST_STORAGE_KEY = 'campus-agent-r14-interest-v1';
const INTEREST_STORAGE_PREFIX = 'campus-agent-r14-interest-v2:';
function resolveInterestScopeKey(opts) {
    if (!opts.accountAvailable)
        return 'local';
    const s = opts.session;
    if (s && s.authenticated && s.user && s.user.user_id !== undefined && s.user.user_id !== null) {
        return `user:${String(s.user.user_id)}`;
    }
    return 'guest';
}
function clearLegacyGlobalInterest(storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store)
        return;
    try {
        store.removeItem(LEGACY_INTEREST_STORAGE_KEY);
    }
    catch {
        /* 隐私模式忽略 */
    }
}
function evaluatePublicDownloadPermission(caps, session) {
    const runtime = caps?.runtime || 'local';
    if (runtime === 'local' || caps?.can_upload === true || caps?.user_role === 'admin') {
        return { allowed: true, buttonLabel: '开放下载入库', reason: '' };
    }
    if (session?.authenticated) {
        if (session.role === 'admin') {
            return { allowed: true, buttonLabel: '开放下载入库', reason: '' };
        }
        return {
            allowed: false,
            buttonLabel: '仅管理员可入公共库',
            reason: '当前账号为普通注册用户/评委，无公共库写入权限；您仍可点击原文链接查看开放 PDF。',
        };
    }
    return {
        allowed: false,
        buttonLabel: '访客不可入库',
        reason: '公网访客仅限只读浏览，不能写入公共文献库；您仍可点击原文链接查看开放 PDF。',
    };
}
function detectSearchKind(rawInput) {
    const s = String(rawInput || '').trim();
    if (!s)
        return 'auto';
    if (/^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(s) || /^doi:\s*/i.test(s))
        return 'doi';
    if (/^(arxiv:\s*)?\d{4}\.\d{4,5}(v\d+)?$/i.test(s))
        return 'arxiv';
    if (/^https?:\/\//i.test(s))
        return 'url';
    if (/\[\d+\]|\(\d{4}\)|et al\./i.test(s))
        return 'reference';
    return 'auto';
}
/**
 * 遵守 R14 HTTP.md 认证边界：禁止向后端请求体传 user 字段（user_override_forbidden）。
 */
function stripForbiddenUserField(obj) {
    const copy = {};
    for (const key of Object.keys(obj || {})) {
        if (key === 'user')
            continue;
        copy[key] = obj[key];
    }
    return copy;
}
function loadInterestProfile(storage, scopeKey = 'local') {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    const empty = { categories: [], keywords: [], skipped: false, updated_at: '' };
    if (!store)
        return empty;
    try {
        const raw = store.getItem(INTEREST_STORAGE_PREFIX + scopeKey);
        if (!raw)
            return empty;
        const parsed = JSON.parse(raw);
        return {
            categories: Array.isArray(parsed.categories) ? parsed.categories.map(String).filter(Boolean) : [],
            keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String).filter(Boolean) : [],
            skipped: Boolean(parsed.skipped),
            updated_at: String(parsed.updated_at || ''),
        };
    }
    catch {
        return empty;
    }
}
function saveInterestProfile(profile, storage, scopeKey = 'local') {
    const next = {
        categories: Array.isArray(profile.categories) ? profile.categories.map((x) => x.trim()).filter(Boolean) : [],
        keywords: Array.isArray(profile.keywords) ? profile.keywords.map((x) => x.trim()).filter(Boolean) : [],
        skipped: Boolean(profile.skipped),
        updated_at: profile.updated_at || new Date().toISOString(),
    };
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (store) {
        try {
            store.setItem(INTEREST_STORAGE_PREFIX + scopeKey, JSON.stringify(next));
        }
        catch {
            /* 隐私模式忽略写入 */
        }
    }
    return next;
}
function createR14Client(fetchImpl, options) {
    const base = (options?.baseUrl || '') + '/r14';
    const getCsrf = options?.getCsrfToken || (() => null);
    async function req(path, method = 'GET', body) {
        const headers = {};
        if (method !== 'GET') {
            const tok = getCsrf();
            if (tok)
                headers['X-CSRF-Token'] = tok;
        }
        let payload;
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            payload = JSON.stringify(stripForbiddenUserField(body));
        }
        const resp = await fetchImpl(base + path, {
            method,
            headers,
            credentials: 'same-origin',
            cache: 'no-store',
            body: payload,
        });
        const text = typeof resp.text === 'function' ? await resp.text() : '';
        let data = null;
        if (text) {
            try {
                data = JSON.parse(text);
            }
            catch {
                data = { detail: text };
            }
        }
        else if (typeof resp.json === 'function') {
            try {
                data = await resp.json();
            }
            catch {
                data = null;
            }
        }
        if (!resp.ok) {
            const err = (0, pdf17_api_1.normalizeHttpError)(resp.status, data);
            const p = data && typeof data === 'object' ? data : null;
            if (p && typeof p.code === 'string')
                err.code = p.code;
            throw err;
        }
        return data;
    }
    return {
        search(input) {
            const kind = input.kind && input.kind !== 'auto' ? input.kind : detectSearchKind(input.query);
            return req('/discover/search', 'POST', {
                query: input.query,
                kind,
                doi: input.doi || '',
                arxiv_id: input.arxiv_id || '',
                url: input.url || '',
                reference: input.reference ?? null,
                limit: input.limit ?? 20,
                source_paper_id: input.source_paper_id || '',
                providers: input.providers || ['arxiv', 'openalex', 'crossref', 'unpaywall'],
            });
        },
        download(body) {
            return req('/discover/download', 'POST', body);
        },
        analyzeReferences(body) {
            return req('/references/analyze', 'POST', {
                paper_id: body.paper_id,
                include_contexts: body.include_contexts ?? true,
                enrich: body.enrich ?? false,
                provider: body.provider || 'auto',
            });
        },
        getRelations(paperId) {
            return req(`/relations?paper_id=${encodeURIComponent(paperId)}`);
        },
        saveSubscription(sub) {
            return req('/subscriptions', 'POST', sub);
        },
        listSubscriptions(projectId = '') {
            const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : '';
            return req(`/subscriptions${qs}`);
        },
        refreshRecommendations(body) {
            return req('/recommendations', 'POST', {
                project_id: body.project_id || 'default',
                paper_ids: body.paper_ids || [],
                categories: body.categories || [],
                cadence: body.cadence || 'daily',
                limit: body.limit ?? 12,
                include_recent: body.include_recent ?? true,
            });
        },
        getRecommendations(params) {
            const qs = new URLSearchParams();
            if (params.project_id)
                qs.set('project_id', params.project_id);
            if (params.paper_ids?.length)
                qs.set('paper_ids', params.paper_ids.join(','));
            if (params.categories?.length)
                qs.set('categories', params.categories.join(','));
            if (params.cadence)
                qs.set('cadence', params.cadence);
            if (params.limit)
                qs.set('limit', String(params.limit));
            const suffix = qs.toString();
            return req(`/recommendations${suffix ? '?' + suffix : ''}`);
        },
        sendFeedback(body) {
            return req('/recommendations/feedback', 'POST', body);
        },
        getSchedule(projectId = '') {
            const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : '';
            return req(`/schedule${qs}`);
        },
        runSchedule(body) {
            return req('/schedule/run', 'POST', body);
        },
    };
}
function canDownloadItem(item) {
    if (item.ambiguous)
        return false;
    return item.open_access?.status === 'open' && Boolean(item.open_access?.pdf_url);
}
function sortRecommendationsByScore(items) {
    return items.slice().sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
}

  },
  "./pdf17-library-app": function (require, module, exports) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mountLibraryPage = mountLibraryPage;
const pdf17_account_1 = require("./pdf17-account");
const pdf17_api_1 = require("./pdf17-api");
const pdf17_components_1 = require("./pdf17-components");
const r14_api_1 = require("./r14-api");
const PROGRESS_LABELS = {
    unread: '未读',
    reading: '在读',
    done: '已读',
};
function byId(id) {
    return document.getElementById(id);
}
function fmtSize(n) {
    if (!n)
        return '0 B';
    if (n < 1024)
        return `${n} B`;
    if (n < 1048576)
        return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1048576).toFixed(1)} MB`;
}
async function readPdfHead(file) {
    if (typeof file.slice !== 'function')
        return undefined;
    try {
        const buf = await file.slice(0, 4096).arrayBuffer();
        return new Uint8Array(buf);
    }
    catch {
        return undefined;
    }
}
function mountLibraryPage() {
    const root = byId('p17AppRoot');
    if (!root || typeof window === 'undefined' || typeof window.fetch !== 'function')
        return;
    const fetchBound = window.fetch.bind(window);
    const libClient = (0, pdf17_api_1.createLibraryClient)(fetchBound);
    const accClient = (0, pdf17_account_1.createAccountClient)(fetchBound);
    const queue = new pdf17_components_1.UploadQueueStore();
    const libState = new pdf17_components_1.LibraryViewState([]);
    const projects = () => JSON.parse(localStorage.getItem('hj3.projects') || '[]');
    const storeProjects = (all) => localStorage.setItem('hj3.projects', JSON.stringify(all));
    function addFiles(all, name, files) {
        let p = all.find(g => g.name === name);
        if (!p) {
            p = { name, files: [] };
            all.push(p);
        }
        p.files = Array.from(new Set([...p.files, ...files]));
    }
    const selected = () => libState.papers.filter(p => libState.selectedIds.includes(p.paper_id)).map(p => p.filename);
    function ask(files) {
        sessionStorage.setItem('hj3.draft', JSON.stringify({ files, q: '', model: 'default', lead: 'deepseek' }));
        location.href = 'chat.html?draft=1';
    }
    function compare(files) {
        if (files.length < 2)
            return showNotice('请至少选择两篇论文', true);
        location.href = 'chat.html?scope=multiple&papers=' + encodeURIComponent(files.join(','));
    }
    let topic='';
    HJ.init().then(()=>{if(HJ.context&&HJ.range(HJ.context))choose(HJ.context);else renderProjectBar()});
    function choose(name) {
        topic=HJ.range(name)?.kind!=='我的项目'&&HJ.range(name)?name:'';
        if(topic)name='';
        libState.setFilter({ project: name });
        libState.selectedIds = [];
        if (name)
            localStorage.setItem('hj3.project', JSON.stringify(name));
        const url = new URL(location.href);
        if(topic)url.searchParams.set('range',topic);else url.searchParams.delete('range');
        if (name)
            url.searchParams.set('project', name);
        else
            url.searchParams.delete('project');
        history.replaceState(null, '', url);
        renderProjectBar();
        renderPublicList();
    }
    function assign(name, files) {
        const all = projects();
        addFiles(all, name, files);
        storeProjects(all);
        for (const p of libState.papers)
            if (files.includes(p.filename))
                libState.attachToProject(p.paper_id, name);
        byId('folders').hidden = false;
        libState.selectedIds = [];
        renderProjectBar();
        renderPublicList();
        showNotice('已加入「' + name + '」 · ' + files.length + ' 篇');
    }
    const qProject = new URLSearchParams(location.search).get('project');
    if (qProject && projects().some(p => p.name === qProject))
        libState.setFilter({ project: qProject });
    window.addEventListener('pageshow', e => { if (e.persisted)
        void loadPublicLibrary(); });
    const uploadPane = byId('hjImport');
    uploadPane.open = location.hash === '#p17UploadQueue';
    function dropZone(node, dest) {
        node.ondragover = e => { e.preventDefault(); node.classList.add('over'); };
        node.ondragleave = () => node.classList.remove('over');
        node.ondrop = e => {
            e.preventDefault();
            node.classList.remove('over');
            if (!e.dataTransfer || byId('p17PublicPane')?.hidden)
                return;
            if (e.dataTransfer.files.length) {
                uploadPane.open = true;
                void handleFilesUpload(e.dataTransfer.files, 'drop', dest ?? libState.filters.project);
            }
            else if (dest) {
                const pid = e.dataTransfer.getData('application/x-hj-paper');
                const row = libState.papers.find(p => p.paper_id === pid);
                if (row)
                    assign(dest, libState.selectedIds.includes(pid) ? selected() : [row.filename]);
            }
        };
    }
    dropZone(uploadPane);
    byId('p17PublicList').ondragstart = e => {
        const row = e.target.closest('[data-hj-id]');
        if (row?.dataset.hjId)
            e.dataTransfer?.setData('application/x-hj-paper', row.dataset.hjId);
    };
    function renderFolders() {
        const box = byId('folders');
        if (!box)
            return;
        const all = projects();
        box.replaceChildren();
        for (const group of all) {
            const b = document.createElement('button');
            b.title = group.name;
            b.innerHTML = '<span>' + (0, pdf17_components_1.escHtml)(group.name) + '</span><small>' + group.files.filter(f => libState.papers.some(p => p.filename === f)).length + '</small>';
            b.classList.toggle('picked', libState.filters.project === group.name);
            b.onclick = () => { byId('p17TabPublic')?.click(); choose(group.name); };
            dropZone(b, group.name);
            box.append(b);
        }
        if (!all.length)
            box.textContent = '点 ＋ 新建项目';
    }
    document.addEventListener('DOMContentLoaded', () => {
        byId('folders').hidden = !projects().length;
        byId('projectToggle').onclick = () => { const box = byId('folders'); box.hidden = !box.hidden; };
        byId('add').onclick = () => {
            const name = prompt('新建本机研究项目')?.trim();
            if (!name)
                return;
            const all = projects();
            addFiles(all, name, []);
            storeProjects(all);
            byId('folders').hidden = false;
            byId('p17TabPublic')?.click();
            choose(name);
        };
        renderProjectBar();
    });
    window.addEventListener('storage', e => { if (e.key === 'hj3.projects')
        void loadPublicLibrary(); });
    byId('hjSort').onchange = () => renderPublicList();
    byId('hjAskSelected').onclick = () => selected().length <= 8 ? ask(selected()) : showNotice('最多选择 8 篇', true);
    const shelfBtn=document.createElement('button');shelfBtn.type='button';shelfBtn.className='btn-sm';shelfBtn.textContent='加入书架';byId('hjCompare').after(shelfBtn);
    shelfBtn.onclick=()=>selected().length?HJ.saveBooks(selected().map(HJ.paper)):showNotice('请先选择论文',true);
    byId('hjCompare').onclick = () => compare(selected());
    byId('hjAtlas').onclick = () => { sessionStorage.setItem('hj3.atlasSelection', JSON.stringify(selected())); location.href = 'atlas.html?selection=1'; };
    byId('hjTags').onclick = async () => {
        const tags = prompt('添加标签，用逗号分隔')?.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        if (!tags?.length)
            return;
        try {
            await libClient.batchAction({ paper_ids: libState.selectedIds, add_tags: tags, action: 'add_tags' });
            await loadPublicLibrary();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    };
    byId('p17PublicList').addEventListener('click', e => {
        const id = e.target.dataset.info;
        if (!id)
            return;
        const p = libState.papers.find(r => r.paper_id === id);
        if (!p)
            return;
        const d = document.createElement('dialog');
        d.className = 'hj-details';
        d.innerHTML = '<button class="btn-sm">关闭</button><h2>' + (0, pdf17_components_1.escHtml)(p.title) + '</h2><p>' + (0, pdf17_components_1.escHtml)([...(p.authors || []), p.year].filter(Boolean).join(' · ')) + '</p><p>' + (0, pdf17_components_1.escHtml)(p.filename) + ' · ' + p.pages + ' 页</p><p>项目　' + (0, pdf17_components_1.escHtml)(p.projects.join('、') || '未归档') + '</p><p>标签　' + (0, pdf17_components_1.escHtml)(p.tags.join('、') || '暂无') + '</p><a class="btn-sm btn-primary" href="reader.html?paper=' + encodeURIComponent(p.filename) + '">阅读原文</a> <button class="btn-sm">论文问答</button>';
        d.querySelector('button').onclick = () => d.close();
        d.querySelectorAll('button')[1].onclick = () => ask([p.filename]);
        d.onclose = () => d.remove();
        document.body.append(d);
        d.showModal();
    });
    let caps = {
        runtime: 'local',
        user_role: 'guest',
        can_upload: true,
        can_delete: false,
        can_manage_versions: true,
        trash_enabled: true,
        trash_retention_days: 7,
        max_file_mb: 100,
        max_batch_files: 50,
    };
    let accountAvailable = false;
    let session = null;
    let personalDocs = [];
    let tempMaterials = [];
    let activeTab = 'public';
    let activeVersions = null;
    let activeDiff = null;
    let activeDiffSummary = null;
    let ocrStatusMap = {};
    let trashRows = [];
    let legacyFallbackNotice = '';
    function showNotice(msg, isError = false) {
        const el = byId('p17GlobalNotice');
        if (!el)
            return;
        el.textContent = msg;
        el.className = `p17-notice ${isError ? 'p17-notice--err' : 'p17-notice--info'}`;
        el.hidden = !msg;
    }
    function permCtx() {
        const role = session?.authenticated ? session.role : caps.user_role;
        return { userRole: role, runtime: caps.runtime, hasUserIsolation: accountAvailable && Boolean(session?.authenticated) };
    }
    function renderAuthBar() {
        const statusEl = byId('p17AuthStatus');
        const quotaEl = byId('p17AuthQuota');
        const formEl = byId('p17AuthForm');
        const logoutBtn = byId('p17LogoutBtn');
        const guestBtn = byId('p17GuestBtn');
        const personalTabBtn = byId('p17TabPersonal');
        if (!accountAvailable) {
            if (statusEl)
                statusEl.textContent = '未登录';
            if (quotaEl)
                quotaEl.textContent = '仅使用公共/本地文献库接口；如需注册登录与个人隔离库，请开启 AUTH18_ENABLED=1。';
            if (formEl)
                formEl.hidden = true;
            if (logoutBtn)
                logoutBtn.hidden = true;
            if (guestBtn)
                guestBtn.hidden = true;
            if (personalTabBtn)
                personalTabBtn.disabled = false;
            return;
        }
        if (session && session.has_session) {
            const roleLabel = (0, pdf17_account_1.formatRoleLabel)(session.role);
            const name = session.user?.username ? `${session.user.username} · ` : '';
            if (statusEl)
                statusEl.innerHTML = `当前身份：<strong>${(0, pdf17_components_1.escHtml)(name + roleLabel)}</strong> <span class="p17-badge p17-badge-default">${(0, pdf17_components_1.escHtml)(caps.runtime === 'public' ? '公网模式' : '本地模式')}</span>`;
            if (quotaEl)
                quotaEl.textContent = (0, pdf17_account_1.formatQuotaSummary)(session);
            if (formEl)
                formEl.hidden = true;
            if (logoutBtn)
                logoutBtn.hidden = false;
            if (guestBtn)
                guestBtn.hidden = true;
        }
        else {
            if (statusEl)
                statusEl.textContent = '未登录';
            if (quotaEl)
                quotaEl.textContent = (0, pdf17_account_1.formatQuotaSummary)(null);
            if (formEl)
                formEl.hidden = true;
            if (logoutBtn)
                logoutBtn.hidden = true;
            if (guestBtn)
                guestBtn.hidden = true;
        }
    }
    function renderTabs() {
        const pubPane = byId('p17PublicPane');
        const perPane = byId('p17PersonalPane');
        const pubBtn = byId('p17TabPublic');
        const perBtn = byId('p17TabPersonal');
        if (pubPane)
            pubPane.hidden = activeTab !== 'public';
        if (perPane)
            perPane.hidden = activeTab !== 'personal';
        pubBtn?.classList.toggle('on', activeTab === 'public');
        perBtn?.classList.toggle('on', activeTab === 'personal');
    }
    function renderQueue() {
        const box = byId('p17UploadQueue');
        if (!box)
            return;
        if (!queue.items.length) {
            box.innerHTML = '';
            return;
        }
        const s = queue.summary();
        const header = `<div class="p17-queue-head">本次队列：共 ${s.total} 项 · 完成 ${s.done} · 后台识别 ${s.ocr_queued} · 拦截/失败 ${s.rejected + s.failed} · 取消 ${s.cancelled}</div>`;
        const rows = queue.items.map((it) => {
            const stateText = {
                queued: '等待中', uploading: '上传中…', ocr_queued: '待识别(后台OCR)', done: '已入库',
                failed: '失败', cancelled: '已取消', rejected: '预检拦截',
            };
            const badgeCls = it.state === 'done' ? 'p17-badge-text' : (it.state === 'failed' || it.state === 'rejected' ? 'p17-badge-err' : 'p17-badge-warn');
            const dupHtml = it.duplicate
                ? `<div class="p17-inline-dup">命中重复（${(0, pdf17_components_1.escHtml)(it.duplicate.existing_version_label || '旧版')} → ${(0, pdf17_components_1.escHtml)(it.duplicate.new_version_label || '新版')} · ${(0, pdf17_components_1.escHtml)(it.duplicate.reason || '')}）<button type="button" class="btn-sm p17-open-ver-btn" data-work-id="${(0, pdf17_components_1.escHtml)(it.duplicate.work_id || '')}">处理版本</button></div>`
                : '';
            return `<div class="p17-q-row">
        <span class="p17-q-name">${(0, pdf17_components_1.escHtml)(it.relativePath || it.name)} <small>(${fmtSize(it.size)})</small></span>
        <span class="p17-badge ${badgeCls}">${(0, pdf17_components_1.escHtml)(stateText[it.state] || it.state)}</span>
        ${it.error ? `<span class="p17-q-err">${(0, pdf17_components_1.escHtml)(it.error)}</span>` : ''}
        <span class="p17-q-acts">
          ${it.state === 'queued' || it.state === 'uploading' ? `<button type="button" class="btn-sm p17-q-cancel" data-qid="${(0, pdf17_components_1.escHtml)(it.id)}">取消</button>` : ''}
          ${it.state === 'failed' || it.state === 'cancelled' ? `<button type="button" class="btn-sm p17-q-retry" data-qid="${(0, pdf17_components_1.escHtml)(it.id)}">重试</button>` : ''}
        </span>
        ${dupHtml}
      </div>`;
        }).join('');
        box.innerHTML = header + rows;
    }
    function renderProjectBar() {
        const sel = byId('p17ProjectFilter');
        const bar = byId('p17ProjectLinkBar');
        if (!sel)
            return;
        const prev = topic||libState.filters.project;
        const names = projects().map(p => p.name);
        renderFolders();
        const target = byId('hjTarget');
        const chosen = target.value;
        target.replaceChildren(new Option('选择项目', ''), ...names.map(n => new Option(n, n)));
        if (names.includes(chosen))
            target.value = chosen;
        const link = byId('hjProjectAtlas');
        if (link)
            link.href = 'atlas.html' + (prev ? '?project=' + encodeURIComponent(prev) : '');
        HJ.fill(sel,prev);
        sel.value = prev;
        if (sel.selectedIndex < 0)
            sel.selectedIndex = 0;
        if (!bar)
            return;
        if (!prev) {
            bar.hidden = true;
            return;
        }
        const scope = topic?{filenames:HJ.range(topic)?.files||[]}:libState.getProjectPaperScope(prev);
        bar.hidden = false;
        bar.innerHTML = '<strong>' + (0, pdf17_components_1.escHtml)(prev) + '</strong> · ' + scope.filenames.length + ' 篇 <button class="btn-sm" id="hjAsk">论文问答</button> <button class="btn-sm" id="hjPair">联合分析</button> <a class="btn-sm" href="atlas.html?project=' + encodeURIComponent(prev) + '">项目星图</a>';
        const atlas=bar.querySelector('a');
        atlas.textContent='引用星图';
        for(const el of [atlas,link].filter(Boolean)){el.href=HJ.href('atlas.html',prev)}
        for(const [label,page] of [['阅读中心','reading.html'],['领域洞察','insight20/index.html'],['写作助手','studio21/index.html'],['论文发现','discover.html']]){
          const a=document.createElement('a');a.className='btn-sm';a.href=HJ.href(page,prev);a.textContent=label;bar.append(a)
        }
        byId('hjPair').onclick = () => scope.filenames.length>8?location.assign(HJ.href('chat.html',prev)):compare(scope.filenames);
        byId('hjAsk').onclick = () => {
            if(scope.filenames.length>8)return location.assign(HJ.href('chat.html',prev));
            if (!scope.filenames.length)
                return showNotice('请从列表中勾选 1–8 篇进行问答', true);
            ask(scope.filenames);
        };
    }
    function renderBatchBar() {
        const bar = byId('p17BatchBar');
        if (!bar)
            return;
        if (!libState.selectedIds.length) {
            bar.hidden = true;
            return;
        }
        bar.hidden = false;
        const countEl = byId('p17BatchCount');
        if (countEl)
            countEl.textContent = String(libState.selectedIds.length);
    }
    function renderClassifySuggestions() {
        const box = byId('p17ClassifyBox');
        if (!box)
            return;
        const entries = Object.values(libState.pendingClassifications).filter((x) => !x.approved);
        if (!entries.length) {
            box.hidden = true;
            box.innerHTML = '';
            return;
        }
        box.hidden = false;
        box.innerHTML = `<div class="p17-classify-head"><strong>AI/规则分类建议（确认后才写入，共 ${entries.length} 条）</strong></div>` + entries.map((s) => `
      <div class="p17-classify-row">
        <span>文献 <code>${(0, pdf17_components_1.escHtml)(s.paper_id)}</code> → 建议大类：<b>${(0, pdf17_components_1.escHtml)(s.suggested_bucket || '未指定')}</b> · 标签：${(0, pdf17_components_1.escHtml)(s.suggested_tags.join('、') || '无')}（${(0, pdf17_components_1.escHtml)(s.reason)}）</span>
        <button type="button" class="btn-sm btn-primary p17-apply-cls" data-pid="${(0, pdf17_components_1.escHtml)(s.paper_id)}">确认生效</button>
      </div>
    `).join('');
    }
    function renderPublicList() {
        const box = byId('p17PublicList');
        const countEl = byId('p17PublicCount');
        const fallbackEl = byId('p17LegacyBanner');
        if (fallbackEl) {
            fallbackEl.hidden = !legacyFallbackNotice;
            fallbackEl.textContent = legacyFallbackNotice;
        }
        if (!box)
            return;
        const list = libState.filters.inTrash ? [...trashRows] : libState.filteredPapers().filter(p=>!topic||HJ.range(topic)?.files.includes(p.filename));
        const sort = byId('hjSort')?.value;
        if (sort === 'title')
            list.sort((a, b) => a.title.localeCompare(b.title));
        if (sort === 'year')
            list.sort((a, b) => (b.year || 0) - (a.year || 0));
        libState.selectedIds = libState.selectedIds.filter(id => list.some(p => p.paper_id === id));
        renderBatchBar();
        if (countEl)
            countEl.textContent = libState.filters.inTrash ? `回收站 ${list.length} 篇` : `${list.length} / ${libState.papers.length} 篇`;
        box.className = libState.viewMode === 'card' ? 'p17-grid-cards' : 'lib-list';
        if (!list.length) {
            box.innerHTML = `<div class="empty">${libState.filters.inTrash ? '本地回收站为空。' : '当前筛选条件下没有文献。'}</div>`;
            return;
        }
        box.innerHTML = list.map((p) => {
            const checked = libState.selectedIds.includes(p.paper_id) ? 'checked' : '';
            const readable = p.readable !== false;
            const job = ocrStatusMap[p.paper_id];
            const ocrTag = job && (job.state === 'queued' || job.state === 'running')
                ? '<span class="p17-badge p17-badge-warn">待识别</span>'
                : (job && job.state === 'failed'
                    ? `<span class="p17-badge p17-badge-err" title="${(0, pdf17_components_1.escHtml)(job.error || '')}">识别失败</span><button type="button" class="btn-sm p17-retry-ocr" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}">重试OCR</button>`
                    : '');
            const verBadge = `<span class="p17-badge ${p.is_default ? 'p17-badge-default' : 'p17-badge-old'}">${(0, pdf17_components_1.escHtml)(p.version_label || 'v1')}${p.is_default ? ' · 默认' : ''}</span>`;
            const modeBadge = `<span class="p17-badge ${p.content_mode === 'ocr' ? 'p17-badge-ocr' : 'p17-badge-text'}">${p.content_mode === 'ocr' ? '扫描OCR' : '文字版'}</span>`;
            const projs = (p.projects || []).map((x) => `<span class="p17-chip">${(0, pdf17_components_1.escHtml)(x)}</span>`).join('');
            const tags = (p.tags || []).map((x) => `<span class="p17-chip p17-chip--tag">#${(0, pdf17_components_1.escHtml)(x)}</span>`).join('');
            const actions = libState.filters.inTrash
                ? `<button type="button" class="btn-sm btn-primary p17-restore-btn" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}">恢复（剩${p.days_remaining ?? 7}天）</button>
           <button type="button" class="btn-sm btn-danger p17-del-perm-btn" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}">彻底删除</button>`
                : `<button type="button" class="btn-sm p17-fav-btn" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}" data-fav="${p.favorite ? '1' : '0'}">${p.favorite ? '★ 已收藏' : '☆ 收藏'}</button>
           <select class="p17-prog-sel" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}" aria-label="阅读进度">
             ${['unread', 'reading', 'done'].map((st) => `<option value="${st}" ${p.reading_progress === st ? 'selected' : ''}>${PROGRESS_LABELS[st]}</option>`).join('')}
           </select>
           ${p.work_id ? `<button type="button" class="btn-sm p17-open-ver-btn" data-work-id="${(0, pdf17_components_1.escHtml)(p.work_id)}">版本(${p.version_count || 1})</button>` : ''}
           <button class="btn-sm" data-info="${(0, pdf17_components_1.escHtml)(p.paper_id)}">详情</button>
           <button type="button" class="btn-sm btn-danger p17-del-btn" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}">删除</button>`;
            return `<div draggable="${!libState.filters.inTrash}" data-hj-id="${(0, pdf17_components_1.escHtml)(p.paper_id)}" class="lib-row ${libState.viewMode === 'card' ? 'p17-card-item' : ''}">
        <div class="p17-row-main">
          <label class="p17-chk"><input type="checkbox" class="p17-sel-chk" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}" ${checked} ${readable ? '' : 'disabled'} /></label>
          <div class="p17-row-info">
            <div class="p17-row-title">${p.in_trash || !readable ? (0, pdf17_components_1.escHtml)(p.title || p.filename) + (readable ? '' : ' <span class="p17-badge p17-badge-warn">暂无原文</span>') : '<a href="reader.html?paper=' + encodeURIComponent(p.filename) + '&page=1">' + (0, pdf17_components_1.escHtml)(p.title || p.filename) + '</a>'} ${verBadge} ${modeBadge} ${ocrTag}</div>
            <div class="meta">${(0, pdf17_components_1.escHtml)([...(p.authors || []).slice(0, 2), p.year].filter(Boolean).join(' · ') || p.filename)} · ${readable ? ((p.pages ? p.pages + ' 页 · ' : '') + (p.size ? fmtSize(p.size) : 'PDF 原文')) : '题录已收录 · 暂无原文'} ${projs} ${tags}</div>
          </div>
        </div>
        <div class="act p17-row-acts">${actions}</div>
      </div>`;
        }).join('');
        box.querySelectorAll('.p17-fav-btn').forEach(b=>{
         const p=list.find(p=>String(p.paper_id)===b.dataset.pid);if(!p)return;
         const book=document.createElement('button');b.after(book);HJ.bookButton(book,p)
        });
    }
    function renderVersionDrawer() {
        const drawer = byId('p17VersionDrawer');
        if (!drawer)
            return;
        if (!activeVersions) {
            drawer.hidden = true;
            return;
        }
        drawer.hidden = false;
        const versions = activeVersions.versions || [];
        const canSwitch = versions.length >= 2;
        const defRow = versions.find((v) => v.is_default) || versions[0];
        const defLabelEl = byId('p17DefaultVerLabel');
        if (defLabelEl)
            defLabelEl.textContent = defRow ? `${defRow.version_label}（${defRow.filename}）` : '未指定';
        const listEl = byId('p17VersionList');
        if (listEl) {
            listEl.innerHTML = versions.map((v) => `
        <div class="p17-ver-row">
          <div>
            <strong>${(0, pdf17_components_1.escHtml)(v.version_label)}</strong> · ${(0, pdf17_components_1.escHtml)(v.filename)}
            <span class="p17-badge ${v.is_default ? 'p17-badge-default' : 'p17-badge-old'}">${v.is_default ? '当前默认检索' : '非默认（显式可读）'}</span>
            <span class="p17-badge ${v.content_mode === 'ocr' ? 'p17-badge-ocr' : 'p17-badge-text'}">${v.content_mode === 'ocr' ? '扫描OCR' : '文字版'}</span>
          </div>
          <div class="meta">章节 ${v.structure_counts?.sections ?? 0} · 图表 ${(v.structure_counts?.figures ?? 0) + (v.structure_counts?.tables ?? 0)} · 参考 ${v.structure_counts?.references ?? 0}</div>
          <div class="p17-ver-btns">
            <button type="button" class="btn-sm p17-set-def-btn" data-wid="${(0, pdf17_components_1.escHtml)(v.work_id)}" data-pid="${(0, pdf17_components_1.escHtml)(v.paper_id)}" ${v.is_default || !canSwitch || !caps.can_manage_versions ? 'disabled' : ''}>${v.is_default ? '已是默认' : (canSwitch ? (caps.can_manage_versions ? '设为默认检索' : '公共库只读') : '单版不可切换')}</button>
            <a class="btn-sm" href="reader.html?paper=${encodeURIComponent(v.filename)}&page=1">读此版原文</a>
          </div>
        </div>
      `).join('');
        }
        const diffEl = byId('p17VersionDiffBox');
        if (diffEl) {
            if (!activeDiff) {
                diffEl.innerHTML = canSwitch ? '<div class="meta">点击「程序对比结构差异」可查看两版结构差异（0 付费）。</div>' : '<div class="meta">当前仅 1 个版本，上传同源新版（如 v7）后可对比结构差异。</div>';
            }
            else {
                diffEl.innerHTML = `
          <div class="p17-diff-card">
            <div><strong>结构差异（${(0, pdf17_components_1.escHtml)(activeDiff.baseVersion)} → ${(0, pdf17_components_1.escHtml)(activeDiff.targetVersion)}）</strong>：${activeDiff.changed ? '存在变更' : '无显著结构变更'}</div>
            <div class="meta">新增章节：${(0, pdf17_components_1.escHtml)(activeDiff.sectionsAdded.join('、') || '无')} · 移除章节：${(0, pdf17_components_1.escHtml)(activeDiff.sectionsRemoved.join('、') || '无')} · 摘要变更：${activeDiff.abstractChanged ? '是' : '否'}</div>
            ${activeDiffSummary ? `<div class="p17-diff-summary"><strong>${activeDiffSummary.ai_used ? 'AI 概括' : '程序概括（降级）'}：</strong>${(0, pdf17_components_1.escHtml)(activeDiffSummary.summary)}</div>` : ''}
          </div>
        `;
            }
        }
    }
    function renderPersonalSpace() {
        const gateEl = byId('p17PersonalGate');
        const bodyEl = byId('p17PersonalBody');
        const tempEl = byId('p17TempList');
        const listEl = byId('p17PersonalList');
        const projSel = byId('p17PersonalProject');
        if (!accountAvailable) {
            if (gateEl) {
                gateEl.hidden = false;
                gateEl.textContent = '账号服务未挂载（/account18 返回 404），个人隔离库暂不可用。';
            }
            if (bodyEl)
                bodyEl.hidden = true;
            return;
        }
        if (!session || !session.authenticated) {
            if (gateEl) {
                gateEl.hidden = false;
                gateEl.textContent = session?.is_anonymous_session
                    ? '访客仅支持按配额问答，不可上传或读写个人隔离库；请先注册或登录。'
                    : '请先注册或登录，再管理个人临时材料与隔离文献库。';
            }
            if (bodyEl)
                bodyEl.hidden = true;
            return;
        }
        if (gateEl)
            gateEl.hidden = true;
        if (bodyEl)
            bodyEl.hidden = false;
        if (tempEl) {
            tempEl.innerHTML = tempMaterials.length
                ? tempMaterials.map((t) => `
          <div class="lib-row">
            <span>${(0, pdf17_components_1.escHtml)(t.filename)} <small>(${fmtSize(t.size)} · ${(0, pdf17_components_1.escHtml)(new Date(t.expires_at).toLocaleString())} 到期)</small></span>
            <button type="button" class="btn-sm btn-primary p17-ingest-temp-btn" data-tid="${(0, pdf17_components_1.escHtml)(t.temporary_id)}">手动入库</button>
          </div>
        `).join('')
                : '<div class="meta">暂无待入库的临时材料。</div>';
        }
        if (projSel) {
            const prev = projSel.value;
            const names = Array.from(new Set(personalDocs.flatMap((d) => d.projects || []))).sort();
            projSel.replaceChildren(new Option('全部个人项目', ''));
            for (const n of names)
                projSel.add(new Option(n, n));
            projSel.value = prev;
        }
        if (listEl) {
            const q = (byId('p17PersonalSearch')?.value || '').trim().toLowerCase();
            const favOnly = Boolean(byId('p17PersonalFav')?.checked);
            const proj = projSel?.value || '';
            const visible = personalDocs.filter((d) => (!favOnly || d.favorite) && (!proj || d.projects.includes(proj)) && (!q || d.filename.toLowerCase().includes(q)));
            listEl.innerHTML = visible.length
                ? visible.map((d) => `
          <div class="lib-row">
            <div class="p17-row-info">
              <div class="p17-row-title">${(0, pdf17_components_1.escHtml)(d.filename)} <span class="p17-badge p17-badge-old">${d.source === 'temporary_ingest' ? '临时转入' : '个人直传'}</span></div>
              <div class="meta">${fmtSize(d.size)} · 项目：${(0, pdf17_components_1.escHtml)(d.projects.join('，') || '无')}</div>
            </div>
            <div class="act p17-row-acts">
              <button type="button" class="btn-sm p17-p-fav" data-did="${(0, pdf17_components_1.escHtml)(d.document_id)}" data-fav="${d.favorite ? '1' : '0'}">${d.favorite ? '★ 已收藏' : '☆ 收藏'}</button>
              <button type="button" class="btn-sm p17-p-proj" data-did="${(0, pdf17_components_1.escHtml)(d.document_id)}" data-projs="${(0, pdf17_components_1.escHtml)(d.projects.join('，'))}">改项目</button>
              <a class="btn-sm" href="${(0, pdf17_components_1.escHtml)(accClient.downloadUrl(d.document_id))}" download="${(0, pdf17_components_1.escHtml)(d.filename)}">下载</a>
              <button type="button" class="btn-sm btn-danger p17-p-del" data-did="${(0, pdf17_components_1.escHtml)(d.document_id)}">删除</button>
            </div>
          </div>
        `).join('')
                : '<div class="empty">个人文献库暂无匹配文献。</div>';
        }
    }
    async function loadPublicLibrary() {
        localStorage.setItem('hj3.libraryChanged',String(Date.now()));
        legacyFallbackNotice = '';
        try {
            caps = await libClient.getCapabilities();
        }
        catch {
            caps = { ...caps, runtime: 'local', can_upload: true };
        }
        try {
            const [libResp, ocrResp, meta] = await Promise.all([
                libClient.listLibrary(),
                fetchBound('/papers/ocr-status').then((r) => (r.ok ? r.json() : null)).catch(() => null),
                fetchBound('/papers/files?meta=true').then(r => r.json()).catch(() => null),
            ]);
            libState.papers = Array.isArray(libResp.papers) ? libResp.papers : [];
            const titles = new Map((meta?.files || []).map((f) => [f.filename, f.title]));
            const all = projects();
            for (const paper of libState.papers) {
                const title = titles.get(paper.filename)?.trim();
                if (title && (!paper.title || paper.filename.startsWith(paper.title) || /^\d{4}\.\d+/.test(paper.title)))
                    paper.title = title;
                if (paper.title === paper.filename.replace(/\.pdf$/i, ''))
                    paper.title = paper.title.replace(/_/g, ' ');
                for (const name of paper.projects || [])
                    addFiles(all, name, [paper.filename]);
            }
            storeProjects(all);
            for (const p of libState.papers)
                p.projects = all.filter(g => g.files.includes(p.filename)).map(g => g.name);
            ocrStatusMap = (ocrResp && ocrResp.jobs) || {};
            if (libState.filters.inTrash) {
                const tResp = await libClient.listTrash().catch(() => ({ total: 0, papers: [] }));
                trashRows = (tResp.papers || []);
            }
        }
        catch (err) {
            const status = err?.status;
            if (status === 404) {
                legacyFallbackNotice = '提示：当前后端尚未合入 PDF17 扩展路由（/papers/library 404），已自动兼容展示原有 /papers 真实列表。';
                const raw = await fetchBound('/papers').then((r) => r.json()).catch(() => []);
                libState.papers = (Array.isArray(raw) ? raw : []).map((p) => ({
                    paper_id: String(p.paper_id || ''),
                    filename: String(p.filename || ''),
                    work_id: '',
                    title: String(p.title || p.filename || ''),
                    authors: [],
                    version_label: 'v1',
                    version_number: 1,
                    content_mode: 'text',
                    content_hash: '',
                    source_arxiv_id: '',
                    is_default: true,
                    uploaded_at: String(p.uploaded_at || ''),
                    size: Number(p.size || 0),
                    pages: Number(p.pages || 0),
                    structure_counts: { pages: Number(p.pages || 0), sections: 0, figures: 0, tables: 0, formulas: 0, references: 0 },
                    structure_quality: { score: 0, sections: 0, figures: 0, tables: 0, formulas: 0, references: 0 },
                    ocr_quality: { pages: Number(p.pages || 0), source: '' },
                    projects: [],
                    duplicate_of: '',
                    duplicate_reason: '',
                    favorite: false,
                    reading_progress: 'unread',
                    tags: [],
                    version_count: 1,
                    year: null,
                    ocr_state: 'ok',
                    in_trash: false,
                    temp_expires_at: null,
                    updated_at: String(p.uploaded_at || ''),
                }));
            }
            else {
                showNotice(err.message || '加载文献库失败', true);
            }
        }
        renderAuthBar();
        renderProjectBar();
        renderPublicList();
        renderBatchBar();
    }
    async function refreshAccount() {
        try {
            const probe = await accClient.probeMe();
            accountAvailable = probe.available;
            session = probe.session;
            if (accountAvailable && session?.authenticated) {
                const [libRes, tempRes] = await Promise.all([accClient.listLibrary(), accClient.listTemporary()]);
                personalDocs = libRes.items || [];
                tempMaterials = tempRes.items || [];
            }
            else {
                personalDocs = [];
                tempMaterials = [];
            }
        }
        catch (err) {
            showNotice(err.message || '检查账号状态失败', true);
        }
        renderAuthBar();
        renderPersonalSpace();
        renderInterestBar();
    }
    const destinations = new WeakMap();
    function archiveUpload(file, resp) {
        const destination = destinations.get(file);
        if (destination && resp.filename && !resp.duplicate?.hit && resp.status !== 'failed') {
            const all = projects();
            addFiles(all, destination, [resp.filename]);
            storeProjects(all);
        }
        else if (destination && resp.duplicate?.hit)
            showNotice('发现重复版本，请核对后手动加入项目');
    }
    async function handleFilesUpload(fileList, entry, destination = libState.filters.project) {
        if (!fileList || !fileList.length)
            return;
        const perm = (0, pdf17_api_1.evaluatePermission)('upload', permCtx());
        if (!perm.allowed) {
            showNotice(perm.reason, true);
            return;
        }
        const rawFiles = Array.from(fileList);
        for (const f of rawFiles) {
            if (f.name.toLowerCase().endsWith('.pdf') && f.size > 0) {
                f.headerBytes = await readPdfHead(f);
            }
        }
        const pre = (0, pdf17_api_1.preflightFiles)(rawFiles, { maxFileBytes: caps.max_file_mb * 1024 * 1024, maxBatchFiles: caps.max_batch_files });
        for (const rej of pre.rejected) {
            const [item] = queue.enqueue([rej.file], entry);
            if (item)
                queue.markRejected(item.id, rej.reason);
        }
        const queuedItems = queue.enqueue(pre.accepted, entry);
        renderQueue();
        for (const it of queuedItems) {
            destinations.set(it.file, destination);
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            queue.startUpload(it.id, ctrl);
            renderQueue();
            try {
                const fd = new FormData();
                fd.append('file', it.file);
                const resp = await libClient.uploadSingle(fd, ctrl?.signal);
                queue.complete(it.id, resp);HJ.event('上传完成 · '+it.file.name);
                archiveUpload(it.file, resp);
            }
            catch (err) {
                HJ.event('上传失败 · '+it.file.name);queue.fail(it.id, err.message || '上传失败');
            }
            renderQueue();
        }
        await loadPublicLibrary();
    }
    async function openVersionDrawer(workId) {
        if (!workId)
            return;
        try {
            activeVersions = await libClient.listVersions(workId);
            activeDiff = null;
            activeDiffSummary = null;
            renderVersionDrawer();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    }
    // 事件绑定
    byId('p17TabPublic')?.addEventListener('click', () => { activeTab = 'public'; renderTabs(); });
    byId('p17TabPersonal')?.addEventListener('click', () => { activeTab = 'personal'; renderTabs(); });
    byId('p17ViewList')?.addEventListener('click', () => { libState.setViewMode('list'); renderPublicList(); });
    byId('p17ViewCard')?.addEventListener('click', () => { libState.setViewMode('card'); renderPublicList(); });
    byId('p17TrashToggle')?.addEventListener('change', async (e) => {
        libState.setFilter({ inTrash: e.target.checked });
        await loadPublicLibrary();
    });
    byId('p17FavOnly')?.addEventListener('change', async (e) => {
        libState.setFilter({ favoriteOnly: e.target.checked });
        await loadPublicLibrary();
    });
    byId('p17ProjectFilter')?.addEventListener('change', async (e) => {
        choose(e.target.value);
    });
    byId('p17SearchInput')?.addEventListener('input', (e) => {
        libState.setFilter({ q: e.target.value });
        renderPublicList();
    });
    byId('p17FileInput')?.addEventListener('change', (e) => {
        void handleFilesUpload(e.target.files, 'picker');
        e.target.value = '';
    });
    byId('p17FolderInput')?.addEventListener('change', (e) => {
        void handleFilesUpload(e.target.files, 'folder');
        e.target.value = '';
    });
    byId('p17AuthForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const submitter = e.submitter;
        const fd = new FormData(form);
        const username = String(fd.get('username') || '').trim();
        const password = String(fd.get('password') || '');
        try {
            if (submitter?.value === 'register')
                await accClient.register(username, password);
            else
                await accClient.login(username, password);
            form.reset();
            showNotice('');
            await refreshAccount();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17GuestBtn')?.addEventListener('click', async () => {
        try {
            await accClient.guest();
            showNotice('');
            await refreshAccount();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17LogoutBtn')?.addEventListener('click', async () => {
        try {
            await accClient.logout();
            session = null;
            personalDocs = [];
            tempMaterials = [];
            (0, r14_api_1.clearLegacyGlobalInterest)();
            renderAuthBar();
            renderPersonalSpace();
            renderInterestBar();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17TempUploadForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        try {
            await accClient.uploadTemporary(new FormData(form));
            form.reset();
            await refreshAccount();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17PersonalSearch')?.addEventListener('input', renderPersonalSpace);
    byId('p17PersonalFav')?.addEventListener('change', renderPersonalSpace);
    byId('p17PersonalProject')?.addEventListener('change', renderPersonalSpace);
    byId('p17BatchBibtexBtn')?.addEventListener('click', async () => {
        if (!libState.selectedIds.length)
            return;
        try {
            const bib = await libClient.exportBibtex(libState.selectedIds);
            const outEl = byId('p17BibtexOut');
            const dlg = byId('p17BibtexDlg');
            if (outEl)
                outEl.value = bib;
            if (dlg && typeof dlg.showModal === 'function')
                dlg.showModal();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17BatchProjBtn').onclick = () => {
        const name = byId('hjTarget').value || prompt('新建研究项目')?.trim();
        if (name)
            assign(name, selected());
    };
    byId('p17SuggestClsBtn')?.addEventListener('click', async () => {
        const ids = libState.selectedIds.length ? libState.selectedIds : libState.papers.map((p) => p.paper_id);
        try {
            const res = await libClient.suggestClassification(ids);
            libState.stageAiSuggestions((res.suggestions || []));
            renderClassifySuggestions();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17DiffBtn')?.addEventListener('click', async () => {
        if (!activeVersions || activeVersions.versions.length < 2)
            return;
        const base = activeVersions.versions[1];
        const target = activeVersions.versions[0];
        if (!base || !target)
            return;
        try {
            const raw = await libClient.diffVersions(base.paper_id, target.paper_id, activeVersions.work_id);
            activeDiff = (0, pdf17_api_1.normalizeVersionDiff)(raw);
            renderVersionDrawer();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17DiffAiBtn')?.addEventListener('click', async () => {
        if (!activeVersions || activeVersions.versions.length < 2)
            return;
        const base = activeVersions.versions[1];
        const target = activeVersions.versions[0];
        if (!base || !target)
            return;
        try {
            activeDiffSummary = await libClient.summarizeVersionDiff(base.paper_id, target.paper_id, activeVersions.work_id);
            renderVersionDrawer();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('p17CloseVerBtn')?.addEventListener('click', () => { activeVersions = null; renderVersionDrawer(); });
    root.addEventListener('click', async (e) => {
        const target = e.target;
        if (!target)
            return;
        const qCancel = target.closest('.p17-q-cancel');
        if (qCancel?.dataset.qid) {
            queue.cancel(qCancel.dataset.qid);
            renderQueue();
            return;
        }
        const qRetry = target.closest('.p17-q-retry');
        if (qRetry?.dataset.qid) {
            const it = queue.retry(qRetry.dataset.qid);
            renderQueue();
            if (it) {
                const fd = new FormData();
                fd.append('file', it.file);
                queue.startUpload(it.id);
                renderQueue();
                try {
                    const resp = await libClient.uploadSingle(fd);
                    queue.complete(it.id, resp);HJ.event('上传完成 · '+it.file.name);
                    archiveUpload(it.file, resp);
                    await loadPublicLibrary();
                }
                catch (err) {
                    HJ.event('上传失败 · '+it.file.name);queue.fail(it.id, err.message);
                }
                renderQueue();
            }
            return;
        }
        const verBtn = target.closest('.p17-open-ver-btn');
        if (verBtn?.dataset.workId) {
            void openVersionDrawer(verBtn.dataset.workId);
            return;
        }
        const setDefBtn = target.closest('.p17-set-def-btn');
        if (setDefBtn?.dataset.wid && setDefBtn.dataset.pid) {
            try {
                activeVersions = await libClient.setDefaultVersion(setDefBtn.dataset.wid, setDefBtn.dataset.pid);
                renderVersionDrawer();
                await loadPublicLibrary();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const favBtn = target.closest('.p17-fav-btn');
        if (favBtn?.dataset.pid) {
            try {
                await libClient.updateMeta(favBtn.dataset.pid, { favorite: favBtn.dataset.fav !== '1' });
                const item=libState.papers.find(p=>p.paper_id===favBtn.dataset.pid);
                if(item&&favBtn.dataset.fav!=='1'&&!HJ.shelf().some(b=>b.filename===item.filename))HJ.notice('已收藏','同时加入书架',()=>HJ.saveBooks([item]));
                await loadPublicLibrary();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const delBtn = target.closest('.p17-del-btn');
        if (delBtn?.dataset.pid) {
            const pid = delBtn.dataset.pid;
            const flow = new pdf17_components_1.DeleteFlowController(caps.runtime);
            const paper = libState.papers.find((x) => x.paper_id === pid);
            const prep = flow.prepare(paper);
            if (prep.requiresDoubleConfirm) {
                if (!window.confirm(`公网模式将永久删除「${prep.title}」，确认继续？`))
                    return;
                flow.advancePublicConfirm();
                if (!window.confirm('二次确认：删除后不可恢复（共享 OCR 缓存受保护），确定删除？'))
                    return;
                flow.advancePublicConfirm();
            }
            else if (!window.confirm(`将「${prep.title}」移入本地回收站（保留 7 天）？`)) {
                return;
            }
            try {
                await libClient.deletePaper(pid, { mode: prep.mode });
                await loadPublicLibrary();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const restoreBtn = target.closest('.p17-restore-btn');
        if (restoreBtn?.dataset.pid) {
            try {
                await libClient.restoreFromTrash(restoreBtn.dataset.pid);
                await loadPublicLibrary();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const applyCls = target.closest('.p17-apply-cls');
        if (applyCls?.dataset.pid) {
            const item = libState.pendingClassifications[applyCls.dataset.pid];
            if (!item)
                return;
            try {
                await libClient.applyClassification([{ paper_id: item.paper_id, bucket: item.suggested_bucket, tags: item.suggested_tags }]);
                libState.confirmAiSuggestion(item.paper_id);
                renderClassifySuggestions();
                await loadPublicLibrary();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const ingestBtn = target.closest('.p17-ingest-temp-btn');
        if (ingestBtn?.dataset.tid) {
            try {
                await accClient.ingestTemporary(ingestBtn.dataset.tid);
                await refreshAccount();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const pFav = target.closest('.p17-p-fav');
        if (pFav?.dataset.did) {
            try {
                await accClient.updatePersonalMeta(pFav.dataset.did, { favorite: pFav.dataset.fav !== '1' });
                await refreshAccount();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const pProj = target.closest('.p17-p-proj');
        if (pProj?.dataset.did) {
            const val = window.prompt('输入个人研读项目（多个用逗号隔开）：', pProj.dataset.projs || '');
            if (val === null)
                return;
            const projects = Array.from(new Set(val.split(/[,，]/).map((s) => s.trim()).filter(Boolean)));
            try {
                await accClient.updatePersonalMeta(pProj.dataset.did, { projects });
                await refreshAccount();
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const pDel = target.closest('.p17-p-del');
        if (pDel?.dataset.did) {
            if (!window.confirm('确认删除该个人隔离文献？'))
                return;
            try {
                await accClient.deletePersonal(pDel.dataset.did);
                await refreshAccount();
            }
            catch (err) {
                showNotice(err.message, true);
            }
        }
    });
    root.addEventListener('change', async (e) => {
        const target = e.target;
        if (!target)
            return;
        if (target.classList.contains('p17-sel-chk')) {
            const pid = target.dataset.pid;
            if (pid) {
                libState.toggleSelect(pid);
                renderBatchBar();
            }
        }
        else if (target.classList.contains('p17-prog-sel')) {
            const sel = target;
            if (sel.dataset.pid) {
                try {
                    await libClient.updateMeta(sel.dataset.pid, { reading_progress: sel.value });
                }
                catch (err) {
                    showNotice(err.message, true);
                }
            }
        }
    });
    function currentInterestScope() {
        return (0, r14_api_1.resolveInterestScopeKey)({ accountAvailable, session });
    }
    function renderInterestBar() {
        const bar = byId('p17InterestBar');
        const summaryEl = byId('p17InterestSummary');
        const catInput = byId('p17InterestCats');
        const kwInput = byId('p17InterestKws');
        if (!bar)
            return;
        (0, r14_api_1.clearLegacyGlobalInterest)();
        if (accountAvailable && !session?.authenticated) {
            if (catInput)
                catInput.value = '';
            if (kwInput)
                kwInput.value = '';
            bar.hidden = true;
            return;
        }
        const prof = (0, r14_api_1.loadInterestProfile)(undefined, currentInterestScope());
        if (prof.skipped && !prof.categories.length && !prof.keywords.length) {
            if (catInput)
                catInput.value = '';
            if (kwInput)
                kwInput.value = '';
            bar.hidden = true;
            return;
        }
        bar.hidden = false;
        if (catInput)
            catInput.value = prof.categories.join(',');
        if (kwInput)
            kwInput.value = prof.keywords.join(',');
        if (summaryEl) {
            summaryEl.textContent = prof.categories.length || prof.keywords.length
                ? `当前偏好：${[...prof.categories, ...prof.keywords].join('、')}`
                : '可选设置您的研究兴趣，用于「发现」页每日/每周推荐（可随时跳过）。';
        }
    }
    byId('p17SaveInterestBtn')?.addEventListener('click', () => {
        const cats = (byId('p17InterestCats')?.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        const kws = (byId('p17InterestKws')?.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        (0, r14_api_1.saveInterestProfile)({ categories: cats, keywords: kws, skipped: false }, undefined, currentInterestScope());
        renderInterestBar();
        showNotice('研究兴趣已保存，可在「发现」页直接应用推荐。');
    });
    byId('p17SkipInterestBtn')?.addEventListener('click', () => {
        (0, r14_api_1.saveInterestProfile)({ categories: [], keywords: [], skipped: true }, undefined, currentInterestScope());
        renderInterestBar();
    });
    renderInterestBar();
    renderTabs();
    void Promise.all([loadPublicLibrary(), refreshAccount()]);
}

  }
  };
  var cache = {};
  function req(id) {
    if (cache[id]) return cache[id].exports;
    if (!factories[id]) throw new Error('Unknown bundle module: ' + id);
    var mod = { exports: {} };
    cache[id] = mod;
    factories[id](req, mod, mod.exports);
    return mod.exports;
  }
  var types = req("./pdf17-types");
  var api = req("./pdf17-api");
  var comp = req("./pdf17-components");
  var acc = req("./pdf17-account");
  var r14api = req("./r14-api");
  var app = req("./pdf17-library-app");
  global.PDF17 = Object.assign({}, types, api, comp, acc, r14api, app);
  global.PDF17Api = api;
  global.PDF17Components = comp;
})(typeof window !== 'undefined' ? window : globalThis);
