import { COLLIDERS } from '../environment/room-layout.js';
import { pointBoxDistance } from '../simulation/spatial.js';
import type { Vec3 } from '../simulation/types.js';

/** Desktop walking pace. Meta's comfort ceiling for smooth locomotion without a vignette is 1.4 m/s. */
export const DESKTOP_WALK_SPEED = 1.2;
/** The visitor's body as a circle on the floor; the entrance start lies 0.18 m from the door wall. */
export const HUMAN_BODY_RADIUS = 0.17;
/** The body is tested at this height: below the top of every piece of furniture. */
const TEST_HEIGHT = 0.25;
const EPS = 1e-6;

type FloorPoint = Pick<Vec3, 'x' | 'z'>;

/** Distance from a floor point to the nearest wall or piece of furniture, in metres. */
export function clearance(point: FloorPoint): number {
  const probe = { x: point.x, y: TEST_HEIGHT, z: point.z };
  return Math.min(...COLLIDERS.map((collider) => pointBoxDistance(probe, collider.box)));
}

/** True when the visitor's body fits centred at a layout point. */
export function humanFits(point: FloorPoint): boolean {
  return clearance(point) >= HUMAN_BODY_RADIUS - EPS;
}

/**
 * One step of desktop walking in layout metres, decided by the room's own
 * geometry (walls and furniture of the layout). Each axis moves on its own, so
 * the body slides along what it cannot pass instead of stopping dead. A point
 * that is already tighter than the body (a viewpoint placed close to
 * furniture) may still move away, never further in.
 */
export function walkStep(from: FloorPoint, dx: number, dz: number): FloorPoint {
  // The test looks at where a step ends, so a long step could jump across a
  // thin wall: no sub-step is longer than this (the 0.12 m wall plus the body
  // radius is the narrowest thing to get past).
  const MAX_SUB_STEP = 0.1;
  const count = Math.max(1, Math.ceil(Math.hypot(dx, dz) / MAX_SUB_STEP));
  let point = from;
  for (let index = 0; index < count; index += 1) point = singleStep(point, dx / count, dz / count);
  return point;
}

function singleStep(from: FloorPoint, dx: number, dz: number): FloorPoint {
  let { x, z } = from;
  let room = clearance(from);
  const attempt = (nextX: number, nextZ: number): boolean => {
    const next = clearance({ x: nextX, z: nextZ });
    if (next < HUMAN_BODY_RADIUS - EPS && next < room - EPS) return false;
    x = nextX; z = nextZ; room = next;
    return true;
  };
  if (dx !== 0) attempt(x + dx, z);
  if (dz !== 0) attempt(x, z + dz);
  return { x, z };
}
