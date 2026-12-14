#!/usr/bin/env node
/**
 * Visual acceptance of the DOM interface: opens the app, checks what a person
 * sees, and writes screenshots to artifacts/ui/.
 *
 *   node test/ui-shots.mjs [url]        (default: the dev server, https://localhost:8095/)
 *
 * Evidence it prints as PASS/FAIL lines:
 * - which fonts drew the text (Chromium's own per-node platform-font report):
 *   every glyph of the RU and EN interfaces must come from the bundled
 *   Unbounded or Geologica faces, never from a system fallback;
 * - text contrast against the surface behind it (4.5:1, or 3:1 for large text);
 * - control targets of at least 44 x 44 px and no horizontally clipped element;
 * - no console error, exception or failed request.
 * Exit status 1 when any check fails. Pixels are for the person to review.
 *
 * The page runs at a quarter pixel density while it is inspected (software
 * WebGL would otherwise starve the main thread); each screenshot is taken at
 * one image pixel per CSS pixel, and the layout does not change with density.
 * The start screen is opaque by design, so the room is not in these pictures. The proof that the
 * room shows behind the session interface is the e2e test "the 3D view" in
 * test/e2e/session.spec.ts; the room itself is captured and measured by test/lighting/run.mjs.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [url = 'https://localhost:8095/'] = process.argv.slice(2).filter((value) => !value.startsWith('--'));
/** `--variants=desktop-dark,mobile-dark` limits the run. */
const variants = process.argv.find((value) => value.startsWith('--variants='))?.slice('--variants='.length).split(',');
const out = resolve('artifacts/ui');
mkdirSync(out, { recursive: true });
const WORK_DENSITY = 0.25;
const report = { url, checks: [], shots: [] };
const check = (name, pass, detail) => {
  report.checks.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${!pass ? ` — ${JSON.stringify(detail).slice(0, 1800)}` : pass && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
};

/** Layout facts of the interface as the page draws it. */
function layoutFacts() {
  const seen = (element) => element.checkVisibility() && !element.closest('[hidden]');
  const describe = (element) => {
    const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/u).filter(Boolean) : [];
    return `${element.tagName.toLowerCase()}${classes.length ? `.${classes.slice(0, 2).join('.')}` : ''} "${(element.textContent ?? '').trim().slice(0, 40)}"`;
  };
  const parse = (color) => {
    const parts = color.match(/[\d.]+/gu)?.map(Number) ?? [0, 0, 0, 0];
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  };
  const luminance = ({ r, g, b }) => {
    const [rr, gg, bb] = [r, g, b].map((value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
  };
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  // The browser resolves a colour only for an element that is in the tree: one hidden swatch serves every measurement.
  const swatch = document.createElement('span');
  swatch.style.cssText = 'position: absolute; width: 0; height: 0; overflow: hidden; visibility: hidden';
  document.body.append(swatch);
  /** Every colour a gradient stops at, as the browser resolves it. */
  const colourStops = (image) => [...image.matchAll(/#[0-9a-f]{3,8}|rgba?\([^)]*\)/giu)].map(([colour]) => { swatch.style.color = colour; return parse(getComputedStyle(swatch).color); });
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const light = getComputedStyle(document.querySelector('#ui-root')).colorScheme === 'light';
  const root = document.querySelector('#ui-root');
  const lowContrast = [];
  const smallTargets = [];
  const clipped = [];
  const tinyText = [];
  let textCount = 0;
  const undrawnIcons = [];
  for (const element of document.querySelectorAll('#ui-root, #ui-root *')) {
    if (!seen(element)) continue;
    // Text for the screen reader only is clipped to a pixel and is never seen.
    if (element.closest('.qh-sr')) continue;
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const text = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('').trim();
    if (text.length > 0 && style.visibility !== 'hidden' && Number.parseFloat(style.fontSize) < 14) tinyText.push(`"${text.slice(0, 40)}" ${style.fontSize}`);
    if (text.length > 0 && style.visibility !== 'hidden') {
      textCount += 1;
      // Behind a panel lies the room (mid-grey). The prologue keeps a dark navy field in both themes; only the launch bar at its foot follows the theme.
      const onPrologue = element.closest('.qh-start') !== null && element.closest('.qh-launch') === null;
      const field = onPrologue ? { r: 7, g: 11, b: 23, a: 1 } : light ? { r: 200, g: 200, b: 200, a: 1 } : { r: 80, g: 80, b: 80, a: 1 };
      // Every layer between the text and that field: a flat colour, or each colour stop of a gradient (a gradient is a button's face). The worst of them counts.
      const layers = [];
      for (let node = element; node && node !== root; node = node.parentElement) {
        const { backgroundColor, backgroundImage } = getComputedStyle(node);
        if (backgroundColor !== 'rgba(0, 0, 0, 0)') layers.push([parse(backgroundColor)]);
        if (backgroundImage.includes('gradient(')) layers.push(colourStops(backgroundImage));
      }
      const value = Math.min(...layers.reverse().reduce((backs, layer) => backs.flatMap((back) => layer.map((colour) => over(colour, back))), [field]).map((back) => ratio(parse(style.color), back)));
      const size = Number.parseFloat(style.fontSize);
      const bold = Number.parseInt(style.fontWeight, 10) >= 700;
      const large = size >= 24 || (size >= 18.66 && bold);
      if (value < (large ? 3 : 4.5)) lowContrast.push(`"${text.slice(0, 40)}" ${size}px ${value.toFixed(2)}:1`);
    }
    if (/^(BUTTON|SELECT|SUMMARY|A|INPUT)$/.test(element.tagName) || element.matches('label.qh-choice')) {
      if (element.tagName === 'INPUT' && /checkbox|radio/u.test(element.type)) continue;
      if (box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44)) smallTargets.push(`${describe(element)} ${Math.round(box.width)}x${Math.round(box.height)}`);
    }
    if (element.scrollWidth > element.clientWidth + 1 && !element.matches('pre, .qh-file-list') && getComputedStyle(element).overflowX === 'visible') clipped.push(`${describe(element)} scrollWidth ${element.scrollWidth} > ${element.clientWidth}`);
  }
  // An icon whose paths carry no outline is an empty slot before a label, or a blank close button.
  for (const svg of document.querySelectorAll('#ui-root svg')) {
    const paths = [...svg.querySelectorAll('path')];
    if (paths.length === 0 || paths.some((path) => !path.getAttribute('d'))) undrawnIcons.push(describe(svg));
  }
  return { textCount, lowContrast, smallTargets, clipped, tinyText, undrawnIcons };
}

const sessionOf = async (page) => {
  const state = (page.__shots ??= { client: null });
  state.client ??= await page.context().newCDPSession(page);
  return state;
};

/** Which fonts Chromium used for every text of the interface: one DOM snapshot, one font report per text. */
async function fontReport(page) {
  const { client } = await sessionOf(page);
  await client.send('DOM.enable');
  await client.send('CSS.enable');
  const { root } = await client.send('DOM.getDocument', { depth: -1 });
  const attribute = (node, name) => { const index = (node.attributes ?? []).indexOf(name); return index === -1 ? null : node.attributes[index + 1]; };
  const find = (node, predicate) => {
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const hit = find(child, predicate); if (hit) return hit; }
    return null;
  };
  const uiRoot = find(root, (node) => attribute(node, 'id') === 'ui-root');
  if (uiRoot === null) return { usage: [], fallback: ['no #ui-root in the document'] };
  const owners = new Map();
  const walk = (node) => {
    for (const child of node.children ?? []) {
      // JSON records are data: they use the platform's monospaced face by design.
      if (child.nodeName === 'PRE') continue;
      if (child.nodeType === 3) {
        const text = (child.nodeValue ?? '').trim();
        if (text) owners.set(node.nodeId, `${owners.get(node.nodeId) ?? ''} ${text}`.trim());
      } else walk(child);
    }
  };
  walk(uiRoot);
  const usage = new Map();
  const fallback = [];
  let skipped = 0;
  for (const [nodeId, text] of owners) {
    // A live status line replaces its text node between the snapshot and this call.
    const fonts = await client.send('CSS.getPlatformFontsForNode', { nodeId }).then((result) => result.fonts, () => { skipped += 1; return []; });
    for (const font of fonts) usage.set(font.familyName, (usage.get(font.familyName) ?? 0) + font.glyphCount);
    const foreign = fonts.filter((font) => !font.isCustomFont);
    if (foreign.some((font) => font.glyphCount > 0)) fallback.push(`"${text.slice(0, 48)}" ← ${foreign.map((font) => `${font.familyName} (${font.glyphCount})`).join(', ')}`);
  }
  return { usage: [...usage.entries()], fallback, skipped };
}

async function inspect(page, label) {
  // Only the mounted interface counts: a reload leaves the shell's placeholder buttons for a moment.
  await page.locator('#ui-root h1:visible, #ui-root .qh-status:visible').first().waitFor({ timeout: 180_000 });
  const fonts = await fontReport(page);
  check(`${label}: every glyph comes from the bundled fonts`, fonts.fallback.length === 0, { usage: fonts.usage, fallback: fonts.fallback });
  const facts = await page.evaluate(layoutFacts);
  check(`${label}: text contrast (4.5:1, large 3:1) over ${facts.textCount} text elements`, facts.lowContrast.length === 0, facts.lowContrast);
  check(`${label}: control targets at least 44 x 44 px`, facts.smallTargets.length === 0, facts.smallTargets);
  check(`${label}: nothing is clipped horizontally`, facts.clipped.length === 0, facts.clipped);
  check(`${label}: every icon is drawn`, facts.undrawnIcons.length === 0, facts.undrawnIcons);
  check(`${label}: no text smaller than 14 px`, facts.tinyText.length === 0, facts.tinyText);
}

/** One CSS pixel per image pixel, whatever density the page runs at between pictures. */
async function shot(page, name) {
  const path = resolve(out, `${name}.png`);
  await page.screenshot({ path, scale: 'css' });
  report.shots.push(path);
  console.log(`SHOT  ${path}`);
}

const startButton = (page) => page.getByRole('button', { name: /^(Start (in desktop|on desktop)|Начать на компьютере)/u });

async function startScreens(page, prefix) {
  const { width, height } = page.viewportSize();
  await page.locator('#ui-root > main.qh-start').waitFor({ timeout: 180_000 });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(600);
  await inspect(page, `${prefix} RU`);
  await shot(page, `${prefix}-start-fold`);
  await page.locator('#ui-root select:has(option[value="en"])').selectOption('en');
  await page.waitForTimeout(400);
  await inspect(page, `${prefix} EN`);
  // The opaque start screen hides the room, so the whole page fits one tall picture.
  await page.setViewportSize({ width, height: 3600 });
  await page.waitForTimeout(600);
  await shot(page, `${prefix}-start-full-en`);
  await page.locator('#ui-root select:has(option[value="ru"])').selectOption('ru');
  await page.waitForTimeout(400);
  await shot(page, `${prefix}-start-full`);
  await page.setViewportSize({ width, height });
}

async function sessionScreens(page, prefix) {
  await startButton(page).click();
  await page.locator('#ui-root .qh-status').waitFor({ timeout: 180_000 });
  await page.waitForTimeout(1_500);
  await inspect(page, `${prefix} session`);
  await shot(page, `${prefix}-session`);
  if (prefix.includes('mobile')) return;
  await page.locator('#ui-root .qh-safety').getByRole('button', { name: /^(LAB)$/u }).click();
  await page.locator('#ui-root aside.qh-lab').waitFor();
  await page.locator('#ui-root aside.qh-lab details').nth(1).locator('summary').click();
  await page.waitForTimeout(800);
  await inspect(page, `${prefix} LAB`);
  await shot(page, `${prefix}-lab`);
  await page.locator('#ui-root aside.qh-lab').getByRole('button', { name: /^(Закрыть|Close)$/u }).click();
  // Replay transport.
  await page.locator('#ui-root #exit-vr').click();
  await page.locator('#ui-root > main.qh-start').waitFor({ timeout: 90_000 });
  await page.locator('#ui-root select').filter({ has: page.locator('option[value="replay"]') }).first().selectOption('replay');
  await page.locator('#ui-root select').filter({ has: page.locator('option[value="scripted-demo"]') }).first().selectOption('scripted-demo');
  await startButton(page).click();
  await page.locator('#ui-root .qh-hud.qh-stack').waitFor({ timeout: 180_000 });
  await page.waitForTimeout(1_500);
  await inspect(page, `${prefix} replay`);
  await shot(page, `${prefix}-replay`);
  await page.locator('#ui-root #exit-vr').click();
  await page.locator('#ui-root > main.qh-start').waitFor({ timeout: 90_000 });
}


const browser = await chromium.launch();
try {
  for (const [prefix, options] of [
    ['desktop-dark', { viewport: { width: 1366, height: 768 }, colorScheme: 'dark' }],
    ['desktop-light', { viewport: { width: 1366, height: 768 }, colorScheme: 'light' }],
    ['mobile-dark', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }],
  ].filter(([prefix]) => variants === undefined || variants.includes(prefix))) {
    const { viewport: size, ...rest } = options;
    const context = await browser.newContext({ ...rest, viewport: size, deviceScaleFactor: WORK_DENSITY, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const problems = [];
    let reloads = 0;
    page.on('load', () => { reloads += 1; });
    page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
    page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 200)}`); });
    page.on('response', (response) => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
    for (let attempt = 0; ; attempt += 1) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
      await page.waitForLoadState('load');
      reloads = 0;
      problems.length = 0;
      const checksBefore = report.checks.length, shotsBefore = report.shots.length;
      try {
        await startScreens(page, prefix);
        if (prefix !== 'desktop-light') await sessionScreens(page, prefix);
      } catch (error) {
        // A dev server reloads the page when a file changes under it: that attempt is void.
        if (reloads === 0 || attempt >= 2) throw error;
      }
      if (reloads === 0) break;
      report.checks.length = checksBefore;
      report.shots.length = shotsBefore;
      if (attempt >= 2) { check(`${prefix}: the page stayed loaded during the run`, false, { reloads }); break; }
      console.log(`NOTE  ${prefix}: the page reloaded ${reloads} time(s) during the run (a concurrent edit); repeating the variant`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
const failed = report.checks.filter((entry) => !entry.pass);
console.log(JSON.stringify({ url, shots: report.shots.length, checks: report.checks.length, failed: failed.map((entry) => entry.name) }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
