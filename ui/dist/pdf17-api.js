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
