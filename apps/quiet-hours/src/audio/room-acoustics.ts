/**
 * QUIET//HOURS — room-state acoustics for the audio engine.
 *
 * Maps the shared controls (window/door/curtain, all apertures with the same
 * convention 0 = closed, 1 = open) and an agent's body volume to the low-pass
 * cutoff and gain trim applied to that agent's sound. Authored domestic
 * model, not a measured impulse response; all bounds below are documented and
 * tested.
 *
 * Mapping (see tests):
 * - openness = 0.45·window + 0.35·door + 0.20·curtain (window leaks the
 *   most high frequency, the drawn curtain the least);
 * - cutoff rises linearly with openness from 2.0 kHz (sealed room) to
 *   11 kHz (everything open), multiplied by (0.45 m / bodySide)^0.9,
 *   with bodySide = ∛(volume), then bounded to [0.7, 12] kHz. A larger
 *   body therefore sounds duller in both open and sealed room states;
 * - gain = roomGain · bodyGain: a sealed small room reflects a bit more
 *   (+12 % at openness 0), bodyGain = √(bodySide / 0.45 m) clamped to
 *   [0.8, 1.3] — bigger bodies are a touch louder, as the brief requires.
 */
import type { SharedControls } from '../simulation/types.js';

export interface RoomFilterState {
  /** Low-pass cutoff in Hz applied to a source. */
  cutoffHz: number;
  /** Linear gain multiplier applied to a source. */
  gain: number;
}

/** Invariant clamps the engine and tests can rely on. */
export const ROOM_FILTER_BOUNDS = {
  minCutoffHz: 700,
  maxCutoffHz: 12_000,
  minGain: 0.7,
  maxGain: 1.4,
} as const;

const CLOSED_CUTOFF_HZ = 2_000;
const OPEN_CUTOFF_HZ = 11_000;
/** Side length of a cube with the volume of a resident base body (~0.094 m³). */
const BODY_REF_SIDE_M = 0.45;

const clamp01 = (v: number): number => {
  const n = Number.isFinite(v) ? v : 0;
  return Math.min(Math.max(n, 0), 1);
};

const clamp = (v: number, min: number, max: number): number =>
  Math.min(Math.max(v, min), max);

/** How open the room is to outside air, 0 (sealed) .. 1 (everything open). */
export function apertureOpenness(controls: SharedControls): number {
  return clamp01(0.45 * clamp01(controls.window) + 0.35 * clamp01(controls.door) + 0.2 * clamp01(controls.curtain));
}

/**
 * Room-state filter for one source. `volumeM3` is the emitting body's volume
 * in cubic metres (extents X·Y·Z); missing values use a reference resident.
 */
export function roomFilterFor(openness: number, volumeM3: number): RoomFilterState {
  const open = clamp01(openness);
  const volume = Number.isFinite(volumeM3) && volumeM3 > 0 ? volumeM3 : BODY_REF_SIDE_M ** 3;
  const cutoffOpen = CLOSED_CUTOFF_HZ + (OPEN_CUTOFF_HZ - CLOSED_CUTOFF_HZ) * open;
  const side = Math.cbrt(volume);
  const bodyFactor = Math.pow(BODY_REF_SIDE_M / side, 0.9);
  const cutoffHz = clamp(
    cutoffOpen * bodyFactor,
    ROOM_FILTER_BOUNDS.minCutoffHz,
    ROOM_FILTER_BOUNDS.maxCutoffHz,
  );
  const bodyGain = clamp(Math.sqrt(side / BODY_REF_SIDE_M), 0.8, 1.3);
  const roomGain = 1 + 0.12 * (1 - open);
  const gain = clamp(roomGain * bodyGain, ROOM_FILTER_BOUNDS.minGain, ROOM_FILTER_BOUNDS.maxGain);
  return { cutoffHz, gain };
}
