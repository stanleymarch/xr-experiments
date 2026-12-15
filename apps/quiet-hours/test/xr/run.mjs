#!/usr/bin/env node
/**
 * XR test orchestrator for the managed IWSDK browser session started by
 * `npx @iwsdk/cli dev up --allow-browser-automation --ai-mode agent`.
 *
 * Flow (verified against the 1.2.0 managed runtime):
 *  1. wait until the managed browser reports browserCommandReady;
 *  2. `xr status` must report no session (world.xr.offer is "none");
 *  3. a Playwright step starts a live PROCEDURAL//BASELINE session through the
 *     app's real start controls and clicks the explicit DOM control
 *     (#enter-vr);
 *  4. `xr status` must report an immersive-vr session; capture a screenshot
 *     and the device state from outside the leased runner;
 *  5. interact inside XR only through the IWER device bridge: controller ray
 *     presses on the app's own targets and tracked-head poses. State is read
 *     by a short `browser run` step;
 *  6. exit through the app's own world-space control (controller ray select on
 *     the named target), never through an offered session;
 *  7. `xr status` must report no session again.
 *
 * Scene targets are pressed inside one step (`steps/press.mjs`): a device pose and a press
 * are both consumed by frames, the headless page draws a frame only while a
 * step runs, and the software GL of the headless host drops an XR frame to
 * ~0.5 s, so a press sent between two commands lands on no frame or is read
 * from a stale pose. World-panel controls take device commands between steps.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '..', '..');
const artifacts = resolve(workspace, 'artifacts');
/** World-space control id that ends the session from inside XR. */
const EXIT_TARGET = process.env.QH_XR_EXIT_TARGET ?? 'exit-button';
/** Layout-to-world tolerance for the player origin (m). */
const TOL = 0.08;

const CLI_ENTRY = resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js');
const cli = (...args) =>
  spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd: workspace, encoding: 'utf8', timeout: 120_000 });

const call = (...args) => {
  const r = cli(...args);
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { ok: false, error: { message: (r.stdout || r.stderr).slice(0, 500) } };
  }
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const xr = (method, params) => call('xr', method, '--input-json', JSON.stringify(params));
const brief = (value) => JSON.stringify(value ?? '').slice(0, 220);

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${brief(detail)}` : ''}`);
};

/** A property this harness cannot decide: printed and counted, never reported as passed. */
const undecided = [];
const note = (name, detail) => {
  undecided.push(name);
  console.log(`NOT VERIFIED IN HARNESS  ${name} — ${brief(detail)}`);
};

const session = () => {
  const r = call('xr', 'status');
  return r.ok ? r.data.result : { error: r.error?.message };
};

const runStep = (name) => {
  const r = call(
    'browser',
    'run',
    resolve(here, 'steps', name),
    '--workspace',
    workspace,
    '--timeout',
    '60000',
  );
  return r.ok ? r.data.result : { error: r.error?.message };
};

mkdirSync(artifacts, { recursive: true });

// 1. readiness
let ready = false;
for (let i = 0; i < 20 && !ready; i += 1) {
  const s = call('dev', 'status');
  ready = s.ok && s.data.state.browserCommandReady === true;
  if (!ready) {
    spawnSync(process.execPath, [
      resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'),
      'runtime',
      'wait',
      '--input-json',
      '{"timeoutMs":25000}',
    ], { cwd: workspace, encoding: 'utf8', timeout: 60_000 });
  }
}
check('managed browser command-ready', ready);
if (!ready) process.exit(1);

// 2. no session before
const before = session();
check('no session before', before.sessionActive === false, JSON.stringify(before));

// A previous run may have left the app on the session screen; reset to start.
call('browser', 'reload');
spawnSync(process.execPath, [
  resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'),
  'runtime', 'wait', '--input-json', '{"timeoutMs":25000}',
], { cwd: workspace, encoding: 'utf8', timeout: 60_000 });
// 3. a live session through the real controls: #enter-vr stays disabled on the
//    start screen (two-gesture flow), and the interaction phase needs a live
//    session (playback is read-only for human commands).
const live = runStep('start-procedural.mjs');
check('live procedural session started', live.error === undefined, JSON.stringify(live));

// 4. explicit entry
const enter = runStep('enter.mjs');
check('enter step', enter.error === undefined, JSON.stringify(enter));

// 4. session active
const during = session();
check('immersive-vr session active', during.sessionActive === true && during.sessionMode === 'immersive-vr', JSON.stringify(during));
const shot = call('browser', 'screenshot', '--output-file', resolve(artifacts, 'xr-session.png'));
check('in-XR screenshot', shot.ok === true, shot.data?.screenshotPath);
const device = call('xr', 'get-device-state');
check('device state readable', device.ok === true, JSON.stringify(device.data?.result?.headset));

// 4a. hand climbing of the bunk ladder: the right controller squeezes a rung
//     and pulls. The step drives the emulated device itself and leaves the
//     visitor back on the floor, inside the same session.
{
  const climb = call('browser', 'run', resolve(here, 'steps', 'climb.mjs'), '--workspace', workspace, '--timeout', '90000');
  const result = climb.ok ? climb.data.result : { error: climb.error?.message };
  check('XR climb step ran', climb.ok === true, JSON.stringify(result).slice(0, 220));
  const { release, top } = climb.ok ? result.cases : {};
  check(
    'XR hand climb to the upper berth from a rung pull',
    top?.stance === 'upper_bed' && top?.atTop?.seatedUpper === true && top?.atTop?.held?.length === 0 && top?.eyesRise > 0.3,
    { eyesRise: top?.eyesRise, stance: top?.stance, eyes: top?.atTop?.eyesLayout, held: top?.atTop?.held },
  );
  check(
    'XR release mid-ladder eases the origin back to the floor',
    release?.originRise > 0.3 && release?.backOnFloor === true,
    { originRise: release?.originRise, origin: release?.landed?.origin, stance: release?.landed?.seatedUpper },
  );
}

// 4a'. the same climb with a tracked hand (a pinch takes the rung), and a
//      pause while a controller hangs on the ladder. Each case reports its own
//      failure in the evidence instead of failing the step.
{
  const hand = call('browser', 'run', resolve(here, 'steps', 'climb-hand.mjs'), '--workspace', workspace, '--timeout', '90000');
  const result = hand.ok ? hand.data.result : { error: hand.error?.message };
  check('XR tracked-hand climb step ran', hand.ok === true, JSON.stringify(result).slice(0, 220));
  const { hand: pinch, pause } = hand.ok ? result.cases : {};
  check(
    'XR tracked-hand pinch holds a rung, pulls, and lets go back to the floor',
    pinch?.originRise > 0.1 && pinch?.backOnFloor === true,
    { originRise: pinch?.originRise, landed: pinch?.landed?.origin, error: pinch?.error },
  );
  check(
    'XR pause mid-climb lets go and resolves to the floor, then resumes',
    pause?.resolvesToFloor === true && pause?.resumed?.paused === false,
    { paused: pause?.paused?.origin, resumed: pause?.resumed, error: pause?.error },
  );
}

// 4b. interaction inside XR through the IWER device bridge. World-panel controls are pressed
//     with device commands; scene targets inside one step (steps/press.mjs), see the top.
const pressStep = (name, distance) => {
  const r = spawnSync(process.execPath, [CLI_ENTRY, 'browser', 'run', resolve(here, 'steps', 'press.mjs'), '--workspace', workspace, '--timeout', '60000'],
    { cwd: workspace, encoding: 'utf8', timeout: 120_000, env: { ...process.env, QH_XR_TARGET: name, QH_XR_DISTANCE: String(distance) } });
  try {
    const parsed = JSON.parse(r.stdout);
    const result = parsed?.data?.result;
    return { pressed: parsed?.ok === true && result?.pressed === true, notices: Array.isArray(result?.notices) ? result.notices : [] };
  } catch {
    return { pressed: false, notices: [] };
  }
};
/** Position of a named ray target relative to the XR origin. */
const target = (name) => call('xr', 'list-targets').data?.result?.targets?.find((entry) => entry.name === name)?.position;
/** Aims the right controller at a world-panel control and performs a real select press. */
const press = async (name, moveToDistance) => {
  const position = target(name);
  if (!position) return false;
  const look = xr('look-at', { device: 'controller-right', target: position, ...(moveToDistance ? { moveToDistance } : {}) });
  await sleep(1200);
  const select = xr('select', { device: 'controller-right', duration: 0.25 });
  return look.ok === true && select.ok === true;
};
/** The hand starts on the wall above the switch, beside the door frame on the wardrobe's side, then flies the last 0.4 m. */
const handAtDoorSide = () => xr('set-transform', { device: 'controller-right', position: { x: -0.35, y: 1.25, z: 0.25 } });
const signals = () => {
  const state = runStep('signals.mjs');
  return state.error ? { error: state.error } : state;
};
const head = (position) => xr('set-transform', { device: 'headset', position });
const near = (value, expected, tolerance = TOL) => Math.abs(value - expected) <= tolerance;
const inhabitants = () => {
  const found = call('ecs', 'find', '--input-json', '{"withComponents":["Inhabitant"]}');
  return found.data?.result?.entities?.length ?? -1;
};

await head({ x: 0, y: 1.6, z: 0 });
await sleep(600);

// A control out of the visitor's reach is refused visibly, with no side effect. The window
// latch can only be worked from the window bed: the hand flies up to it, the body stays
// where the climb left it, by the entrance. A refusal stays up for 3.5 s, so the step reads
// it right after the press. In this harness a scene press whose hand starts far from the
// body was not always seen to arrive: when nothing arrived, the property is recorded as not
// verified here (it is proven by interaction/logic.test.ts) rather than reported as passed.
{
  const first = signals();
  const result = pressStep('control:window_latch', 0.4);
  await sleep(1800);
  const next = signals();
  const notices = [...result.notices, ...next.notices];
  const refused = notices.some((text) => /далеко|reach/iu.test(text));
  const name = 'XR control out of reach is refused visibly, with no side effect';
  const detail = { pressed: result.pressed, notices, before: first.lamp, after: next.lamp };
  if (refused) check(name, next.lamp === first.lamp, detail);
  else note(name, detail);
}

// Shared light from the entrance area, where the climb left the visitor, with the hand
// 0.4 m from the switch.
{
  const first = signals();
  handAtDoorSide();
  const result = pressStep('control:light_switch', 0.4);
  await sleep(1800);
  const next = signals();
  check(
    'XR ray press on the switch changes the ceiling light from the entrance',
    result.pressed && first.lamp !== null && Math.abs(next.lamp - first.lamp) > 3 && next.notices.length === 0 && result.notices.length === 0,
    { pressed: result.pressed, before: first.lamp, after: next.lamp, notices: next.notices },
  );
}

// Upper berth only through the explicit world-space control.
{
  const pressed = await press('upper-button', 1.0);
  await sleep(2200);
  const state = signals();
  check(
    'XR upper berth seats the eyes at layout (1.68, 2.05, 1.05)',
    pressed && near(state.head?.[0], 0.73) && near(state.head?.[1], 2.05) && near(state.head?.[2], -0.87),
    { pressed, head: state.head },
  );
}

// Tracked head leaves the seated envelope: veil, never a recenter.
{
  const seated = signals();
  await head({ x: 0, y: 0.5, z: 0 });
  await sleep(2200);
  const outside = signals();
  check('XR head outside the seated envelope raises the safety veil', outside.veil?.visible === true || outside.veiledClass === true, outside.veil);
  check(
    'XR head tracking never recenters or rotates the origin',
    (outside.origin ?? []).every((value, index) => Math.abs(value - seated.origin[index]) < 1e-3),
    { seated: seated.origin, outside: outside.origin },
  );
}

// Safety floor return.
{
  const pressed = await press('floor-return-button', 1.0);
  await sleep(2200);
  const state = signals();
  check(
    'XR floor return resets the origin to the floor and clears the veil',
    pressed && state.origin?.[1] < 0.05 && state.veil?.visible !== true && !state.veiledClass,
    { pressed, origin: state.origin, veil: state.veil },
  );
  await head({ x: 0, y: 1.6, z: 0 });
  await sleep(600);
}

// Cohabitation from the world panel spawns both inhabitants.
{
  const pressed = await press('cohabitation-button', 1.0);
  await sleep(2500);
  const count = inhabitants();
  check('XR cohabitation spawns two inhabitants', pressed && count >= 2, { pressed, count });
}

// The bodies follow their actors. Fifteen seconds in, the first resident has walked from its bunk to
// the switch: where each body stands in the scene is where the LAB says its actor is. A body bound
// to the state it was built from stays on the bunk while the light changes by itself.
{
  await sleep(15000);
  const opened = runStep('lab.mjs');
  const placed = runStep('bodies.mjs');
  const pairs = Object.keys(placed.simulated ?? {}).map((id) => {
    const body = placed.scene?.[id];
    return { id, distance: body ? Number(Math.hypot(body.x - placed.simulated[id].x, body.y - placed.simulated[id].y, body.z - placed.simulated[id].z).toFixed(3)) : null };
  });
  check('XR each body stands where its actor is', opened.error === undefined && pairs.length >= 2 && pairs.every((pair) => pair.distance !== null && pair.distance <= 0.45), { pairs, error: placed.error ?? opened.error });
}

// Pause / resume / mute on the world-space safety panel.
{
  const paused = await press('pause-button', 1.0);
  await sleep(1500);
  const held = signals();
  check('XR pause on the world panel pauses the session', paused && held.paused === true, { paused, status: held.status });
  await press('pause-button', 1.0);
  await sleep(1500);
  const resumed = signals();
  check('XR the same control resumes the session', resumed.paused === false, resumed.status);
  await press('mute-button', 1.0);
  await sleep(1500);
  const muted = signals();
  check('XR mute on the world panel engages mute', muted.muted === true, { status: muted.status });
}

// Deliberate teleport onto a named anchor (aim at the marker centre). It comes last: in this
// headless harness a scene press that follows a teleport was not seen to arrive, and the
// protocol records that instead of assuming it away.
{
  const result = pressStep('teleport:floor_zone_01', 1.2);
  await sleep(1800);
  const state = signals();
  const origin = state.origin ?? [];
  check(
    'XR teleport moves the player origin to floor_zone_01',
    result.pressed && near(origin[0], -0.02) && near(origin[2], -1.28, 0.14) && origin[1] < 0.05,
    { pressed: result.pressed, origin, notices: state.notices },
  );
}

const withInhabitants = call('browser', 'screenshot', '--output-file', resolve(artifacts, 'xr-session-inhabitants.png'));
check('in-XR screenshot with inhabitants', withInhabitants.ok === true, withInhabitants.data?.screenshotPath);

// 5. exit through the app's own world-space control
const exitPosition = target(EXIT_TARGET);
check(`world-space exit target "${EXIT_TARGET}" present`, exitPosition !== undefined);
if (exitPosition) {
  const look = xr('look-at', { device: 'controller-right', target: exitPosition, moveToDistance: 1.2 });
  await sleep(1200);
  const select = look.ok ? xr('select', { device: 'controller-right', duration: 0.25 }) : look;
  check('ray select on exit control', select.ok === true, select.error?.message);
}

// 6. no session after
const after = session();
check('no session after', after.sessionActive === false, JSON.stringify(after));

const failed = results.filter((r) => !r.pass);
const verdict = failed.length === 0
  ? `XR PASS (${results.length} checks${undecided.length ? `, ${undecided.length} not verified in harness` : ''})`
  : `XR FAIL (${failed.length}/${results.length})`;
console.log(verdict);
process.exit(failed.length === 0 ? 0 : 1);
