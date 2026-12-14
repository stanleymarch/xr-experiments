/**
 * Pure lighting mappings for the room's shared ceiling lamp and its glare.
 * No Three, IWSDK or DOM imports: the renderer applies these numbers, unit
 * tests verify the curves. Every value stays finite for any numeric input.
 */

import type { ControlId } from '../room-layout.js';

/**
 * Manifest id of the evening-overcast equirectangular sky (HDRTexture, 1024x512). The id ends in
 * `.hdr` on purpose: the SDK's environment chooses the HDR loader from the suffix of `src` before
 * it resolves a manifest key.
 */
export const ROOM_SKY_ID = 'room-sky.hdr';
/**
 * Y rotation applied to the sky so the window (native -Z) looks at the evening
 * sky's cloud band and warm horizon, never at the sun itself.
 */
export const ROOM_SKY_ROTATION_Y = Math.PI / 2;
/**
 * Scene background intensity: the partly cloudy evening sky outside the window,
 * the brightest thing in a dark room and never blown out to white.
 */
export const SKY_INTENSITY = 0.22;
/**
 * Image-based light of the room itself (the SDK's `IBLGradient`): what varnished wood, the steel
 * door furniture and the lamp cage reflect indoors. It follows the lamp, so a lamp-off room keeps
 * dark metal instead of a sky's blue sheen. Colours are sRGB, as the component reads them.
 */
export const ROOM_IBL = {
  sky: { off: [0.42, 0.4, 0.37], on: [1.0, 0.9, 0.76] },
  equator: { off: [0.3, 0.29, 0.27], on: [0.72, 0.65, 0.55] },
  ground: { off: [0.2, 0.17, 0.14], on: [0.5, 0.36, 0.25] },
  /** Scene `environmentIntensity`: lamp off, what the lamp adds, what an open window adds. */
  intensity: { off: 0.26, lamp: 0.18, window: 0.12 },
} as const;

export const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

export interface LampOutput {
  /** Spotlight intensity of the ceiling lamp. */
  light: number;
  /** Emissive intensity of the bulb inside the cage. */
  emissive: number;
  /** Hemisphere bounce intensity contributed by the lamp alone. */
  ambient: number;
}

/**
 * The single source of truth for how `ceiling_light` (0..1) relights the
 * room. v=1 is a clearly lit neutral-warm room; v=0 leaves only the window.
 */
export function lampOutput(value: number): LampOutput {
  const v = clamp01(value);
  return { light: v * 36, emissive: v * 3.4, ambient: 0.014 + v * 1.4 };
}

export interface WindowLightOutput {
  /** Directional light of the sky through the opening (cool, from outside). */
  daylight: number;
  /** Hemisphere fill the opening adds to the whole room. */
  fill: number;
}

/**
 * How much of the evening sky an opening lets in. `aperture` is the sash
 * multiplied by the curtain (1 = both open): a quarter of the lamp's reach
 * at most, so the lamp stays the room's main source of light.
 */
export function windowLight(aperture: number): WindowLightOutput {
  const a = clamp01(aperture);
  return { daylight: a * 1.1, fill: a * 0.45 };
}

export interface GlareOutput {
  /** Additive billboard opacity, 0 when the lamp is off. */
  opacity: number;
  /** Billboard edge length in metres at the bulb. */
  scale: number;
}

/**
 * Eye irritation from the bare bulb: strong within ~1.2 m of the lamp,
 * subtle across the room, exactly zero when the lamp is off.
 */
export function glareIntensity(control: number, distanceM: number): GlareOutput {
  const c = clamp01(control);
  const prox = clamp01((2.2 - distanceM) / 1.7);
  const shaped = prox ** 1.6;
  return { opacity: c * (0.12 + 0.88 * shaped), scale: 0.09 + 0.55 * shaped };
}

export interface GlareTextureData {
  data: Uint8Array;
  size: number;
}

/**
 * Radial warm glow for the additive billboard. Per texel, with the centre at
 * `(size - 1) / 2`: `r = min(1, |offset| / halfSize)` and
 * `alpha = round(255 * max(0, 1 - r) ** 2.2)`; RGB shifts from white-warm at
 * the core to amber at the rim. RGBA, straight into a DataTexture. No texel of
 * an even-sized texture sits at the exact centre, so none reaches alpha 255.
 */
export function glareTextureData(size = 64): GlareTextureData {
  const data = new Uint8Array(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - center) / center;
      const dy = (y - center) / center;
      const radius = Math.min(1, Math.hypot(dx, dy));
      const falloff = Math.max(0, 1 - radius) ** 2.2;
      const index = (y * size + x) * 4;
      data[index] = 255;
      data[index + 1] = Math.round(214 - 26 * radius);
      data[index + 2] = Math.round(163 - 43 * radius);
      data[index + 3] = Math.round(255 * falloff);
    }
  }
  return { data, size };
}
/**
 * Room-toned image-based light for a lamp level and a window aperture (0..1 each): the colour
 * bands move from the lamp-off to the lamp-on room, and the intensity adds the window's share.
 */
export interface RoomIbl {
  sky: [number, number, number, number];
  equator: [number, number, number, number];
  ground: [number, number, number, number];
  intensity: number;
}

export function roomIbl(lamp: number, aperture: number): RoomIbl {
  const l = clamp01(lamp), a = clamp01(aperture);
  const mix = (from: readonly number[], to: readonly number[]): [number, number, number, number] =>
    [from[0] + (to[0] - from[0]) * l, from[1] + (to[1] - from[1]) * l, from[2] + (to[2] - from[2]) * l, 1];
  return {
    sky: mix(ROOM_IBL.sky.off, ROOM_IBL.sky.on),
    equator: mix(ROOM_IBL.equator.off, ROOM_IBL.equator.on),
    ground: mix(ROOM_IBL.ground.off, ROOM_IBL.ground.on),
    intensity: ROOM_IBL.intensity.off + ROOM_IBL.intensity.lamp * l + ROOM_IBL.intensity.window * a,
  };
}

/** Chromaticity of the ceiling source: a warm-white LED bulb, not amber. */
export const LAMP_COLOR = 0xffd4a8;

/**
 * Baked indirect light. One irradiance volume covers the interior with probes at least 5 cm
 * inside every wall; it is re-baked from a stand-in of the room once a light-shaping control has
 * settled, so the bounce follows the lamp level, the window and the door without a light per
 * bounce.
 */
export const INDIRECT = {
  /** Interior centre in layout metres (the view converts it to the scene basis). */
  center: { x: 1.15, y: 1.275, z: 1.675 },
  /** Probe volume in metres: the interior less a 5 cm skin. */
  size: { x: 2.2, y: 2.45, z: 3.25 },
  resolution: { x: 4, y: 4, z: 6 },
  cubemapSize: 16,
  bounces: 1,
  /** Quiet time after the last light-shaping change before the room is re-baked. */
  settleSeconds: 1.1,
  /** Lower bound between two bakes while inhabitants keep changing the room. */
  minIntervalSeconds: 2.4,
  /** Ceiling light pool under the lamp cage: edge length in metres and peak additive opacity. */
  poolSize: 1.7,
  poolOpacity: 0.34,
} as const;

/** Controls whose change alters how light bounces; any other control leaves a bake valid. */
export const INDIRECT_CONTROLS: readonly ControlId[] = ['ceiling_light', 'window', 'curtain', 'door'];

export interface IndirectLevels {
  /** The bulb's downward cone onto floor and walls in candela: the real-time spot's own intensity. */
  lamp: number;
  /** The same bulb's upper hemisphere, pooled on the ceiling. */
  ceiling: number;
  /** Sky through the opening: the real-time daylight's own intensity. */
  daylight: number;
}

/** Candela of the stand-in's upward source: a soft pool about 0.6 m wide, never a blown-out disc. */
const CEILING_POOL_CD = 1;

/** What the stand-in's lights carry for a lamp level and a window aperture (0..1 each). */
export function indirectLevels(lamp: number, aperture: number): IndirectLevels {
  return {
    lamp: lampOutput(lamp).light,
    ceiling: clamp01(lamp) * CEILING_POOL_CD,
    daylight: windowLight(aperture).daylight,
  };
}

/** Additive opacity of the ceiling pool under the cage: exactly zero with the lamp off. */
export function ceilingPool(value: number): number {
  return clamp01(value) * INDIRECT.poolOpacity;
}

/**
 * Light pool on the ceiling under the lamp cage: a warm centre that fades out, crossed by the
 * cage's bars as soft radial shadows. Per texel, with the centre at `(size - 1) / 2`:
 * `r = min(1, |offset| / halfSize)`, `glow = max(0, 1 - r) ** 2.4`, and the bars darken only the
 * ring outside the cage's open top (`0.22 < r < 0.9`), by at most 40%. RGB is warm white scaled by
 * `glow x shade`; alpha is 255, the material's opacity scales the whole pool.
 */
export function lampPoolData(size = 128, bars = 10): GlareTextureData {
  const data = new Uint8Array(size * size * 4);
  const half = Math.max(0.5, (size - 1) / 2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half, dy = (y - half) / half;
      const radius = Math.min(1, Math.hypot(dx, dy));
      const glow = Math.max(0, 1 - radius) ** 2.4;
      const phase = (Math.atan2(dy, dx) / (Math.PI * 2)) * bars;
      const turn = phase - Math.floor(phase);
      const bar = Math.exp(-((Math.min(turn, 1 - turn) / 0.14) ** 2));
      const ring = clamp01((radius - 0.22) / 0.2) * clamp01((0.9 - radius) / 0.2);
      const value = glow * (1 - 0.4 * bar * ring);
      const index = (y * size + x) * 4;
      data[index] = Math.round(255 * value);
      data[index + 1] = Math.round(243 * value);
      data[index + 2] = Math.round(214 * value);
      data[index + 3] = 255;
    }
  }
  return { data, size };
}
