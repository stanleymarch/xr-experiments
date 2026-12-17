/**
 * The bunk ladder as the parts a hand holds: two uprights and the flat treads
 * between them, hung on the bunk's aisle side by its foot. Layout metres
 * (centres and sizes), the same numbers the furniture builds from, so the
 * climb volume, the tests and the meshes cannot drift apart. Pure data, no Three.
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
 * Where the ladder is mounted: the plane of its uprights is the plane of the
 * bunk's aisle guard rails (`buildFurniture` puts them at the same x), so the
 * ladder hangs on the frame. The uprights rise from the floor to the top of the
 * mattress-level rail, and the guard rail above stays whole: as on the room's
 * own bunk, the top of the ladder is the frame the climber steps onto.
 */
export const LADDER_X = ladder.x;
// An upright is 60 mm wide: the climb footprint (`interaction/climb.ts`) is the ladder's span grown by exactly its half-width.
const RAIL = { height: ROOM.bunk.railY - 0.15 + 0.035, width: 0.06, depth: 0.05 };
const TREAD = { first: 0.28, pitch: 0.34, height: 0.03, reach: 0.1 };

/** Uprights first (at `ROOM.bunk.ladder.z`, low z first), then the treads from the floor up. */
export function ladderParts(): LadderPart[] {
  const parts: LadderPart[] = ladder.z.map((z, index): LadderPart => ({
    name: `ladder:rail:${index}`,
    position: { x: LADDER_X, y: RAIL.height / 2, z },
    size: { x: RAIL.depth, y: RAIL.height, z: RAIL.width },
  }));
  // A tread starts `reach` out in the aisle and ends 3 mm short of the uprights' inner face; its
  // ends stop 3 mm short of them too: no two faces share a plane, so no joint shimmers.
  const depth = TREAD.reach + RAIL.depth - 0.003;
  for (let index = 0; index < ladder.rungs; index += 1) {
    parts.push({
      name: `ladder:rung:${index}`,
      position: { x: LADDER_X + RAIL.depth / 2 - 0.003 - depth / 2, y: TREAD.first + index * TREAD.pitch, z: (ladder.z[0] + ladder.z[1]) / 2 },
      size: { x: depth, y: TREAD.height, z: ladder.z[1] - ladder.z[0] - RAIL.width - 0.006 },
    });
  }
  return parts;
}
