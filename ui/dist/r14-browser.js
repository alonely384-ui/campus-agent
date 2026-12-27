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
        uploadSingle(formData, signal) {
            return requestJson('/papers/upload', { method: 'POST', body: formData, signal });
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
  "./r14-discover-app": function (require, module, exports) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mountDiscoverPage = mountDiscoverPage;
const pdf17_account_1 = require("./pdf17-account");
const pdf17_api_1 = require("./pdf17-api");
const pdf17_components_1 = require("./pdf17-components");
const r14_api_1 = require("./r14-api");
function byId(id) {
    return document.getElementById(id);
}
const GRADE_LABEL = {
    verified_exact: { text: '精确核验', cls: 'p17-badge-text' },
    verified_context: { text: '语境核验', cls: 'p17-badge-default' },
    metadata_only: { text: '仅元数据', cls: 'p17-badge-warn' },
    ambiguous: { text: '存在歧义', cls: 'p17-badge-warn' },
    unresolved: { text: '未核实', cls: 'p17-badge-err' },
};
function mountDiscoverPage() {
    const root = byId('r14Root');
    if (!root || typeof window === 'undefined' || typeof window.fetch !== 'function')
        return;
    const fetchBound = window.fetch.bind(window);
    const accClient = (0, pdf17_account_1.createAccountClient)(fetchBound);
    const libClient = (0, pdf17_api_1.createLibraryClient)(fetchBound);
    const r14 = (0, r14_api_1.createR14Client)(fetchBound, { getCsrfToken: () => accClient.getCsrfToken() });
    let session = null;
    let accountAvailable = false;
    let caps = null;
    let runtimeMode = 'local';
    let searchItems = [];
    let recItems = [];
    let lastSubId = '';
    function showNotice(msg, isError = false) {
        const el = byId('r14Notice');
        if (!el)
            return;
        el.textContent = msg;
        el.className = `p17-notice ${isError ? 'p17-notice--err' : 'p17-notice--info'}`;
        el.hidden = !msg;
    }
    function currentInterestScope() {
        return (0, r14_api_1.resolveInterestScopeKey)({ accountAvailable, session });
    }
    function renderTopStatus() {
        const el = byId('r14AuthSummary');
        if (!el)
            return;
        const interest = (0, r14_api_1.loadInterestProfile)(undefined, currentInterestScope());
        const interestTxt = interest.categories.length || interest.keywords.length
            ? `已同步兴趣：${[...interest.categories, ...interest.keywords].join('、')}`
            : (interest.skipped ? '已跳过兴趣设置（可在论文库随时补充）' : '尚未设置兴趣偏好（可在论文库设置）');
        if (!accountAvailable) {
            el.innerHTML = `运行模式：<strong>${runtimeMode === 'public' ? '公网' : '本地'}</strong> · 账号服务未挂载 · ${(0, pdf17_components_1.escHtml)(interestTxt)}`;
            return;
        }
        const who = session?.has_session
            ? `${session.user?.username ? session.user.username + ' · ' : ''}${(0, pdf17_account_1.formatRoleLabel)(session.role)}`
            : '未登录游客';
        el.innerHTML = `当前身份：<strong>${(0, pdf17_components_1.escHtml)(who)}</strong>（${runtimeMode === 'public' ? '公网' : '本地'}） · ${(0, pdf17_components_1.escHtml)(interestTxt)}`;
    }
    function applyInterestDefaults() {
        (0, r14_api_1.clearLegacyGlobalInterest)();
        const interest = (0, r14_api_1.loadInterestProfile)(undefined, currentInterestScope());
        const catInput = byId('r14SubCats');
        const kwInput = byId('r14SearchInput');
        if (catInput) {
            catInput.value = interest.categories.join(',');
        }
        if (kwInput) {
            kwInput.placeholder = interest.keywords.length
                ? `例如 ${interest.keywords[0]}、1706.03762、DOI 或参考条目…`
                : '输入论文标题、关键词、DOI、arXiv ID 或参考条目…';
        }
    }
    function renderSearchItems() {
        const box = byId('r14SearchList');
        if (!box)
            return;
        if (!searchItems.length) {
            box.innerHTML = '<div class="empty">输入标题、关键词、DOI、arXiv ID、URL 或参考条目后点击搜索。</div>';
            return;
        }
        box.innerHTML = searchItems.map((it) => {
            const oa = it.open_access || { status: 'unknown' };
            const downloadable = (0, r14_api_1.canDownloadItem)(it);
            const pubPerm = (0, r14_api_1.evaluatePublicDownloadPermission)(caps, session);
            const canClickDownload = downloadable && pubPerm.allowed;
            const btnLabel = !downloadable
                ? (it.ambiguous ? '歧义禁下载' : '无开放PDF')
                : pubPerm.buttonLabel;
            const btnTitle = !downloadable
                ? '存在歧义或无合法开放 PDF，禁止自动下载'
                : (pubPerm.allowed ? '下载并校验 PDF 后入库' : pubPerm.reason);
            const sourceUrl = (oa.status === 'open' && oa.pdf_url) ? oa.pdf_url : (it.sources?.[0]?.url || '');
            const originLinkHtml = sourceUrl
                ? `<a class="btn-sm r14-origin-link" href="${(0, pdf17_components_1.escHtml)(sourceUrl)}" target="_blank" rel="noopener">${oa.status === 'open' && oa.pdf_url ? '查看开放原文' : '来源链接'}</a>`
                : '';
            const idTags = [
                it.identifiers?.doi ? `DOI:${it.identifiers.doi}` : '',
                it.identifiers?.arxiv_id ? `arXiv:${it.identifiers.arxiv_id}` : '',
            ].filter(Boolean).join(' · ');
            const ambHtml = it.ambiguous
                ? `<div class="offline-tip">消歧警告（${(0, pdf17_components_1.escHtml)(it.ambiguity?.reason || '存在多候选冲突')}，禁止自动下载）：${(it.ambiguity?.candidates || []).map((c) => (0, pdf17_components_1.escHtml)(c.title || c.doi || c.arxiv_id || '候选')).join(' / ')}</div>`
                : '';
            const ghHtml = it.github?.url
                ? `<a class="btn-sm" href="${(0, pdf17_components_1.escHtml)(it.github.url)}" target="_blank" rel="noopener">GitHub${it.github.verified ? ' ✓' : ''}</a>`
                : '';
            return `<div class="rec-row">
        <div class="rec-title">${(0, pdf17_components_1.escHtml)(it.title)} ${it.ambiguous ? '<span class="p17-badge p17-badge-warn">需消歧</span>' : ''} <span class="p17-badge p17-badge-old">元数据:${(0, pdf17_components_1.escHtml)(it.metadata_quality?.status || 'unknown')}</span> <span class="p17-badge ${oa.status === 'open' ? 'p17-badge-text' : 'p17-badge-err'}">开放获取:${(0, pdf17_components_1.escHtml)(oa.status)}</span></div>
        <div class="rec-meta" style="margin-top:6px;">
          <span>${(0, pdf17_components_1.escHtml)((it.authors || []).slice(0, 3).join('、') || '作者未知')}</span>
          ${it.year ? `<span>${it.year}</span>` : ''}
          ${idTags ? `<span>${(0, pdf17_components_1.escHtml)(idTags)}</span>` : ''}
          <span class="score">匹配 ${Number(it.score || 0).toFixed(2)}</span>
          <span class="act">
            ${originLinkHtml}
            ${ghHtml}
            <button type="button" class="btn-sm btn-primary r14-dl-btn" data-id="${(0, pdf17_components_1.escHtml)(it.id)}" ${canClickDownload ? '' : 'disabled'} title="${(0, pdf17_components_1.escHtml)(btnTitle)}">${(0, pdf17_components_1.escHtml)(btnLabel)}</button>
          </span>
        </div>
        ${ambHtml}
      </div>`;
        }).join('');
    }
    function renderReferences(refs, relations) {
        const box = byId('r14RefList');
        if (!box)
            return;
        if (!refs.length) {
            box.innerHTML = '<div class="empty">暂无参考文献解析结果。</div>';
            return;
        }
        const relMap = new Map(relations.map((r) => [r.to, r]));
        box.innerHTML = refs.map((r) => {
            const g = GRADE_LABEL[r.grade] || GRADE_LABEL.unresolved;
            const rel = relMap.get(r.reference_id) || r.graph_relation;
            const ctxs = (r.contexts || []).map((c) => `<li>第 ${c.page} 页：${(0, pdf17_components_1.escHtml)(c.quote)}</li>`).join('');
            return `<div class="rec-row">
        <div class="rec-title">[${r.index}] ${(0, pdf17_components_1.escHtml)(r.title || r.raw)} <span class="p17-badge ${g.cls}">${(0, pdf17_components_1.escHtml)(g.text)}</span> ${rel ? `<span class="p17-badge p17-badge-old">${(0, pdf17_components_1.escHtml)(rel.relation_type)} · 重要度:${(0, pdf17_components_1.escHtml)(rel.importance)}</span>` : ''}</div>
        <div class="rec-meta" style="margin-top:4px;"><span>${(0, pdf17_components_1.escHtml)((r.authors || []).join('、') || '')}</span> ${r.year ? `<span>${r.year}</span>` : ''}</div>
        ${ctxs ? `<ul style="margin:6px 0 0 18px;font-size:12px;color:var(--text-secondary);">${ctxs}</ul>` : '<div class="meta-line">未检出原文引用语境</div>'}
      </div>`;
        }).join('');
    }
    function renderRecommendations() {
        const box = byId('r14RecList');
        if (!box)
            return;
        if (!recItems.length) {
            box.innerHTML = '<div class="empty">暂无推荐条目。可选择论文/项目/分类后点击「生成或刷新推荐」。</div>';
            return;
        }
        box.innerHTML = (0, r14_api_1.sortRecommendationsByScore)(recItems).map((it) => {
            const reasonsHtml = (it.reasons || []).map((rs) => `<span class="p17-chip">${(0, pdf17_components_1.escHtml)(rs.type)}: ${(0, pdf17_components_1.escHtml)(rs.text)}</span>`).join('');
            const ghHtml = it.github?.url
                ? `<a class="btn-sm" href="${(0, pdf17_components_1.escHtml)(it.github.url)}" target="_blank" rel="noopener">GitHub${it.github.verified ? ' ✓ 已核实' : ''}</a>${it.github.evidence ? `<span class="meta-line">（${(0, pdf17_components_1.escHtml)(it.github.evidence)}）</span>` : ''}`
                : '';
            return `<div class="rec-row">
        <div class="rec-title">${(0, pdf17_components_1.escHtml)(it.title)} ${it.year ? `(${it.year})` : ''} <span class="score">总分 ${Number(it.score || 0).toFixed(2)}</span></div>
        <div class="rec-reason">${reasonsHtml || '无推荐理由'}</div>
        <div class="rec-meta">
          ${ghHtml}
          <span class="act">
            <button type="button" class="btn-sm vote-btn ${it.feedback === 'up' ? 'on' : ''}" data-key="${(0, pdf17_components_1.escHtml)(it.key)}" data-vote="up">👍 有用</button>
            <button type="button" class="btn-sm vote-btn down ${it.feedback === 'down' ? 'on' : ''}" data-key="${(0, pdf17_components_1.escHtml)(it.key)}" data-vote="down">👎 不相关</button>
          </span>
        </div>
      </div>`;
        }).join('');
    }
    async function initData() {
        try {
            caps = await libClient.getCapabilities();
            runtimeMode = caps.runtime;
        }
        catch {
            caps = null;
            runtimeMode = 'local';
        }
        try {
            const probe = await accClient.probeMe();
            accountAvailable = probe.available;
            session = probe.session;
        }
        catch {
            accountAvailable = false;
        }
        try {
            const lib = await libClient.listLibrary();
            const sel = byId('r14RefPaper');
            const recSel = byId('r14RecPaper');
            const papers = lib.papers || [];
            if (sel) {
                sel.replaceChildren(new Option('选择库内论文进行全引用分级…', ''));
                for (const p of papers)
                    sel.add(new Option(`${p.title || p.filename} (${p.version_label})`, p.paper_id));
            }
            if (recSel) {
                recSel.replaceChildren(new Option('不限定指定论文', ''));
                for (const p of papers)
                    recSel.add(new Option(p.title || p.filename, p.paper_id));
            }
        }
        catch {
            /* 忽略旧版库 404 */
        }
        applyInterestDefaults();
        renderTopStatus();
        renderSearchItems();
        renderRecommendations();
    }
    // 搜索表单
    byId('r14SearchForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const q = (byId('r14SearchInput')?.value || '').trim();
        const kindSel = (byId('r14SearchKind')?.value || 'auto');
        if (!q)
            return;
        const statusEl = byId('r14SearchStatus');
        if (statusEl)
            statusEl.textContent = '正在多源检索与消歧…';
        try {
            const kind = kindSel === 'auto' ? (0, r14_api_1.detectSearchKind)(q) : kindSel;
            const resp = await r14.search({
                query: q,
                kind,
                doi: kind === 'doi' ? q.replace(/^doi:\s*/i, '') : '',
                arxiv_id: kind === 'arxiv' ? q.replace(/^arxiv:\s*/i, '') : '',
                url: kind === 'url' ? q : '',
                reference: kind === 'reference' ? q : null,
            });
            searchItems = resp.items || [];
            renderSearchItems();
            const pText = Object.entries(resp.providers || {})
                .map(([k, v]) => `${k}:${v.status}(${v.count})`)
                .join(' · ');
            if (statusEl) {
                statusEl.textContent = `找到 ${searchItems.length} 条 · 歧义 ${resp.ambiguous_count} 条${resp.degraded ? '（部分源降级）' : ''} · ${pText}`;
            }
            showNotice('');
        }
        catch (err) {
            const eObj = err;
            const msg = eObj.status === 404 ? 'R14 后端检索接口尚未挂载（/r14/discover/search 404）。' : (eObj.message || '检索失败');
            if (statusEl)
                statusEl.textContent = msg;
            showNotice(msg, true);
        }
    });
    // 全量参考文献分级
    byId('r14AnalyzeRefBtn')?.addEventListener('click', async () => {
        const pid = byId('r14RefPaper')?.value || '';
        const enrich = Boolean(byId('r14RefEnrich')?.checked);
        const statusEl = byId('r14RefStatus');
        if (!pid) {
            showNotice('请先选择一篇库内论文。', true);
            return;
        }
        if (statusEl)
            statusEl.textContent = '正在抽取全部参考文献并核验原文语境…';
        try {
            const [ana, rel] = await Promise.all([
                r14.analyzeReferences({ paper_id: pid, include_contexts: true, enrich, provider: enrich ? 'auto' : 'offline_stub' }),
                r14.getRelations(pid).catch(() => ({ paper_id: pid, count: 0, owner: 'self', items: [] })),
            ]);
            renderReferences(ana.references || [], rel.items || []);
            if (statusEl) {
                statusEl.textContent = `共提取 ${ana.extraction.all_references} 条（去重 ${ana.extraction.unique_references} 条，未截断=${!ana.extraction.truncated}）`;
            }
            showNotice('');
        }
        catch (err) {
            const eObj = err;
            const msg = eObj.status === 404 ? 'R14 参考分析接口尚未挂载（/r14/references/analyze 404）。' : (eObj.message || '参考分析失败');
            if (statusEl)
                statusEl.textContent = msg;
            showNotice(msg, true);
        }
    });
    // 订阅与推荐
    byId('r14SaveSubBtn')?.addEventListener('click', async () => {
        const proj = (byId('r14SubProj')?.value || 'default').trim();
        const cats = (byId('r14SubCats')?.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        const pid = byId('r14RecPaper')?.value || '';
        const cadence = (byId('r14SubCadence')?.value || 'daily');
        try {
            const sub = await r14.saveSubscription({
                project_id: proj,
                paper_ids: pid ? [pid] : [],
                categories: cats,
                cadence,
                limit: 12,
                enabled: true,
            });
            lastSubId = sub.subscription_id;
            showNotice(`订阅已保存（${sub.subscription_id} · ${cadence === 'daily' ? '每日' : '每周'}）`);
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    byId('r14RefreshRecBtn')?.addEventListener('click', async () => {
        const proj = (byId('r14SubProj')?.value || 'default').trim();
        const cats = (byId('r14SubCats')?.value || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        const pid = byId('r14RecPaper')?.value || '';
        const cadence = (byId('r14SubCadence')?.value || 'daily');
        try {
            const resp = await r14.refreshRecommendations({
                project_id: proj,
                paper_ids: pid ? [pid] : [],
                categories: cats,
                cadence,
                limit: 12,
                include_recent: true,
            });
            recItems = resp.items || [];
            renderRecommendations();
            showNotice(`推荐已更新（共 ${recItems.length} 条 · 隔离键：${resp.cache?.isolated_by || 'user_project'}）`);
        }
        catch (err) {
            const eObj = err;
            showNotice(eObj.status === 404 ? 'R14 推荐接口尚未挂载（/r14/recommendations 404）。' : (eObj.message || '刷新失败'), true);
        }
    });
    byId('r14RunScheduleBtn')?.addEventListener('click', async () => {
        if (!lastSubId) {
            showNotice('请先保存一条订阅后再手动触发调度。', true);
            return;
        }
        const cadence = (byId('r14SubCadence')?.value || 'daily');
        try {
            await r14.runSchedule({ subscription_id: lastSubId, period: cadence });
            showNotice('订阅调度已触发。');
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
    root.addEventListener('click', async (e) => {
        const target = e.target;
        if (!target)
            return;
        const dlBtn = target.closest('.r14-dl-btn');
        if (dlBtn?.dataset.id) {
            const item = searchItems.find((x) => x.id === dlBtn.dataset.id);
            const perm = (0, r14_api_1.evaluatePublicDownloadPermission)(caps, session);
            if (!perm.allowed) {
                showNotice(perm.reason, true);
                return;
            }
            if (!item || !(0, r14_api_1.canDownloadItem)(item))
                return;
            try {
                const res = await r14.download({
                    item,
                    item_id: item.id,
                    identifiers: item.identifiers,
                    expected_title: item.title,
                });
                showNotice(`下载校验通过并已入库：${res.filename}（indexed=${res.indexed ?? 0}）`);
            }
            catch (err) {
                showNotice(err.message, true);
            }
            return;
        }
        const voteBtn = target.closest('.vote-btn');
        if (voteBtn?.dataset.key) {
            const proj = (byId('r14SubProj')?.value || 'default').trim();
            const vote = (voteBtn.dataset.vote || '');
            try {
                const res = await r14.sendFeedback({ project_id: proj, key: voteBtn.dataset.key, vote });
                recItems = recItems.map((it) => (it.key === voteBtn.dataset.key ? { ...it, feedback: res.vote || 'none' } : it));
                renderRecommendations();
            }
            catch (err) {
                showNotice(err.message, true);
            }
        }
    });
    void initData();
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
  var r14types = req("./r14-types");
  var r14api = req("./r14-api");
  var r14app = req("./r14-discover-app");
  global.R14 = Object.assign({}, r14types, r14api, r14app);
})(typeof window !== 'undefined' ? window : globalThis);
