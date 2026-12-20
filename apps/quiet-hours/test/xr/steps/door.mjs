/**
 * The door by the controller's ray in the managed runtime (IWER), immersive-vr.
 *
 * The lever is a ray target like the switch. A select on the right controller's ray opens the leaf
 * into the room along the bunk, and the LAB's journal shows the room's answer to that one act, each
 * line linked to it: the creak of the hinges, then BUNK_CONTACT and BED_VIBRATION where the leaf
 * comes onto the bunk frame at the end of its swing, and the knock. The bunk frame itself moves at
 * the knock, and the sources of the creak and of the knock start. A second press shuts the leaf,
 * and the journal shows the drag off the wood the same way.
 *
 * Input is the emulated device itself through IWER's remote control (the helpers are shared with
 * storage.mjs): the head stands where a session enters, the press is a real select held across drawn
 * frames. Standalone, the step starts a live PROCEDURAL//BASELINE session, enters XR through #enter-vr
 * and leaves through the app's own exit control; inside test/xr/run.mjs it leaves XR as it found it.
 */
import { climbBridge, installClimbBridge, openXr, press, settleXr } from './climb-bridge.mjs';
import { installSoundCount, rayPress, readLab, sleep, standAt } from './storage.mjs';

/** IWER yaw, in degrees: 0 faces scene -Z (the window), 180 faces the door wall. */
const TOWARD_DOOR = 180;
/** The leaf takes a second to swing and the frame answers for a moment after: the bunk is watched this long. */
const SWING_WATCH_MS = 9000;

/** The room's answer to the act `seq` in the journal: the WORLD lines that name it as their cause. */
function answerTo(journal, seq) {
  return journal
    .filter((line) => line.endsWith(`← #${seq}`))
    .map((line) => /^#\d+ \S+\s+WORLD → (\S+) (.*)$/u.exec(line))
    .filter(Boolean)
    .map(([, action, detail]) => ({ action, detail }));
}

/** The newest act of a kind in the journal: its sequence number, its line and the room's answer to it. */
function lastAct(journal, action, target) {
  const line = journal.findLast((entry) => new RegExp(`→ ${action} ${target}\\b`, 'u').test(entry));
  const seq = /^#(\d+)/u.exec(line ?? '')?.[1];
  return seq === undefined ? null : { seq, line, answer: answerTo(journal, seq) };
}

export default async function run({ page, frame }) {
  void page;
  const started = Date.now();
  const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1));
  const evidence = { mode: null, input: 'controller-right ray select (IWER remote control in-page)', cases: {} };
  await frame.evaluate(installSoundCount);
  await frame.evaluate(installClimbBridge);
  const bridge = climbBridge(frame);
  const room = await frame.evaluate(async () => {
    const { ZONES, ROOM } = await import('/src/environment/room-layout.ts');
    return { entrance: ZONES.find((zone) => zone.id === 'entrance_zone').stand, open: -ROOM.door.maxSwingRad };
  });
  /** What the bunk frame does now: where it stands, where the leaf stands, how many sources have started. */
  const frameNow = () => frame.evaluate(() => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world, bunk = world.scene.getObjectByName('room-bunk');
    return { bunk: [bunk.position.x, bunk.position.y, bunk.position.z], leaf: world.scene.getObjectByName('room-door-hinge').rotation.y, sources: window.__qhSources.length };
  });
  /** One press on the lever, then the swing watched to its end: the leaf's pose, the frame's travel and the sources of that time. */
  const swing = async () => {
    const rest = (await frameNow()).bunk;
    const pressed = await rayPress(bridge, frame, 'control:door_handle');
    const watch = { leaf: 0, frameTravel: 0, samples: 0, sources: 0 };
    const end = Date.now() + SWING_WATCH_MS;
    while (Date.now() < end) {
      const sample = await frameNow();
      watch.samples += 1;
      watch.leaf = sample.leaf;
      watch.frameTravel = Math.max(watch.frameTravel, ...sample.bunk.map((value, axis) => Math.abs(value - rest[axis])));
      watch.sources = sample.sources - pressed.from;
      await sleep(200);
    }
    const record = await readLab(frame);
    return { press: pressed, watch, control: record.controls?.door ?? null, act: lastAct(record.journal, 'SET_DOOR', 'door'), leafTurned: Math.abs(watch.leaf - room.open) < 0.02, seconds: seconds() };
  };
  try {
    evidence.mode = await openXr({ frame, bridge });
    await settleXr(bridge);
    // Where a session enters, facing the door: the lever is 0.6 m from the eyes.
    evidence.stance = await standAt(bridge, { ...room.entrance, y: 1.6 }, TOWARD_DOOR, -10);
    evidence.cases.opened = await swing();
    evidence.cases.closed = await swing();
    evidence.seconds = seconds();
    await bridge.act('set_transform', { device: 'headset', position: { x: 0, y: 1.6, z: 0 }, orientation: { pitch: 0, yaw: 0, roll: 0 } });
    if (evidence.mode === 'standalone') evidence.exited = await press(bridge, 'exit-button', 1.2);
  } finally {
    await frame.evaluate(() => window.__qhClimb?.remove()).catch(() => {});
  }
  const verdict = (swingCase, from, to) => {
    const answer = swingCase.act?.answer ?? [];
    return {
      control: swingCase.control, from, to, leafTurned: swingCase.leafTurned,
      contact: answer.some((line) => line.action === 'BUNK_CONTACT'), vibration: answer.some((line) => line.action === 'BED_VIBRATION'),
      creak: answer.some((line) => line.action === 'ACOUSTIC_EVENT' && /creak/iu.test(line.detail)),
      knock: answer.some((line) => line.action === 'ACOUSTIC_EVENT' && /knock/iu.test(line.detail)),
      // Hinges first, the wood where the leaf reaches it, the knock last: four answers, all to the one act.
      chainOfOneAct: swingCase.act !== null && answer.map((line) => line.action).join(',') === 'ACOUSTIC_EVENT,BUNK_CONTACT,BED_VIBRATION,ACOUSTIC_EVENT',
      act: swingCase.act?.line ?? null, answer,
      frameTravel: Number(swingCase.watch.frameTravel.toFixed(5)), sources: swingCase.watch.sources,
      refusals: swingCase.press.notices.filter((text) => /далеко|занят|reach|occupied|refused/iu.test(text)).length,
    };
  };
  return { ...evidence, verdict: { opened: verdict(evidence.cases.opened, 0, 1), closed: verdict(evidence.cases.closed, 1, 0) } };
}
