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
 * bunk's aisle rails (`buildFurniture` puts them at the same x). As on the
 * room's own bunk, the upright rises from the floor to the top of the guard
 * rail, and both aisle rails stop at it (`aisleRailSpans`); the foot post is
 * the other side. Over the ladder, between the two, the bunk is open from the
 * mattress up: that is the way onto it.
 */
export const LADDER_X = ladder.x;
/** The upright by the aisle: the rail stock, as wide as the climb footprint allows (`interaction/climb.ts`). */
const UPRIGHT = { height: ROOM.bunk.railY + 0.035, width: 0.06, depth: 0.05 };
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

/**
 * The upper berth's two aisle-side rails, the mattress-level one and the guard
 * rail above it, as the furniture builds them: each from the head end to the
 * ladder's upright, at which it stops. Over the ladder, between the upright and
 * the foot post, nothing crosses from the mattress up: that is the way onto the
 * berth, as on the room's own bunk. Like the boards, each rail stops 3 mm short
 * of the upright: no two faces share a plane, so no joint shimmers.
 */
const JOINT_GAP = 0.003;
export function aisleRailSpans(): Array<{ y: number; z: [number, number] }> {
  const bunk = ROOM.bunk;
  const from = bunk.z[0] + 0.0575;
  const to = ladder.z[0] - UPRIGHT.width / 2 - JOINT_GAP;
  return [bunk.railY, bunk.railY - 0.15].map((y) => ({ y, z: [from, to] as [number, number] }));
}
