import { Box3, Group } from '@iwsdk/core';
import type { BodyForm, SoundPreset, Vec3 } from '../../simulation/types.js';
import { BODY_BASE } from '../room-layout.js';
import type { QualityPreset } from '../room/materials.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import { TAU, PulseDriver, clamp01, smoothstep } from './common.js';
import { createLobeBody } from './lobe-body.js';
import { createModuleBody } from './module-body.js';
import { createFragmentBody } from './fragment-body.js';

export type BodyKind = 'RESIDENT//01' | 'RESIDENT//02' | 'visitor';
export interface BodyView {
  root: Group;
  /** The box the simulation gives the body; a shown body folds from its old box to this one instead of snapping. */
  setExtents(extents: Vec3): void;
  setForm(form: BodyForm): void;
  setEmitter(value: number): void;
  /** Optional frequency selects the visible subharmonic within the preset band. */
  setSound(preset: SoundPreset | null, intensity: number, frequencyHz?: number): void;
  update(dt: number, time: number): void;
  /** The box the body occupies now, in body-root local metres, folds included; root starts at the support. */
  getBounds(target: Box3): Box3;
  /** The pooled light that spills this body: its colour and intensity at full emitter, and the level it carries now (0..1, breathing). */
  readonly light: { colour: number; intensity: number; level: number };
  dispose(): void;
}

/**
 * Elements per view, counting parts rather than draw calls: RESIDENT//01's
 * glow lobes (fewest, most), RESIDENT//02's petals and filaments, and the
 * visitor's motes.
 */
export const BODY_BUDGETS = { lobes: [3, 5], modules: 14, links: 21, fragments: 24 } as const;
/**
 * The light each kind spills at full emitter: its own hue, softened the way a lit surface returns it. A body lights its own
 * bed and the wall within about a metre; the rest of the room stays the lamp's. The light sits at the heart of the box, a hand's
 * width above a settled body's bed, so twice this blew the bedding around a folded body out to white.
 */
export const BODY_LIGHT = {
  'RESIDENT//01': { colour: 0x2fe8d6, intensity: 1.5 },
  'RESIDENT//02': { colour: 0x9a5cff, intensity: 1.5 },
  visitor: { colour: 0xff9a3d, intensity: 1.5 },
} as const;

/** A box eases from one posture to the next over this many seconds: a body folds down or rises, it never snaps. */
const EASE_SECONDS = 0.8;
/** The breath's period in seconds: slow enough to be a body's, never a flicker. */
const BREATH_PERIOD: [number, number] = [4, 7];
/** How far the breath moves the pooled light: the spill breathes with the surface. */
const BREATH_LIGHT = 0.1;

/** Animation only: all movement, form and volume decisions remain in simulation. */
export function createBodyView(kind: BodyKind, seed: number, quality: QualityPreset): BodyView {
  const model = kind === 'RESIDENT//01' ? createLobeBody(seed, quality) : kind === 'RESIDENT//02' ? createModuleBody(seed, quality) : createFragmentBody(seed, quality);
  const root = new Group();
  // A fold scales this group only: the root's place belongs to the simulation, which sets it every frame.
  const posture = new Group();
  posture.name = 'body-posture';
  root.add(posture);
  posture.add(model.group);
  const extents: Vec3 = { ...BODY_BASE[kind] };
  /** The box the model is built for, and the two boxes a fold runs between; `elapsed` is the fold's clock, full when none is due. */
  const built: Vec3 = { ...extents }, from: Vec3 = { ...extents }, to: Vec3 = { ...extents };
  let elapsed = EASE_SECONDS, shown = false;
  let form: BodyForm = 'compact', emitterTarget = 0, emitter = 0, disposed = false, breath = 0;
  // A second random stream: the breath takes no draw from the model's own seed.
  const rand = makeRandom(seed ^ 0x51ed270b);
  const period = BREATH_PERIOD[0] + (BREATH_PERIOD[1] - BREATH_PERIOD[0]) * rand(), breathPhase = rand() * TAU;
  const pulse = new PulseDriver();
  const light = { colour: BODY_LIGHT[kind].colour, intensity: BODY_LIGHT[kind].intensity, level: 0 };
  model.rebuild(extents, form);
  return {
    root, light,
    setExtents(value) {
      // A body not yet shown has no posture to ease from: it appears in its box.
      if (!shown) {
        Object.assign(built, value); Object.assign(from, value); Object.assign(to, value);
        model.rebuild(built, form);
        return;
      }
      // A fold that is interrupted continues from the box the body occupies now.
      if (elapsed < EASE_SECONDS) {
        const s = smoothstep(0, 1, elapsed / EASE_SECONDS);
        for (const axis of ['x', 'y', 'z'] as const) from[axis] = from[axis] + (to[axis] - from[axis]) * s;
      } else Object.assign(from, built);
      Object.assign(to, value);
      elapsed = 0;
    },
    setForm(value) { form = value; model.rebuild(to, form); Object.assign(built, to); },
    setEmitter(value) { emitterTarget = clamp01(value); },
    setSound(preset, intensity, frequencyHz) { pulse.set(preset, intensity, frequencyHz); },
    update(dt, nextTime) {
      if (disposed) return;
      const step = Math.max(0, Math.min(dt, 0.25));
      if (elapsed < EASE_SECONDS) {
        elapsed = Math.min(elapsed + step, EASE_SECONDS);
        if (elapsed === EASE_SECONDS) {
          // The fold ends on the exact box: one rebuild per change, and none while it lasts.
          if (built.x !== to.x || built.y !== to.y || built.z !== to.z) { model.rebuild(to, form); Object.assign(built, to); }
          posture.scale.set(1, 1, 1);
        } else {
          const s = smoothstep(0, 1, elapsed / EASE_SECONDS);
          posture.scale.set((from.x + (to.x - from.x) * s) / built.x, (from.y + (to.y - from.y) * s) / built.y, (from.z + (to.z - from.z) * s) / built.z);
        }
      }
      shown = true;
      pulse.update(step); emitter += (emitterTarget - emitter) * (1 - Math.exp(-step / 0.4));
      breath = Math.sin((TAU * nextTime) / period + breathPhase);
      model.setEmitter(emitter);
      model.deform(nextTime, pulse.sample(), pulse.intensity, breath);
      light.level = emitter * (1 + BREATH_LIGHT * breath);
    },
    getBounds(target) {
      // What the vertices occupy: the model's box under the fold's scale, about the root.
      model.measureBounds(target);
      target.min.multiply(posture.scale);
      target.max.multiply(posture.scale);
      return target;
    },
    dispose() { if (disposed) return; disposed = true; model.dispose(); model.group.removeFromParent(); root.removeFromParent(); },
  };
}
