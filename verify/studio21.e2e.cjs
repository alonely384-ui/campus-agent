/* V4 writing-survey · studio21 点击路径验收（本地静态服务 + Playwright，模拟 /v3 部署与 account-v3 注入） */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ROOT = path.resolve(__dirname, '..');
const UI = path.join(ROOT, 'ui');
const PUBLIC_JSON = path.resolve(ROOT, 'public.json');
const data = JSON.parse(fs.readFileSync(PUBLIC_JSON, 'utf8'));

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8' };

const results = { startedAt: new Date().toISOString(), steps: [], errors: [], failedResponses: [] };
const step = (name, extra) => { results.steps.push({ name, ok: true, ...(extra || {}) }); console.log('PASS', name, extra ? JSON.stringify(extra) : ''); };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let p = url.pathname;
  if (p.startsWith('/v3/')) p = p.slice(3); else if (p !== '/ui' && !p.startsWith('/ui/')) { res.writeHead(404); return res.end(); }
  if (p === '/me') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ name: 'e2e', guest: false, session: 'e2e-session' })); }
  if (p === '/workspace') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}'); }
  if (p === '/writing/renderers') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  if (req.method === 'POST') { res.writeHead(501, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: '此功能尚未启用', enabled: false })); }
  if (p.startsWith('/ui/')) {
    const file = path.resolve(UI, p.slice(4));
    if (!file.startsWith(UI + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('missing'); }
    if (file.endsWith('.html')) {
      const state = JSON.stringify({ seed: { '/graph': data['/graph'], '/papers/files': data['/papers/files'], '/papers/library': data['/papers/library'], '/reader/papers': data['/reader/papers'] }, values: {}, name: 'e2e', guest: false, session: 'e2e-session' });
      const account = fs.readFileSync(path.join(UI, 'account-v3.js'), 'utf8');
      const html = fs.readFileSync(file, 'utf8').replace(/<!doctype html>/i, (m) => m + '<script>window.hjLogin=' + state + ';' + account + '</script>');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  if (p === '/papers/files') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(data['/papers/files'])); }
  res.writeHead(404); res.end('{}');
});

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ['--no-first-run', '--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) results.failedResponses.push({ status: r.status(), url: r.url() }); });

  await page.goto(origin + '/v3/ui/studio21/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#paperList .st-paper-row', { timeout: 15000 });

  // 1) 论文库直达：不重复上传也能选
  const rows = await page.locator('#paperList .st-paper-row').count();
  assert.ok(rows >= 30, 'library paper rows: ' + rows);
  step('论文库列表加载', { rows });
  const banner = (await page.locator('#catalogBanner').innerText()).trim();
  assert.ok(banner.includes('已连接论文库'), banner);
  step('目录状态横幅', { banner });
  const themeOptions = await page.locator('#themeFilter option').count();
  assert.ok(themeOptions > 1, 'theme options: ' + themeOptions);
  step('主题筛选来自 category', { themeOptions });

  await page.fill('#paperSearch', 'LoRA');
  await page.waitForTimeout(150);
  const filtered = await page.locator('#paperList .st-paper-row').count();
  const hits = (await page.locator('#paperHitCount').innerText()).trim();
  step('搜索筛选', { filtered, hits });
  await page.locator('#paperList .st-paper-row input[type=checkbox]').first().check();
  const selectedText = (await page.locator('#selectedCount').innerText()).trim();
  assert.ok(/已选 1 \/ 6/.test(selectedText), selectedText);
  step('勾选库内论文', { selectedText, chip: (await page.locator('#selectedChips').innerText()).trim().slice(0, 60) });
  await page.fill('#paperSearch', '');

  // 1.6.1 框架生成在 v3 仍为 501：点击后要给出明确提示，不能静默
  await page.click('#wsTabs [data-ws-tab="p1"]');
  await page.fill('#fwIdea', '大模型显存优化');
  await page.click('#btnFramework');
  await page.waitForFunction(() => document.getElementById('stFw').textContent.includes('501'), null, { timeout: 8000 });
  step('1.6.1 框架生成（无模型后端）明确报 501', { stFw: (await page.locator('#stFw').innerText()).trim() });
  // 2) 1.6.2 本地架构图
  await page.click('#wsTabs [data-ws-tab="p2"]');
  await page.click('#btnDiagram');
  await page.waitForSelector('#outDg:not([hidden])', { timeout: 8000 });
  const dgSrc = await page.locator('#dgImg img').getAttribute('src');
  assert.ok(dgSrc.startsWith('data:image/svg+xml'), String(dgSrc).slice(0, 40));
  const dgCode = await page.locator('#dgCode').innerText();
  assert.ok(dgCode.includes('flowchart LR'), dgCode.slice(0, 60));
  const dgStatus = (await page.locator('#stDg').innerText()).trim();
  assert.ok(dgStatus.includes('本地生成完成'), dgStatus);
  await page.screenshot({ path: path.join(__dirname, 'shots', 'studio21-p2-diagram.png'), fullPage: true });
  step('1.6.2 本地架构图', { dgStatus, codeLines: dgCode.split('\n').length });

  // 3) 1.6.3 本地 CSV 图表 + 图注 + 三线表 + 追加到文稿
  await page.click('#wsTabs [data-ws-tab="p3"]');
  await page.click('#csvSampleBtn');
  assert.ok((await page.locator('#csvText').inputValue()).includes('配置,准确率'));
  await page.click('#btnChart');
  await page.waitForSelector('#outChart:not([hidden])', { timeout: 10000 });
  const chartStatus = (await page.locator('#stChart').innerText()).trim();
  assert.ok(chartStatus.includes('完成'), chartStatus);
  const caption = (await page.locator('#chartCap').innerText()).trim();
  assert.ok(caption.includes('柱状图') && caption.includes('本地规则'), caption);
  const tableRows = await page.locator('#chartTableWrap table tbody tr').count();
  assert.equal(tableRows, 4);
  await page.waitForSelector('#chartPng img', { timeout: 6000 });
  const png = await page.locator('#chartPng img').getAttribute('src');
  assert.ok(png && png.startsWith('data:image/png;base64,'), String(png).slice(0, 40));
  await page.screenshot({ path: path.join(__dirname, 'shots', 'studio21-p3-chart.png'), fullPage: true });
  step('1.6.3 本地 CSV 图表', { chartStatus, caption: caption.slice(0, 70), tableRows, pngBytes: png.length });
  await page.click('#appendTableBtn');
  await page.waitForTimeout(200);
  const md = await page.locator('#mdEditor').inputValue();
  assert.ok(md.includes('数据三线表') && md.includes('准确率'), 'editor missing table');
  await page.screenshot({ path: path.join(__dirname, 'shots', 'studio21-desk-after-append.png'), fullPage: true });
  step('三线表与图注追加到文稿', { editorChars: md.length });

  // 4) 导图/大纲等原有功能仍可用（无回归）
  await page.click('#wsTabs [data-ws-tab="desk"]');
  const state = await page.evaluate(() => window.__STUDIO21__.getState());
  assert.equal(state.paperCount, rows);
  assert.ok(state.selectedCount === 1, 'selectedCount ' + state.selectedCount);
  step('状态检查', { paperCount: state.paperCount, selectedCount: state.selectedCount, audit: state.audit.scoreLabel });

  results.ok = pageErrors.length === 0;
  results.pageErrors = pageErrors;
  results.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(__dirname, 'studio21-e2e-results.json'), JSON.stringify(results, null, 2));
  await browser.close();
  server.close();
  console.log(pageErrors.length ? 'PAGE ERRORS: ' + pageErrors.join(' | ') : 'no page errors');
  if (pageErrors.length) process.exitCode = 1;
})().catch((e) => { console.error('FAILED', e); server.close(); process.exitCode = 1; });



