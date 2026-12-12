/**
 * Hand climbing of the bunk ladder with tracked hands, and a pause mid-climb,
 * in the managed runtime (IWER), immersive-vr. Two cases, each soft: a failure
 * is reported in the evidence and the step goes on.
 *
 *  1. hand: the right hand is placed on a rung by its grasp point (where thumb
 *     and index meet) and pinches; a pinch is IWSDK's hand grab. The pull and
 *     the release are the pinch closing and opening.
 *  2. pause: the right controller hangs on the top rung while the left presses
 *     the app's own Pause control; a pause lets go and resolves to the floor.
 *
 * Input is the emulated device itself, driven in-page through IWER's remote
 * control (see climb-bridge.mjs). Standalone, the step opens and closes XR
 * through the app's own controls; inside test/xr/run.mjs it finds XR up and
 * leaves it up.
 */
import { climbBridge, installClimbBridge, openXr, picked, press, settleXr } from './climb-bridge.mjs';

const RUNG = 'ladder:rung:3';
const squeeze = (bridge, value) => bridge.act('set_gamepad_state', { device: 'controller-right', buttons: [{ index: 1, value }] });

/** A case that reports its own failure instead of failing the step. */
async function softCase(evidence, name, body) {
  try {
    evidence.cases[name] = await body();
  } catch (error) {
    evidence.cases[name] = { error: error instanceof Error ? error.message : String(error) };
  }
}

export default async function run({ frame }) {
  const started = Date.now();
  const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1));
  const evidence = { mode: null, cases: {} };
  await frame.evaluate(installClimbBridge);
  const bridge = climbBridge(frame);
  try {
    evidence.mode = await openXr({ frame, bridge });
    evidence.renderHoldsReleased = await settleXr(bridge);
    // Facing the bunk, head leaning toward it. The ladder hangs on the bunk's aisle side by the window
    // (layout x 1.27, z 1.97): onto the floor marker at the window end of the aisle, so the XR origin stands by it.
    evidence.teleported = await press(bridge, 'teleport:floor_zone_02', 1.2);
    const placed = await bridge.waitFor((state) => state.originLayout.z > 1.8 && state.rest >= 10, 'the teleport to the ladder', 12000);
    const foot = { x: 1.09 - placed.originLayout.x, z: -(1.97 - placed.originLayout.z) };
    await bridge.act('set_transform', {
      device: 'headset', position: { x: foot.x, y: 1.58, z: foot.z }, orientation: { pitch: 0, yaw: -90, roll: 0 },
    });
    await bridge.frames(4);
    evidence.before = picked(await bridge.snapshot(), ['origin', 'originLayout', 'eyes']);

    // 1. a tracked hand takes a rung with a pinch
    await softCase(evidence, 'hand', async () => {
      const rungName = 'ladder:rung:2';
      await bridge.reset();
      await bridge.act('set_input_mode', { mode: 'hand' });
      await bridge.frames(8);
      const rung = await bridge.target(rungName);
      // Across the ladder, fingers toward the bunk: taken along the rungs, a pinch's grip pose lands on
      // the rail beside them (a climb hold too, but not the part this case names).
      await bridge.act('set_transform', { device: 'hand-right', position: rung, anchor: 'grasp', orientation: { pitch: 0, yaw: 90, roll: 0 } });
      await bridge.frames(4);
      const placed = await bridge.act('get_hand_state', { device: 'hand-right' });
      await bridge.act('set_select_value', { device: 'hand-right', value: 1 });
      const grabbed = await bridge.waitFor((state) => state.held.includes(rungName), 'the pinch to hold the rung', 8000);
      const lower = { x: rung.x, y: rung.y - 0.25, z: rung.z };
      await bridge.act('animate_to', { device: 'hand-right', position: lower, anchor: 'grasp', duration: 0.7 });
      const pulled = await bridge.waitFor((state) => state.origin[1] > 0.1 && state.rest >= 10, 'the origin to rise with the pinch pull');
      await bridge.act('set_select_value', { device: 'hand-right', value: 0 });
      const landed = await bridge.waitFor((state) => state.held.length === 0 && state.origin[1] < 0.05 && state.rest >= 10, 'the origin to ease back to the floor');
      return {
        input: 'hand-right pinch (grasp point on the rung)',
        hand: {
          grip: placed?.anchors?.grip, grasp: placed?.anchors?.grasp,
          // How far the hand's grip pose (the centre of IWSDK's grab sphere) sits behind its pinch point, in metres.
          gripBehindGrasp: placed?.anchors ? Number(Math.hypot(placed.anchors.grip.x - placed.anchors.grasp.x, placed.anchors.grip.y - placed.anchors.grasp.y, placed.anchors.grip.z - placed.anchors.grasp.z).toFixed(4)) : null,
        },
        grabbed: picked(grabbed, ['origin', 'originLayout', 'held']),
        afterPull: picked(pulled, ['origin', 'originLayout', 'eyes', 'eyesLayout', 'held']),
        landed: picked(landed, ['origin', 'originLayout', 'held', 'seatedUpper']),
        originRise: Number((pulled.origin[1] - evidence.before.origin[1]).toFixed(3)),
        backOnFloor: Boolean(landed.origin[1] < 0.05 && landed.seatedUpper === false),
        seconds: seconds(),
      };
    });
    // Whatever came of it: the pinch is open and the controllers are back.
    await bridge.act('set_select_value', { device: 'hand-right', value: 0 }).catch(() => {});
    await bridge.act('set_input_mode', { mode: 'controller' }).catch(() => {});
    await bridge.frames(8);
    await squeeze(bridge, 0);

    // 2. a pause while a controller hangs on the top rung
    await softCase(evidence, 'pause', async () => {
      const rung = await bridge.target(RUNG);
      await bridge.reset();
      // Across the ladder, as the controller climb takes it: along the rungs the grip pose can land on a rail.
      await bridge.act('set_transform', { device: 'controller-right', position: { x: rung.x - 0.25, y: rung.y, z: rung.z }, orientation: { pitch: 0, yaw: 90, roll: 0 } });
      await bridge.act('animate_to', { device: 'controller-right', position: rung, duration: 0.8 });
      await bridge.frames(3);
      await squeeze(bridge, 1);
      await bridge.waitFor((state) => state.held.includes(RUNG), 'the squeeze to hold the rung');
      await bridge.act('animate_to', { device: 'controller-right', position: { x: rung.x, y: rung.y - 0.3, z: rung.z }, duration: 0.7 });
      const hanging = await bridge.waitFor((state) => state.origin[1] > 0.2 && state.rest >= 10, 'the origin to rise with the pull');
      const pausePress = await press(bridge, 'pause-button', 1.0, 'controller-left');
      const paused = await bridge.waitFor((state) => state.paused === true && state.held.length === 0 && state.origin[1] < 0.05 && state.rest >= 10, 'the pause to let go and lower the visitor', 12000);
      const resumePress = await press(bridge, 'pause-button', 1.0, 'controller-left');
      const resumed = await bridge.waitFor((state) => state.paused === false, 'the resume');
      return {
        hanging: picked(hanging, ['origin', 'originLayout', 'eyes', 'held']),
        pausePress,
        paused: picked(paused, ['origin', 'originLayout', 'eyes', 'held', 'paused', 'seatedUpper']),
        resumePress,
        resumed: picked(resumed, ['origin', 'paused']),
        resolvesToFloor: Boolean(paused.held.length === 0 && paused.origin[1] < 0.05),
        seconds: seconds(),
      };
    });
    await squeeze(bridge, 0);
    // Back at the entrance for what follows, through the app's own control: the ladder stands at the window end now.
    evidence.returned = await press(bridge, 'floor-return-button', 1.0);
    evidence.returnedTo = await bridge.waitFor((state) => state.seatedUpper === false && state.origin[1] < 0.05 && state.originLayout.z < 0.6 && state.rest >= 10, 'the floor return', 12000).then((state) => state.originLayout).catch((error) => ({ error: String(error.message).slice(0, 160) }));
    await bridge.act('set_transform', { device: 'headset', orientation: { pitch: 0, yaw: 0, roll: 0 } });
    if (evidence.mode === 'standalone') evidence.exited = await press(bridge, 'exit-button', 1.2);
  } finally {
    await frame.evaluate(() => window.__qhClimb?.remove()).catch(() => {});
  }
  evidence.seconds = seconds();
  return evidence;
}
