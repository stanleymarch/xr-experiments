/**
 * The bunk ladder as the parts a hand holds: two rails and the rungs between
 * them, on the bunk's door-end foot. Layout metres (centres and sizes), the
 * same numbers the furniture builds from, so the climb volume, the tests and
 * the meshes cannot drift apart. Pure data, no Three.
 */
import { ROOM } from '../room-layout.js';
import type { Vec3 } from '../../simulation/types.js';

export interface LadderPart {
  name: string;
  /** Part centre in layout metres. */
  position: Vec3;
  size: Vec3;
}

const ladder = ROOM.bunk.ladder;
/**
 * Where the ladder is mounted. The 0.14 m mattresses (soft goods) start at
 * `ROOM.bunk.z[0] + 0.109`, so rails on the authored plane would pierce their
 * foot: `mountOffsetZ` sets the ladder against the foot rail instead.
 */
export const LADDER_Z = ladder.z + ladder.mountOffsetZ;
const RAIL = { height: 1.54, width: 0.045, depth: 0.055 };
const RUNG = { first: 0.28, pitch: 0.31, height: 0.045, depth: 0.065 };

/** Rails first (at `ROOM.bunk.ladder.x`, low x first), then the rungs from the floor up. */
export function ladderParts(): LadderPart[] {
  const parts: LadderPart[] = ladder.x.map((x, index): LadderPart => ({
    name: `ladder:rail:${index}`,
    position: { x, y: RAIL.height / 2, z: LADDER_Z },
    size: { x: RAIL.width, y: RAIL.height, z: RAIL.depth },
  }));
  for (let index = 0; index < ladder.rungs; index += 1) {
    parts.push({
      name: `ladder:rung:${index}`,
      position: { x: (ladder.x[0] + ladder.x[1]) / 2, y: RUNG.first + index * RUNG.pitch, z: LADDER_Z },
      size: { x: ladder.x[1] - ladder.x[0], y: RUNG.height, z: RUNG.depth },
    });
  }
  return parts;
}
