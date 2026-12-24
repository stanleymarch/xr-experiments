/**
 * Walking against the room's own geometry: the keyboard on the page, the left
 * thumbstick in XR. The IWSDK slide engine is not used for it: its 0.5 m
 * capsule is not configurable and does not fit the 0.75 m aisle, and walls in
 * the locomotion environment would push a headset wearer's origin around in XR.
 */
import { describe, expect, it } from 'vitest';
import { HUMAN_START, ROOM } from '../../../src/environment/room-layout.js';
import { HUMAN_BODY_RADIUS, STICK_DEAD_ZONE, WALK_SPEED, clearance, humanFits, stickWalk, walkStep } from '../../../src/interaction/walk.js';

const START = { x: HUMAN_START.x, z: HUMAN_START.z };

function walk(from: { x: number; z: number }, dx: number, dz: number, steps: number): { x: number; z: number } {
  let point = from;
  for (let index = 0; index < steps; index += 1) point = walkStep(point, dx, dz);
  return point;
}

describe('walking inside the room', () => {
  it('fits the body at the entrance start and keeps a walking pace within the comfort ceiling', () => {
    expect(humanFits(START)).toBe(true);
    expect(WALK_SPEED).toBeLessThanOrEqual(1.4);
  });

  it('walks the aisle to the far bed without ever entering furniture or a wall', () => {
    const far = walk(START, 0, 0.05, 80);
    expect(far.z).toBeGreaterThan(2.1);
    expect(far.z).toBeLessThanOrEqual(ROOM.farBed.z[0] - HUMAN_BODY_RADIUS + 1e-9);
    expect(clearance(far)).toBeGreaterThanOrEqual(HUMAN_BODY_RADIUS - 1e-9);
  });

  it('stops at the wardrobe instead of passing through it', () => {
    const aside = walk(START, -0.05, 0, 30);
    expect(aside.z).toBe(START.z);
    // The body stops clear of the wardrobe's corner and goes no further.
    expect(aside.x).toBeLessThan(START.x);
    expect(humanFits(aside)).toBe(true);
    expect(walkStep(aside, -0.05, 0)).toEqual(aside);
  });

  it('keeps the body clear of furniture along a diagonal walk', () => {
    const aside = walk(START, -0.05, 0.02, 60);
    expect(humanFits(aside)).toBe(true);
    expect(aside.x).toBeLessThan(START.x);
    expect(aside.z).toBeGreaterThan(START.z + 0.5);
  });

  it('stops at the bunk the same way', () => {
    const intoBunk = walk({ x: 1.0, z: 1.4 }, 0.05, 0, 20);
    expect(intoBunk.x).toBeLessThanOrEqual(ROOM.bunk.x[0] - HUMAN_BODY_RADIUS + 1e-9);
  });

  it('cannot tunnel through the door wall, even with an oversized step', () => {
    const out = walk(START, 0, -WALK_SPEED, 40);
    expect(humanFits(out)).toBe(true);
    expect(out.z).toBeGreaterThanOrEqual(HUMAN_BODY_RADIUS - 1e-9);
  });

  it('moves away from a tight viewpoint but never further in', () => {
    const tight = { x: ROOM.wardrobe.x[1] + 0.05, z: 1.6 };
    expect(humanFits(tight)).toBe(false);
    expect(walkStep(tight, -0.1, 0)).toEqual(tight);
    expect(walkStep(tight, 0.1, 0).x).toBeCloseTo(tight.x + 0.1);
  });
});

describe('the thumbstick as a walking step', () => {
  it('takes drift for nothing and the travel past the dead zone for pace', () => {
    expect(stickWalk({ x: STICK_DEAD_ZONE - 0.01, y: 0 }, 0.1)).toBeNull();
    // 0.6 pushed is (0.6 - 0.2) / 0.8 of the pace: half.
    expect(stickWalk({ x: 0, y: -0.6 }, 0.1)?.distance).toBeCloseTo(WALK_SPEED * 0.5 * 0.1);
  });

  it('walks forward for a stick pushed up, and as fast diagonally as straight', () => {
    const up = stickWalk({ x: 0, y: -1 }, 0.02)!;
    expect(up.forward).toBeCloseTo(1);
    expect(up.side).toBe(0);
    expect(up.distance).toBeCloseTo(WALK_SPEED * 0.02);
    const diagonal = stickWalk({ x: 1, y: -1 }, 0.02)!;
    expect(Math.hypot(diagonal.forward, diagonal.side)).toBeCloseTo(1);
    expect(diagonal.distance).toBeCloseTo(WALK_SPEED * 0.02);
    const right = stickWalk({ x: 1, y: 0 }, 0.02)!;
    expect(right.forward).toBeCloseTo(0);
    expect(right.side).toBeCloseTo(1);
  });

  it('does not leap on a late frame', () => {
    expect(stickWalk({ x: 0, y: -1 }, 2)!.distance).toBeCloseTo(WALK_SPEED * 0.25);
  });
});
