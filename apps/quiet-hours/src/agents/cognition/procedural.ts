import { stableHash } from '../../simulation/state.js';
import { LIMITS } from '../../simulation/types.js';
import type { AgentObservation, CognitiveRevision, PreferenceKey } from '../../simulation/types.js';

export const PROCEDURAL_INTERVAL_MS = 36_000;

export function proceduralStartMs(actorId: string, cohabitationMs: number): number {
  return cohabitationMs + (actorId === 'RESIDENT//01' ? 2000 : actorId === 'RESIDENT//02' ? 20_000 : 2000);
}

const clamp01 = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
const wait = (): CognitiveRevision => ({ waitSec: PROCEDURAL_INTERVAL_MS / 1000 });

/**
 * The side of the middle a body's inclination points to: where that
 * inclination is now, whichever way it has moved since the body arrived. An
 * indifferent one has none and takes one fixed by its name.
 */
function leaning(actorId: string, value: number): number {
  return value > 0.5 ? 1 : value < 0.5 ? -1 : stableHash(actorId) % 2 === 0 ? 1 : -1;
}

/**
 * A preference step that follows what the room shows. The same room is read
 * differently by each mind, along its own leaning: what it meets on the side
 * it already favours strengthens the inclination, what it meets against it
 * wears it down. Nothing here reacts to a particular event; it is the seeded
 * cycle turning the profile over what the observation holds.
 */
function roomStep(observation: AgentObservation, random: () => number): CognitiveRevision {
  const preferences = observation.profile.preferences;
  const othersSounding = observation.others.filter((other) => other.sound).length;
  const heard = observation.heard?.length ?? 0;
  const phase = Math.floor(observation.simTimeSec / (PROCEDURAL_INTERVAL_MS / 1000 * 4)) % 3;
  let axis: PreferenceKey, value: number, note: string;
  if (phase === 0) {
    axis = 'illumination';
    value = preferences.illumination + leaning(observation.actorId, preferences.illumination) * 0.1 * (observation.world.ceilingLight > 0.5 ? 1 : -1);
    note = `Light in the room ${observation.world.ceilingLight}.`;
  } else if (phase === 1) {
    axis = 'acousticActivity';
    value = preferences.acousticActivity + leaning(observation.actorId, preferences.acousticActivity) * (0.06 + 0.08 * random()) * (othersSounding + heard > 0 ? 1 : -1);
    note = `${othersSounding} voice(s) and ${heard} short sound(s) around.`;
  } else {
    axis = 'stability';
    value = preferences.stability + leaning(observation.actorId, preferences.stability) * (0.06 + 0.08 * random()) * (observation.changes.length >= 2 ? -1 : 1);
    note = `${observation.changes.length} change(s) by others since the last turn.`;
  }
  if (Math.abs(clamp01(value) - preferences[axis]) < 0.01) return wait();
  return { composition: null, preferences: { [axis]: clamp01(value) }, note: note.slice(0, LIMITS.noteChars), waitSec: PROCEDURAL_INTERVAL_MS / 1000 };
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
  // A body that wants the new and wants other bodies near, with no guest to
  // meet, asks one in; twice shown out by the resident it lives with, it stops
  // asking. The draw comes from the seed alone, so nothing below it moves.
  const guest = observation.others.find((actor) => actor.kind === 'visitor');
  const turnedAway = observation.profile.memory.filter((note) => note.includes('was asked to leave')).length;
  const { novelty, contact } = observation.profile.preferences;
  if (!guest && turnedAway < 2 && novelty >= 0.6 && contact >= 0.6 && (value >>> 8) % 100 < 35) {
    return { invite: true, note: `No guest in the room; ${turnedAway} of my guests were shown out before.`.slice(0, LIMITS.noteChars), waitSec: PROCEDURAL_INTERVAL_MS / 1000 };
  }
  const other = observation.others.find((actor) => actor.kind === 'resident');
  const audience = other && random() > 0.5 ? other.actorId : 'self';
  const preferences = observation.profile.preferences;
  switch (step % 4) {
    case 0: {
      // A body that cares about the light composes it near what it wants; an indifferent one explores around what is there.
      const level = Math.abs(preferences.illumination - 0.5) > LIMITS.driveDeadband
        ? preferences.illumination + (random() - 0.5) * 0.12
        : observation.world.ceilingLight + (random() < 0.5 ? -1 : 1) * (0.2 + random() * 0.15);
      return { composition: { audience, light: { principle: 'steady', level: clamp01(level), periodSec: 16 + Math.floor(random() * 24), target: 'ceiling_light' } }, waitSec: 36 };
    }
    case 1: {
      const zones = observation.affordances.filter((item) => item.action === 'MOVE' && item.status === 'available').flatMap((item) => item.targets ?? []);
      const anchor = zones[Math.floor(random() * zones.length)] ?? observation.self.zone;
      return { composition: { audience, spatial: { principle: (['axis', 'cluster', 'ring', 'scatter', 'edge'] as const)[Math.floor(random() * 5)], anchor, count: 1 + Math.floor(random() * 3) } }, waitSec: 36 };
    }
    case 2:
      // Body and appetite for the new drift a little from where they are, never jump to a common value.
      return {
        composition: null,
        preferences: { form: clamp01(preferences.form + (random() - 0.5) * 0.2), novelty: clamp01(preferences.novelty + leaning(observation.actorId, preferences.novelty) * 0.06 * random()) },
        note: `Body scale range ${LIMITS.bodyScaleMin} to ${LIMITS.bodyScaleMax}.`, waitSec: 36,
      };
    default: return roomStep(observation, random);
  }
}
