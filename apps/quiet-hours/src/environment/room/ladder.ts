/**
 * The bunk ladder as the parts a hand holds: two rails and the rungs between
 * them, hung on the bunk's aisle side. Layout metres (centres and sizes), the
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
 * Where the ladder is mounted: the plane of its rails and rungs is the plane of
 * the bunk's aisle guard rails (`buildFurniture` puts them at the same x), so
 * the ladder continues the frame's line down to the floor. The rungs sit a
 * little inside the posts' faces; the rails rise past the upper mattress to the
 * guard rail's height: the handhold where the body crosses onto the berth.
 */
export const LADDER_X = ladder.x;
/** Width of one rail across its face: the aisle guard rails end against it. */
export const LADDER_RAIL_WIDTH = 0.06;
const RAIL = { height: 1.8, width: LADDER_RAIL_WIDTH, depth: 0.045 };
const RUNG = { first: 0.28, pitch: 0.31, height: 0.045, depth: 0.05 };

/** Rails first (at `ROOM.bunk.ladder.z`, low z first), then the rungs from the floor up. */
export function ladderParts(): LadderPart[] {
  const parts: LadderPart[] = ladder.z.map((z, index): LadderPart => ({
    name: `ladder:rail:${index}`,
    position: { x: LADDER_X, y: RAIL.height / 2, z },
    size: { x: RAIL.depth, y: RAIL.height, z: RAIL.width },
  }));
  for (let index = 0; index < ladder.rungs; index += 1) {
    parts.push({
      name: `ladder:rung:${index}`,
      position: { x: LADDER_X, y: RUNG.first + index * RUNG.pitch, z: (ladder.z[0] + ladder.z[1]) / 2 },
      size: { x: RUNG.depth, y: RUNG.height, z: ladder.z[1] - ladder.z[0] },
    });
  }
  return parts;
}
