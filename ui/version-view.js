// A comparison is requested explicitly. Only text nodes receive PDF content.
window.hjVersions = (container, id) => {
  const base = location.pathname.includes('/v3/ui/') ? '/v3' : '';
  function add(parent, type, text) {
    const node = document.createElement(type);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  const button = add(container, 'button', '版本对照');
  button.type = 'button';
  button.onclick = async () => {
    const box = add(document.body, 'dialog', '');
    box.style.cssText = 'width:min(760px,92vw);max-height:78vh;overflow:auto;border:1px solid #ccd7e0;border-radius:16px;padding:24px;color:#18344c;background:white;line-height:1.65;overflow-wrap:anywhere';
    const close = add(box, 'button', '关闭');
    close.style.float = 'right';
    close.onclick = () => box.close();
    box.onclose = () => box.remove();
    add(box, 'h2', '论文版本对照');
    const title = add(box, 'p', '查找个人库中的相关版本…');
    box.showModal();
    async function get(query) {
      const response = await fetch(base + '/documents/' + id + '/versions' + query, {cache:'no-store'});
      const data = await response.json();
      if (!response.ok) throw Error(data.detail || '暂时无法对照');
      return data;
    }
    try {
      const current = await get('');
      title.textContent = '当前文献 · ' + current.filename + ' · ' + current.pages + ' 页';
      if (!current.matches.length) {
        add(box, 'p', '未找到相近版本。可上传另一版本，两个文件都会保留。');
        return;
      }
      const select = add(box, 'select', '');
      select.setAttribute('aria-label','参考版本');
      select.style.maxWidth = '100%';
      for (const m of current.matches) select.add(new Option(m.filename + ' · ' + m.pages + ' 页 · ' +
        (m.kind === 'same_arxiv' ? '同一 arXiv 编号' : '前四页文本相似'), m.id));
      const body = add(box, 'div', '');
      async function compare() {
        select.disabled = true;
        body.textContent = '正在核对原文…';
        try {
          const ref = select.value;
          const {diff} = await get('?compare=' + ref);
          body.textContent = '';
          add(body, 'p', (diff.partial ? '仅覆盖部分页面。' : '') +
            '下列为原文差异候选，换行和排版也会产生差异。点击页码核对。');
          function excerpt(label, doc, page, text) {
            const row = add(body, 'p', '');
            const link = add(row, 'a', label + ' · 第 ' + page + ' 页');
            link.href = 'reader.html?' + new URLSearchParams({document:doc,paper:doc+'.pdf',page});
            link.target = '_blank';
            link.rel = 'noopener';
            add(row, 'span', '　' + text);
          }
          for (const pair of diff.pairs) {
            add(body,'hr','');
            excerpt('参考',ref,pair.before_page,pair.before);
            excerpt('当前',id,pair.after_page,pair.after);
          }
          for (const s of diff.left_only) excerpt('参考版独有候选',ref,s.page,s.text);
          for (const s of diff.right_only) excerpt('当前版独有候选',id,s.page,s.text);
          if (!diff.pairs.length && !diff.left_only.length && !diff.right_only.length)
            add(body,'p','可比文本中未找到明确差异，请对照原文。');
        } catch (e) { body.textContent = e.message; }
        finally { select.disabled = false; }
      }
      select.onchange = compare;
      await compare();
    } catch (e) { title.textContent = e.message; }
  };
};
