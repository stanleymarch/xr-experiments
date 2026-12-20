/**
 * One select with the tracked right hand on a named scene target, through IWER's remote control
 * (see climb-bridge.mjs): the head stands where `QH_XR_STANCE` says (layout metres "x,y,z" of the
 * eyes, the entrance by default) turned `QH_XR_YAW` degrees (180, the door wall, by default); the
 * hand stands in front of the chest a hand's breadth right of the eyes, its ray on the target, and
 * a pinch is held across drawn frames. A scene target is activated on the pointer event of a drawn
 * frame, and between two commands the headless page draws none.
 *
 * On a headset the hand's ray and a pinch are the same select the controller's ray makes; this
 * step proves the controls answer to the hand as they do to the controller.
 */
import { climbBridge, installClimbBridge } from './climb-bridge.mjs';

const HAND = 'hand-right';

export default async function run({ frame }) {
  const name = process.env.QH_XR_TARGET ?? '';
  if (!name) throw new Error('QH_XR_TARGET names the target to press');
  const [ex, ey, ez] = (process.env.QH_XR_STANCE ?? '0.76,1.6,0.26').split(',').map(Number);
  const yaw = Number(process.env.QH_XR_YAW ?? '180');
  await frame.evaluate(installClimbBridge);
  const bridge = climbBridge(frame);
  const { originLayout } = await bridge.snapshot();
  // Device space: X as the layout, Z mirrored (0 faces -Z at yaw 0; 180 faces the door wall).
  const head = { x: ex - originLayout.x, y: ey, z: -(ez - originLayout.z) };
  await bridge.act('set_transform', { device: 'headset', position: head, orientation: { pitch: -20, yaw, roll: 0 } });
  await bridge.waitFor((state) => state.rest >= 3, 'the head to stand').catch(() => {});
  await bridge.act('set_input_mode', { mode: 'hand' });
  const target = await bridge.target(name);
  if (!target) throw new Error(`No target named ${name}`);
  // The hand in front of the chest, a hand's breadth right of the eyes and a little toward the look.
  const theta = (yaw * Math.PI) / 180;
  // The look runs (-sin, -cos) in device XZ and its right is (cos, -sin).
  const hand = { x: head.x + 0.18 * Math.cos(theta) - 0.3 * Math.sin(theta), y: head.y - 0.35, z: head.z - 0.18 * Math.sin(theta) - 0.3 * Math.cos(theta) };
  const dx = target.x - hand.x, dy = target.y - hand.y, dz = target.z - hand.z;
  const orientation = { pitch: (Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI, yaw: (Math.atan2(-dx, -dz) * 180) / Math.PI, roll: 0 };
  try {
    await bridge.act('set_transform', { device: HAND, position: hand, orientation });
    await bridge.frames(4);
    await bridge.act('set_select_value', { device: HAND, value: 1 });
    await bridge.frames(2);
    await bridge.act('set_select_value', { device: HAND, value: 0 });
    await bridge.frames(1);
    const notices = await frame.evaluate(() => [...document.querySelectorAll('.qh-notice')].map((row) => row.textContent.trim()));
    await bridge.frames(2);
    return { pressed: true, target: name, targetAt: target, hand, orientation, notices };
  } finally {
    await bridge.act('set_select_value', { device: HAND, value: 0 }).catch(() => {});
    await bridge.act('set_input_mode', { mode: 'controller' }).catch(() => {});
  }
}
