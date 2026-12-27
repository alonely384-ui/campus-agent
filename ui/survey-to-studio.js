(() => {
  const transferKey = 'hj3.survey-to-studio.v1';
  const docsKey = 'hengjian.studio21.docs.v1';
  const activeKey = 'hengjian.studio21.active.v1';
  const text = node => node?.textContent.trim() || '';

  function collectSurvey() {
    const sections = [...document.querySelectorAll('#narOutput article.in-sec-card:not(.rejected)')]
      .map(card => ({ heading: text(card.querySelector('h4')), body: text(card.querySelector('p')) }))
      .filter(section => section.body);
    const sources = [];
    for (const proof of document.querySelectorAll('#proof21 details[id^="proof-"]')) {
      const key = proof.id.slice('proof-'.length);
      const title = text(proof.querySelector('summary')).slice(key.length + 2).trim();
      for (const anchor of proof.querySelectorAll('a[href]')) {
        const url = new URL(anchor.href);
        const filename = url.searchParams.get('paper');
        const page = url.searchParams.get('page');
        if (url.origin === location.origin && /\/reader\.html$/.test(url.pathname) &&
            filename && /^[1-9]\d*$/.test(page || '')) {
          sources.push({ key, title, filename, page, quote: text(anchor) });
        }
      }
    }
    return { sections, sources };
  }

  function initInsight(link) {
    const status = document.getElementById('narStatus');
    const refresh = () => {
      const payload = collectSurvey();
      link.hidden = !text(status).startsWith('已生成') ||
        !payload.sources.length || !payload.sections.length;
    };
    const observer = new MutationObserver(refresh);
    for (const element of [status, document.getElementById('narOutput'), document.getElementById('proof21')]) {
      observer.observe(element, { childList: true, subtree: true, characterData: true });
    }
    refresh();
    link.addEventListener('click', () => {
      refresh();
      if (link.hidden) return;
      try {
        const payload = collectSurvey();
        if (!payload.sections.length || !payload.sources.length) return;
        payload.id = 'survey_' + crypto.randomUUID();
        sessionStorage.setItem(transferKey, JSON.stringify(payload));
        location.assign('../studio21/index.html?import=survey');
      } catch {
        document.getElementById('surveyTransferStatus').textContent = '传递失败，请先导出 Markdown。';
      }
    });
  }

  function buildDocument(payload) {
    const firstCitation = new Map();
    const references = payload.sources.map((source, index) => {
      const key = 'C' + (index + 1);
      if (!firstCitation.has(source.key)) firstCitation.set(source.key, key);
      const query = new URLSearchParams({ paper: source.filename, page: source.page });
      return {
        key,
        title: source.title,
        text: source.title + ' · ' + source.quote,
        url: '../reader.html?' + query,
      };
    });
    const body = payload.sections.map(section =>
      '## ' + section.heading + '\n\n' + section.body.replace(/\[([^\]\n]+)\]/g,
        (marker, key) => firstCitation.has(key) ? '[' + firstCitation.get(key) + ']' : marker)
    ).join('\n\n');
    const evidence = references.map(ref => '[' + ref.key + '] ' + ref.text + '\n\n' + ref.url).join('\n\n');
    const now = Date.now();
    return {
      id: payload.id,
      title: '领域综述',
      idea: '',
      followups: { focus: '', comparison: '', boundary: '', custom: '' },
      selectedFilenames: [...new Set(payload.sources.map(source => source.filename))],
      markdown: body + '\n\n## 综述证据\n\n' + evidence,
      references,
      createdAt: now,
      updatedAt: now,
    };
  }

  function importIntoStudio(status) {
    const url = new URL(location.href);
    if (url.searchParams.get('import') !== 'survey') return;
    try {
      const payload = JSON.parse(sessionStorage.getItem(transferKey) || 'null');
      if (!payload?.sections?.length || !payload?.sources?.length) {
        status.textContent = '没有待导入的综述，请返回领域洞察重新发送。';
        return;
      }
      const docs = JSON.parse(localStorage.getItem(docsKey) || '[]');
      if (!Array.isArray(docs)) throw new Error('Invalid document store');
      if (!docs.some(doc => doc.id === payload.id)) {
        const serialized = JSON.stringify([buildDocument(payload), ...docs]);
        if (serialized.length > 500000) throw new Error('Document store capacity exceeded');
        localStorage.setItem(docsKey, serialized);
      }
      localStorage.setItem(activeKey, JSON.stringify(payload.id));
      sessionStorage.removeItem(transferKey);
      url.searchParams.delete('import');
      history.replaceState(history.state, '', url);
      status.textContent = '已新建领域综述文稿并带入引文。';
    } catch {
      status.textContent = '导入失败，综述仍可在领域洞察重新发送。';
    }
  }

  const link = document.getElementById('surveyToStudio');
  if (link) initInsight(link);
  const status = document.getElementById('surveyImportStatus');
  if (status) importIntoStudio(status);
})();
