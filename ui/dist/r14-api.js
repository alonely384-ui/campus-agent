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
