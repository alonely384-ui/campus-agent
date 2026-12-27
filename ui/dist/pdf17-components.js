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
