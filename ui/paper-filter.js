// 两个论文选择器继续使用各自的列表与勾选状态，只在这里统一搜索。
document.querySelectorAll('[data-paper-filter]').forEach(mount => {
  const picker = mount.closest('details');
  const list = mount.nextElementSibling;
  if (!picker || !list) return;

  mount.classList.add('paper-filter');
  const label = document.createElement('label');
  label.className = 'paper-filter__label';
  label.textContent = '搜索论文';
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = '标题或文件名';
  label.appendChild(input);
  const empty = document.createElement('p');
  empty.className = 'paper-filter__empty';
  empty.setAttribute('role', 'status');
  empty.textContent = '没有匹配的论文';
  mount.append(label, empty);

  function filter() {
    const query = input.value.trim().toLocaleLowerCase();
    const rows = Array.from(list.querySelectorAll('label'));
    for (const row of rows) {
      const filename = row.querySelector('input[type="checkbox"]')?.value || '';
      row.hidden = !(`${row.textContent} ${filename}`.toLocaleLowerCase().includes(query));
    }
    empty.hidden = rows.length === 0 || rows.some(row => !row.hidden);
  }

  input.addEventListener('input', filter);
  picker.addEventListener('toggle', () => {
    if (!picker.open) {
      input.value = '';
      filter();
    }
  });
  new MutationObserver(filter).observe(list, { childList: true });
  filter();
});
