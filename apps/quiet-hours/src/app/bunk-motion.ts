/**
 * QUIET//HOURS — the bunk frame in motion.
 *
 * A damped oscillation, not a physics solver: each thing the frame takes
 * (the leaf meeting it, a body settling on a berth) starts one impulse, and
 * the frame and what rests on it move by their sum. The knock sounds when
 * the swinging leaf actually reaches the wood, not when the command was
 * accepted. Nothing here moves the visitor's camera: in XR the vibration
 * reaches them through the bed, the things on it, the sound and a short
 * controller pulse.
 */
import { Vector3 } from '@iwsdk/core';
import type { Object3D } from '@iwsdk/core';
import type { AudioEngine } from '../audio/audio-engine.js';
import { ROOM } from '../environment/room-layout.js';
import { BUNK_VIBRATION, bunkFrameContact, doorContact, doorContactFrom, doorKnockGain, isBunkZone } from '../simulation/sensations.js';
import type { Vec3 } from '../simulation/types.js';
import type { Haptics } from './haptics.js';

export interface BunkMotion {
  /** A door change was accepted: the leaf swings over one second and meets the frame where the contact band says so. */
  doorChange(before: number, after: number, level: number): void;
  /** A body settled on or pushed off a berth, or changed shape there: a small shake now. */
  berthActivity(level: number): void;
  /** Moves a thing that rests at layout `point` by the frame's current displacement; off the bunk it stays put. */
  displace(object: Object3D, point: Vec3): void;
  update(dt: number): void;
  /** Things on the bunk were rebuilt (quality change, new session): forget their resting places. */
  reset(): void;
}

/** Frame displacement per unit of level, in metres. */
const FRAME_TRAVEL = 0.0045;
/** How much more a loose thing answers than the wood that carries it, and the laptop than a loose thing. */
const LOOSE_TRAVEL = 1.7, LAPTOP_TRAVEL = 2.4;
/** Damped oscillation: how fast it dies out and how fast the wood vibrates. */
const MOTION = { tauSec: 0.42, hertz: 11 } as const;
/** The leaf takes one second to swing, as in the room view; the controller pulse of a knock. */
const SWING_SEC = 1, KNOCK_PULSE_MS = 90;

interface Impulse { at: number; travel: number }
interface Swing { before: number; after: number; level: number; elapsed: number; struck: boolean }

const smooth = (t: number): number => t * t * (3 - 2 * t);
const clampStep = (dt: number): number => Math.max(0, Math.min(dt, SWING_SEC));

/** The frame's displacement at `now` for the given impulses, as (vertical, sideways) in metres. */
export function frameDisplacement(impulses: readonly Impulse[], now: number): { y: number; x: number } {
  let y = 0, x = 0;
  for (const impulse of impulses) {
    const age = now - impulse.at;
    if (age < 0) continue;
    const wave = Math.sin(age * Math.PI * 2 * MOTION.hertz) * Math.exp(-age / MOTION.tauSec) * impulse.travel;
    y += wave;
    x += wave * 0.35;
  }
  return { y, x };
}

/** True when a layout point lies over a berth of the bunk, above its lower mattress. */
export function restsOnBunk(point: Vec3): boolean {
  const margin = 0.05, bunk = ROOM.bunk;
  return point.y >= bunk.lowerMattressY - margin && point.x >= bunk.x[0] - margin && point.x <= bunk.x[1] + margin && point.z >= bunk.z[0] - margin && point.z <= bunk.z[1] + margin;
}

/** Aperture of a swing `elapsed` seconds after it began: the room view's own easing. */
export function swingValue(swing: Pick<Swing, 'before' | 'after' | 'elapsed'>): number {
  return swing.before + (swing.after - swing.before) * smooth(swing.elapsed);
}

export function createBunkMotion(options: { root: Object3D; audio: AudioEngine; humanZone: () => string | null; haptics: Haptics }): BunkMotion {
  const { root, audio, humanZone, haptics } = options;
  let now = 0;
  let swing: Swing | null = null;
  let impulses: Impulse[] = [];
  const resting = new Map<Object3D, Vector3>();
  const frame = root.getObjectByName('room-bunk') ?? null;
  const laptop = root.getObjectByName('laptop') ?? null;

  /** Moves `object` from its resting place by the frame's displacement times `travel`. */
  function take(object: Object3D | null, travel: number): void {
    if (!object) return;
    let base = resting.get(object);
    if (!base) {
      base = object.position.clone();
      resting.set(object, base);
    }
    const current = frameDisplacement(impulses, now);
    object.position.set(base.x + current.x * travel, base.y + current.y * travel, base.z);
  }
  function strike(level: number): void {
    const zone = humanZone();
    audio.playHousehold('knock', bunkFrameContact(), 0.4 * doorKnockGain(level, zone));
    impulses.push({ at: now, travel: FRAME_TRAVEL * level });
    if (zone !== null && isBunkZone(zone)) haptics.pulse(0.25 + 0.35 * Math.min(1, level), KNOCK_PULSE_MS);
  }

  return {
    doorChange(before, after, level) {
      if (!doorContact(before, after).contact) return;
      // Pulled off the wood: a drag at once. A swing into it: the knock waits for the leaf.
      if (before >= doorContactFrom()) strike(level);
      else swing = { before, after, level, elapsed: 0, struck: false };
    },
    berthActivity(level) {
      impulses.push({ at: now, travel: FRAME_TRAVEL * Math.min(1, level / 0.25) * 0.5 });
    },
    displace(object, point) {
      if (restsOnBunk(point)) take(object, LOOSE_TRAVEL);
    },
    update(dt) {
      const step = clampStep(dt);
      now += step;
      if (swing) {
        swing.elapsed = Math.min(1, swing.elapsed + step);
        if (!swing.struck && swingValue(swing) >= doorContactFrom()) {
          swing.struck = true;
          strike(swing.level);
        }
        if (swing.elapsed >= 1) swing = null;
      }
      impulses = impulses.filter((impulse) => now - impulse.at < MOTION.tauSec * 7);
      take(frame, 1);
      take(laptop, LAPTOP_TRAVEL);
    },
    reset() {
      for (const [object, base] of resting) object.position.copy(base);
      resting.clear();
      impulses = [];
      swing = null;
    },
  };
}
