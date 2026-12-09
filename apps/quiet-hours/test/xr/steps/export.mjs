/**
 * Exports the current session through the app's own Export control and writes
 * the file where a download would have put it. The managed browser takes no
 * downloads, so the Blob URL the app creates for its download link is read
 * once, as text, before the link is followed. Nothing in the app is changed:
 * the export is produced by the app exactly as for a person clicking Export.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export default async function run({ frame, workspaceRoot }) {
  const name = process.env.QH_EXPORT_NAME ?? `session-xr-${new Date().toISOString().replace(/[:.]/gu, '-')}.json`;
  await frame.evaluate(() => {
    window.__qhExport = null;
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      if (blob instanceof Blob) void blob.text().then((text) => { window.__qhExport = text; });
      return original(blob);
    };
    const lab = [...document.querySelectorAll('button')].find((button) => /^(LAB|Лаборатория)$/u.test(button.textContent.trim()));
    if (lab && document.querySelector('#ui-root aside.qh-lab') === null) lab.click();
  });
  await frame.waitForFunction(() => document.querySelector('#ui-root aside.qh-lab') !== null, { timeout: 10000 });
  await frame.evaluate(() => {
    [...document.querySelectorAll('#ui-root aside.qh-lab button')].find((button) => /^(Export current session|Экспортировать текущую сессию)$/u.test(button.textContent.trim()))?.click();
  });
  await frame.waitForFunction(() => typeof window.__qhExport === 'string' && window.__qhExport.length > 100, { timeout: 15000 });
  const text = await frame.evaluate(() => window.__qhExport);
  const target = resolve(workspaceRoot, 'artifacts', 'live', name);
  mkdirSync(resolve(workspaceRoot, 'artifacts', 'live'), { recursive: true });
  writeFileSync(target, text);
  const envelope = JSON.parse(text);
  return { path: target, bytes: text.length, format: envelope.format, events: envelope.events.length, session: envelope.session };
}
