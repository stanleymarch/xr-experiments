// shots.mjs — первые кадры опыта в headless-браузере: пролог, высадка в прогулку, подъём по пандусу,
// небо, три восприятия, плашка высказывания Tracery, исследователь, обзор.
// Печатает ошибки страницы и состояние мира; скриншоты → test/tmp/shots/.
// Запуск из корня репозитория:  node apps/world-without-us/test/shots.mjs
import { join } from 'node:path';
import { startServer, loadPlaywright, openPage, sleep, shotsDir } from './harness.mjs';

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const shot = async (page, name) => { await page.screenshot({ path: join(shotsDir, name), timeout: 60000 }); log('shot', name); };

const server = await startServer(8161);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base);
log('page opened');
await page.waitForFunction(() => !!window.wsApp, null, { timeout: 90000, polling: 500 });
log('wsApp ready');
await sleep(2500);
await shot(page, '1-intro.png');
log('intro state:', JSON.stringify(await page.evaluate(() => { const s = window.wsApp.state(); return { cycle: s.cycle, events: s.events, structures: s.structures, meshes: s.meshes, routes: s.routes, routeMeshes: s.routeMeshes, started: s.started, audio: s.audio }; })));

await page.evaluate(() => window.wsApp.start('flat'));
await sleep(900);
await shot(page, '2-landing.png');
await page.waitForFunction(() => !window.wsApp.cam.landing, null, { timeout: 25000, polling: 200 });
await sleep(400);
await shot(page, '3-entrance.png');
log('at entrance:', JSON.stringify(await page.evaluate(() => { const a = window.wsApp, c = a.cam, p = a.sim.startPose(); return { eye: c.obj.getWorldPosition(new AFRAME.THREE.Vector3()).toArray().map((v) => +v.toFixed(1)), pose: [p.x, p.z, +p.yaw.toFixed(2)], entrance: p.entrance, y: +c.walk.y.toFixed(2) }; })));

// идём вперёд (W): до 24 с по часам, пока не поднимемся выше 2 м (вошли на пандус) или не пройдём 14 м
const walk = await page.evaluate(async () => {
  const c = window.wsApp.cam, a = { x: c.walk.pos.x, z: c.walk.pos.z };
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
  const t = Date.now();
  while (Date.now() - t < 24000) {
    await new Promise((r) => setTimeout(r, 200));
    if (c.walk.y > 2.2 || Math.hypot(c.walk.pos.x - a.x, c.walk.pos.z - a.z) > 14) break;
  }
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
  return { moved: +Math.hypot(c.walk.pos.x - a.x, c.walk.pos.z - a.z).toFixed(2), y: +c.walk.y.toFixed(2), secs: +((Date.now() - t) / 1000).toFixed(1) };
});
log('walk:', JSON.stringify(walk));
await sleep(400);
await shot(page, '4-walk-up.png');
await page.evaluate(() => { window.wsApp.cam.walk.pitch = 0.45; });
await sleep(400);
await shot(page, '5-sky.png');
await page.evaluate(() => { window.wsApp.cam.walk.pitch = -0.02; });
await page.evaluate(() => window.wsApp.setView('mass'));
await sleep(900);
await shot(page, '6-mass.png');
await page.evaluate(() => window.wsApp.setView('path'));
await sleep(900);
await shot(page, '7-path.png');
await page.evaluate(() => window.wsApp.setView('human'));
// кадр с высказыванием: шаги до первого применённого высказывания; плашка печатается, пока постройка растёт
const placard = await page.evaluate(async () => {
  const a = window.wsApp;
  for (let i = 0; i < 8; i++) {
    a.step();
    const live = a.view.announcePool.filter((s) => s.life > 0);
    if (live.length) { await new Promise((r) => setTimeout(r, 1000)); return live.map((s) => ({ title: s.card.title, note: s.card.note, scale: +s.mesh.scale.x.toFixed(2) })); }
  }
  return [];
});
log('placards:', JSON.stringify(placard));
await shot(page, '8-placard.png');
await page.evaluate(() => document.getElementById('research-toggle').click());
await sleep(700);
await shot(page, '9-research.png');
await page.evaluate(() => { document.getElementById('research-toggle').click(); window.wsApp.cam.setMode('orbit'); });
await sleep(3000);
await shot(page, '10-orbit.png');

log('final state:', JSON.stringify(await page.evaluate(() => window.wsApp.state())));
log('transparencies:', JSON.stringify(await page.evaluate(() => window.wsApp.transparencies().reduce((m, o) => (m[o] = (m[o] || 0) + 1, m), {}))));
log('errors:', errors.length ? '\n  ' + errors.join('\n  ') : 'none');
await browser.close();
await server.close();
