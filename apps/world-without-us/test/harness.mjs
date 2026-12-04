// harness.mjs — общее для браузерных прогонов: свой статический сервер без зависимостей,
// Playwright из соседнего приложения, счётчик проверок. Никаких внешних серверов не трогает.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, normalize } from 'node:path';

export const here = dirname(fileURLToPath(import.meta.url));
export const appDir = join(here, '..');
export const shotsDir = join(here, 'tmp', 'shots');
mkdirSync(shotsDir, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8' };

// Сервер только этой папки: путь за её пределами не читается.
export async function startServer(port = 8161) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      const file = normalize(join(appDir, rel));
      if (!file.startsWith(normalize(appDir))) { res.writeHead(403); res.end(); return; }
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(done)) };
}

export const loadPlaywright = () => createRequire(new URL('../../weather-room/package.json', import.meta.url))('playwright');

// Счётчик: каждая проверка печатает значение и умеет проваливаться.
export function makeChecker(title) {
  let failed = 0, passed = 0;
  const check = (name, cond, detail = '') => {
    console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
    if (cond) passed++; else failed++;
  };
  const done = () => { console.log(`\n${title}: ${passed} passed, ${failed} failed`); process.exitCode = failed ? 1 : 0; return failed; };
  return { check, done, get failed() { return failed; } };
}

// Гарнитура на машине пользователя: XR «доступен», вход предлагается.
export const XR_STUB = `navigator.xr = navigator.xr || {};
  navigator.xr.isSessionSupported = (m) => Promise.resolve(m === 'immersive-vr');`;

// Страница с ловлей ошибок; возвращает { page, errors }.
export async function openPage(browser, base, { viewport = { width: 1366, height: 768 }, beforeGoto = null } = {}) {
  const page = await browser.newPage({ viewport });
  await page.addInitScript(XR_STUB);
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText || ''}`));
  if (beforeGoto) beforeGoto(page);
  await page.goto(`${base}/?seed=1`, { waitUntil: 'domcontentloaded' });
  return { page, errors };
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
