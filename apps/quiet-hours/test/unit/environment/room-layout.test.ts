import { describe, expect, it } from 'vitest';
import { COLLIDERS, HUMAN_START, ROOM, ROOM_ORIGIN_SCENE, UPPER_SEATED_ENVELOPE, VIEWPOINTS, ceilingY, exitLimits, layoutToWorld, worldToLayout } from '../../../src/environment/room-layout.js';
import type { ZoneId } from '../../../src/simulation/types.js';

const furniture = COLLIDERS.filter(collider => collider.floor);

describe('habitable room geometry', () => {
  it.each(furniture)('$id fits the room and asymmetric roof', ({ box }) => {
    expect(box.min.x).toBeGreaterThanOrEqual(0);
    expect(box.min.y).toBeGreaterThanOrEqual(0);
    expect(box.min.z).toBeGreaterThanOrEqual(0);
    expect(box.max.x).toBeLessThanOrEqual(ROOM.interior.width);
    expect(box.max.z).toBeLessThanOrEqual(ROOM.interior.depth);
    for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) expect(box.max.y).toBeLessThanOrEqual(ceilingY(x, z));
  });

  it('keeps furniture footprints disjoint', () => {
    for (let i = 0; i < furniture.length; i++) for (let j = i + 1; j < furniture.length; j++) {
      const a = furniture[i].box, b = furniture[j].box;
      const overlapX = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
      const overlapZ = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
      expect(overlapX <= 0 || overlapZ <= 0, `${furniture[i].id} intersects ${furniture[j].id}`).toBe(true);
    }
  });

  it('preserves the 75 cm wardrobe-to-bunk aisle', () => {
    expect(ROOM.bunk.x[0] - ROOM.wardrobe.x[1]).toBeGreaterThanOrEqual(0.75);
  });

  it('places upper seated eyes within the safety envelope and below the roof', () => {
    const eyes = VIEWPOINTS.find(view => view.id === 'upper_bed')!.eyes;
    expect(eyes.x).toBeGreaterThanOrEqual(UPPER_SEATED_ENVELOPE.x[0]);
    expect(eyes.x).toBeLessThanOrEqual(UPPER_SEATED_ENVELOPE.x[1]);
    expect(eyes.z).toBeGreaterThanOrEqual(UPPER_SEATED_ENVELOPE.z[0]);
    expect(eyes.z).toBeLessThanOrEqual(UPPER_SEATED_ENVELOPE.z[1]);
    expect(eyes.y).toBeGreaterThanOrEqual(UPPER_SEATED_ENVELOPE.eyesYMin);
    expect(eyes.y).toBeLessThan(ceilingY(eyes.x, eyes.z) - UPPER_SEATED_ENVELOPE.ceilingMargin);
  });

  it('keeps the tracked origin clear at the human entrance', () => {
    const start = { x: HUMAN_START.x, y: 0, z: HUMAN_START.z };
    expect(layoutToWorld(start)).toEqual({ x: 0, y: 0, z: 0 });
    expect(worldToLayout({ x: 0, y: 0, z: 0 })).toEqual(start);
    expect(ROOM_ORIGIN_SCENE.y).toBe(0);
    for (const { box } of furniture) expect(start.x < box.min.x || start.x > box.max.x || start.z < box.min.z || start.z > box.max.z).toBe(true);
  });

  it('says how big a body can be and still get down from every berth', () => {
    // Only the ladder to the upper berth is narrower than a climb and lower than a body may grow.
    expect(exitLimits('upper_bed')).toEqual({ radius: 0.26, height: 0.7 });
    for (const zone of ['lower_bed', 'far_bed', 'window_zone', 'floor_zone_01', 'floor_zone_02', 'entrance_zone']) {
      expect(exitLimits(zone as ZoneId), zone).toEqual({ radius: 0.3, height: Infinity });
    }
  });
});
