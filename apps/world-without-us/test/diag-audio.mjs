// diag-audio.mjs — разовая диагностика живых голосов.
import { startServer, loadPlaywright, openPage } from './harness.mjs';
const server = await startServer(8162);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base);
await page.waitForFunction(() => !!window.wsApp, null, { timeout: 90000, polling: 500 });
await page.click('#start-button');
await page.waitForTimeout(1500);
const out = await page.evaluate(async () => {
  const a = window.wsApp.audio, log = [];
  const d = (tag) => log.push(tag + ': ' + JSON.stringify(a.diagnostics()));
  d('start');
  a.setListener({ position: [0, 1.7, 0], forward: [0, 0, -1], up: [0, 1, 0] });
  try {
    a.onEvent({ id: 1, system: 'MASS', kind: 'say', utterance: 'grow:column:3', cls: null, status: 'applied', effect: { added: 60, removed: 0 } }, [0, 6, -20]);
    d('after grow');
    a.onEvent({ id: 2, system: 'MASS', kind: 'erode', utterance: 'erode:wall', cls: null, status: 'applied', effect: { added: 0, removed: 20 } }, [4, 6, -12]);
    d('after erode');
  } catch (err) { log.push('ERR ' + (err && err.stack || err)); }
  return log;
});
console.log(out.join('\n'));
console.log('page errors:', errors.join(' | ') || 'none');
await browser.close();
await server.close();
