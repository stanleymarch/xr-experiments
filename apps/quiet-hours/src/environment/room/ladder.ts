/**
 * The bunk ladder as the parts a hand holds: the upright by the aisle, the
 * bunk's foot post that is the ladder's far side, and the flat boards between
 * them, hung on the bunk's aisle side by its foot. Layout metres (centres and
 * sizes), the same numbers the furniture builds from, so the climb volume,
 * the tests and the meshes cannot drift apart. Pure data, no Three.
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
 * Where the ladder is mounted: the plane of its upright is the plane of the
 * bunk's aisle guard rails (`buildFurniture` puts them at the same x). The
 * upright rises from the floor to the top of the mattress-level rail, which
 * stops at it; the foot post is the other side; the guard rail above runs on
 * across, as on the room's own bunk: the top of the ladder is the frame the
 * climber steps onto.
 */
export const LADDER_X = ladder.x;
/** The upright by the aisle: the rail stock, as wide as the climb footprint allows (`interaction/climb.ts`). */
const UPRIGHT = { height: ROOM.bunk.railY - 0.15 + 0.035, width: 0.06, depth: 0.05 };
/** The bunk's aisle-side foot post, built here as the ladder's far upright: the post's own size and height. */
const POST = { height: 1.86, size: ROOM.bunk.postSize };
const TREAD = { first: 0.3, pitch: 0.3, height: 0.03, reach: 0.1 };

/** The upright first (at `ROOM.bunk.ladder.z[0]`), then the foot post that is the far side (`z[1]`, toward the window), then the boards from the floor up. */
export function ladderParts(): LadderPart[] {
  const parts: LadderPart[] = [
    {
      name: 'ladder:rail:0',
      position: { x: LADDER_X, y: UPRIGHT.height / 2, z: ladder.z[0] },
      size: { x: UPRIGHT.depth, y: UPRIGHT.height, z: UPRIGHT.width },
    },
    {
      name: 'ladder:rail:1',
      position: { x: LADDER_X, y: POST.height / 2, z: ladder.z[1] },
      size: { x: POST.size, y: POST.height, z: POST.size },
    },
  ];
  // A board starts `reach` out in the aisle and ends 3 mm short of the post's outer face; its ends
  // stop 3 mm short of the upright and of the post: no two faces share a plane, so no joint shimmers.
  const from = { x: LADDER_X - UPRIGHT.depth / 2 - TREAD.reach, z: ladder.z[0] + UPRIGHT.width / 2 + 0.003 };
  const to = { x: LADDER_X + POST.size / 2 - 0.003, z: ladder.z[1] - POST.size / 2 - 0.003 };
  for (let index = 0; index < ladder.rungs; index += 1) {
    parts.push({
      name: `ladder:rung:${index}`,
      position: { x: (from.x + to.x) / 2, y: TREAD.first + index * TREAD.pitch, z: (from.z + to.z) / 2 },
      size: { x: to.x - from.x, y: TREAD.height, z: to.z - from.z },
    });
  }
  return parts;
}
