#!/usr/bin/env node
/**
 * Lighting acceptance of QUIET//HOURS in a flat session on the dev server
 * (whose runtime exposes the scene to the page):
 *
 *   npx @iwsdk/cli dev up --allow-browser-automation --ai-mode agent
 *   node test/lighting/run.mjs [url]
 *
 * The same lighting code ships in the build; what the built app does with its
 * controls is covered by the Playwright suite on dist/.
 * The visitor's own controls drive a flat session: viewpoint buttons move the
 * eyes, a real pointer click on the switch, the curtain pull and the window
 * latch changes the light. Every state is captured as the rendered frame
 * itself (artifacts/lighting/<name>.png) and as numbers from the renderer
 * (lamp, daylight and fill intensities, bulb emissive, shadow caster, sky,
 * glare). A headless page screenshot does not composite the WebGL canvas, so
 * the frame is read from the canvas in the moment it is drawn.
 *
 * What is checked, and what it can and cannot say:
 * - the lamp is one physical source: its candela and the bulb's emissive
 *   follow the shared level, it is exactly off at 0, and at most one light
 *   casts shadows;
 * - the picture follows the light: for each viewpoint the room gets brighter
 *   from lamp off to half to full, the sash and the curtain gate the sky's
 *   light, and the evening sky keeps its tone in the window;
 * - with the lamp off the room is darkness, not a muted grey: seen from the
 *   entrance the frame outside the window stays dark while the sky in the
 *   window keeps its tone, and with the sash shut or the curtain drawn the
 *   room is near-black;
 * - the glare at the upper berth is stronger than at the entrance;
 * - no lit state clips or crushes a large share of the room.
 * - an inhabitant's breathing light composition is visible in the frame
 *   (a published recording replayed at its brightest and its dimmest moment).
 * The replay moments come from public/replays/recorded-free-router-03.json.
 * Three.js light units are relative (candela-like with inverse-square decay),
 * not calibrated lux: the ratios are physical, the absolute levels are
 * art-directed. Tone mapping is the scene's (ACES, exposure 0.9).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '..', '..');
const out = resolve(workspace, 'artifacts', 'lighting');
mkdirSync(out, { recursive: true });
const [url = 'https://localhost:8095/'] = process.argv.slice(2);

const results = [];
const captures = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * The dev server's client module without its hot context: colleagues save files while this runs,
 * and on the shared server every save is a full reload that would end the session under the test.
 * The style injection the dev server's CSS modules go through stays, so the page looks as it does.
 */
const VITE_CLIENT_WITHOUT_RELOAD = [
  'const styles = new Map();',
  'export function updateStyle(id, content) { let style = styles.get(id); if (style && !(style instanceof HTMLStyleElement)) { removeStyle(id); style = undefined; }',
  '  if (!style) { style = document.createElement("style"); style.setAttribute("type", "text/css"); style.setAttribute("data-vite-dev-id", id); document.head.appendChild(style); }',
  '  style.textContent = content; styles.set(id, style); }',
  'export function removeStyle(id) { const style = styles.get(id); if (style instanceof HTMLStyleElement) { document.head.removeChild(style); styles.delete(id); } }',
  'export const createHotContext = () => ({ accept() {}, dispose() {}, prune() {}, on() {}, off() {}, send() {}, invalidate() {}, data: {} });',
  'export function injectQuery(url, query) { return url + (url.includes("?") ? "&" : "?") + query; }',
  '',
].join('\n');

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, // A quarter pixel density: software WebGL would otherwise starve the page's main thread.
    deviceScaleFactor: 0.25, serviceWorkers: 'block', colorScheme: 'dark', ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.route(/vite\/client/u, (route) => route.fulfill({ contentType: 'application/javascript', body: VITE_CLIENT_WITHOUT_RELOAD }));
  const problems = [];
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 200)}`); });
  page.on('response', (response) => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.locator('#ui-root > main.qh-start').waitFor({ timeout: 180_000 });
  await page.getByRole('button', { name: /^(Start (in desktop|on desktop)|Начать на компьютере)/u }).click({ timeout: 180_000 });
  await page.locator('#ui-root .qh-status').waitFor({ timeout: 180_000 });

  const names = {
    standing: /^(?:Пол: стоя|Floor standing)$/u, seated: /^(?:Пол: сидя|Floor seated)$/u,
    window: /^(?:Кровать у окна|Window bed)$/u, upper: /^(?:Верхняя полка|Upper berth)$/u, floor: /^(?:Вернуться на пол|Floor return)$/u,
  };
  /** Look where a viewpoint looks, in layout yaw (VIEWPOINTS): 0 toward the window, -pi/2 toward the door wall, pi toward the door. */
  const LOOK = { standing: 0, upper: -Math.PI / 2, window: Math.PI, floor: 0 };
  const look = async (id) => {
    await page.evaluate((yaw) => {
      const camera = window.FRAMEWORK_MCP_RUNTIME.world.camera;
      camera.parent.quaternion.identity();
      camera.quaternion.setFromEuler(new camera.rotation.constructor(0, -yaw, 0, 'YXZ'));
    }, LOOK[id]);
    await page.waitForTimeout(1200);
  };
  const views = page.locator('#ui-root details.qh-viewpoints');
  const viewpoint = async (id) => {
    // Interface buttons, pressed through the DOM (see press): only the room's own controls get the pointer.
    if (!(await views.evaluate((node) => node.open))) await views.locator('summary').evaluate((node) => node.click());
    await views.getByRole('button', { name: names[id] }).first().evaluate((node) => node.click());
    if (id === 'upper') await views.locator('button.qh-primary').evaluate((node) => node.click());
    await page.waitForTimeout(1900);
    if (await views.evaluate((node) => node.open)) await views.locator('summary').evaluate((node) => node.click());
    await look(id);
    // Layout metres (x right of the door, z from the door to the window) of the eyes, which the camera is here.
    return page.evaluate(() => {
      const world = window.FRAMEWORK_MCP_RUNTIME.world;
      const eyes = world.camera.getWorldPosition(world.camera.position.clone());
      return [eyes.x + 0.95, eyes.y, -eyes.z + 0.18].map((value) => Number(value.toFixed(3)));
    });
  };

  /** Head and body as rotations: a turned body does not keep its yaw in one Euler component. */
  const orientation = () => page.evaluate(() => {
    const camera = window.FRAMEWORK_MCP_RUNTIME.world.camera;
    return { head: camera.quaternion.toArray(), body: camera.parent.quaternion.toArray() };
  });
  /** Turns the view toward one of the room's controls and reports where it lands in the frame. */
  const aim = (anchor) => page.evaluate((id) => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world;
    const mesh = world.scene.getObjectByName(id);
    if (!mesh) return null;
    const position = mesh.getWorldPosition(mesh.position.clone());
    const eyes = world.camera.getWorldPosition(position.clone());
    const direction = position.clone().sub(eyes);
    // The head turns toward the control: a world turn, made relative to the body it sits on.
    const Quaternion = world.camera.quaternion.constructor, Euler = world.camera.rotation.constructor;
    const turn = new Quaternion().setFromEuler(new Euler(Math.atan2(direction.y, Math.hypot(direction.x, direction.z)), Math.atan2(-direction.x, -direction.z), 0, 'YXZ'));
    world.camera.quaternion.copy(world.camera.parent.getWorldQuaternion(new Quaternion()).invert().multiply(turn));
    // project() reads the view matrix, which the renderer refreshes only when it draws.
    world.camera.updateMatrixWorld(true);
    world.camera.matrixWorldInverse.copy(world.camera.matrixWorld).invert();
    const projected = position.clone().project(world.camera);
    return {
      x: (projected.x + 1) / 2 * innerWidth, y: (1 - projected.y) / 2 * innerHeight,
      onScreen: projected.z < 1 && Math.abs(projected.x) < 0.5 && Math.abs(projected.y) < 0.5,
      distance: Number(Math.hypot(direction.x, direction.y, direction.z).toFixed(3)),
    };
  }, anchor);

  /**
   * A real pointer click on one of the room's controls, put in the centre of the frame. On a desktop page a click on
   * the canvas also asks the browser for the pointer, as it does for a visitor; a synthesised pointer under a lock
   * only turns the view, so the pointer is given back after every click (Escape) before the session continues.
   * The view is turned back afterwards, so a capture shows the viewpoint and not the control.
   */
  const press = async (anchor) => {
    const before = await orientation();
    const target = await aim(anchor);
    if (target?.onScreen) { await page.mouse.move(target.x, target.y); await page.mouse.down(); await page.mouse.up(); }
    await page.waitForTimeout(700);
    // Whether the browser granted the pointer is its business, not the room's.
    const notices = await page.evaluate(() => [...document.querySelectorAll('#ui-root .qh-notice, #ui-root .qh-notices > p[role="status"]')]
      .map((node) => node.textContent.trim().slice(0, 90)).filter((text) => text && !/указател|pointer/iu.test(text)));
    // Give the pointer back the way a visitor does (Escape), then continue the session.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    const resume = page.locator('#ui-root .qh-safety').getByRole('button', { name: /^(?:Продолжить|Resume)$/u });
    // Pressed through the DOM: on a loaded software-GL host a frame can outlast a click's wait for
    // the button to stand still, and Resume is the interface's own button, not one of the room's.
    if (await resume.count()) await resume.evaluate((button) => button.click());
    await page.waitForTimeout(900);
    await page.evaluate((saved) => {
      const camera = window.FRAMEWORK_MCP_RUNTIME.world.camera;
      camera.quaternion.fromArray(saved.head);
      camera.parent.quaternion.fromArray(saved.body);
    }, before);
    return { anchor, pressed: Boolean(target?.onScreen), notices, distance: target?.distance };
  };

  /** The drawn frame itself, measured and saved, with the renderer's numbers. */
  /** Waits until the room's light stops changing: every control fades over at least a second. */
  const settleLight = async () => {
    const read = () => page.evaluate(() => {
      const values = [];
      window.FRAMEWORK_MCP_RUNTIME.world.scene.traverse((object) => { if (object.isLight) values.push(object.intensity); });
      return values.reduce((sum, value) => sum + value, 0);
    });
    let previous = await read();
    for (let stable = 0, attempt = 0; stable < 3 && attempt < 60; attempt += 1) {
      await page.waitForTimeout(350);
      const next = await read();
      stable = Math.abs(next - previous) < 1e-4 ? stable + 1 : 0;
      previous = next;
    }
  };
  const capture = async (name, view) => {
    await look(view);
    await settleLight();
    const frame = await page.evaluate(async () => {
      const world = window.FRAMEWORK_MCP_RUNTIME.world;
      const canvas = document.querySelector('#scene-container canvas');
      // Read in the frame after the engine drew: the buffer is still intact.
      const picture = await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
        const copy = document.createElement('canvas');
        copy.width = canvas.width; copy.height = canvas.height;
        const context = copy.getContext('2d', { willReadFrequently: true });
        context.drawImage(canvas, 0, 0);
        done({ url: canvas.toDataURL('image/png'), data: context.getImageData(0, 0, canvas.width, canvas.height).data });
      })));
      const { data } = picture;
      // The window fills this rectangle of the frame from the entrance (standing, looking at it).
      const WINDOW_RECT = [0.45, 0.4, 0.56, 0.64];
      /** Luminance (0-1 sRGB) of a frame region; `without` leaves a rectangle out (the window). */
      const region = (x0, y0, x1, y1, without = null) => {
        const values = [];
        let red = 0, green = 0, blue = 0;
        for (let y = Math.floor(canvas.height * y0); y < canvas.height * y1; y += 1) {
          for (let x = Math.floor(canvas.width * x0); x < canvas.width * x1; x += 1) {
            if (without && x >= canvas.width * without[0] && x < canvas.width * without[2] && y >= canvas.height * without[1] && y < canvas.height * without[3]) continue;
            const at = (y * canvas.width + x) * 4;
            values.push((0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2]) / 255);
            red += data[at]; green += data[at + 1]; blue += data[at + 2];
          }
        }
        values.sort((a, b) => a - b);
        const at = (quantile) => values[Math.min(values.length - 1, Math.floor(quantile * values.length))];
        return {
          mean: values.reduce((sum, value) => sum + value, 0) / values.length, p10: at(0.1), p50: at(0.5), p90: at(0.9), p99: at(0.99),
          clippedHigh: values.filter((value) => value >= 0.985).length / values.length, crushed: values.filter((value) => value <= 0.015).length / values.length,
          rgb: [red, green, blue].map((sum) => Math.round(sum / values.length)),
        };
      };
      const lights = {}, casters = [], local = [];
      let glare = null, bulb = null, sky = null;
      world.scene.traverse((object) => {
        if (object.isLight) {
          lights[object.name || object.type] = Number(object.intensity.toFixed(4));
          if (object.castShadow) casters.push(object.name || object.type);
          if (/local-light/u.test(object.name)) local.push(Number(object.intensity.toFixed(4)));
        }
        if (object.name === 'room-lamp-glare') glare = { visible: object.visible, opacity: Number(object.material.opacity.toFixed(4)) };
        if (object.name === 'room-ceiling-bulb') bulb = Number(object.material.emissiveIntensity.toFixed(4));
      });
      if (world.scene.background?.isTexture) sky = Number(world.scene.backgroundIntensity.toFixed(4));
      const ibl = world.scene.environment?.isTexture === true ? Number(world.scene.environmentIntensity.toFixed(4)) : null;
      const eyes = world.camera.getWorldPosition(world.camera.position.clone());
      return { url: picture.url, image: { size: [canvas.width, canvas.height], frame: region(0, 0, 1, 1), room: region(0.08, 0.12, 0.96, 0.96), window: region(...WINDOW_RECT), outside: region(0, 0, 1, 1, WINDOW_RECT) }, state: { lights, casters, glare, bulb, sky, ibl, local, eyes: [eyes.x, eyes.y, eyes.z].map((value) => Number(value.toFixed(3))), look: new (world.camera.rotation.constructor)().setFromQuaternion(world.camera.quaternion, 'YXZ').toArray().slice(0, 2).map((value) => Number(value.toFixed(3))) } };
    });
    const file = resolve(out, `${name}.png`);
    writeFileSync(file, Buffer.from(frame.url.split(',')[1], 'base64'));
    const entry = { name, view, image: frame.image, state: frame.state, file };
    captures.push(entry);
    console.log(`SHOT  ${file}`);
    return entry;
  };

  const lamp = (entry) => entry.state.lights['room-ceiling-light'];
  const daylight = (entry) => entry.state.lights['room-window-daylight'];
  const mean = (name) => captures.find((entry) => entry.name === name)?.image.room.mean;
  /** A statistic of the frame without the window's rectangle: the room around the sky, as the entrance sees it. */
  const outside = (name, stat) => captures.find((entry) => entry.name === name)?.image.outside[stat];

  // 1. The shared lamp at three levels, seen from the floor and from the upper berth.
  await viewpoint('standing');
  // The switch advances a quarter and wraps to zero; the light may change once every two seconds.
  const presses = [];
  for (const [level, count, label] of [[0, 1, 'off'], [0.5, 2, 'half'], [1, 2, 'full']]) {
    for (let index = 0; index < count; index += 1) { await sleep(2300); presses.push(await press('light_switch')); }
    const floor = await capture(`entrance-lamp-${label}`, 'standing');
    check(`entrance: lamp at ${level}`, Math.abs(lamp(floor) / 36 - level) < 0.02, { spot: lamp(floor) });
    await viewpoint('upper');
    const upper = await capture(`upper-lamp-${label}`, 'upper');
    check(`upper berth: lamp at ${level}`, Math.abs(lamp(upper) / 36 - level) < 0.02, { spot: lamp(upper) });
    await viewpoint('floor');
    await viewpoint('standing');
  }
  check('every switch press was accepted', presses.length === 5 && presses.every((entry) => entry.pressed && entry.notices.length === 0), presses);
  if (process.env.QH_LIGHTING_ONLY) console.log(JSON.stringify(presses));

  if (!process.env.QH_LIGHTING_ONLY) {
  // 2. Without the lamp the room is darkness. The evening sky is the only light, and only while
  //    the sash and the curtain are open (the sash starts shut, the curtain open). Its patch lies
  //    on the far bed and the floor by the window, so the sky-only room is judged from the
  //    entrance, where the window is in frame; the dark room is also seen from the window bed.
  await sleep(2300);
  await press('light_switch');
  await viewpoint('window');
  const night = await capture('window-night-sash-shut', 'window');
  check('lamp off, sash shut: no sky light', daylight(night) === 0 && lamp(night) === 0, { daylight: daylight(night), lamp: lamp(night) });
  await sleep(2300);
  const latch = await press('window_latch');
  check('window latch pressed from the window bed', latch.pressed && latch.notices.length === 0, { latch });
  await viewpoint('floor');
  await viewpoint('standing');
  const skyOnly = await capture('entrance-sky-only', 'standing');
  check('lamp off for the sky-only state', lamp(skyOnly) === 0, { spot: lamp(skyOnly) });
  check('the open sash lets the evening sky in', Math.abs(daylight(skyOnly) - 0.6) < 1e-6, { daylight: daylight(skyOnly) });
  await viewpoint('window');
  await sleep(2300);
  const curtain = await press('curtain_pull');
  const drawn = await capture('window-sky-curtain-drawn', 'window');
  check('curtain pull pressed from the window bed', curtain.pressed && curtain.notices.length === 0, { curtain });
  check('the drawn curtain stops the sky light', daylight(drawn) === 0, { daylight: daylight(drawn) });

  // 3. Physical model, from the renderer's own numbers.
  const off = captures.find((entry) => entry.name === 'entrance-lamp-off');
  const full = captures.find((entry) => entry.name === 'entrance-lamp-full');
  check('lamp off: no spot, no emissive, no glare', lamp(off) === 0 && off.state.bulb === 0 && off.state.glare.visible === false, { lamp: lamp(off), bulb: off.state.bulb, glare: off.state.glare });
  /** Darkness outside the window and the sky in it, as the entrance sees a lamp-off room. */
  const dark = (entry) => entry.image.outside.p50 <= 0.10 && entry.image.outside.p90 <= 0.25 && entry.image.window.p50 >= 0.35;
  const darkness = (name) => { const entry = captures.find((item) => item.name === name); return [name, ...['p50', 'p90', 'mean'].map((stat) => Number(entry.image.outside[stat].toFixed(3))), 'window p50', Number(entry.image.window.p50.toFixed(3))]; };
  check('lamp off, sash shut: darkness outside the window, the evening sky in it', dark(off), darkness('entrance-lamp-off'));
  check('lamp off, sash open: darkness outside the window, the evening sky in it', dark(skyOnly), darkness('entrance-sky-only'));
  check('lamp off: no image-based light of the room\'s own and no corridor light through the shut door', off.state.ibl === 0 && off.state.lights['room-corridor-light'] === 0, { ibl: off.state.ibl, corridor: off.state.lights['room-corridor-light'] });
  check('lamp full: 36 cd spot, 3.4 emissive, glare drawn', lamp(full) === 36 && full.state.bulb === 3.4 && full.state.glare.visible === true, { lamp: lamp(full), bulb: full.state.bulb });
  check('at most one shadow caster in every state', captures.every((entry) => entry.state.casters.length <= 1), captures.map((entry) => [entry.name, entry.state.casters]));

  // 4. The pictures.
  for (const [place, view] of [['entrance', 'entrance-lamp'], ['upper berth', 'upper-lamp']]) {
    check(`${place}: picture brightens off < half < full`, mean(`${view}-off`) < mean(`${view}-half`) && mean(`${view}-half`) < mean(`${view}-full`), { off: mean(`${view}-off`), half: mean(`${view}-half`), full: mean(`${view}-full`) });
  }
  check('the sky alone reaches the picture: with the sash open its patch lightens the dark room, with the sash shut or the curtain drawn nothing does', outside('entrance-sky-only', 'mean') > outside('entrance-lamp-off', 'mean') + 0.005 && ['window-night-sash-shut', 'window-sky-curtain-drawn'].every((name) => mean(name) <= 0.05), { sashShut: outside('entrance-lamp-off', 'mean'), sashOpen: outside('entrance-sky-only', 'mean'), night: mean('window-night-sash-shut'), drawn: mean('window-sky-curtain-drawn') });
  // The evening sky keeps its tone: never a white rectangle in the window, seen from the entrance.
  check('the sky keeps its evening intensity and tone', captures.every((entry) => entry.state.sky === 0.22) && ['entrance-lamp-off', 'entrance-lamp-full'].every((name) => {
    const entry = captures.find((item) => item.name === name);
    return entry.image.window.clippedHigh <= 0.03 && entry.image.window.mean > entry.image.room.mean;
  }), ['entrance-lamp-off', 'entrance-lamp-full'].map((name) => { const entry = captures.find((item) => item.name === name); return [name, Number(entry.image.window.mean.toFixed(3)), Number(entry.image.window.clippedHigh.toFixed(4)), Number(entry.image.room.mean.toFixed(3))]; }));
  // The image-based light is the lamp's own bounce: every lit state keeps the level the lit room
  // was accepted with, and a lamp-off room has none of its own; an open window adds a faint share.
  const iblOf = (name) => captures.find((entry) => entry.name === name)?.state.ibl ?? null;
  check('the room\'s image-based light follows the lamp and is gone with it off',
    captures.every((entry) => entry.state.ibl !== null)
      && captures.filter((entry) => lamp(entry) > 0).every((entry) => entry.state.ibl >= 0.2 && entry.state.ibl <= 0.6)
      && iblOf('entrance-lamp-full') > iblOf('entrance-lamp-half') && iblOf('entrance-lamp-half') > iblOf('entrance-lamp-off')
      && captures.filter((entry) => lamp(entry) === 0 && daylight(entry) === 0).every((entry) => entry.state.ibl === 0)
      && iblOf('entrance-sky-only') > 0 && iblOf('entrance-sky-only') <= 0.1
      && iblOf('entrance-sky-only') > iblOf('window-night-sash-shut'),
    ['off', 'half', 'full'].map((suffix) => [suffix, iblOf(`entrance-lamp-${suffix}`)]).concat([['night', iblOf('window-night-sash-shut')], ['sky', iblOf('entrance-sky-only')]]));
  for (const suffix of ['off', 'half', 'full']) {
    const entrance = captures.find((entry) => entry.name === `entrance-lamp-${suffix}`);
    const upper = captures.find((entry) => entry.name === `upper-lamp-${suffix}`);
    check(`glare at the upper berth is stronger than at the entrance (${suffix})`, (upper.state.glare.opacity ?? 0) > (entrance.state.glare.opacity ?? 0) || suffix === 'off', { entrance: entrance.state.glare, upper: upper.state.glare });
  }
  check('no state clips more than 3 % of the room', captures.every((entry) => entry.image.room.clippedHigh <= 0.03), captures.map((entry) => [entry.name, Number(entry.image.room.clippedHigh.toFixed(4))]));
  check('a lit state never crushes more than 25 % of the room', captures.filter((entry) => lamp(entry) > 0).every((entry) => entry.image.room.crushed <= 0.25), captures.map((entry) => [entry.name, Number(entry.image.room.crushed.toFixed(4))]));

  // 5. An inhabitant's light composition, replayed where a resident dedicates a
  //    breathing light to the other one: read at its brightest and its dimmest moment.
  await page.locator('#ui-root #exit-vr').click();
  await page.locator('#ui-root > main.qh-start').waitFor({ timeout: 90_000 });
  // A fresh page: the live session has ended, the recording is replayed in a clean runtime.
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.locator('#ui-root > main.qh-start').waitFor({ timeout: 180_000 });
  await page.locator('#ui-root select').filter({ has: page.locator('option[value="replay"]') }).first().selectOption('replay');
  await page.locator('#ui-root select').filter({ has: page.locator('option[value="recorded-free-router-03"]') }).first().selectOption('recorded-free-router-03');
  await page.getByRole('button', { name: /^(Start (in desktop|on desktop)|Начать на компьютере)/u }).click({ timeout: 180_000 });
  const transport = page.locator('#ui-root .qh-hud.qh-stack');
  // A replay that never opens its transport is a failed check with every earlier result kept,
  // not a crash that loses them.
  const replayStarted = await transport.waitFor({ timeout: 180_000 }).then(() => true).catch(() => false);
  check('the replay session opens its transport', replayStarted);
  if (replayStarted) {
    await page.waitForTimeout(2500);
    await viewpoint('standing');
    const seek = transport.locator('input[type="number"]');
    const pause = transport.getByRole('button', { name: /^(?:Пауза|Pause)$/u });
    const resume = transport.getByRole('button', { name: /^(?:Играть|Play)$/u });
    /**
     * A held moment of the recording: seek, then pause. Paused, the emitter keeps its level and the
     * body's eased light converges on it whatever the frame rate; a running replay under software GL
     * was captured mid-ease, brighter or dimmer by chance.
     */
    const at = async (seconds) => {
      if (await resume.count()) await resume.click();
      await seek.fill(String(seconds)); await seek.press('Enter'); await page.waitForTimeout(2500);
      await pause.click();
      await page.waitForTimeout(1500);
    };
    await at(151);
    const bright = await capture('composition-breath-bright', 'standing');
    await at(141);
    const dim = await capture('composition-breath-dim', 'standing');
    const localMax = (entry) => Math.max(...entry.state.local);
    check('the dedicated breathing light is drawn: brighter at the bright moment than at the dim one', localMax(bright) > localMax(dim) * 1.5, { bright: bright.state.local, dim: dim.state.local });
    // The room mean cannot see 1.5 cd under a lit lamp; the pixels the light lands on can. The crest:
    // the strongest 0.5 % of the rises of the bright moment over the dim one, over the whole frame.
    const [lit, dimmed] = await Promise.all([bright, dim].map((entry) => sharp(entry.file).raw().toBuffer({ resolveWithObject: true })));
    const rises = [];
    for (let index = 0; index < lit.data.length; index += lit.info.channels) {
      const rise = (0.2126 * (lit.data[index] - dimmed.data[index]) + 0.7152 * (lit.data[index + 1] - dimmed.data[index + 1]) + 0.0722 * (lit.data[index + 2] - dimmed.data[index + 2])) / 255;
      if (rise > 0) rises.push(rise);
    }
    rises.sort((a, b) => b - a);
    const crest = rises.slice(0, Math.max(1, Math.floor(rises.length * 0.005)));
    const lift = crest.reduce((sum, value) => sum + value, 0) / crest.length;
    check('the breathing light reaches the picture where it lands', lift > 0.02, { lift });
  }
  }
  check('no console error, exception or failed request', problems.length === 0, [...new Set(problems)].slice(0, 10));
} finally {
  await browser.close();
}
writeFileSync(resolve(out, 'evidence.json'), JSON.stringify({ url, captures: captures.map(({ file, ...rest }) => ({ file, ...rest })), results }, null, 2));
const failed = results.filter((entry) => !entry.pass);
console.log(JSON.stringify({ captures: captures.length, checks: results.length, failed: failed.map((entry) => entry.name) }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
