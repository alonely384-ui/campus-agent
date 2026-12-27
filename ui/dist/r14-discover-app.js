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
