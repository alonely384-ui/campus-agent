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
