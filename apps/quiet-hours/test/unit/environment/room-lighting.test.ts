import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ROOM_SKY_HDRI_ID,
  ROOM_SKY_ROTATION_Y,
  SKY_INTENSITY_DAY,
  SKY_INTENSITY_DUSK,
  glareIntensity,
  glareTextureData,
  lampOutput,
} from '../../../src/environment/room/lighting.js';
import { ROOM, VIEWPOINTS, dist } from '../../../src/environment/room-layout.js';

const LAMP = { x: ROOM.ceilingLamp.x, y: ROOM.ceilingLamp.y, z: ROOM.ceilingLamp.z };
const UPPER_EYES = VIEWPOINTS.find((view) => view.id === 'upper_bed')!.eyes;
const ENTRANCE_EYES = VIEWPOINTS.find((view) => view.id === 'floor_standing')!.eyes;

describe('ceiling lamp output', () => {
  it('is fully off at 0 and fully on at 1', () => {
    expect(lampOutput(0)).toEqual({ light: 0, emissive: 0, ambient: 0.014 });
    expect(lampOutput(1)).toEqual({ light: 36, emissive: 3.4, ambient: 1.414 });
  });

  it('clamps and stays finite for out-of-range or non-finite input', () => {
    expect(lampOutput(-0.4)).toEqual(lampOutput(0));
    expect(lampOutput(1.9)).toEqual(lampOutput(1));
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      for (const value of Object.values(lampOutput(bad))) expect(Number.isFinite(value)).toBe(true);
    }
  });

  it('relights monotonically between off and on', () => {
    let previous = lampOutput(0);
    for (let v = 0.1; v <= 1; v += 0.1) {
      const next = lampOutput(v);
      expect(next.light).toBeGreaterThan(previous.light);
      expect(next.emissive).toBeGreaterThan(previous.emissive);
      expect(next.ambient).toBeGreaterThan(previous.ambient);
      previous = next;
    }
  });
});

describe('upper-berth lamp glare', () => {
  it('is invisible whenever the lamp is off', () => {
    for (const distance of [0.3, 0.94, 1.2, 2.4]) expect(glareIntensity(0, distance).opacity).toBe(0);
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
  it('exposes one manifest id, a quarter-turn rotation and dusk/day intensities', () => {
    expect(ROOM_SKY_HDRI_ID).toBe('room-sky-hdri');
    expect(ROOM_SKY_ROTATION_Y).toBeCloseTo(Math.PI / 2, 12);
    expect(SKY_INTENSITY_DUSK).toBeGreaterThan(0);
    expect(SKY_INTENSITY_DAY).toBe(1);
    expect(SKY_INTENSITY_DAY).toBeGreaterThan(SKY_INTENSITY_DUSK);
  });

  it('delivers a Radiance HDR file under the 8 MB budget', () => {
    const path = resolve('public/assets/hdri/kloppenheim_01_puresky_1k.hdr');
    expect(statSync(path).size).toBeLessThan(8 * 1024 * 1024);
    expect(readFileSync(path).subarray(0, 10).toString('latin1')).toBe('#?RADIANCE');
  });
});
