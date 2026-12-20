/**
 * One ray select on a named scene target, driven in-page through IWER's
 * remote control (see climb-bridge.mjs): the target name and the controller's
 * distance to it arrive as QH_XR_TARGET and QH_XR_DISTANCE.
 *
 * The orchestrator presses world-panel controls with device commands between
 * steps. A scene target is activated on the pointer event of a drawn frame,
 * and between two commands the headless page draws none: the aim would be
 * read from the controller's previous pose, and a 250 ms press lands on no
 * frame. Inside one step every frame is drawn, so the aim, the press and the
 * release are each seen. The notices are read on the first frame after the
 * press and come back with it: a refusal is up for a few seconds only.
 */
import { climbBridge, installClimbBridge } from './climb-bridge.mjs';

export default async function run({ frame }) {
  const name = process.env.QH_XR_TARGET ?? '';
  if (!name) throw new Error('QH_XR_TARGET names the target to press');
  const distance = process.env.QH_XR_DISTANCE === undefined ? undefined : Number(process.env.QH_XR_DISTANCE);
  const device = 'controller-right';
  await frame.evaluate(installClimbBridge);
  const bridge = climbBridge(frame);
  const target = await bridge.target(name);
  if (!target) throw new Error(`No target named ${name}`);
  // A held squeeze keeps that hand's pointer locked on its grab, and its ray still.
  await bridge.act('set_gamepad_state', { device, buttons: [{ index: 1, value: 0 }] });
  await bridge.act('look_at', { device, target, moveToDistance: distance });
  await bridge.frames(6);
  // Held across more than one drawn frame: at ~0.5 s a frame in software XR, a 250 ms press can fall between two;
  // with two inhabitants about, a frame takes longer still.
  await bridge.act('select', { device, duration: 2.5 });
  await bridge.frames(1);
  const notices = await frame.evaluate(() => [...document.querySelectorAll('.qh-notice')].map((row) => row.textContent.trim()));
  await bridge.frames(2);
  return { pressed: true, target: name, device, notices };
}
