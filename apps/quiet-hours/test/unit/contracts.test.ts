import { describe, expect, it } from 'vitest';
import {
  ZONES,
  ceilingY,
  toLayout,
  toScene,
  yawDirection,
  yawToLayout,
  yawToScene,
} from '../../src/environment/room-layout.js';
import { OUTSIDE_ZONE_ID } from '../../src/simulation/types.js';
import { CognitiveRevisionSchema, extractJsonObject } from '../../src/simulation/schemas.js';

describe('layout boundary', () => {
  it('toScene/toLayout round-trip and flip Z only', () => {
    const layout = { x: 0.95, y: 1.6, z: 0.18 };
    expect(toScene(layout)).toEqual({ x: 0.95, y: 1.6, z: -0.18 });
    expect(toLayout(toScene(layout))).toEqual(layout);
  });

  it('yaw 0 looks at the window, +pi/2 toward the bunk', () => {
    expect(yawDirection(0)).toEqual({ x: 0, y: 0, z: 1 });
    expect(yawDirection(Math.PI / 2).x).toBeCloseTo(1);
    expect(yawToLayout(yawToScene(0.7))).toBeCloseTo(0.7);
  });

  it('ceiling combines the right slope and the window soffit', () => {
    expect(ceilingY(1.0, 1.0)).toBeCloseTo(2.55);
    expect(ceilingY(2.3, 1.0)).toBeCloseTo(2.1);
    expect(ceilingY(1.0, 3.35)).toBeCloseTo(2.25);
    expect(ceilingY(2.3, 3.35)).toBeCloseTo(2.1);
  });

  it('zones have fixed names and an outside pseudo-zone', () => {
    const ids = ZONES.map((zone) => zone.id);
    for (const name of [
      'entrance_zone',
      'window_zone',
      'lower_bed',
      'upper_bed',
      'floor_zone_01',
      'floor_zone_02',
      'floor_zone_03',
      'cabinet_zone',
    ]) {
      expect(ids).toContain(name);
    }
    expect(OUTSIDE_ZONE_ID).toBe('outside');
  });
});

describe('cognitive revision schema', () => {
  it('accepts a minimal keep-everything revision', () => {
    const parsed = CognitiveRevisionSchema.parse(JSON.parse('{"waitSec":40}'));
    expect(parsed.waitSec).toBe(40);
  });

  it('rejects unknown keys, out-of-range values and NaN', () => {
    expect(CognitiveRevisionSchema.safeParse({ waitSec: 40, tool: 'x' }).success).toBe(false);
    expect(CognitiveRevisionSchema.safeParse({ waitSec: 1 }).success).toBe(false);
    expect(
      CognitiveRevisionSchema.safeParse({ waitSec: 20, preferences: { illumination: 1.4 } }).success,
    ).toBe(false);
    expect(
      CognitiveRevisionSchema.safeParse({
        waitSec: 20,
        preferences: { illumination: Number.NaN },
      }).success,
    ).toBe(false);
  });

  it('extracts the first JSON object from fenced text', () => {
    expect(extractJsonObject('```json\n{"waitSec":5}\n```')).toEqual({ waitSec: 5 });
    expect(extractJsonObject('no json here')).toBeNull();
  });
});
