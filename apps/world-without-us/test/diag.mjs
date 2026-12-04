// diag.mjs — разовая диагностика запуска: что напечатала страница и почему не поднялся wsApp.
import { join } from 'node:path';
import { startServer, loadPlaywright, openPage, sleep, shotsDir } from './harness.mjs';

const server = await startServer(8161);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base, {
  beforeGoto: (p) => {
    p.on('request', (r) => console.log('  [req]', r.url().slice(0, 110)));
    p.on('response', (r) => console.log('  [res]', r.status(), r.url().slice(0, 110)));
    p.on('requestfailed', (r) => console.log('  [failed]', r.url().slice(0, 110), r.failure()?.errorText));
    p.on('console', (m) => console.log('  [' + m.type() + ']', m.text().slice(0, 300)));
    p.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 300)));
  },
});
for (let i = 0; i < 30; i++) {
  await sleep(1000);
  if (await page.evaluate(() => !!window.wsApp)) break;
}
const info = await page.evaluate(() => ({
  wsApp: !!window.wsApp, aframe: !!window.AFRAME, scene: !!document.getElementById('ws-scene'),
  sceneLoaded: document.getElementById('ws-scene')?.hasLoaded, boot: document.getElementById('boot-error')?.className,
  bootText: document.getElementById('boot-error')?.textContent?.slice(0, 400),
}));
console.log('info:', JSON.stringify(info));
console.log('errors:', errors.length ? '\n  ' + errors.join('\n  ') : 'none');
await page.screenshot({ path: join(shotsDir, '0-diag.png') });
await browser.close();
await server.close();
