import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CORRIDOR_CD,
  INDIRECT,
  INDIRECT_CONTROLS,
  LAMP_CUT_IN,
  ROOM_IBL,
  ROOM_SKY_ID,
  ROOM_SKY_ROTATION_Y,
  SKY_INTENSITY,
  ceilingPool,
  corridorLight,
  glareIntensity,
  glareTextureData,
  indirectLevels,
  lampLevel,
  lampOn,
  lampOutput,
  lampPoolData,
  roomIbl,
  roomIblIntensity,
  windowLight,
} from '../../../src/environment/room/lighting.js';
import { ROOM, VIEWPOINTS, dist } from '../../../src/environment/room-layout.js';

const LAMP = { x: ROOM.ceilingLamp.x, y: ROOM.ceilingLamp.y, z: ROOM.ceilingLamp.z };
const UPPER_EYES = VIEWPOINTS.find((view) => view.id === 'upper_bed')!.eyes;
const ENTRANCE_EYES = VIEWPOINTS.find((view) => view.id === 'floor_standing')!.eyes;

describe('ceiling lamp output', () => {
  it('is fully off at 0 and fully on at 1, with no residual bounce of its own', () => {
    expect(lampOutput(0)).toEqual({ light: 0, emissive: 0, ambient: 0 });
    expect(lampOutput(1)).toEqual({ light: 36, emissive: 3.4, ambient: 1.4 });
  });

  it('gives nothing up to a tenth of the control, so the bottom of the range is darkness', () => {
    for (const value of [0, 0.03, 0.07, LAMP_CUT_IN]) expect(lampOutput(value)).toEqual(lampOutput(0));
  });

  it('reads as on exactly from the cut-in up: the one state of the rocker that every press, every body and the switch itself go by', () => {
    for (const value of [0, 0.03, 0.07, LAMP_CUT_IN, -1, Number.NaN]) expect(lampOn(value), `at ${value}`).toBe(false);
    for (const value of [LAMP_CUT_IN + 1e-6, 0.25, 0.4, 0.75, 1, 2]) expect(lampOn(value), `at ${value}`).toBe(true);
  });

  it('leaves the cut-in without a jump and reaches half its output at the control\'s half', () => {
    expect(lampLevel(LAMP_CUT_IN + 1e-6)).toBeLessThan(1e-3);
    expect(lampOutput(0.5).light).toBeCloseTo(18, 10);
    expect(lampOutput(0.5).emissive).toBeCloseTo(1.7, 10);
    expect(lampOutput(0.5).ambient).toBeCloseTo(0.7, 10);
  });

  it('clamps and stays finite for out-of-range or non-finite input', () => {
    expect(lampOutput(-0.4)).toEqual(lampOutput(0));
    expect(lampOutput(1.9)).toEqual(lampOutput(1));
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      for (const value of Object.values(lampOutput(bad))) expect(Number.isFinite(value)).toBe(true);
    }
  });

  it('relights monotonically from the cut-in to full, faster than the control just above the cut-in', () => {
    let previous = lampOutput(LAMP_CUT_IN);
    for (let v = 0.2; v <= 1.0001; v += 0.1) {
      const next = lampOutput(v);
      expect(next.light).toBeGreaterThan(previous.light);
      expect(next.emissive).toBeGreaterThan(previous.emissive);
      expect(next.ambient).toBeGreaterThan(previous.ambient);
      previous = next;
    }
    // The first tenth of the control above the cut-in lifts the level by more than a tenth: the
    // room leaves darkness quickly, then brightens at about the control's own pace.
    expect(lampLevel(0.2) - lampLevel(0.1)).toBeGreaterThan(0.1);
    expect(lampLevel(0.6) - lampLevel(0.5)).toBeLessThan(0.12);
  });
});

describe('the lamp as one physical source', () => {
  // The spotlight's candela fall with the square of its distance (decay 2);
  // the bulb hangs 13 cm below the lamp anchor.
  const bulbY = LAMP.y - 0.13;
  const luxAt = (height: number): number => lampOutput(1).light / (bulbY - height) ** 2;

  it('lights the upper berth far more than the floor, and a table more than the floor', () => {
    const floor = luxAt(0), table = luxAt(0.75), upperEyes = luxAt(UPPER_EYES.y);
    expect(floor).toBeGreaterThan(5);
    expect(table / floor).toBeGreaterThan(2);
    expect(upperEyes / floor).toBeGreaterThan(8);
  });

  it('is a dim domestic lamp, about 25 W, not a panel light', () => {
    const solidAngle = 2 * Math.PI * (1 - Math.cos(1.5));
    const lumens = lampOutput(1).light * solidAngle;
    expect(lumens).toBeGreaterThan(150);
    expect(lumens).toBeLessThan(400);
  });
});

describe('upper-berth lamp glare', () => {
  it('is invisible whenever the lamp is off or below its cut-in', () => {
    for (const control of [0, 0.05, LAMP_CUT_IN]) {
      for (const distance of [0.3, 0.94, 1.2, 2.4]) expect(glareIntensity(control, distance).opacity).toBe(0);
    }
  });

  it('is strong at the upper seated eyes and subtle at the entrance', () => {
    const upper = glareIntensity(1, dist(UPPER_EYES, LAMP));
    const entrance = glareIntensity(1, dist(ENTRANCE_EYES, LAMP));
    expect(upper.opacity).toBeGreaterThan(0.5);
    expect(upper.scale).toBeGreaterThan(entrance.scale);
    expect(entrance.opacity).toBeLessThan(0.35);
  });

  it('grows as the eyes approach the bulb', () => {
    const far = glareIntensity(1, 2.0), near = glareIntensity(1, 0.8);
    expect(near.opacity).toBeGreaterThan(far.opacity);
    expect(near.scale).toBeGreaterThan(far.scale);
    expect(glareIntensity(1, 2.3).opacity).toBeCloseTo(0.12, 5);
  });

  it('matches its documented radial falloff formula at every sampled texel', () => {
    const size = 32;
    const { data } = glareTextureData(size);
    const center = (size - 1) / 2;
    for (let y = 0; y < size; y += 3) {
      for (let x = 0; x < size; x += 3) {
        const radius = Math.min(1, Math.hypot((x - center) / center, (y - center) / center));
        // glareTextureData: alpha = round(255 * max(0, 1 - radius) ** 2.2).
        const expected = Math.round(255 * Math.max(0, 1 - radius) ** 2.2);
        expect(data[(y * size + x) * 4 + 3]).toBe(expected);
      }
    }
    // No texel sits at the exact center of an even-sized texture: the four
    // central texels share the same off-center radius, so none reaches 255.
    expect(data[(15 * size + 15) * 4 + 3]).toBe(230);
    expect(data[(16 * size + 16) * 4 + 3]).toBe(230);
    expect(data[0 * 4 + 3]).toBe(0);
  });
});

describe('evening overcast sky', () => {
  it('exposes one manifest id, a quarter-turn rotation and one dusk intensity', () => {
    // The id ends in ".hdr": the SDK's environment picks its HDR loader from the suffix of `src`
    // before it resolves a manifest key.
    expect(ROOM_SKY_ID).toBe('room-sky.hdr');
    expect(ROOM_SKY_ROTATION_Y).toBeCloseTo(Math.PI / 2, 12);
    expect(SKY_INTENSITY).toBeGreaterThan(0);
    expect(SKY_INTENSITY).toBeLessThan(0.5);
  });

  it('gives metal an indoor room to reflect, one that follows the lamp and is gone with it', () => {
    const off = roomIbl(0, 0), on = roomIbl(1, 0), open = roomIbl(0, 1);
    // A lamp-off room has no image-based light of its own: what made it evenly grey is gone.
    expect(off.intensity).toBe(0);
    expect(roomIbl(LAMP_CUT_IN, 0)).toEqual(off);
    // The lit room keeps the image-based light it was accepted with.
    expect(on.intensity).toBe(0.44);
    // An open window adds a faint share, never a tenth of the lamp's.
    expect(open.intensity).toBeGreaterThan(0);
    expect(open.intensity).toBeLessThan(on.intensity / 10);
    for (const band of ['sky', 'equator', 'ground'] as const) {
      expect(off[band][0]).toBeLessThan(on[band][0]);
      expect(off[band][3]).toBe(1);
    }
    // The ceiling band is the warm one.
    expect(on.sky[0]).toBeGreaterThan(on.sky[2]);
    expect(roomIbl(Number.NaN, Number.NaN).intensity).toBe(0);
  });

  it('moves its intensity with the lamp while it fades: mid-fade the same number the settled bands come with', () => {
    for (const [lamp, aperture] of [[0, 0], [1, 0], [0, 1], [0.5, 0], [0.25, 0.6], [LAMP_CUT_IN, 1], [0.9, 0]] as const) {
      expect(roomIblIntensity(lamp, aperture), `lamp ${lamp}, aperture ${aperture}`).toBe(roomIbl(lamp, aperture).intensity);
    }
    expect(roomIblIntensity(0.5, 0)).toBeCloseTo(0.22, 12);
    expect(roomIblIntensity(Number.NaN, 2)).toBe(0.03);
  });

  it('lets the sky in only through an open sash and an open curtain', () => {
    expect(windowLight(0)).toEqual({ daylight: 0, fill: 0 });
    expect(windowLight(0.5 * 0.5).daylight).toBeCloseTo(0.15, 12);
    const open = windowLight(1);
    // The sky draws its patch; the whole-room bounce that stands in for it stays under a tenth of that.
    expect(open.daylight).toBeGreaterThan(open.fill);
    expect(open.fill).toBeLessThan(open.daylight / 10);
    // The lamp stays the main source: an open window never outshines the lamp's first lit step.
    expect(open.daylight).toBeLessThan(lampOutput(0.25).light);
  });

  it('stays finite for any numeric input', () => {
    for (const value of [-4, 7, Number.NaN, Number.POSITIVE_INFINITY]) {
      const light = windowLight(value);
      expect(Number.isFinite(light.daylight) && Number.isFinite(light.fill)).toBe(true);
    }
    expect(windowLight(Number.NaN)).toEqual({ daylight: 0, fill: 0 });
  });

  it('delivers the 1K Radiance HDR sky, and nothing larger', () => {
    const path = resolve('public/assets/hdri/kloppenheim_06_puresky_1k.hdr');
    const file = readFileSync(path);
    expect(file.length).toBeLessThan(1_300_000);
    expect(file.subarray(0, 10).toString('latin1')).toBe('#?RADIANCE');
    expect(file.toString('latin1').match(/-Y (\d+) \+X (\d+)/u)?.slice(1)).toEqual(['512', '1024']);
  });

  it('is not in the scene file: there the SDK would load it once, outside the room\'s retries', () => {
    const scene = JSON.parse(readFileSync(resolve('public/scenes/main.iwsdk.scene.json'), 'utf8')) as {
      components?: Record<string, unknown>;
    };
    const environment = Object.keys(scene.components ?? {}).filter((name) => /DomeTexture|IBLTexture/u.test(name));
    expect(environment).toEqual([]);
  });
});

describe('baked indirect light', () => {
  it('keeps every probe at least 5 cm inside the walls, centred in the room', () => {
    const { width, height, depth } = ROOM.interior;
    expect(width - INDIRECT.size.x).toBeGreaterThanOrEqual(0.1 - 1e-9);
    expect(height - INDIRECT.size.y).toBeGreaterThanOrEqual(0.1 - 1e-9);
    expect(depth - INDIRECT.size.z).toBeGreaterThanOrEqual(0.1 - 1e-9);
    expect(INDIRECT.center).toEqual({ x: width / 2, y: height / 2, z: depth / 2 });
  });

  it('re-bakes only for controls that change how light bounces', () => {
    expect([...INDIRECT_CONTROLS].sort()).toEqual(['ceiling_light', 'curtain', 'door', 'window']);
  });

  it('carries the real-time intensities into the stand-in, plus a far softer ceiling pool', () => {
    expect(indirectLevels(1, 0)).toEqual({ lamp: lampOutput(1).light, ceiling: 1, daylight: 0 });
    expect(indirectLevels(0.5, 0).lamp).toBeCloseTo(18, 10);
    expect(indirectLevels(0, 1).daylight).toBe(windowLight(1).daylight);
    expect(indirectLevels(1, 0).ceiling).toBeLessThan(indirectLevels(1, 0).lamp / 10);
    expect(indirectLevels(Number.NaN, Number.NaN)).toEqual({ lamp: 0, ceiling: 0, daylight: 0 });
  });

  it('lights the stand-in with the window alone, and with nothing at all, up to the lamp\'s cut-in', () => {
    expect(indirectLevels(LAMP_CUT_IN, 1)).toEqual({ lamp: 0, ceiling: 0, daylight: windowLight(1).daylight });
    expect(indirectLevels(LAMP_CUT_IN, 0)).toEqual({ lamp: 0, ceiling: 0, daylight: 0 });
  });

  it('draws the ceiling pool only from the lamp\'s cut-in up', () => {
    expect(ceilingPool(0)).toBe(0);
    expect(ceilingPool(LAMP_CUT_IN)).toBe(0);
    expect(ceilingPool(0.5)).toBeCloseTo(INDIRECT.poolOpacity / 2, 10);
    expect(ceilingPool(1)).toBe(INDIRECT.poolOpacity);
    expect(ceilingPool(2)).toBe(INDIRECT.poolOpacity);
    expect(ceilingPool(Number.NaN)).toBe(0);
  });

  it('fades the pool from a bright centre to nothing at the rim, with the cage bars as soft shadows', () => {
    const { data, size } = lampPoolData(64, 10);
    const texel = (x: number, y: number): number[] => { const i = (y * size + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
    const half = (size - 1) / 2;
    const centre = texel(Math.round(half), Math.round(half));
    // Opaque alpha everywhere (the material's opacity scales the pool), warm white, zero past the rim.
    expect(centre[3]).toBe(255);
    expect(centre[0]).toBeGreaterThan(240);
    expect(texel(0, 0).slice(0, 3)).toEqual([0, 0, 0]);
    for (let i = 0; i < data.length; i += 4) {
      expect(data[i]).toBeGreaterThanOrEqual(data[i + 1]);
      expect(data[i + 1]).toBeGreaterThanOrEqual(data[i + 2]);
      expect(data[i + 3]).toBe(255);
    }
    // Half-way out, a texel on a bar is darker than one between two bars.
    const onBar = texel(Math.round(half + half / 2), Math.round(half));
    const betweenBars = texel(Math.round(half + (half / 2) * Math.cos(Math.PI / 10)), Math.round(half + (half / 2) * Math.sin(Math.PI / 10)));
    expect(onBar[0]).toBeLessThan(betweenBars[0] * 0.8);
  });
});

describe('corridor light behind the door', () => {
  it('reaches the room and the corridor shell only through an open leaf, in proportion to the opening', () => {
    expect(corridorLight(0)).toBe(0);
    expect(corridorLight(0.5)).toBeCloseTo(CORRIDOR_CD / 2, 12);
    expect(corridorLight(1)).toBe(CORRIDOR_CD);
    expect(corridorLight(Number.NaN)).toBe(0);
  });

  it('is small next to the sky through the window', () => {
    // Under a fifth of the sky's patch light: a corridor lamp seen through a doorway, never a second window.
    expect(corridorLight(1)).toBeLessThan(windowLight(1).daylight / 5);
  });
});
