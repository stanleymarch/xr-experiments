#!/usr/bin/env node
/**
 * Opens the published experience and plays its bundled demo for a few seconds.
 *
 *   node test/production-smoke.mjs https://stanleymarch.github.io/xr-experiments/iwsdk/quiet-hours/
 *
 * Proves the static paths and the asset base of a deployed build: the start
 * screen mounts under the published prefix, every request answers with a
 * success status and its own type (never HTML in place of a resource), the
 * bundled catalogue reaches the picker, the demo opens a session and its
 * status line reports the demo's provenance while time advances. It is not a
 * model, device or performance check.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const url = process.argv[2];
if (!url) {
  console.error('usage: node test/production-smoke.mjs <url>');
  process.exit(2);
}
const results = [];
const check = (name, pass, detail) => {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const problems = [];
  const seen = new Set();
  page.on('response', (response) => {
    const requestUrl = response.url();
    seen.add(requestUrl);
    const type = (response.headers()['content-type'] ?? '').split(';')[0];
    const resource = response.request().resourceType();
    if (response.status() >= 400) problems.push(`${response.status()} ${requestUrl}`);
    else if (resource !== 'document' && type === 'text/html' && !/\.html$/iu.test(new URL(requestUrl).pathname)) problems.push(`HTML instead of a resource: ${requestUrl}`);
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 200)}`); });

  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  check('the document answers 200', response?.status() === 200, response?.status());
  await page.locator('#ui-root h1').waitFor({ timeout: 120_000 });
  check('the start screen mounts', (await page.locator('#ui-root h1').textContent())?.includes('QUIET//HOURS'));
  // The start screen as a headset browser sees it: VR reported, no WebGPU. Enter VR comes first and Primary, Start without VR beside it, the device verdict in three lines.
  const headset = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await headset.addInitScript(() => {
    Object.defineProperty(navigator, 'xr', { configurable: true, value: { isSessionSupported: (mode) => Promise.resolve(mode === 'immersive-vr'), addEventListener: () => undefined, removeEventListener: () => undefined } });
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
  });
  const headsetPage = await headset.newPage();
  await headsetPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await headsetPage.waitForFunction(() => { const button = document.querySelector('#enter-vr'); return button !== null && !button.disabled; }, null, { timeout: 120_000 });
  // The boot screen holds the button before the start screen is built; the launch bar is the start screen.
  await headsetPage.waitForFunction(() => document.querySelectorAll('#ui-root .qh-launch button').length >= 2, null, { timeout: 120_000 });
  const launch = await headsetPage.evaluate(() => ({
    order: [...document.querySelectorAll('#ui-root .qh-launch button')].map((node) => `${node.textContent.trim()}:${node.className}`),
    verdict: [...document.querySelectorAll('.qh-device-verdict > li')].map((node) => node.textContent.trim()),
  }));
  check('on a headset Enter VR is first and Primary, Start stays flat', /^(Войти в VR|Enter VR):qh-primary/u.test(launch.order[0] ?? '') && /(без VR|without VR)/u.test(launch.order[1] ?? ''), launch.order);
  check('the device verdict says what the headset can do', launch.verdict.length === 3 && /VR:/u.test(launch.verdict[0]) && /WebGPU/u.test(launch.verdict[2]), launch.verdict.map((line) => line.slice(0, 60)));
  await headset.close();
  const intelligence = page.locator('#ui-root select').filter({ has: page.locator('option[value="replay"]') }).first();
  await intelligence.selectOption('replay');
  const recording = page.locator('#ui-root select').filter({ has: page.locator('option[value="scripted-demo"]') }).first();
  await recording.waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('select')].some((select) => [...select.options].some((option) => option.value.startsWith('recorded-'))), null, { timeout: 30_000 });
  const recordings = await recording.locator('option').evaluateAll((options) => options.map((option) => option.value));
  check('the bundled catalogue reaches the picker', recordings.length >= 2, recordings);
  await page.getByRole('button', { name: /^(Start (in desktop|on desktop)|Начать на компьютере)/u }).click({ timeout: 30_000 });
  await page.locator('#ui-root .qh-status').waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => /SCRIPTED\/\/DEMO/u.test(document.querySelector('#ui-root .qh-status')?.textContent ?? ''), null, { timeout: 30_000 });
  const first = await page.locator('#ui-root .qh-status').textContent();
  await page.waitForTimeout(8_000);
  const later = await page.locator('#ui-root .qh-status').textContent();
  check('the demo session runs under its provenance', first !== later && /SCRIPTED\/\/DEMO/u.test(later), later);
  mkdirSync('artifacts', { recursive: true });
  await page.screenshot({ path: resolve('artifacts', 'production-smoke.png') });
  check('every request succeeded with its own type', problems.length === 0, problems.slice(0, 8));
  console.log(`${seen.size} requests seen; screenshot artifacts/production-smoke.png`);
} finally {
  await browser.close();
}
const failed = results.filter((pass) => !pass).length;
console.log(failed === 0 ? `PRODUCTION PASS (${results.length} checks)` : `PRODUCTION FAIL (${failed}/${results.length})`);
process.exit(failed === 0 ? 0 : 1);
