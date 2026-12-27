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
                statusEl.textContent = `运行模式：${caps.runtime === 'public' ? '公网只读' : '本地模式'} · 账号服务未挂载（/account18 返回 404）`;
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
                statusEl.textContent = `当前未登录（${caps.runtime === 'public' ? '公网访客只读' : '本地模式'}）`;
            if (quotaEl)
                quotaEl.textContent = (0, pdf17_account_1.formatQuotaSummary)(null);
            if (formEl)
                formEl.hidden = false;
            if (logoutBtn)
                logoutBtn.hidden = true;
            if (guestBtn)
                guestBtn.hidden = false;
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
        const prev = libState.filters.project;
        const names = Array.from(new Set(libState.papers.flatMap((p) => p.projects || []))).sort();
        sel.replaceChildren(new Option('全部研读项目', ''));
        for (const n of names)
            sel.add(new Option(n, n));
        sel.value = prev;
        if (sel.selectedIndex < 0)
            sel.selectedIndex = 0;
        if (!bar)
            return;
        if (!prev) {
            bar.hidden = true;
            return;
        }
        const scope = libState.getProjectPaperScope(prev);
        const firstFile = scope.filenames[0] || '';
        const joined = encodeURIComponent(scope.filenames.join(','));
        bar.hidden = false;
        bar.innerHTML = `
      <span>项目「<strong>${(0, pdf17_components_1.escHtml)(prev)}</strong>」已选 <strong>${scope.paperIds.length}</strong> 篇文献（仅传递范围，不复制 PDF）：</span>
      <a class="btn-sm" href="index.html?source=${encodeURIComponent(firstFile)}&project=${encodeURIComponent(prev)}">单篇/跨篇问答</a>
      <a class="btn-sm" href="compare.html?sources=${joined}&project=${encodeURIComponent(prev)}">多篇对比</a>
      <a class="btn-sm" href="atlas.html?project=${encodeURIComponent(prev)}">引用星图</a>
      <a class="btn-sm" href="analysis.html?project=${encodeURIComponent(prev)}">综述分析</a>
    `;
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
        const list = libState.filters.inTrash ? trashRows : libState.filteredPapers();
        if (countEl)
            countEl.textContent = libState.filters.inTrash ? `回收站 ${list.length} 篇` : `${list.length} / ${libState.papers.length} 篇`;
        box.className = libState.viewMode === 'card' ? 'p17-grid-cards' : 'lib-list';
        if (!list.length) {
            box.innerHTML = `<div class="empty">${libState.filters.inTrash ? '本地回收站为空。' : '当前筛选条件下没有文献。'}</div>`;
            return;
        }
        box.innerHTML = list.map((p) => {
            const checked = libState.selectedIds.includes(p.paper_id) ? 'checked' : '';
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
           <a class="btn-sm" href="reader.html?paper=${encodeURIComponent(p.filename)}&page=1">阅读原文</a>
           <button type="button" class="btn-sm btn-danger p17-del-btn" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}">删除</button>`;
            return `<div class="lib-row ${libState.viewMode === 'card' ? 'p17-card-item' : ''}">
        <div class="p17-row-main">
          <label class="p17-chk"><input type="checkbox" class="p17-sel-chk" data-pid="${(0, pdf17_components_1.escHtml)(p.paper_id)}" ${checked} /></label>
          <div class="p17-row-info">
            <div class="p17-row-title">${(0, pdf17_components_1.escHtml)(p.title || p.filename)} ${verBadge} ${modeBadge} ${ocrTag}</div>
            <div class="meta">${(0, pdf17_components_1.escHtml)(p.filename)} · ${p.pages || 0} 页 · ${fmtSize(p.size || 0)} ${projs} ${tags}</div>
          </div>
        </div>
        <div class="act p17-row-acts">${actions}</div>
      </div>`;
        }).join('');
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
        legacyFallbackNotice = '';
        try {
            caps = await libClient.getCapabilities();
        }
        catch {
            caps = { ...caps, runtime: 'local', can_upload: true };
        }
        try {
            const [libResp, ocrResp] = await Promise.all([
                libClient.listLibrary(libState.toApiQuery()),
                fetchBound('/papers/ocr-status').then((r) => (r.ok ? r.json() : null)).catch(() => null),
            ]);
            libState.papers = Array.isArray(libResp.papers) ? libResp.papers : [];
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
    async function handleFilesUpload(fileList, entry) {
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
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            queue.startUpload(it.id, ctrl);
            renderQueue();
            try {
                const fd = new FormData();
                fd.append('file', it.file);
                const resp = await libClient.uploadSingle(fd, ctrl?.signal);
                queue.complete(it.id, resp);
            }
            catch (err) {
                queue.fail(it.id, err.message || '上传失败');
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
        libState.setFilter({ project: e.target.value });
        renderProjectBar();
        renderPublicList();
    });
    byId('p17SearchInput')?.addEventListener('input', (e) => {
        libState.setFilter({ q: e.target.value });
        renderPublicList();
    });
    byId('p17FileInput')?.addEventListener('change', (e) => {
        void handleFilesUpload(e.target.files, 'picker');
    });
    byId('p17FolderInput')?.addEventListener('change', (e) => {
        void handleFilesUpload(e.target.files, 'folder');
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
    byId('p17BatchProjBtn')?.addEventListener('click', async () => {
        const name = window.prompt('输入要关联的研读项目名称：');
        if (!name || !name.trim())
            return;
        try {
            await libClient.batchAction({ paper_ids: libState.selectedIds, add_projects: [name.trim()], action: 'add_projects' });
            await loadPublicLibrary();
        }
        catch (err) {
            showNotice(err.message, true);
        }
    });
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
                    queue.complete(it.id, await libClient.uploadSingle(fd));
                    await loadPublicLibrary();
                }
                catch (err) {
                    queue.fail(it.id, err.message);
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
