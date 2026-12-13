/**
 * QUIET//HOURS — the preferences the two residents start from.
 *
 * An experiment must not begin with two identical minds. Each resident enters
 * with its own inclinations, stated on the eight shared axes (0..1, .5
 * indifferent); they are starting points, not characters, and every later
 * revision is the agent's own (procedural cycle or model).
 */
import { defaultPreferences } from './state.js';
import type { Preferences } from './types.js';

/** Starting inclinations per resident; a visitor starts indifferent. */
export const INITIAL_PREFERENCES: Readonly<Partial<Record<string, Readonly<Preferences>>>> = {
  // Rests on the lower bunk to begin with; exact zones and distances; a dim, active, tactile body that likes change.
  'RESIDENT//01': {
    illumination: 0.25, acousticActivity: 0.75, density: 0.65, space: 0.3, stability: 0.25, contact: 0.7, novelty: 0.75, form: 0.7,
  },
  // Rests on the far bed by the window; continuous light and sound bands; a bright, still, spacious body that keeps its distance.
  'RESIDENT//02': {
    illumination: 0.8, acousticActivity: 0.2, density: 0.3, space: 0.75, stability: 0.75, contact: 0.25, novelty: 0.25, form: 0.3,
  },
};

export function initialPreferences(actorId: string): Preferences {
  return { ...defaultPreferences(), ...INITIAL_PREFERENCES[actorId] };
}
