/**
 * Pure lighting mappings for the room's shared ceiling lamp and its glare.
 * No Three, IWSDK or DOM imports: the renderer applies these numbers, unit
 * tests verify the curves. Every value stays finite for any numeric input.
 */

/** Manifest id of the evening-overcast equirectangular sky (HDRTexture, 512x256). */
export const ROOM_SKY_ID = 'room-sky';
/**
 * The sky's path, spelled exactly as the scene's DomeTexture and IBLTexture name it
 * (main.iwsdk.scene.json). The SDK's asset cache is keyed by this string, so its environment
 * shares the room's load, with the room's timeout, instead of its own single 30-second attempt.
 */
export const ROOM_SKY_PATH = './assets/hdri/kloppenheim_01_puresky_512.hdr';
/**
 * Y rotation applied to the sky so the window (native -Z) looks away from
 * the panorama's warm sun break: the hotspot sits near azimuth 212°.
 */
export const ROOM_SKY_ROTATION_Y = Math.PI / 2;
/**
 * Scene background intensity: the overcast evening sky outside the window,
 * the brightest thing in a dark room and never blown out to white.
 */
export const SKY_INTENSITY = 0.22;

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
