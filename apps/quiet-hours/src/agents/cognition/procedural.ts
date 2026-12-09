import { stableHash } from '../../simulation/state.js';
import { LIMITS } from '../../simulation/types.js';
import type { AgentObservation, CognitiveRevision } from '../../simulation/types.js';

export const PROCEDURAL_INTERVAL_MS = 36_000;

export function proceduralStartMs(actorId: string, cohabitationMs: number): number {
  return cohabitationMs + (actorId === 'RESIDENT//01' ? 2000 : actorId === 'RESIDENT//02' ? 20_000 : 2000);
}

/** A new per-step generator makes interrupted/restarted sessions reproducible. */
export function proceduralRevision(observation: AgentObservation, seed: number, step: number): CognitiveRevision {
  let value = (seed ^ stableHash(observation.actorId) ^ Math.imul(step + 1, 0x9e3779b9)) >>> 0;
  const random = (): number => {
    value = (value + 0x6d2b79f5) >>> 0;
    let x = Math.imul(value ^ value >>> 15, value | 1);
    x ^= x + Math.imul(x ^ x >>> 7, x | 61);
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
  const other = observation.others.find((actor) => actor.kind === 'resident');
  const audience = other && random() > 0.5 ? other.actorId : 'self';
  switch (step % 4) {
    case 0: return { composition: { audience, light: { principle: 'steady', level: Math.max(0, Math.min(1, observation.world.ceilingLight + (random() < 0.5 ? -1 : 1) * (0.2 + random() * 0.15))), periodSec: 16 + Math.floor(random() * 24), target: 'ceiling_light' } }, waitSec: 36 };
    case 1: {
      const zones = observation.affordances.filter((item) => item.action === 'MOVE' && item.status === 'available').flatMap((item) => item.targets ?? []);
      const anchor = zones[Math.floor(random() * zones.length)] ?? observation.self.zone;
      return { composition: { audience, spatial: { principle: (['axis', 'cluster', 'ring', 'scatter', 'edge'] as const)[Math.floor(random() * 5)], anchor, count: 1 + Math.floor(random() * 3) } }, waitSec: 36 };
    }
    case 2: return { composition: null, preferences: { form: random(), novelty: 0.7 + random() * 0.25 }, note: `Body scale range ${LIMITS.bodyScaleMin} to ${LIMITS.bodyScaleMax}.`, waitSec: 36 };
    default: return { waitSec: 36 };
  }
}
