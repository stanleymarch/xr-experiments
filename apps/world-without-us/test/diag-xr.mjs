// diag-xr.mjs — разовая диагностика кнопок шлема на имитации сессии.
import { startServer, loadPlaywright, openPage, sleep } from './harness.mjs';
const server = await startServer(8163);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base);
await page.waitForFunction(() => !!window.wsApp, null, { timeout: 90000, polling: 500 });
await page.click('#start-button');
await sleep(400);
await page.evaluate(() => {
  const s = document.getElementById('ws-scene'), camEl = document.getElementById('ws-camera');
  const orig = s.checkHeadsetConnected;
  s.checkHeadsetConnected = () => true;
  camEl.components['look-controls'].onEnterVR();
  s.checkHeadsetConnected = orig;
  s.camera.position.set(0, 1.7, 0);
  s.addState('vr-mode');
  s.emit('enter-vr', { target: s });
});
await sleep(2500);
const out = await page.evaluate(async () => {
  const log = [];
  const st = () => window.wsXr.state();
  log.push('before: menu=' + st().menuOpen + ' session=' + st().sessionActive + ' pose=' + st().poseSeen);
  log.push('left ids: ' + document.querySelectorAll('#ws-left').length + ' right ids: ' + document.querySelectorAll('#ws-right').length);
  window.wsXr.pressButton('y');
  await new Promise((r) => setTimeout(r, 300));
  log.push('after y (pressButton): menu=' + st().menuOpen);
  const left = document.getElementById('ws-left');
  left.dispatchEvent(new CustomEvent('ybuttondown', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  log.push('after y (getElementById): menu=' + st().menuOpen + ' tickErrors=' + JSON.stringify(window.wsXr.tickErrors()));
  return log;
});
console.log(out.join('\n'));
console.log('page errors:', errors.join(' | ').slice(0, 600) || 'none');
await browser.close();
await server.close();
