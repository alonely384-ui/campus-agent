/* Shared public and account PDF adapter for the fix11 release. */
window.PublicReader = (() => {
  const apiBase = location.pathname.includes('/v3/ui/') ? '/v3' : '';
  let pending;
  let rows = [];
  function downloadPath(row) {
    if (row.document_id) return apiBase + '/documents/' + encodeURIComponent(String(row.document_id)) + '/download';
    if (row.public_key) return apiBase + '/documents/public/' + encodeURIComponent(String(row.public_key)) + '/download';
    return apiBase + '/files/' + encodeURIComponent(String(row.id)) + '/pdf';
  }
  function catalog(force = false) {
    if (force) pending = null;
    if (!pending) {
      pending = fetch(apiBase + '/papers/files/public', {credentials:'same-origin',cache:'no-store'})
        .then(async response => {
          if (!response.ok) throw Error('论文列表加载失败，请刷新重试');
          const data = await response.json();
          if (!Array.isArray(data.files)) throw Error('论文元数据格式无效');
          rows = data.files.filter(row => row && typeof row.filename === 'string' &&
            (row.id != null || row.document_id != null || row.public_key != null)).map(row => ({
              ...row,
              public_key:row.public_key || (row.public === true && String(row.id).startsWith('public/') ? String(row.id).slice(7) : undefined),
              document_id:row.document_id || (row.public === false ? row.id : undefined)
            }));
          // Upload return navigation uses the opaque account document id as its reader key.
          const params = new URLSearchParams(location.search);
          const id = params.get('document');
          if (id && /^[a-f0-9]{32}$/.test(id) && !rows.some(row => row.filename === id + '.pdf')) {
            rows.push({id,document_id:id,filename:id+'.pdf',title:params.get('title')||'上传的论文'});
          }
          return rows;
        }).catch(error => { pending = null; throw error; });
    }
    return pending;
  }
  function hasFile(filename) { return rows.some(row => row.filename === filename); }
  async function pdfUrl(filename) {
    const row = (await catalog()).find(item => item.filename === filename);
    if (!row) throw Error('这篇论文尚未提供站内 PDF');
    return downloadPath(row);
  }
  async function catalogResponse() {
    return new Response(JSON.stringify({papers:await catalog()}), {
      status:200, headers:{'Content-Type':'application/json'}
    });
  }
  async function upload(file) {
    if (!file || !file.size) throw Error('请选择非空 PDF 文件');
    if (file.size > 32 * 1024 * 1024) throw Error('PDF 文件不能超过 32 MiB');
    if (!/\.pdf$/i.test(file.name)) throw Error('请选择 PDF 文件');
    if (!window.hjLogin?.session || window.hjLogin.guest) throw Error('请使用注册账户登录后上传');
    const response = await fetch(apiBase + '/documents/upload', {
      method:'POST',credentials:'same-origin',
      headers:{'Content-Type':'application/pdf','X-Workspace':window.hjLogin.session,'X-Filename':encodeURIComponent(file.name)},
      body:file
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(typeof data.detail === 'string' ? data.detail : '上传失败，请重试');
    if (!/^[a-f0-9]{32}$/.test(String(data.id))) throw Error('上传已返回，但文档编号无效，请刷新论文列表确认');
    pending = null;
    return data;
  }
  return {catalog,hasFile,pdfUrl,catalogResponse,upload};
})();
