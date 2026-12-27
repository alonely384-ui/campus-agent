const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');


const MAIN = __dirname;
const UI = path.join(MAIN, 'ui');
const PUBLIC_JSON = path.resolve(__dirname, 'public.json');
const PAPERS = process.env.HJ_DEMO_PAPERS || path.resolve(__dirname, 'examples');
const data = JSON.parse(fs.readFileSync(PUBLIC_JSON, 'utf8'));

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};

const publicFiles = data['/papers/files'].files.map((row) => ({
  ...row,
  id: 'public/' + row.filename,
  public: true,
  public_key: row.filename,
}));

let readyDelayMs = 0;
let serverOrigin = '';
let externalRequests = [];

function resolvePdf(key) {
  if (key === '1706.03762.pdf') return path.join(PAPERS, '1706.03762v7.pdf');
  const stem = key.replace(/\.pdf$/i, '');
  const candidates = fs.readdirSync(PAPERS).filter((name) => name.startsWith(stem) && name.endsWith('.pdf'));
  return candidates.length ? path.join(PAPERS, candidates[0]) : null;
}

function serveJson(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function serveFile(res, file, extraHeaders = {}) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end('{"detail":"missing local fixture"}');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', ...extraHeaders });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  if (p === '/health') return serveJson(res, { ok: true });
  if (p === '/account18/me') return serveJson(res, { name: 'offline-tester', csrf_token: 'offline' });
  if (p === '/model-profiles') return serveJson(res, data['/model-profiles']);
  if (p === '/graph') return serveJson(res, data['/graph']);
  if (p === '/graph/survey') return serveJson(res, data['/graph/survey']);
  if (p === '/graph/frontier') return serveJson(res, data['/graph/frontier']);
  if (p === '/papers') return serveJson(res, data['/papers']);
  if (p === '/papers/library') return serveJson(res, data['/papers/library']);
  if (p === '/reader/papers') return serveJson(res, data['/reader/papers']);
  if (p === '/papers/files') return serveJson(res, { files: publicFiles });
  if (p === '/papers/files/public') return serveJson(res, { files: publicFiles });
  if (p === '/study/documents') return serveJson(res, { documents: [] });
  if (p === '/local-study/status') return serveJson(res, { available: false, detail: 'offline fixture' });

  const pdfMatch = p.match(/^\/documents\/public\/(.+)\/download$/);
  if (pdfMatch) {
    const key = decodeURIComponent(pdfMatch[1]);
    const pdf = resolvePdf(key);
    if (!pdf) return serveJson(res, { detail: 'pdf not found in local fixture' }, 404);
    return serveFile(res, pdf);
  }

  if (p.startsWith('/paper/')) {
    if (/\/structure$/.test(p)) {
      return serveJson(res, { title: 'Attention Is All You Need', sections: [], figures: [], tables: [], formulas: [], references: [] });
    }
    if (/\/layout$/.test(p)) {
      return serveJson(res, { mode: 'single-column', sampled_pages: 1, total_pages: 15, switches: [], pages: {} });
    }
    if (/\/translation$/.test(p)) return serveJson(res, { pages: {} });
    if (/\/claim-locate$/.test(p)) return serveJson(res, { found: false, page: 0, rects: [] });
    return serveJson(res, { detail: 'offline reader fixture' }, 404);
  }

  if (p.startsWith('/ui/')) {
    const relative = p.slice(4);
    const file = path.resolve(UI, relative);
    if (!file.startsWith(UI + path.sep)) return serveJson(res, { detail: 'bad path' }, 403);
    if (file.endsWith('.html')) {
      if (!fs.existsSync(file)) return serveJson(res, { detail: 'missing html' }, 404);
      const injection = '<script>window.hjLogin={guest:false,name:"offline-tester",session:"offline",values:{},seed:{}};</script>';
      const html = fs.readFileSync(file, 'utf8').replace(/<head([^>]*)>/i, `<head$1>${injection}`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    if (readyDelayMs && path.basename(file) === 'study-ready.js') {
      return setTimeout(() => serveFile(res, file), readyDelayMs);
    }
    return serveFile(res, file);
  }

  if (req.method === 'POST') return serveJson(res, { ok: true });
  if (!path.extname(p)) return serveJson(res, {});
  return serveJson(res, { detail: 'missing fixture' }, 404);
});

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverOrigin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    headless: true,
    args: ['--disable-crash-reporter', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, deviceScaleFactor: 1 });
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== serverOrigin) {
      externalRequests.push(u.href);
      return route.abort();
    }
    return route.continue();
  });

  const results = { origin: serverOrigin, tests: [], externalRequests, errors: [], failedResponses: [] };

  async function withPage(fn) {
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    page.on('response', (response) => {
      if (response.status() >= 400) results.failedResponses.push({ status: response.status(), url: response.url() });
    });
    page.setDefaultTimeout(15000);
    try {
      await fn(page, pageErrors);
    } finally {
      results.errors.push(...pageErrors.map((message) => ({ url: page.url(), message })));
      await page.close();
    }
  }

  try {
    await withPage(async (page, pageErrors) => {
      await page.goto(serverOrigin + '/ui/atlas.html', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.HJ && document.querySelectorAll('#starRows button').length > 0);
      const groups = await page.evaluate(() => {
        const grouped = HJ.groupGraph(records);
        return { sizes: grouped.groups.map((g) => g.length), titles: grouped.titles };
      });
      assert.deepEqual(groups.sizes, [15, 12, 9, 2, 0]);
      assert.deepEqual(groups.titles, [
        '预训练与规模扩展 · 注意力机制',
        '推理与对齐 · 效率优化',
        '注意力机制 · 多模态',
      ]);
      const legend = await page.locator('.legend button').allTextContents();
      assert.equal(legend.length, 3);
      for (let i = 0; i < 3; i++) {
        assert.match(legend[i], new RegExp(String(groups.sizes[i])));
        await page.locator('.legend button').nth(i).click();
        await page.waitForFunction(() => !document.querySelector('#groupView').hidden);
        const view = await page.evaluate(() => ({
          title: document.querySelector('#groupView b')?.textContent || '',
          members: document.querySelectorAll('#groupView li').length,
        }));
        assert.equal(view.title, groups.titles[i]);
        assert.equal(view.members, groups.sizes[i]);
        await page.evaluate(() => { document.querySelector('#groupView').hidden = true; });
      }

      await page.locator('#space').click();
      await page.waitForTimeout(150);
      async function canvasHash(style, skyState) {
        await page.locator(`#looks button[data-style="${style}"]`).click();
        await page.waitForTimeout(80);
        const dataUrl = await page.evaluate(() => document.querySelector('#c').toDataURL('image/png'));
        const pressed = await page.locator(`#looks button[data-style="${style}"]`).getAttribute('aria-pressed');
        assert.equal(pressed, 'true');
        return { style, sky: skyState, sha256: crypto.createHash('sha256').update(dataUrl).digest('hex'), bytes: dataUrl.length };
      }

      const darkHashes = [];
      for (const style of ['sun', 'planet', 'ink']) darkHashes.push(await canvasHash(style, 'dark'));
      assert.equal(new Set(darkHashes.map((x) => x.sha256)).size, 3);

      await page.locator('#sky').click();
      const lightState = await page.evaluate(() => ({
        pressed: document.querySelector('#sky').getAttribute('aria-pressed'),
        darkClass: document.querySelector('section').classList.contains('dark'),
        label: document.querySelector('#sky').textContent,
      }));
      assert.equal(lightState.pressed, 'false');
      assert.equal(lightState.darkClass, false);
      assert.match(lightState.label, /纸白/);
      const lightHashes = [];
      for (const style of ['sun', 'planet', 'ink']) lightHashes.push(await canvasHash(style, 'light'));
      assert.equal(new Set(lightHashes.map((x) => x.sha256)).size, 3);

      results.tests.push({
        name: 'atlas.three_topics_and_three_styles',
        pass: true,
        groups,
        legend,
        darkHashes,
        lightHashes,
        pageErrors,
      });
    });

    for (const pageName of ['chat.html', 'local-study.html']) {
      await withPage(async (page, pageErrors) => {
        readyDelayMs = 1800;
        try {
          await page.goto(serverOrigin + '/ui/' + pageName, { waitUntil: 'commit' });
          await page.waitForSelector('.app__main', { state: 'attached' });
          await page.waitForTimeout(120);
          const before = await page.evaluate(() => {
            const main = document.querySelector('.app__main');
            const sidebar = document.querySelector('#sidebar');
            return {
              ready: document.documentElement.classList.contains('hj-page-ready'),
              mainVisibility: main ? getComputedStyle(main).visibility : 'missing',
              sidebarVisibility: sidebar ? getComputedStyle(sidebar).visibility : 'missing',
              placeholder: getComputedStyle(document.documentElement, '::after').content,
              htmlBackground: getComputedStyle(document.documentElement).backgroundColor,
              headers: document.querySelectorAll('.hj-header').length,
            };
          });
          assert.equal(before.ready, false);
          assert.equal(before.mainVisibility, 'hidden');
          assert.match(before.placeholder, /正在准备研读工作区/);
          assert.equal(before.htmlBackground, 'rgb(247, 249, 255)');
          await page.waitForFunction(() => document.documentElement.classList.contains('hj-page-ready'), null, { timeout: 8000 });
          const after = await page.evaluate(() => {
            const main = document.querySelector('.app__main');
            return {
              ready: document.documentElement.classList.contains('hj-page-ready'),
              mainVisibility: getComputedStyle(main).visibility,
              headers: document.querySelectorAll('.hj-header').length,
              bodyTheme: document.body.classList.contains('hj-theme'),
            };
          });
          assert.equal(after.ready, true);
          assert.equal(after.mainVisibility, 'visible');
          assert.equal(after.headers, 1);
          assert.equal(after.bodyTheme, true);
          results.tests.push({ name: `flash_guard.${pageName}`, pass: true, before, after, pageErrors });
        } finally {
          readyDelayMs = 0;
        }
      });
    }

    await withPage(async (page, pageErrors) => {
      const url = serverOrigin + '/ui/reader.html?paper=1706.03762.pdf&page=4&rect=72,95,520,140';
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      try {
        await page.waitForFunction(() => {
          const holder = document.querySelector('.page[data-page="4"]');
          return typeof state !== 'undefined' && state.currentPage === 4 && state.rendered.has(4) && holder?.querySelector('canvas') && holder?.querySelector('.claimBox');
        }, null, { timeout: 8000 });
      } catch (error) {
        const diag = await page.evaluate(() => ({
          href: location.href,
          overlayHidden: document.querySelector('#overlay')?.hidden,
          overlayText: document.querySelector('#overlay')?.textContent,
          hasPdfjs: !!window.pdfjsLib,
          hasPdf: !!state.pdf,
          numPages: state.numPages,
          currentPage: state.currentPage,
          rendered: state.rendered ? [...state.rendered.keys()] : null,
          page4: (() => {
            const holder = document.querySelector('.page[data-page="4"]');
            return holder ? { ready: holder.dataset.ready, rendering: holder.dataset.rendering, children: holder.childElementCount, html: holder.innerHTML.slice(0, 300) } : null;
          })(),
          pages: [...document.querySelectorAll('.page')].slice(0, 6).map((el) => ({ page: el.dataset.page, ready: el.dataset.ready, rendering: el.dataset.rendering })),
        }));
        results.readerDiagnostic = diag;
        console.error('READER_DIAG', JSON.stringify(diag));
        throw error;
      }

      async function metrics() {
        return page.evaluate(() => {
          const viewer = document.querySelector('#viewer').getBoundingClientRect();
          const box = document.querySelector('.page[data-page="4"] .claimBox').getBoundingClientRect();
          const pageRect = document.querySelector('.page[data-page="4"]').getBoundingClientRect();
          return {
            currentPage: state.currentPage,
            zoom: state.zoom,
            urlPage: new URL(location.href).searchParams.get('page'),
            claimInView: box.top >= viewer.top && box.bottom <= viewer.bottom,
            pageInView: pageRect.bottom > viewer.top && pageRect.top < viewer.bottom,
            claimText: document.querySelector('#claimLocation')?.textContent || '',
            canvasWidth: document.querySelector('.page[data-page="4"] canvas')?.width || 0,
          };
        });
      }

      const initial = await metrics();
      assert.equal(initial.currentPage, 4);
      assert.equal(initial.urlPage, '4');
      assert.equal(initial.claimInView, true);
      assert.equal(initial.pageInView, true);

      await page.evaluate(() => setZoom(0.9));
      await page.waitForFunction(() => Math.abs(state.zoom - 0.9) < 1e-9 && state.rendered.has(4) && document.querySelector('.page[data-page="4"] .claimBox'));
      const zoom90 = await metrics();
      assert.equal(zoom90.currentPage, 4);
      assert.equal(zoom90.claimInView, true);

      await page.evaluate(() => setZoom(1.0));
      await page.waitForFunction(() => Math.abs(state.zoom - 1) < 1e-9 && state.rendered.has(4) && document.querySelector('.page[data-page="4"] .claimBox'));
      const zoom100 = await metrics();
      assert.equal(zoom100.currentPage, 4);
      assert.equal(zoom100.claimInView, true);

      const atomic = await page.evaluate(async () => {
        const holder = document.querySelector('.page[data-page="4"]');
        const samples = [];
        let minChildren = Number.POSITIVE_INFINITY;
        const obs = new MutationObserver(() => {
          minChildren = Math.min(minChildren, holder.childElementCount);
          samples.push({ children: holder.childElementCount, hasCanvas: !!holder.querySelector('canvas') });
        });
        obs.observe(holder, { childList: true });
        delete holder.dataset.ready;
        await renderPage(4);
        await new Promise((resolve) => setTimeout(resolve, 120));
        obs.disconnect();
        return {
          minChildren,
          mutations: samples.length,
          hasCanvas: !!holder.querySelector('canvas'),
          hasTextLayer: !!holder.querySelector('.textLayer'),
          ready: holder.dataset.ready,
        };
      });
      assert.equal(atomic.hasCanvas, true);
      assert.equal(atomic.hasTextLayer, true);
      assert.equal(atomic.ready, '1');
      assert.ok(atomic.minChildren >= 3, `holder briefly emptied: ${JSON.stringify(atomic)}`);

      await page.evaluate(() => jumpToPage(7));
      try {
        await page.waitForFunction(() => state.currentPage === 7 && state.rendered.has(7) && document.querySelector('.page[data-page="7"] canvas'));
      } catch (error) {
        results.jumpDiagnostic = await page.evaluate(() => ({
          currentPage: state.currentPage,
          urlPage: new URL(location.href).searchParams.get('page'),
          rendered: [...state.rendered.keys()],
          scrollTop: document.querySelector('#viewer').scrollTop,
          page7: (() => {
            const el = document.querySelector('.page[data-page="7"]');
            return el ? { ready: el.dataset.ready, rendering: el.dataset.rendering, top: el.getBoundingClientRect().top } : null;
          })(),
          viewer: (() => {
            const r = document.querySelector('#viewer').getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, height: r.height };
          })(),
        }));
        console.error('JUMP_DIAG', JSON.stringify(results.jumpDiagnostic));
        throw error;
      }
      const jumped = await page.evaluate(() => ({
        currentPage: state.currentPage,
        urlPage: new URL(location.href).searchParams.get('page'),
        page7Ready: !!document.querySelector('.page[data-page="7"] canvas'),
      }));
      assert.deepEqual(jumped, { currentPage: 7, urlPage: '7', page7Ready: true });

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const holder = document.querySelector('.page[data-page="7"]');
        return typeof state !== 'undefined' && state.currentPage === 7 && state.rendered.has(7) && holder?.querySelector('canvas');
      }, null, { timeout: 15000 });
      const reloaded = await page.evaluate(() => ({
        currentPage: state.currentPage,
        urlPage: new URL(location.href).searchParams.get('page'),
        page7Ready: !!document.querySelector('.page[data-page="7"] canvas'),
      }));
      assert.deepEqual(reloaded, { currentPage: 7, urlPage: '7', page7Ready: true });

      assert.equal(pageErrors.length, 0);
      results.tests.push({ name: 'reader.localization_zoom_reload_atomic_swap', pass: true, initial, zoom90, zoom100, atomic, jumped, reloaded, pageErrors });
    });

    assert.equal(externalRequests.length, 0);
  } catch (error) {
    results.tests.push({ name: 'browser_suite', pass: false, error: String(error && error.stack ? error.stack : error) });
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(__dirname, 'browser-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    await browser.close();
    server.close();
  }
})();
