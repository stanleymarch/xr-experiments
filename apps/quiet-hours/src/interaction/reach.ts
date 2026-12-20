import { ANCHORS, storageHandle } from '../environment/room-layout.js';
import { humanCanReach } from '../simulation/spatial.js';
import type { Vec3, WorldState } from '../simulation/types.js';

export function canReachPoint(state: WorldState, origin: Vec3 | null, point: Vec3): boolean {
  return origin !== null && humanCanReach(state, origin, point);
}
export function canReachAnchor(state: WorldState, origin: Vec3 | null, anchorId: string): boolean {
  const anchor = ANCHORS.find((item) => item.id === anchorId);
  if (!anchor || origin === null) return false;
  // The wardrobe's handles travel with its leaves: once open, the hand takes the leaf beside the
  // visitor, the same handle the simulation judges a change by (SET_STORAGE).
  const point = anchor.control === 'wardrobe' ? storageHandle('wardrobe', state.controls, origin) : anchor.position;
  return humanCanReach(state, origin, point);
}
