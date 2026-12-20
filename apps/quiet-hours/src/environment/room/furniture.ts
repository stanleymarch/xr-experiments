import { Group, Mesh } from '@iwsdk/core';
import { ROOM, STORAGE, toScene } from '../room-layout.js';
import { GeometryBatch, partBoxGeometry, placedBox } from './geometry.js';
import { ladderParts } from './ladder.js';
import type { RoomMaterials } from './materials.js';
import type { Vec3 } from '../../simulation/types.js';
export type StorageHandle = 'wardrobe_handle' | 'drawer_a_handle' | 'drawer_b_handle';

/**
 * `ladder` holds the rails and rungs as separate parentless meshes (room-local), so that a hand can hold each: the rest merges into single draws.
 * `leaves` and `drawers` are the moving parts of the shared storage, pivoted at their hinges; `handles` are the meshes a hand or a ray takes.
 */
export function buildFurniture(m: RoomMaterials): {
  root: Group; ladder: Mesh[]; leaves: Group[]; drawers: Group[]; handles: Record<StorageHandle, Mesh>;
} {
  const root = new Group(); root.name = 'room-furniture';
  const b = ROOM.bunk, far = ROOM.farBed;
  const bunk = new GeometryBatch();
  const centerX = (b.x[0] + b.x[1]) / 2, centerZ = (b.z[0] + b.z[1]) / 2;
  for (const x of [b.x[0] + b.postSize / 2, b.x[1] - b.postSize / 2]) {
    for (const z of [b.z[0] + b.postSize / 2, b.z[1] - b.postSize / 2]) {
      // The aisle-side foot post is the ladder's far upright: it is built with the ladder, as its own hold.
      if (x < centerX && z > centerZ) continue;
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
  const mattressRail = b.railY - 0.15;
  // The guard rail runs the whole length on both sides: over the ladder it is the handhold at the top.
  for (const x of [b.x[0] + 0.035, b.x[1] - 0.035]) bunk.box({ x, y: b.railY, z: centerZ }, { x: 0.045, y: 0.07, z: b.z[1] - b.z[0] - 0.08 }, m.wood, true);
  // The mattress-level rail stops at the ladder's upright on the aisle: between the upright and the
  // foot post the bunk is open, and that is the way up. On the wall side it runs the whole length.
  const mattressFrom = b.z[0] + 0.0575;
  const aisleTo = ROOM.bunk.ladder.z[0] - 0.03;
  bunk.box({ x: b.x[0] + 0.035, y: mattressRail, z: (mattressFrom + aisleTo) / 2 }, { x: 0.045, y: 0.07, z: aisleTo - mattressFrom }, m.wood, true);
  bunk.box({ x: b.x[1] - 0.035, y: mattressRail, z: centerZ }, { x: 0.045, y: 0.07, z: b.z[1] - b.z[0] - 0.08 }, m.wood, true);
  for (const z of [b.z[0] + 0.035, b.z[1] - 0.035]) {
    bunk.box({ x: centerX, y: b.railY, z }, { x: b.x[1] - b.x[0] - 0.1, y: 0.07, z: 0.045 }, m.wood, true);
    bunk.box({ x: centerX, y: mattressRail, z }, { x: b.x[1] - b.x[0] - 0.1, y: 0.07, z: 0.045 }, m.wood, true);
    // Slats between the two rails, as on the room's bunk: they sit 3 mm short of each rail's face.
    for (let x = b.x[0] + 0.1; x <= b.x[1] - 0.1; x += 0.11) bunk.box({ x, y: (mattressRail + b.railY) / 2, z }, { x: 0.022, y: 0.074, z: 0.028 }, m.wood, true);
  }
  // Each ladder part stays its own named mesh instead of merging into the
  // batch: the interaction layer makes every upright and tread a separate hold.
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
  // The wardrobe is a carcass with an open front: two leaves hang on its outer Z ends (STORAGE) and swing into the aisle.
  const cabinet = new GeometryBatch(); const w = ROOM.wardrobe, store = STORAGE.wardrobe;
  const wx = (w.x[0] + w.x[1]) / 2, wz = (w.z[0] + w.z[1]) / 2;
  const innerX = { x0: w.x[0] + 0.014, x1: w.x[1] - 0.03 }, innerZ = { z0: w.z[0] + 0.0175, z1: w.z[1] - 0.0175 };
  const across = (range: { x0: number; x1: number }) => (range.x0 + range.x1) / 2, depth = (range: { x0: number; x1: number }) => range.x1 - range.x0;
  cabinet.box({ x: wx, y: w.plinthHeight / 2, z: wz }, { x: w.x[1] - w.x[0] - 0.03, y: w.plinthHeight, z: w.z[1] - w.z[0] - 0.035 }, m.black, true);
  cabinet.box({ x: w.x[0] + 0.007, y: w.height / 2, z: wz }, { x: 0.014, y: w.height - 0.04, z: w.z[1] - w.z[0] }, m.wood, true);
  for (const z of [w.z[0] + 0.00875, w.z[1] - 0.00875]) cabinet.box({ x: across(innerX), y: w.height / 2, z }, { x: depth(innerX), y: w.height - 0.04, z: 0.0175 }, m.wood, true);
  for (const y of [w.height - 0.007, w.plinthHeight + 0.014]) cabinet.box({ x: across(innerX), y, z: wz }, { x: depth(innerX), y: 0.014, z: innerZ.z1 - innerZ.z0 }, m.wood, true);
  cabinet.box({ x: across(innerX) - 0.012, y: 0.95, z: wz }, { x: depth(innerX) - 0.024, y: 0.014, z: innerZ.z1 - innerZ.z0 - 0.01 }, m.wood);
  cabinet.box({ x: across(innerX) - 0.012, y: 1.7, z: wz }, { x: 0.012, y: 0.012, z: innerZ.z1 - innerZ.z0 - 0.02 }, m.metal);
  root.add(cabinet.finish('room-wardrobe'));
  const leaves = store.leaves.map((leaf, index): Group => {
    const batch = new GeometryBatch();
    // Positions are offsets from the hinge, in layout axes; the group carries the hinge and the swing.
    const at = (dx: number, y: number, along: number): Vec3 => ({ x: dx, y, z: leaf.toward * along });
    batch.box(at(0, (store.y[0] + store.y[1]) / 2, store.leafDepth / 2), { x: store.leafThickness, y: store.y[1] - store.y[0], z: store.leafDepth }, m.wood, true);
    for (const y of [0.61, 1.37]) batch.box(at(0.011, y, store.leafDepth / 2), { x: 0.012, y: 0.62, z: 0.29 }, m.wood);
    const group = batch.finish(`room-wardrobe-leaf-${index}`);
    const hinge = toScene({ x: w.x[1] - 0.02, y: 0, z: leaf.hingeZ });
    group.position.set(hinge.x, hinge.y, hinge.z);
    group.add(placedBox('wardrobe_handle', at(0.02, store.handleY, store.leafDepth - store.handleInset), { x: 0.01, y: 0.12, z: 0.014 }, m.metal));
    root.add(group);
    return group;
  });
  const stands = new GeometryBatch();
  for (const s of [ROOM.nightstandA, ROOM.nightstandB]) {
    const x = (s.x[0] + s.x[1]) / 2, z = (s.z[0] + s.z[1]) / 2;
    stands.box({ x, y: s.height - 0.018, z }, { x: s.x[1] - s.x[0], y: 0.036, z: s.z[1] - s.z[0] }, m.wood, true);
    for (const sideZ of [s.z[0] + 0.014, s.z[1] - 0.014]) stands.box({ x, y: (s.height - 0.013) / 2, z: sideZ }, { x: s.x[1] - s.x[0], y: s.height - 0.063, z: 0.028 }, m.wood, true);
    stands.box({ x: s.x[0] + 0.012, y: s.height / 2, z }, { x: 0.024, y: s.height - 0.05, z: s.z[1] - s.z[0] }, m.wood);
    stands.box({ x, y: 0.08, z }, { x: s.x[1] - s.x[0], y: 0.026, z: s.z[1] - s.z[0] }, m.wood);
  }
  root.add(stands.finish('room-nightstands'));
  // One drawer under each nightstand top: the front, and the box a pulled-out drawer shows.
  const drawers = ([ROOM.nightstandA, ROOM.nightstandB] as const).map((s, index): Group => {
    const z = (s.z[0] + s.z[1]) / 2, drawer = STORAGE.drawer;
    const batch = new GeometryBatch();
    batch.box({ x: s.x[1] - drawer.front.thickness / 2, y: (drawer.front.y[0] + drawer.front.y[1]) / 2, z }, { x: drawer.front.thickness, y: drawer.front.y[1] - drawer.front.y[0], z: s.z[1] - s.z[0] - 0.05 }, m.wood, true);
    const boxX0 = s.x[1] - drawer.front.thickness - drawer.boxDepth, boxX1 = s.x[1] - drawer.front.thickness;
    const boxZ = s.z[1] - s.z[0] - 0.11, boxY = drawer.front.y[0] + 0.085;
    batch.box({ x: (boxX0 + boxX1) / 2, y: drawer.front.y[0] + 0.012, z }, { x: boxX1 - boxX0, y: 0.012, z: boxZ }, m.wood);
    batch.box({ x: boxX0 + 0.006, y: boxY, z }, { x: 0.012, y: 0.15, z: boxZ }, m.wood);
    for (const sideZ of [z - boxZ / 2 + 0.006, z + boxZ / 2 - 0.006]) batch.box({ x: (boxX0 + boxX1) / 2, y: boxY, z: sideZ }, { x: boxX1 - boxX0, y: 0.15, z: 0.012 }, m.wood);
    const group = batch.finish(`room-drawer-${index}`);
    group.add(placedBox(`drawer_${index === 0 ? 'a' : 'b'}_handle`, { x: s.x[1] + 0.01, y: 0.42, z }, { x: 0.014, y: 0.013, z: 0.09 }, m.metal));
    root.add(group);
    return group;
  });
  const handle = (group: Group, name: StorageHandle): Mesh => {
    const mesh = group.children.find((child): child is Mesh => child instanceof Mesh && child.name === name);
    if (!mesh) throw new Error(`Storage handle not built: ${name}`);
    return mesh;
  };
  return {
    root, ladder, leaves, drawers,
    handles: { wardrobe_handle: handle(leaves[0], 'wardrobe_handle'), drawer_a_handle: handle(drawers[0], 'drawer_a_handle'), drawer_b_handle: handle(drawers[1], 'drawer_b_handle') },
  };
}
