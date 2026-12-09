import { ANCHORS } from '../environment/room-layout.js';
import { humanCanReach } from '../simulation/spatial.js';
import type { Vec3, WorldState } from '../simulation/types.js';

export function canReachPoint(state: WorldState, origin: Vec3 | null, point: Vec3): boolean {
  return origin !== null && humanCanReach(state, origin, point);
}
export function canReachAnchor(state: WorldState, origin: Vec3 | null, anchorId: string): boolean {
  const anchor = ANCHORS.find((item) => item.id === anchorId);
  return anchor !== undefined && canReachPoint(state, origin, anchor.position);
}
