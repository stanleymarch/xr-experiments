/**
 * Hand climbing of the bunk ladder in the managed runtime (IWER), immersive-vr.
 *
 * The visitor stands at the ladder foot, takes hold of the top rung with the
 * right controller (squeeze, the proximity grab), pulls, and the origin rises
 * by the pull. Two cases, in order:
 *
 *  1. release: pull up from the floor, let go of the squeeze mid-ladder, and
 *     the origin eases back to the ladder foot on the floor;
 *  2. top: pull up and across, and the climb ends in the authored upper-berth
 *     transition (`upper_bed` in the LAB world view), with one screenshot.
 *
 * The input is the emulated device itself, driven in-page through IWER's
 * remote control (see climb-bridge.mjs). Standalone, the step starts a live
 * PROCEDURAL//BASELINE session, enters XR through #enter-vr and leaves XR
 * through the app's own exit control. Inside test/xr/run.mjs the session and
 * XR are already up: the step then only climbs, returns to the floor through
 * the app's own floor-return control and leaves XR as it found it.
 */
import { resolve } from 'node:path';
import lab from './lab.mjs';
import { climbBridge, installClimbBridge, openXr, picked, press, settleXr, screenshotAt } from './climb-bridge.mjs';

const RUNG = 'ladder:rung:3';
const squeeze = (bridge, value) => bridge.act('set_gamepad_state', { device: 'controller-right', buttons: [{ index: 1, value }] });

export default async function run({ page, frame, workspaceRoot }) {
  const started = Date.now();
  const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1));
  const evidence = { mode: null, input: 'controller-right squeeze (IWER remote control in-page)', cases: {} };
  await frame.evaluate(installClimbBridge);
  const bridge = climbBridge(frame);
  try {
    // 1. a live session in immersive VR
    evidence.mode = await openXr({ frame, bridge });
    evidence.renderHoldsReleased = await settleXr(bridge);

    // 2. at the ladder foot, facing the bunk, head leaning toward it as a climber looks up. The ladder
    //    hangs on the bunk's aisle side by the window (layout x 1.27, z 1.97): get there the way a
    //    visitor does, onto the floor marker at the window end of the aisle, so the XR origin stands by it.
    evidence.teleported = await press(bridge, 'teleport:floor_zone_02', 1.2);
    const placed = await bridge.waitFor((state) => state.originLayout.z > 1.8 && state.rest >= 10, 'the teleport to the ladder', 12000);
    const atLadder = { x: 1.09 - placed.originLayout.x, z: -(1.97 - placed.originLayout.z) };
    await bridge.act('set_transform', {
      device: 'headset', position: { x: atLadder.x, y: 1.58, z: atLadder.z }, orientation: { pitch: 0, yaw: -90, roll: 0 },
    });
    await bridge.frames(4);
    const before = await bridge.snapshot();
    evidence.before = picked(before, ['origin', 'originLayout', 'eyes', 'eyesLayout', 'held']);
    evidence.before.stance = before.seatedUpper === false ? 'floor' : null;

    // 3. release mid-ladder: the origin eases back to the ladder foot
    const rung = await bridge.target(RUNG);
    if (!rung) throw new Error(`${RUNG} is not a named target: the ladder is not registered as climbable`);
    await bridge.reset();
    // Across the ladder, pointing at the bunk: taken along the rungs, the grip pose lands on the rail
    // beside them (a climb hold too, but not the part this case names).
    await bridge.act('set_transform', { device: 'controller-right', position: rung, orientation: { pitch: 0, yaw: 90, roll: 0 } });
    await bridge.frames(4);
    await squeeze(bridge, 1);
    const grabbed = await bridge.waitFor((state) => state.held.includes(RUNG), 'the squeeze to hold the rung');
    await bridge.act('animate_to', { device: 'controller-right', position: { x: rung.x, y: rung.y - 0.45, z: rung.z }, duration: 0.9 });
    const pulled = await bridge.waitFor((state) => state.rest >= 10, 'the origin to settle after the pull');
    const midClimb = { grabbed: picked(grabbed, ['origin', 'originLayout', 'held']), afterPull: picked(pulled, ['origin', 'originLayout', 'eyes', 'eyesLayout', 'held', 'eyesPeakY']) };
    await squeeze(bridge, 0);
    const landed = await bridge.waitFor((state) => state.held.length === 0 && state.origin[1] < 0.05 && state.rest >= 10, 'the origin to ease back to the floor');
    evidence.cases.release = {
      ...midClimb,
      landed: picked(landed, ['origin', 'originLayout', 'eyes', 'held', 'seatedUpper', 'veilSeen']),
      originRise: Number((pulled.origin[1] - before.origin[1]).toFixed(3)),
      backOnFloor: Boolean(landed.origin[1] < 0.05 && landed.seatedUpper === false),
      seconds: seconds(),
    };

    // 4. to the top: up, then across onto the berth
    const foot = await bridge.snapshot();
    const topRung = await bridge.target(RUNG);
    await bridge.reset();
    await bridge.act('animate_to', { device: 'controller-right', position: topRung, duration: 0.8 });
    await bridge.frames(3);
    await squeeze(bridge, 1);
    const grabbedAgain = await bridge.waitFor((state) => state.held.includes(RUNG), 'the squeeze to hold the rung again');
    await bridge.act('animate_to', { device: 'controller-right', position: { x: topRung.x, y: topRung.y - 0.3, z: topRung.z }, duration: 0.7 });
    const raised = await bridge.waitFor((state) => state.origin[1] > 0.2 && state.rest >= 10, 'the origin to rise with the pull');
    await bridge.act('animate_to', {
      device: 'controller-right', position: { x: topRung.x - 0.3, y: topRung.y - 0.5, z: topRung.z }, duration: 0.9,
    });
    const top = await bridge.waitFor((state) => state.seatedUpper === true, 'the eyes to reach the berth', 12000);
    const labView = await lab({ frame });
    await frame.evaluate(() => {
      [...document.querySelectorAll('button')].find((button) => /^(LAB|Лаборатория)$/u.test(button.textContent.trim()))?.click();
    });
    // A look into the room from the berth, the way the authored seated viewpoint faces.
    await bridge.act('set_transform', { device: 'headset', orientation: { pitch: -12, yaw: 90, roll: 0 } });
    evidence.screenshot = await screenshotAt(page, bridge, resolve(workspaceRoot, 'artifacts', 'xr-climb-top.png'));
    evidence.cases.top = {
      from: picked(foot, ['origin', 'originLayout']),
      grabbed: picked(grabbedAgain, ['origin', 'originLayout', 'held']),
      raised: picked(raised, ['origin', 'originLayout', 'eyes', 'eyesLayout', 'held']),
      atTop: picked(top, ['origin', 'originLayout', 'eyes', 'eyesLayout', 'held', 'seatedUpper']),
      eyesPeakWhileClimbing: top.eyesPeakY,
      eyesRise: Number((top.eyesPeakY - foot.eyes[1]).toFixed(3)),
      stance: labView.state?.world?.humanStance ?? null,
      human: labView.state?.world?.human ?? null,
      seconds: seconds(),
    };

    // The grip opens, as a hand does once the body is up.
    await squeeze(bridge, 0);
    // 5. back on the floor through the app's own control, leaving XR as it was found
    evidence.returned = await press(bridge, 'floor-return-button', 1.0);
    const returned = await bridge.waitFor((state) => state.seatedUpper === false && state.origin[1] < 0.05 && state.rest >= 10, 'the floor return', 12000);
    evidence.returned.origin = returned.origin;
    evidence.returned.originLayout = returned.originLayout;
    await bridge.act('set_transform', { device: 'headset', orientation: { pitch: 0, yaw: 0, roll: 0 } });
    if (evidence.mode === 'standalone') evidence.exited = await press(bridge, 'exit-button', 1.2);
  } finally {
    await frame.evaluate(() => window.__qhClimb?.remove()).catch(() => {});
  }
  evidence.seconds = seconds();
  return evidence;
}
