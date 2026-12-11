/**
 * Shared by the climb steps (climb.mjs, climb-hand.mjs): an in-page bridge to
 * the IWSDK world and to the IWER device, plus frame-paced helpers.
 *
 * Input is the emulated device itself, driven through IWER's own frame-synced
 * remote control (`XRDevice.remote.dispatch`, the handlers the `xr` CLI
 * commands reach through the dev bridge), so the app sees real controller and
 * hand poses and real button values. A `browser run` script holds a render
 * while it runs, and software GL then drops an XR frame to ~0.7 s; once the
 * session is up the steps let go of that hold, and the managed headless page
 * runs its systems at the browser's animation rate, as it does between CLI
 * commands. A hold is taken again only to draw the pixels of a screenshot.
 *
 * Not a step: `browser run` is invoked on the step files only.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import start from './start-procedural.mjs';
import enter from './enter.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Installed once per step run as `window.__qhClimb`; samples every animation frame until removed. */
export function installClimbBridge() {
  if (window.__qhClimb) return true;
  const runtime = window.FRAMEWORK_MCP_RUNTIME;
  const world = runtime.world;
  // IWER keeps its XRDevice on the XRSystem under a private symbol; its `remote` is the frame-synced remote control.
  const device = Object.getOwnPropertySymbols(navigator.xr)
    .map((symbol) => navigator.xr[symbol])
    .find((value) => value && typeof value === 'object' && typeof value.device?.remote?.dispatch === 'function')?.device;
  const head = world.scene.getObjectByName('xr-origin-head');
  if (!device || !head) throw new Error('The IWER device or the XR head is not reachable in this page.');
  const ladder = [];
  world.scene.traverse((object) => {
    if (object.name.startsWith('ladder:') && !object.name.endsWith(':grab')) ladder.push(object);
  });
  const stateEntity = (() => {
    const object = world.scene.getObjectByName('quiet-hours-state');
    return object && object.entityIdx !== undefined ? world.entityManager.getEntityByIndex(object.entityIdx) : null;
  })();
  const scratch = head.position.clone();
  const fixed = (vector, digits = 4) => vector.toArray().map((value) => Number(value.toFixed(digits)));
  /** Scene metres (XR origin at the human start) → layout metres (x right of the door, z toward the window). */
  const layout = (vector) => ({ x: Number((vector.x + 0.95).toFixed(4)), y: Number(vector.y.toFixed(4)), z: Number((-vector.z + 0.18).toFixed(4)) });
  const held = () => ladder.filter((object) => {
    const entity = world.entityManager.getEntityByIndex(object.entityIdx);
    return entity.getComponents().some((component) => component.id === 'Grabbed');
  }).map((object) => object.name);
  const flags = () => {
    const empty = { seatedUpper: null, veilActive: null, paused: null };
    if (!stateEntity) return empty;
    const component = stateEntity.getComponents().find((entry) => entry.id === 'QuietHoursState');
    if (!component) return empty;
    return {
      seatedUpper: stateEntity.getValue(component, 'seatedUpper'),
      veilActive: stateEntity.getValue(component, 'veilActive'),
      paused: stateEntity.getValue(component, 'paused'),
    };
  };
  let running = false;
  const record = { trace: [], eyesPeakY: 0, veilSeen: false, grabSeen: false, frames: 0 };
  const sample = () => {
    if (!running) return;
    const eyes = head.getWorldPosition(scratch);
    const state = flags();
    record.frames += 1;
    record.trace.push([Number(performance.now().toFixed(0)), Number(world.player.position.y.toFixed(4)), Number(eyes.y.toFixed(4))]);
    if (record.trace.length > 4000) record.trace.shift();
    if (!state.seatedUpper) record.eyesPeakY = Math.max(record.eyesPeakY, eyes.y);
    if (state.veilActive) record.veilSeen = true;
    if (held().length > 0) record.grabSeen = true;
    requestAnimationFrame(sample);
  };
  window.__qhClimb = {
    inXr: () => world.visibilityState.value !== 'non-immersive',
    /** Immersive and visible, systems up, the locomotion engine initialised: a climb may start. */
    ready: () => {
      if (world.visibilityState.value !== 'visible') return false;
      const names = world.getSystems().map((system) => system.constructor.name);
      return names.includes('LocomotionSystem') && names.includes('SlideSystem') && names.includes('TeleportSystem');
    },
    /** Lets the page stop drawing every frame; returns how many holds were open. */
    releaseRender: () => {
      let count = 0;
      for (const id of [...runtime.renderHolds.keys()]) { runtime.releaseRenderHold(id); count += 1; }
      return count;
    },
    holdRender: () => runtime.acquireRenderHold(),
    releaseHold: (id) => runtime.releaseRenderHold(id),
    drawnFrames: () => runtime.drawnFrames,
    /** One IWER remote-control method, resolved once its frame-synced action is done. */
    act: (method, params) => device.remote.dispatch(method, params),
    /** Centre of a named target (IWER's own list), XR-origin metres. */
    target: async (name) => (await device.remote.dispatch('list_targets', {})).targets?.find((entry) => entry.name === name)?.position ?? null,
    snapshot: () => {
      const eyes = head.getWorldPosition(scratch);
      const last = record.trace.slice(-12);
      const newest = last[last.length - 1];
      let rest = 0;
      // How many of the last sampled frames left the origin and the eyes where they were (capped at 12).
      while (rest < last.length && Math.abs(last[last.length - 1 - rest][1] - newest[1]) < 0.0005 && Math.abs(last[last.length - 1 - rest][2] - newest[2]) < 0.0005) rest += 1;
      return {
        origin: fixed(world.player.position), originLayout: layout(world.player.position),
        eyes: fixed(eyes), eyesLayout: layout(eyes), held: held(), ...flags(),
        eyesPeakY: Number(record.eyesPeakY.toFixed(4)), veilSeen: record.veilSeen, grabSeen: record.grabSeen,
        frames: record.frames,
        rest,
      };
    },
    reset: () => { record.trace.length = 0; record.eyesPeakY = 0; record.veilSeen = false; record.grabSeen = false; record.frames = 0; },
    trace: (every = 1) => record.trace.filter((_, index) => index % every === 0 || index === record.trace.length - 1),
    start: () => { if (!running) { running = true; requestAnimationFrame(sample); } },
    remove: () => { running = false; delete window.__qhClimb; },
  };
  window.__qhClimb.start();
  return true;
}

/** Polls `read` until `accept` holds; returns the accepted value. */
async function until(read, accept, label, timeoutMs = 10000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await read();
    if (last && accept(last)) return last;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${label}; last: ${JSON.stringify(last)}`);
}

/** The bridge of one step run: `call(method, ...args)` runs one bridge method in the page, the rest are paced helpers. */
export function climbBridge(frame) {
  const call = (method, ...args) => frame.evaluate(([name, params]) => window.__qhClimb[name](...params), [method, args]);
  const snapshot = () => call('snapshot');
  return {
    call,
    snapshot,
    /** One IWER remote-control method (set_transform, animate_to, set_gamepad_state, ...). */
    act: (method, params) => call('act', method, params),
    target: (name) => call('target', name),
    reset: () => call('reset'),
    trace: (every) => call('trace', every),
    /** Waits in real frames for `accept(state)`; returns the accepting snapshot. */
    waitFor: (accept, label, timeoutMs) => until(snapshot, accept, label, timeoutMs),
    /** Lets `count` animation frames pass. */
    frames: async (count) => {
      const first = (await snapshot()).frames;
      await until(snapshot, (state) => state.frames - first >= count, `${count} frames`, 15000);
    },
  };
}

/** Keeps only the listed keys of a snapshot, so the evidence stays readable. */
export function picked(state, keys) {
  return Object.fromEntries(keys.map((key) => [key, state[key]]));
}

/**
 * A live session in immersive VR through the app's own controls. Returns
 * 'standalone' when this run opened XR itself, and so closes it through the
 * app's own exit control, else 'inserted' when XR was already up.
 */
export async function openXr({ frame, bridge }) {
  if (await bridge.call('inXr')) return 'inserted';
  const enterReady = await frame.evaluate(() => { const button = document.querySelector('#enter-vr'); return button !== null && !button.disabled; });
  if (!enterReady) await start({ frame });
  await enter({ frame });
  return 'standalone';
}

/** Waits until a climb may start, then lets the page stop drawing every frame. */
export async function settleXr(bridge) {
  await until(() => bridge.call('ready'), (value) => value === true, 'the XR session to be ready', 20000);
  return bridge.call('releaseRender');
}

/** One look-at plus one ray select on a world-space control, as the orchestrator presses it. */
export async function press(bridge, name, distance, device = 'controller-right') {
  const target = await bridge.target(name);
  if (!target) return { pressed: false, reason: `no target ${name}` };
  // A held squeeze keeps that hand's pointer locked on its grab, and its ray still.
  await bridge.act('set_gamepad_state', { device, buttons: [{ index: 1, value: 0 }] });
  await bridge.act('look_at', { device, target, moveToDistance: distance });
  await bridge.frames(4);
  await bridge.act('select', { device, duration: 0.25 });
  await bridge.frames(3);
  return { pressed: true, target: name, device };
}

/** Draws fresh frames under a short render hold, captures the application surface, lets go again. */
export async function screenshotAt(page, bridge, path) {
  mkdirSync(dirname(path), { recursive: true });
  const hold = await bridge.call('holdRender');
  const first = await bridge.call('drawnFrames');
  await until(() => bridge.call('drawnFrames'), (drawn) => drawn - first >= 3, 'fresh frames for the screenshot', 20000);
  const surface = await page.locator('#workspace-runtime-frame').boundingBox();
  await page.screenshot({ path, ...(surface ? { clip: surface } : {}) });
  await bridge.call('releaseHold', hold);
  return path;
}
