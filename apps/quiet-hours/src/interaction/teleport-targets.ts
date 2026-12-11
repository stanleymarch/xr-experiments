import { ZONES, rectCenter } from '../environment/room-layout.js';
import { bodyFits, zoneOccupancy } from '../simulation/spatial.js';
import { HUMAN_ACTOR_ID } from '../simulation/types.js';
import type { Vec3, WorldState } from '../simulation/types.js';

export const TELEPORT_TARGETS = ZONES.filter((zone) => zone.kind === 'floor').map((zone) => ({
  zoneId: zone.id, position: zone.stand ?? rectCenter(zone.rect, 0),
}));
export function teleportTarget(state: WorldState, zoneId: string, eyesY = 1.6): { position: Vec3; blocked: boolean } | null {
  const target = TELEPORT_TARGETS.find((item) => item.zoneId === zoneId);
  if (!target) return null;
  const occupancy = zoneOccupancy(state, zoneId);
  const reason = bodyFits(state, { actorId: HUMAN_ACTOR_ID, zoneId, position: target.position }, { x: 0.3, y: eyesY, z: 0.3 });
  return { position: target.position, blocked: occupancy.used >= occupancy.capacity || reason !== null };
}
