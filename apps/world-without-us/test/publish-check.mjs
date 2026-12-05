// publish-check.mjs — проверка опубликованного артефакта без полного build-all.
// scripts/build-all.js публикует статическую папку опыта «как есть» с фильтром STATIC_FILTER и собирает
// каталог (корневой index.html + manifest.json). Здесь то же самое на временном сайте: каталог с новым
// разделом на обоих языках, карточка ведёт на опыт, опыт загружается из опубликованной папки, а test/,
// tmp/ и exp.json не опубликованы. Полный build-all в рабочем дереве не запускается: он делает npm ci
// в apps/weather-room, где node_modules может быть общей папкой другой сессии.
// Запуск из корня репозитория:  node apps/world-without-us/test/publish-check.mjs
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, makeChecker } from './harness.mjs';

const { check, done } = makeChecker('публикация');
const here = fileURLToPath(new URL('.', import.meta.url));
const appDir = normalize(join(here, '..'));
const root = normalize(join(appDir, '..', '..'));
// вне папки опыта: cpSync не копирует папку в её же подпапку
const site = join(tmpdir(), 'letters-publish-site');

// те же фильтры, что в scripts/build-all.js (SITE_FILTER и STATIC_FILTER)
const SITE_FILTER = (src) => !/(?:^|[\\/])(?:README\.md|exp\.json|AGENTS\.md|\.omp|\.agents|\.github)(?:[\\/]|$)/.test(src);
const STATIC_FILTER = (src) => SITE_FILTER(src) && !/(?:^|[\\/])(?:tests?|tmp)(?:[\\/]|$)/.test(src);

rmSync(site, { recursive: true, force: true });
mkdirSync(join(site, 'aframe'), { recursive: true });
cpSync(join(root, 'index.html'), join(site, 'index.html'));
const meta = JSON.parse(readFileSync(join(appDir, 'exp.json'), 'utf8'));
const lantern = JSON.parse(readFileSync(join(root, 'apps', 'lantern-void', 'exp.json'), 'utf8'));
const manifest = [
  { stack: 'p5', name: 'lantern-void', path: 'p5/lantern-void/', ...lantern },
  { stack: meta.stack, name: 'world-without-us', path: `${meta.stack}/world-without-us/`, ...meta },
];
writeFileSync(join(site, 'manifest.json'), JSON.stringify(manifest, null, 2));
cpSync(appDir, join(site, meta.stack, 'world-without-us'), { recursive: true, filter: STATIC_FILTER });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    // адрес папки отдаёт index.html — как это делает хостинг Pages
    const file = normalize(join(site, rel.endsWith('/') ? rel + 'index.html' : rel));
    if (!file.startsWith(normalize(site))) { res.writeHead(403); res.end(); return; }
    const body = readFileSync(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((ready) => server.listen(8164, '127.0.0.1', ready));
const base = 'http://127.0.0.1:8164';
const status = async (path) => { const r = await fetch(base + path); await r.arrayBuffer(); return r.status; };

check('стек опыта назван в exp.json и совпадает с адресом публикации', meta.stack === 'aframe' && typeof meta.description_ru === 'string' && typeof meta.description === 'string', `${meta.stack}/world-without-us/ · «${meta.title}»`);
check('test/ и exp.json не опубликованы, index.html и исходники — на месте', (await status('/aframe/world-without-us/test/core.test.mjs')) === 404 && (await status('/aframe/world-without-us/exp.json')) === 404 && (await status('/aframe/world-without-us/index.html')) === 200 && (await status('/aframe/world-without-us/src/app.js')) === 200 && (await status('/aframe/world-without-us/src/core/sim.js')) === 200 && (await status('/aframe/world-without-us/src/vendor/tracery.js')) === 200 && (await status('/aframe/world-without-us/style.css')) === 200);

const browser = await loadPlaywright().chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.card', { timeout: 15000 });
const ru = await page.evaluate(() => ({ sections: [...document.querySelectorAll('.section h2')].map((h) => h.textContent), cards: [...document.querySelectorAll('.card')].map((a) => a.getAttribute('href')) }));
check('каталог (RU): есть раздел опыта и карточка с адресом aframe/world-without-us/', ru.sections.some((s) => s.includes('A-Frame')) && ru.cards.includes('aframe/world-without-us/'), JSON.stringify(ru));
await page.click('#lang-en');
const en = await page.evaluate(() => ({ sections: [...document.querySelectorAll('.section h2')].map((h) => h.textContent), tagline: document.querySelector('[data-i18n="tagline"]').textContent, hasPhrase: /A-Frame and Tracery/.test(document.querySelector('[data-i18n="tagline"]').textContent) }));
check('каталог (EN): раздел и строка о новом опыте — по-английски', en.sections.some((s) => /A-Frame/.test(s) && !/[а-яё]/i.test(s)) && en.hasPhrase && !/[а-яё]/i.test(en.tagline), JSON.stringify({ sections: en.sections, hasPhrase: en.hasPhrase }));
check('в каталоге нет ошибок скрипта', errors.length === 0, errors.join(' | ').slice(0, 200));

await page.goto(base + '/aframe/world-without-us/', { waitUntil: 'domcontentloaded' });
try {
  await page.waitForFunction(() => !!window.wsApp, null, { timeout: 150000, polling: 500 });
} catch (err) {
  // не поднялся: печатаем то, что напечатала страница, и завершаем набор честным провалом
  check('опыт загружается из опубликованной папки и мир живёт', false, 'wsApp не появился за 150 с; ошибки: ' + errors.join(' | ').slice(0, 600));
  await browser.close();
  await new Promise((closed) => server.close(closed));
  done();
}
errors.length = 0;   // дальше — ошибки самой страницы опыта
await page.click('#start-button', { force: true });
await page.waitForTimeout(1500);
const app = await page.evaluate(() => ({ started: window.wsApp.state().started, structures: window.wsApp.state().structures, routes: window.wsApp.state().routes, title: document.title, scene: !!document.getElementById('ws-scene'), seed: window.wsApp.state().seed }));
check('опыт загружается из опубликованной папки и мир живёт', app.started && app.structures > 0 && app.routes > 0 && app.scene, JSON.stringify(app));
check('на странице опыта нет ошибок', errors.length === 0, errors.join(' | ').slice(0, 300));

// выход из опыта и сид — только здесь видна опубликованная раскладка (опыт в …/aframe/world-without-us/)
const addressSeed = new URL(page.url()).searchParams.get('seed');
check('сид мира — в адресе страницы: ссылку можно сохранить и открыть тот же мир; без сида в адресе мир случайный (1000–9999)', addressSeed === String(app.seed) && app.seed >= 1000 && app.seed <= 9999, `адрес ${page.url()}, сид ${app.seed}`);
const exitLink = await page.evaluate(() => { const a = document.getElementById('exit-link'), r = a.getBoundingClientRect(); return { hidden: a.hidden, display: getComputedStyle(a).display, href: a.getAttribute('href'), abs: a.href, text: a.textContent.trim(), width: Math.round(r.width), inView: r.top >= 0 && r.bottom <= window.innerHeight && r.width > 0 }; });
const catalog = await fetch(new URL('../../', page.url()).href);
const catalogHtml = await catalog.text();
check('выход из опыта: в шапке видна ссылка «в каталог» на два уровня выше, и по ней лежит каталог', exitLink.text.length > 0 && !exitLink.hidden && exitLink.display !== 'none' && exitLink.inView && exitLink.href === '../../' && exitLink.abs === base + '/' && catalog.status === 200 && catalogHtml.includes('manifest.json'), JSON.stringify({ ...exitLink, status: catalog.status }));
await page.goto(base + '/aframe/world-without-us/?seed=777', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => !!window.wsApp, null, { timeout: 150000, polling: 500 });
await page.waitForTimeout(800);
const seeded = await page.evaluate(() => ({ seed: window.wsApp.state().seed, shown: document.getElementById('intro-seed').textContent, field: !!document.getElementById('intro-seed-input') }));
check('по адресу с сидом открывается мир этого сида, и сид назван в прологе', seeded.seed === 777 && seeded.shown.includes('777') && seeded.field, JSON.stringify(seeded));
errors.length = 0;
await page.click('#exit-link');
await page.waitForSelector('.card', { timeout: 15000 });
check('ссылка «в каталог» ведёт на главную каталога', new URL(page.url()).pathname === '/' && (await page.$$('.card')).length >= 1, page.url());
check('на главной каталога нет ошибок скрипта', errors.length === 0, errors.join(' | ').slice(0, 200));
// Вход из каталога — адрес без сида: каждый раз новый случайный мир (1000–9999). Чтобы проверка была
// повторяемой, Math.random на странице подменена константой 0,5: 1000 + ⌊0,5 × 8999⌋ = 5499. Так видно,
// что сид по умолчанию берётся из случайного источника, а не фиксирован (прежде был фиксированный «мир 1»).
// Прежняя страница закрыта: два живых WebGL-рисунка в headless — программный рендер, и загрузка не успевала.
{
  await page.close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => { Math.random = () => 0.5; });
  const p = await ctx.newPage();
  await p.goto(base + '/aframe/world-without-us/', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await p.waitForFunction(() => !!window.wsApp, null, { timeout: 150000, polling: 500 });
  const casual = await p.evaluate(() => ({ seed: window.wsApp.state().seed, search: location.search, cycles: window.wsApp.state().cycle, structures: window.wsApp.state().structures }));
  check('вход из каталога без сида — случайный мир: сид взят из Math.random (подменена на 0,5 → 5499) и попал в адрес', casual.seed === 5499 && casual.search === '?seed=5499' && casual.cycles === 36 && casual.structures > 0, JSON.stringify(casual));
  await ctx.close();
}
await browser.close();
await new Promise((closed) => server.close(closed));
done();
