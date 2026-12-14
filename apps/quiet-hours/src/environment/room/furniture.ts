import { Group, Mesh } from '@iwsdk/core';
import { ROOM } from '../room-layout.js';
import { GeometryBatch, partBoxGeometry } from './geometry.js';
import { LADDER_RAIL_WIDTH, ladderParts } from './ladder.js';
import type { RoomMaterials } from './materials.js';

/** `ladder` holds the rails and rungs as separate parentless meshes (room-local), so that a hand can hold each: the rest merges into single draws. */
export function buildFurniture(m: RoomMaterials): { root: Group; ladder: Mesh[] } {
  const root = new Group(); root.name = 'room-furniture';
  const b = ROOM.bunk, far = ROOM.farBed;
  const bunk = new GeometryBatch();
  const centerX = (b.x[0] + b.x[1]) / 2, centerZ = (b.z[0] + b.z[1]) / 2;
  for (const x of [b.x[0] + b.postSize / 2, b.x[1] - b.postSize / 2]) {
    for (const z of [b.z[0] + b.postSize / 2, b.z[1] - b.postSize / 2]) {
      bunk.box({ x, y: 0.93, z }, { x: b.postSize, y: 1.86, z: b.postSize }, m.wood, true);
    }
    for (const y of [b.lowerMattressY, b.upperMattressY]) {
      bunk.box({ x, y: y - b.frameThickness / 2, z: centerZ }, { x: b.postSize - 0.006, y: b.frameThickness, z: b.z[1] - b.z[0] }, m.wood, true);
    }
  }
  // Boards that pass through a post sit 3 mm inside its faces: flush faces share one plane and
  // shimmer against each other where they overlap, which reads as flicker along every joint.
  for (const y of [b.lowerMattressY, b.upperMattressY]) {
    for (const z of [b.z[0] + 0.035, b.z[1] - 0.035]) bunk.box({ x: centerX, y: y - 0.06, z }, { x: b.x[1] - b.x[0], y: 0.12, z: 0.064 }, m.wood, true);
    // Slats sit 10 mm under the simulation's mattress Y and stop under the flat top of the
    // mattress (its edge inset plus its round-over): the linen curves below that plane near
    // its edges, and a slat at the plane shows through it or shimmers against it at depth precision.
    for (let i = 0; i < 13; i++) bunk.box({ x: centerX, y: y - 0.026, z: b.z[0] + 0.1 + i * (b.z[1] - b.z[0] - 0.2) / 12 }, { x: b.x[1] - b.x[0] - 2 * (b.postSize + 0.044), y: 0.032, z: 0.085 }, m.wood);
  }
  for (const y of [b.railY, b.railY - 0.15]) {
    // The aisle rails run up to the ladder and on from it to the far post: its rails are their continuation.
    const aisleFrom = b.z[0] + 0.0575, aisleTo = ROOM.bunk.ladder.z[0] - LADDER_RAIL_WIDTH / 2;
    const stubFrom = ROOM.bunk.ladder.z[1] + LADDER_RAIL_WIDTH / 2, stubTo = b.z[1] - 0.0575;
    bunk.box({ x: b.x[0] + 0.035, y, z: (stubFrom + stubTo) / 2 }, { x: 0.045, y: 0.07, z: stubTo - stubFrom }, m.wood, true);
    bunk.box({ x: b.x[0] + 0.035, y, z: (aisleFrom + aisleTo) / 2 }, { x: 0.045, y: 0.07, z: aisleTo - aisleFrom }, m.wood, true);
    bunk.box({ x: b.x[1] - 0.035, y, z: centerZ }, { x: 0.045, y: 0.07, z: b.z[1] - b.z[0] - 0.08 }, m.wood, true);
    for (const z of [b.z[0] + 0.035, b.z[1] - 0.035]) bunk.box({ x: centerX, y, z }, { x: b.x[1] - b.x[0] - 0.1, y: 0.07, z: 0.045 }, m.wood, true);
  }
  // Each ladder part stays its own named mesh instead of merging into the
  // batch: the interaction layer makes every rail and rung a separate hold.
  const ladder = ladderParts().map((part) => {
    const mesh = new Mesh(partBoxGeometry(part.position, part.size), m.wood);
    mesh.name = part.name;
    mesh.castShadow = true; mesh.receiveShadow = true;
    return mesh;
  });
  root.add(bunk.finish('room-bunk'));
  const bed = new GeometryBatch();
  const fx = (far.x[0] + far.x[1]) / 2, fz = (far.z[0] + far.z[1]) / 2;
  for (const x of [far.x[0] + 0.035, far.x[1] - 0.035]) {
    for (const z of [far.z[0] + 0.035, far.z[1] - 0.035]) bed.box({ x, y: 0.22, z }, { x: 0.07, y: 0.44, z: 0.07 }, m.wood, true);
    bed.box({ x, y: 0.36, z: fz }, { x: 0.064, y: 0.15, z: far.z[1] - far.z[0] }, m.wood, true);
  }
  for (const z of [far.z[0] + 0.025, far.z[1] - 0.025]) bed.box({ x: fx, y: 0.36, z }, { x: far.x[1] - far.x[0], y: 0.16, z: 0.044 }, m.wood, true);
  for (let i = 0; i < 15; i++) bed.box({ x: far.x[0] + 0.08 + i * (far.x[1] - far.x[0] - 0.16) / 14, y: far.mattressY - 0.026, z: fz }, { x: 0.075, y: 0.032, z: far.z[1] - far.z[0] - 0.1 }, m.wood);
  root.add(bed.finish('room-cross-bed'));
  const cabinet = new GeometryBatch(); const w = ROOM.wardrobe;
  const wx = (w.x[0] + w.x[1]) / 2, wz = (w.z[0] + w.z[1]) / 2;
  cabinet.box({ x: wx, y: w.plinthHeight / 2, z: wz }, { x: w.x[1] - w.x[0] - 0.03, y: w.plinthHeight, z: w.z[1] - w.z[0] - 0.035 }, m.black, true);
  cabinet.box({ x: wx - 0.014, y: w.height / 2, z: wz }, { x: w.x[1] - w.x[0] - 0.028, y: w.height - 0.04, z: w.z[1] - w.z[0] }, m.wood, true);
  for (let door = 0; door < 2; door++) {
    const z = w.z[0] + 0.205 + door * 0.395;
    cabinet.box({ x: w.x[1] - 0.02, y: 0.97, z }, { x: 0.016, y: 1.68, z: 0.375 }, m.wood, true);
    for (const y of [0.61, 1.37]) cabinet.box({ x: w.x[1] - 0.009, y, z }, { x: 0.012, y: 0.62, z: 0.29 }, m.wood);
    cabinet.box({ x: w.x[1] - 0.005, y: 0.99, z: wz + (door === 0 ? -0.035 : 0.035) }, { x: 0.01, y: 0.12, z: 0.014 }, m.metal);
  }
  root.add(cabinet.finish('room-wardrobe'));
  const stands = new GeometryBatch();
  for (const s of [ROOM.nightstandA, ROOM.nightstandB]) {
    const x = (s.x[0] + s.x[1]) / 2, z = (s.z[0] + s.z[1]) / 2;
    stands.box({ x, y: s.height - 0.018, z }, { x: s.x[1] - s.x[0], y: 0.036, z: s.z[1] - s.z[0] }, m.wood, true);
    for (const sideZ of [s.z[0] + 0.014, s.z[1] - 0.014]) stands.box({ x, y: (s.height - 0.013) / 2, z: sideZ }, { x: s.x[1] - s.x[0], y: s.height - 0.063, z: 0.028 }, m.wood, true);
    stands.box({ x: s.x[0] + 0.012, y: s.height / 2, z }, { x: 0.024, y: s.height - 0.05, z: s.z[1] - s.z[0] }, m.wood);
    stands.box({ x, y: s.openShelf ? 0.16 : 0.08, z }, { x: s.x[1] - s.x[0], y: 0.026, z: s.z[1] - s.z[0] }, m.wood);
    if (!s.openShelf) {
      stands.box({ x: s.x[1] - 0.012, y: 0.32, z }, { x: 0.024, y: 0.42, z: s.z[1] - s.z[0] - 0.05 }, m.wood, true);
      stands.box({ x: s.x[1] + 0.01, y: 0.42, z }, { x: 0.014, y: 0.013, z: 0.09 }, m.metal);
    }
  }
  root.add(stands.finish('room-nightstands'));
  return { root, ladder };
}
