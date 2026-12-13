import type { Box3, Group } from '@iwsdk/core';
import type { BodyForm, SoundPreset, Vec3 } from '../../simulation/types.js';
import { BODY_BASE } from '../room-layout.js';
import type { QualityPreset } from '../room/materials.js';
import { PulseDriver, clamp01 } from './common.js';
import { createLobeBody } from './lobe-body.js';
import { createModuleBody } from './module-body.js';
import { createFragmentBody } from './fragment-body.js';

export type BodyKind = 'RESIDENT//01' | 'RESIDENT//02' | 'visitor';
export interface BodyView {
  root: Group;
  setExtents(extents: Vec3): void;
  setForm(form: BodyForm): void;
  setEmitter(value: number): void;
  /** Optional frequency selects the visible subharmonic within the preset band. */
  setSound(preset: SoundPreset | null, intensity: number, frequencyHz?: number): void;
  update(dt: number, time: number): void;
  /** Measured visible bounds in body-root local metres; root starts at the support. */
  getBounds(target: Box3): Box3;
  dispose(): void;
}

/**
 * Elements per view, counting parts rather than draw calls: RESIDENT//01's
 * glow lobes (fewest, most), RESIDENT//02's petals and filaments, and the
 * visitor's motes.
 */
export const BODY_BUDGETS = { lobes: [3, 5], modules: 14, links: 21, fragments: 24 } as const;

/** Animation only: all movement, form and volume decisions remain in simulation. */
export function createBodyView(kind: BodyKind, seed: number, quality: QualityPreset): BodyView {
  const model = kind === 'RESIDENT//01' ? createLobeBody(seed, quality) : kind === 'RESIDENT//02' ? createModuleBody(seed, quality) : createFragmentBody(seed, quality);
  const extents: Vec3 = { ...BODY_BASE[kind] };
  let form: BodyForm = 'compact', emitterTarget = 0, emitter = 0, time = 0, disposed = false;
  const pulse = new PulseDriver();
  model.rebuild(extents, form);
  return {
    root: model.group,
    setExtents(value) {
      extents.x = value.x; extents.y = value.y; extents.z = value.z;
      model.rebuild(extents, form);
    },
    setForm(value) { form = value; model.rebuild(extents, form); },
    setEmitter(value) { emitterTarget = clamp01(value); },
    setSound(preset, intensity, frequencyHz) { pulse.set(preset, intensity, frequencyHz); },
    update(dt, nextTime) {
      if (disposed) return;
      time = nextTime; const step = Math.max(0, Math.min(dt, 0.25));
      pulse.update(step); emitter += (emitterTarget - emitter) * (1 - Math.exp(-step / 0.4));
      model.setEmitter(emitter); model.deform(time, pulse.sample(), pulse.intensity);
    },
    getBounds(target) { return model.measureBounds(target); },
    dispose() { if (disposed) return; disposed = true; model.dispose(); model.group.removeFromParent(); },
  };
}
