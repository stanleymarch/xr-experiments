import { VIEWPOINTS } from '../environment/room-layout.js';
import type { ViewpointDef } from '../environment/room-layout.js';
import type { Vec3 } from '../simulation/types.js';

export type ViewpointId = 'floor_standing' | 'floor_seated' | 'door' | 'ladder' | 'nightstands' | 'lower_bed' | 'window_bed' | 'upper_bed';
export function viewpoint(id: ViewpointId): ViewpointDef {
  return VIEWPOINTS.find((item) => item.id === id)!;
}
/** Translate the origin once; preserve all tracked rotation and local pose. */
export function eyeTranslation(currentEyes: Vec3, targetEyes: Vec3): Vec3 {
  return { x: targetEyes.x - currentEyes.x, y: targetEyes.y - currentEyes.y, z: targetEyes.z - currentEyes.z };
}
