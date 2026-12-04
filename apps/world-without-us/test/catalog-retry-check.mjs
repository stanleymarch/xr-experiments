// catalog-retry-check.mjs — главная страница каталога: загрузка, повторы, кнопка «повторить».
// node catalog-retry-check.mjs <папка-сайта>   (Playwright берётся из apps/weather-room)
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

const siteDir = normalize(process.argv[2]);
// Playwright — тот же, что у остальных наборов (из соседнего приложения); своя копия в корне его не содержит
const { chromium } = createRequire(new URL('../../weather-room/package.json', import.meta.url))('playwright');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const server = createServer(async (req, res) => {
  try {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (rel === '/') rel = '/index.html';
    const file = normalize(join(siteDir, rel));
    if (!file.startsWith(siteDir)) { res.writeHead(403); res.end(); return; }
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((done) => server.listen(8176, '127.0.0.1', done));
const base = 'http://127.0.0.1:8176';

let failed = 0, passed = 0;
const check = (name, cond, detail = '') => { console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`); if (cond) passed++; else failed++; };
const browser = await chromium.launch();

async function open(routeManifest) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let calls = 0;
  await page.route('**/manifest.json*', async (route) => {
    calls++;
    // успех — с настоящим манифестом; осечка — статус 503 (сбой сервера) или обрыв соединения (status: 0)
    const answer = routeManifest(calls);
    if (answer.status === 200) { await route.fulfill({ status: 200, contentType: 'application/json', body: answer.body }); return; }
    if (answer.status === 0) { await route.abort('failed'); return; }
    await route.fulfill({ status: answer.status, contentType: 'application/json', body: '{}' });
  });
  await page.goto(base + '/');
  return { page, errors, calls: () => calls };
}

// 1. обычная загрузка
{
  const real = (await readFile(join(siteDir, 'manifest.json'), 'utf8')).toString();
  const { page, errors, calls } = await open(() => ({ status: 200, body: real }));
  await page.waitForSelector('#list .card', { timeout: 20000 });
  const cards = await page.locator('#list .card').count(), sections = await page.locator('.section').count();
  check('обычная загрузка: один запрос каталога, карточки на месте', calls() === 1 && cards >= 1 && sections >= 1, `${calls()} запрос, ${cards} карточек, ${sections} раздела`);
  check('ошибок страницы нет', errors.length === 0, JSON.stringify(errors).slice(0, 200));
  await page.screenshot({ path: join(siteDir, 'catalog-ok.png') });
  await page.close();
}

// 2. все четыре попытки осечны → надпись и кнопка; по кнопке — успех
{
  const real = (await readFile(join(siteDir, 'manifest.json'), 'utf8')).toString();
  let fail = true;
  const { page, errors, calls } = await open(() => (fail ? { status: 503 } : { status: 200, body: real }));
  await page.waitForSelector('#catalog-retry', { timeout: 30000 });
  check('четыре осечки подряд → надпись об ошибке и кнопка «повторить»', calls() === 4 && (await page.locator('.section').count()) === 0, `${calls()} запроса`);
  await page.screenshot({ path: join(siteDir, 'catalog-error.png') });
  fail = false;
  await page.click('#catalog-retry');
  await page.waitForSelector('#list .card', { timeout: 20000 });
  check('по кнопке каталог получен и нарисован', (await page.locator('#list .card').count()) >= 1, `${calls()} запросов всего`);
  check('ошибок страницы нет', errors.length === 0, JSON.stringify(errors).slice(0, 200));
  await page.close();
}

// 3. осечка → успех со второй попытки, без кнопки
{
  const text = (await readFile(join(siteDir, 'manifest.json'), 'utf8')).toString();
  const { page, errors, calls } = await open((n) => (n === 1 ? { status: 0 } : { status: 200, body: text }));
  await page.waitForSelector('#list .card', { timeout: 30000 });
  check('первая осечка → повтор сам, каталог получен со второй попытки', calls() === 2 && (await page.locator('#list .card').count()) >= 1, `${calls()} запроса`);
  check('кнопки «повторить» при успехе нет', (await page.locator('#catalog-retry').count()) === 0);
  check('ошибок страницы нет', errors.length === 0, JSON.stringify(errors).slice(0, 200));
  await page.close();
}

// 4. пустой каталог — «пока пусто», без петли запросов
{
  const { page, calls } = await open(() => ({ status: 200, body: '[]' }));
  await page.waitForFunction(() => document.querySelector('#root .empty')?.textContent.length > 0, null, { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1500));
  check('пустой каталог: «пока пусто» и новых запросов нет (петли нет)', calls() === 1 && (await page.locator('#catalog-retry').count()) === 0, `${calls()} запрос, «${await page.locator('#root').textContent()}»`);
  await page.close();
}

await browser.close();
server.close();
console.log(`каталог: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
