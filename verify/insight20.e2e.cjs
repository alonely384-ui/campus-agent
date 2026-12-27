/* V4 writing-survey · insight20（论文综述）真实点击路径：选库内论文 -> 生成 -> 错误提示 / 人工示范 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.QA_ORIGIN;
const user = process.env.QA_USER;
const password = process.env.QA_PW;
const results = { steps: [], pageErrors: [], failedResponses: [] };
const step = (name, extra) => { results.steps.push({ name, ...(extra || {}) }); console.log('PASS', name, extra ? JSON.stringify(extra) : ''); };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ['--no-first-run', '--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => results.pageErrors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) results.failedResponses.push({ status: r.status(), url: r.url() }); });

  await page.goto(origin + '/v3/', { waitUntil: 'domcontentloaded' });
  const login = await page.request.post(origin + '/v3/auth/login', { headers: { origin }, data: { name: user, password } });
  assert.equal(login.status(), 200);
  await page.goto(origin + '/v3/ui/insight20/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#iwDocuments .iw-document', { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('insightWorkbench').getAttribute('aria-busy') !== 'true', null, { timeout: 20000 });

  const docsText = await page.locator('#iwDocuments').innerText();
  assert.ok(docsText.includes('论文库'), 'library docs missing: ' + docsText.slice(0, 200));
  const libraryBoxes = await page.locator('#iwDocuments .iw-document').evaluateAll((nodes) => nodes.filter((n) => n.textContent.includes('论文库')).map((n) => ({ text: n.textContent.trim().slice(0, 60), disabled: n.querySelector('input').disabled })));
  assert.ok(libraryBoxes.length >= 1 && libraryBoxes.every((b) => !b.disabled), JSON.stringify(libraryBoxes));
  step('综述材料列表直接列出论文库论文', { count: libraryBoxes.length, first: libraryBoxes[0].text });

  // 直接勾选库内论文（无需上传）
  const firstLib = page.locator('#iwDocuments .iw-document').filter({ hasText: '论文库' }).first();
  await firstLib.locator('input[type=checkbox]').check();
  assert.equal((await page.locator('#iwSelected').innerText()).trim(), '1 / 20');
  step('勾选库内论文', { selected: (await page.locator('#iwSelected').innerText()).trim() });

  // 人工示范仍可查看
  await page.click('#iwDemoLoad');
  await page.waitForSelector('#iwDemo:not([hidden])', { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('insightWorkbench').getAttribute('aria-busy') !== 'true', null, { timeout: 20000 });
  const demoText = (await page.locator('#iwDemo').innerText()).trim().slice(0, 40);
  const tabs = await page.locator('#iwResults [data-tab]').count();
  step('人工示范可加载', { demoText, tabs });

  // 用库内论文发起生成（无 LLM 配置 -> 明确提示，不静默失败）
  await page.fill('#iwGoal', 'Transformer 与 LoRA 的方法差异与实验条件');
  await page.click('#iwAnalyze');
  await page.waitForFunction(() => /LLM_API_KEY|模型/.test(document.getElementById('iwStatus').textContent), null, { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('insightWorkbench').getAttribute('aria-busy') !== 'true', null, { timeout: 20000 });
  const status = (await page.locator('#iwStatus').innerText()).trim();
  assert.ok(status.includes('LLM_API_KEY'), 'unexpected status: ' + status);
  step('库内论文发起生成到达模型边界并给出明确提示', { status });

  await page.screenshot({ path: path.join(__dirname, 'shots', 'insight20-library-select.png'), fullPage: true });
  const state = await page.evaluate(() => ({ selected: document.getElementById('iwSelected').textContent, count: document.querySelectorAll('#iwDocuments .iw-document').length }));
  step('页面状态', state);

  results.pageErrors = results.pageErrors;
  fs.writeFileSync(path.join(__dirname, 'insight20-e2e-results.json'), JSON.stringify(results, null, 2));
  await browser.close();
  console.log(results.pageErrors.length ? 'PAGE ERRORS: ' + results.pageErrors.join(' | ') : 'no page errors');
  if (results.pageErrors.length) process.exitCode = 1;
})().catch((e) => { console.error('FAILED', e); process.exitCode = 1; });