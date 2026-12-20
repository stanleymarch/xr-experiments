/**
 * Storage by the controller's ray in the managed runtime (IWER), immersive-vr.
 *
 * The wardrobe's handle and a nightstand's drawer handle are ray targets like the switch and the
 * door lever: a select on the right controller's ray works them, and reach is judged from the
 * tracked head as on the desktop page, a stooped body for a handle below the eyes. Two cases:
 *
 *  1. wardrobe: from the aisle before it, a ray press on its door-side handle opens both leaves
 *     (the LAB record's wardrobe rises and both leaves turn in the scene), and a press on the
 *     handle of the open leaf closes them;
 *  2. drawer: from the aisle beside the first nightstand, a press pulls the drawer out (the record
 *     rises and the drawer runs into the aisle), and a press on its handle out there sends it back.
 *
 * Input is the emulated device itself through IWER's remote control (climb-bridge.mjs): the head is
 * tracked to where a visitor stands, the press is a real select held across drawn frames. Standalone,
 * the step starts a live PROCEDURAL//BASELINE session, enters XR through #enter-vr and leaves through
 * the app's own exit control; inside test/xr/run.mjs it leaves XR as it found it.
 *
 * The helpers below are shared with door.mjs.
 */
import { climbBridge, installClimbBridge, openXr, picked, press, settleXr } from './climb-bridge.mjs';

const CONTROLLER = 'controller-right';
/** IWER yaw, in degrees: -90 faces scene +X (the bunk), 90 faces scene -X (the wardrobe's side of the room). */
export const TOWARD_STORAGE = 90;

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(read, accept, label, timeoutMs = 20000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await read();
    if (last && accept(last)) return last;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label}; last: ${JSON.stringify(last)}`);
}

/** Counts every source the room starts, by kind, from inside the page: buffers and oscillators. */
export function installSoundCount() {
  if (window.__qhSources) return;
  const started = [];
  window.__qhSources = started;
  const wrap = (prototype, kind) => {
    const native = prototype.start;
    prototype.start = function (...args) {
      started.push({ kind, wave: this.type ?? null });
      return native.apply(this, args);
    };
  };
  wrap(AudioBufferSourceNode.prototype, 'buffer');
  wrap(OscillatorNode.prototype, 'oscillator');
}

/** How the storage stands in the scene: each leaf's rotation about Y and each drawer's travel along X, in scene units. */
export const readStorage = (frame) => frame.evaluate(() => ({
  leaves: [0, 1].map((index) => window.FRAMEWORK_MCP_RUNTIME.world.scene.getObjectByName(`room-wardrobe-leaf-${index}`).rotation.y),
  drawers: [0, 1].map((index) => window.FRAMEWORK_MCP_RUNTIME.world.scene.getObjectByName(`room-drawer-${index}`).position.x),
}));

/** Where the door leaf stands: the hinge group's rotation about Y, in scene units (0 shut, -PI/2 open along the bunk). */
export const readDoor = (frame) => frame.evaluate(() => window.FRAMEWORK_MCP_RUNTIME.world.scene.getObjectByName('room-door-hinge').rotation.y);

/**
 * The LAB's records through its own control: the shared controls and the journal's lines. The LAB
 * is opened when closed and closed again after, whatever state the step found it in.
 */
export async function readLab(frame) {
  await frame.evaluate(() => new Promise((done) => {
    const visible = () => { const node = document.querySelector('#ui-root aside.qh-lab'); return node !== null && node.getClientRects().length > 0; };
    if (visible()) return done();
    [...document.querySelectorAll('button')].find((node) => /^(LAB|Лаборатория)$/u.test(node.textContent.trim()))?.click();
    const started = performance.now();
    const poll = () => { if (visible() || performance.now() - started > 10000) return done(); setTimeout(poll, 100); };
    poll();
  }));
  await sleep(600);
  const record = await frame.evaluate(() => {
    let controls = null, journal = '';
    try { controls = JSON.parse(document.querySelector('#ui-root aside.qh-lab details pre')?.textContent ?? 'null')?.world?.controls ?? null; } catch { controls = null; }
    for (const details of document.querySelectorAll('#ui-root aside.qh-lab details')) {
      const title = details.querySelector(':scope > summary')?.textContent ?? '';
      if (/журнал|journal/iu.test(title)) journal = details.querySelector('pre')?.textContent ?? '';
    }
    return { controls, journal: journal.split('\n').filter((line) => /→/u.test(line)).map((line) => line.replace(/\s+/gu, ' ').trim()) };
  });
  await frame.evaluate(() => {
    [...document.querySelectorAll('#ui-root aside.qh-lab button')].find((node) => /^(Close|Закрыть)$/u.test(node.textContent.trim()))?.click();
  });
  await sleep(300);
  return record;
}

/** Tracks the head so the eyes stand at layout `eyes`, turned `yaw` degrees and pitched `pitch`; returns where the eyes ended up. */
export async function standAt(bridge, eyes, yaw, pitch = -20) {
  const { originLayout } = await bridge.snapshot();
  await bridge.act('set_transform', {
    device: 'headset', position: { x: eyes.x - originLayout.x, y: eyes.y, z: -(eyes.z - originLayout.z) }, orientation: { pitch, yaw, roll: 0 },
  });
  const placed = await bridge.waitFor((state) => state.rest >= 3, 'the head to stand where the control is within reach');
  return picked(placed, ['originLayout', 'eyesLayout']);
}

/** One ray select on a named target, held across more than one drawn frame; returns the notices and the sources it started. */
export async function rayPress(bridge, frame, name) {
  const target = await bridge.target(name);
  if (!target) return { pressed: false, reason: `no target ${name}`, notices: [], sources: { count: 0, kinds: {} } };
  // A held squeeze keeps that hand's pointer locked on its grab, and its ray still.
  await bridge.act('set_gamepad_state', { device: CONTROLLER, buttons: [{ index: 1, value: 0 }] });
  await bridge.act('look_at', { device: CONTROLLER, target, moveToDistance: 0.35 });
  await bridge.frames(4);
  const from = await frame.evaluate(() => window.__qhSources.length);
  await bridge.act('select', { device: CONTROLLER, duration: 1.5 });
  await bridge.frames(2);
  // A refusal is up for a few seconds only: the notices are read on the first frames after the press.
  const notices = await frame.evaluate(() => [...document.querySelectorAll('.qh-notice')].map((row) => row.textContent.trim()));
  const sources = await frame.evaluate((from) => {
    const kinds = {};
    for (const source of window.__qhSources.slice(from)) { const key = `${source.kind}${source.wave ? ':' + source.wave : ''}`; kinds[key] = (kinds[key] ?? 0) + 1; }
    return { count: window.__qhSources.length - from, kinds };
  }, from);
  return { pressed: true, target: name, targetAt: target, notices, sources, from };
}

export default async function run({ page, frame }) {
  void page;
  const started = Date.now();
  const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1));
  const evidence = { mode: null, input: 'controller-right ray select (IWER remote control in-page)', cases: {} };
  await frame.evaluate(installSoundCount);
  await frame.evaluate(installClimbBridge);
  const bridge = climbBridge(frame);
  const layout = await frame.evaluate(async () => {
    const { ROOM, STORAGE, storagePose } = await import('/src/environment/room-layout.ts');
    return {
      wardrobe: { eyes: { x: 0.93, y: 1.6, z: (ROOM.wardrobe.z[0] + ROOM.wardrobe.z[1]) / 2 }, open: storagePose({ wardrobe: 1 }).leaves },
      drawer: { eyes: { x: 0.93, y: 1.6, z: (ROOM.nightstandA.z[0] + ROOM.nightstandA.z[1]) / 2 }, travel: STORAGE.drawer.travel },
    };
  });
  /**
   * One open-and-close case: presses, waits for the part (`part` of the scene's storage pose) to arrive
   * where the record says, and reads the record and the scene before, between and after.
   */
  const openAndClose = async (control, target, part, arrived) => {
    const before = { control: (await readLab(frame)).controls?.[control], ...await readStorage(frame) };
    const open = await rayPress(bridge, frame, target);
    await until(() => readStorage(frame), arrived.open, `${control} to arrive where the record says`);
    const opened = { control: (await readLab(frame)).controls?.[control], ...await readStorage(frame) };
    const close = await rayPress(bridge, frame, target);
    await until(() => readStorage(frame), arrived.closed, `${control} to come back`);
    const closed = { control: (await readLab(frame)).controls?.[control], ...await readStorage(frame) };
    return {
      before: before.control, opened: opened.control, closed: closed.control,
      refusals: [...open.notices, ...close.notices].filter((text) => /далеко|занят|reach|occupied|refused/iu.test(text)),
      [part]: { before: before[part], open: opened[part], closed: closed[part] },
      open, close, seconds: seconds(),
    };
  };
  try {
    // 1. a live session in immersive VR
    evidence.mode = await openXr({ frame, bridge });
    evidence.renderHoldsReleased = await settleXr(bridge);

    // 2. the wardrobe from the aisle before it
    evidence.stance = await standAt(bridge, layout.wardrobe.eyes, TOWARD_STORAGE);
    evidence.cases.wardrobe = await openAndClose('wardrobe', 'control:wardrobe_handle', 'leaves', {
      open: (pose) => Math.abs(pose.leaves[0] - layout.wardrobe.open[0]) < 0.02,
      closed: (pose) => Math.abs(pose.leaves[0]) < 0.02,
    });

    // 3. a drawer from the aisle beside the first nightstand
    evidence.stance = await standAt(bridge, layout.drawer.eyes, TOWARD_STORAGE);
    evidence.cases.drawer = await openAndClose('drawer_a', 'control:drawer_a_handle', 'drawers', {
      open: (pose) => Math.abs(pose.drawers[0] - layout.drawer.travel) < 0.002,
      closed: (pose) => Math.abs(pose.drawers[0]) < 0.002,
    });
    evidence.seconds = seconds();
    // 4. the head back where XR was entered, and out through the app's own control when this step opened XR
    await bridge.act('set_transform', { device: 'headset', position: { x: 0, y: 1.6, z: 0 }, orientation: { pitch: 0, yaw: 0, roll: 0 } });
    if (evidence.mode === 'standalone') evidence.exited = await press(bridge, 'exit-button', 1.2);
  } finally {
    await frame.evaluate(() => window.__qhClimb?.remove()).catch(() => {});
  }
  const wardrobe = evidence.cases.wardrobe, drawer = evidence.cases.drawer;
  const wardrobeLeaves = wardrobe.leaves, drawerTravel = drawer.drawers;
  return {
    ...evidence,
    verdict: {
      wardrobe: {
        opened: wardrobe.opened, closed: wardrobe.closed, refusals: wardrobe.refusals.length,
        leavesTurned: wardrobeLeaves.open.every((angle, index) => Math.abs(angle - layout.wardrobe.open[index]) < 0.02),
        leavesBack: wardrobeLeaves.closed.every((angle) => Math.abs(angle) < 0.02),
        openSound: wardrobe.open.sources.count, closeSound: wardrobe.close.sources.count,
      },
      drawer: {
        opened: drawer.opened, closed: drawer.closed, refusals: drawer.refusals.length,
        drawerOut: Math.abs(drawerTravel.open[0] - layout.drawer.travel) < 0.002,
        drawerBack: Math.abs(drawerTravel.closed[0]) < 0.002,
        openSound: drawer.open.sources.count, closeSound: drawer.close.sources.count,
      },
    },
  };
}
