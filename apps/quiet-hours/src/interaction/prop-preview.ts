import { PROP_SURFACES, rectContains } from '../environment/room-layout.js';
import { isValidPropPosition } from '../simulation/spatial.js';
import type { Vec3, WorldState } from '../simulation/types.js';

/** Snap only the support height, never move an invalid XZ onto a valid surface. */
export function restingPreview(state: WorldState, point: Vec3, size: number, propId: string): { position: Vec3; valid: boolean } {
  let nearestY = point.y;
  let distance = Infinity;
  for (const surface of PROP_SURFACES) {
    if (!rectContains(surface.rect, point.x, point.z)) continue;
    const y = surface.y + size / 2;
    const d = Math.abs(y - point.y);
    if (d < distance) { distance = d; nearestY = y; }
  }
  const position = { x: point.x, y: nearestY, z: point.z };
  return { position, valid: isValidPropPosition(state, position, size, propId) };
}
