import { BufferAttribute, BufferGeometry, DoubleSide, ExtrudeGeometry, Group, Mesh, Path, Shape } from '@iwsdk/core';
import type { Object3D } from '@iwsdk/core';
import { ROOM, ceilingY, toScene } from '../room-layout.js';
import { GeometryBatch, metreUV, placedBox, surface } from './geometry.js';
import type { RoomMaterials } from './materials.js';

export interface Architecture {
  root: Group; door: Group; sash: Group; curtain: Group;
  curtainPanel: Mesh; curtainGeometries: { low: BufferGeometry; high: BufferGeometry };
  interactions: Record<string, Object3D>;
}

export function buildArchitecture(m: RoomMaterials): Architecture {
  const root = new Group(); root.name = 'room-architecture';
  const { width: w, depth: d, height: h } = ROOM.interior; const t = ROOM.wallThickness;
  const shell = new GeometryBatch();
  shell.box({ x: w / 2, y: -0.035, z: d / 2 }, { x: w + t, y: 0.07, z: d + t }, m.floor, false, 1.7);
  const frontShape = new Shape();
  frontShape.moveTo(-t, -0.03); frontShape.lineTo(w + t, -0.03); frontShape.lineTo(w + t, ROOM.slopes.right.y1); frontShape.lineTo(ROOM.slopes.right.x0, h); frontShape.lineTo(-t, h); frontShape.closePath();
  const doorHole = new Path(); const dx = ROOM.door.openingX;
  doorHole.moveTo(dx[0], -0.01); doorHole.lineTo(dx[0], ROOM.door.height); doorHole.lineTo(dx[1], ROOM.door.height); doorHole.lineTo(dx[1], -0.01); doorHole.closePath(); frontShape.holes.push(doorHole);
  const front = new ExtrudeGeometry(frontShape, { depth: t, bevelEnabled: false }); metreUV(front, 2); shell.add(front, m.plaster, true);
  const backShape = new Shape(); backShape.moveTo(-t, -0.03); backShape.lineTo(w + t, -0.03); backShape.lineTo(w + t, h); backShape.lineTo(-t, h); backShape.closePath();
  const win = ROOM.window; const hole = new Path();
  hole.moveTo(win.openingX[0], win.openingY[0]); hole.lineTo(win.openingX[0], win.openingY[1]); hole.lineTo(win.openingX[1], win.openingY[1]); hole.lineTo(win.openingX[1], win.openingY[0]); hole.closePath(); backShape.holes.push(hole);
  const back = new ExtrudeGeometry(backShape, { depth: t, bevelEnabled: false }); back.translate(0, 0, -d - t); metreUV(back, 2); shell.add(back, m.plaster, true);
  shell.box({ x: -t / 2, y: h / 2, z: d / 2 }, { x: t, y: h, z: d }, m.plaster, true);
  shell.box({ x: w + t / 2, y: ROOM.slopes.right.y1 / 2, z: d / 2 }, { x: t, y: ROOM.slopes.right.y1, z: d }, m.plaster, true);
  // The roof is the lower envelope of two asymmetric planes, not a triangle ornament.
  const { right, soffit } = ROOM.slopes;
  const intersectionX = right.x0 + (soffit.y1 - right.y0) * (right.x1 - right.x0) / (right.y1 - right.y0);
  const xs = [0, right.x0, intersectionX, w], zs = [0, soffit.z0, d];
  for (let x = 0; x < xs.length - 1; x++) for (let z = 0; z < zs.length - 1; z++) {
    const points = [
      { x: xs[x], y: ceilingY(xs[x], zs[z]), z: zs[z] },
      { x: xs[x], y: ceilingY(xs[x], zs[z + 1]), z: zs[z + 1] },
      { x: xs[x + 1], y: ceilingY(xs[x + 1], zs[z + 1]), z: zs[z + 1] },
      { x: xs[x + 1], y: ceilingY(xs[x + 1], zs[z]), z: zs[z] },
    ]; shell.add(surface(points), m.plaster, true);
  }
  root.add(shell.finish('room-shell'));
  const trim = new GeometryBatch();
  for (const x of [dx[0] - 0.028, dx[1] + 0.028]) trim.box({ x, y: ROOM.door.height / 2, z: 0.014 }, { x: 0.055, y: ROOM.door.height + 0.05, z: 0.035 }, m.door);
  trim.box({ x: (dx[0] + dx[1]) / 2, y: ROOM.door.height + 0.026, z: 0.014 }, { x: dx[1] - dx[0] + 0.11, y: 0.052, z: 0.035 }, m.door);
  for (const x of [0.018, w - 0.018]) trim.box({ x, y: 0.045, z: d / 2 }, { x: 0.035, y: 0.09, z: d }, m.wood);
  trim.box({ x: w / 2, y: 0.045, z: d - 0.018 }, { x: w, y: 0.09, z: 0.035 }, m.wood);
  const wy = win.openingY, wx = win.openingX;
  for (const x of [wx[0] + 0.024, wx[1] - 0.024]) trim.box({ x, y: (wy[0] + wy[1]) / 2, z: d + 0.008 }, { x: 0.048, y: wy[1] - wy[0], z: 0.1 }, m.trim);
  for (const y of [wy[0] + 0.025, wy[1] - 0.025]) trim.box({ x: (wx[0] + wx[1]) / 2, y, z: d + 0.008 }, { x: wx[1] - wx[0], y: 0.05, z: 0.1 }, m.trim);
  trim.box({ x: (wx[0] + wx[1]) / 2, y: win.sillY, z: d - 0.045 }, { x: wx[1] - wx[0] + 0.12, y: 0.035, z: 0.22 }, m.trim);
  root.add(trim.finish('room-joinery'));
  // The leaf hangs from the hinge jamb toward the other one, whichever side of the opening that is.
  const door = new Group(); door.name = 'room-door-hinge'; door.position.set(ROOM.door.hingeX, 0, 0.012);
  const leafWidth = dx[1] - dx[0] - 0.008, side = ROOM.door.hingeX === dx[1] ? -1 : 1, lt = ROOM.door.leafThickness;
  const leaf = placedBox('room-door-leaf', { x: side * leafWidth / 2, y: ROOM.door.height / 2, z: 0 }, { x: leafWidth, y: ROOM.door.height - 0.008, z: lt }, m.door); leaf.castShadow = true;
  door.add(leaf);
  // A steel door as in the room: one flat graphite leaf; a long stainless pull plate on its corridor
  // face, and a lever over a key cylinder on each face. The room-side lever is the hold, the mesh a
  // hand or a ray takes. placedBox and the batch both take layout axes, where the room is +z: the
  // hold has to come out on the room's face, in sight of the hand and of its own glow.
  const far = leafWidth - 0.085, rose = lt / 2 + 0.006, grip = lt / 2 + 0.03;
  const lever = { x: 0.13, y: 0.02, z: 0.05 };
  const hardware = new GeometryBatch(), locks = new GeometryBatch();
  hardware.box({ x: side * far, y: 1.38, z: -rose }, { x: 0.034, y: 0.3, z: 0.012 }, m.steel);
  for (const toward of [1, -1]) {
    hardware.box({ x: side * far, y: 1.02, z: toward * rose }, { x: 0.05, y: 0.05, z: 0.012 }, m.steel);
    locks.box({ x: side * far, y: 0.93, z: toward * rose }, { x: 0.028, y: 0.028, z: 0.012 }, m.brass);
  }
  // The corridor-side lever goes with the rest of the hardware: from inside the room nobody takes it.
  hardware.box({ x: side * (far - 0.055), y: 1.02, z: -grip }, lever, m.steel);
  const hold = placedBox('door_handle', { x: side * (far - 0.055), y: 1.02, z: grip }, lever, m.steel);
  door.add(hold);
  door.add(hardware.finish('room-door-hardware')); door.add(locks.finish('room-door-locks')); root.add(door);
  const sash = new Group(); sash.name = 'room-window-sash'; const sp = toScene({ x: wx[0] + 0.05, y: wy[0] + 0.05, z: d }); sash.position.set(sp.x, sp.y, sp.z);
  const sw = wx[1] - wx[0] - 0.1, sh = wy[1] - wy[0] - 0.1;
  const sashBatch = new GeometryBatch();
  for (const x of [0.015, sw - 0.015]) sashBatch.box({ x, y: sh / 2, z: 0 }, { x: 0.03, y: sh, z: 0.035 }, m.trim);
  for (const y of [0.015, sh / 2, sh - 0.015]) sashBatch.box({ x: sw / 2, y, z: 0 }, { x: sw, y: 0.03, z: 0.035 }, m.trim);
  sash.add(sashBatch.finish('room-sash-frame')); sash.add(placedBox('room-glazing', { x: sw / 2, y: sh / 2, z: 0 }, { x: sw - 0.03, y: sh - 0.03, z: 0.003 }, m.glass));
  const latch = placedBox('window_latch', { x: sw / 2, y: 0.018, z: -0.038 }, { x: 0.09, y: 0.018, z: 0.025 }, m.metal); sash.add(latch); root.add(sash);
  const curtain = new Group(); curtain.name = 'room-curtain'; const cp = toScene({ x: ROOM.curtain.x[0], y: ROOM.curtain.railY, z: ROOM.curtain.z }); curtain.position.set(cp.x, cp.y, cp.z);
  const curtainGeometries = {} as { low: BufferGeometry; high: BufferGeometry };
  for (const quality of ['low', 'high'] as const) {
    const fabric = new BufferGeometry(); const positions: number[] = [], uv: number[] = [], indices: number[] = [];
    const segments = quality === 'low' ? 36 : 72, cw = ROOM.curtain.x[1] - ROOM.curtain.x[0];
    for (let i = 0; i <= segments; i++) {
      const x = cw * i / segments, fold = 0.025 * Math.sin(i / segments * Math.PI * 24);
      positions.push(x, 0.028, fold, x, -1.32 + 0.008 * Math.cos(i / segments * 58), fold); uv.push(x / 0.6, 0, x / 0.6, 2.2);
      if (i < segments) { const j = i * 2; indices.push(j, j + 1, j + 2, j + 2, j + 1, j + 3); }
    }
    fabric.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3)); fabric.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2)); fabric.setIndex(indices); fabric.computeVertexNormals();
    curtainGeometries[quality] = fabric;
  }
  m.navy.side = DoubleSide;
  const panel = new Mesh(curtainGeometries.high, m.navy); panel.name = 'room-curtain-folded-panel'; curtain.add(panel); root.add(curtain);
  const pull = placedBox('curtain_pull', { x: ROOM.curtain.x[0] + 0.11, y: 1.3, z: ROOM.curtain.z - 0.025 }, { x: 0.018, y: 0.1, z: 0.018 }, m.trim); root.add(pull);
  // The real sky is the scene-level DomeTexture HDR background; the walls and
  // the corridor shell keep it visible only through the window and door.
  const corridor = new GeometryBatch();
  corridor.box({ x: 1.04, y: -0.035, z: -0.8 }, { x: 1.65, y: 0.06, z: 1.6 }, m.corridor);
  corridor.box({ x: 1.04, y: 1.2, z: -1.6 }, { x: 1.65, y: 2.4, z: 0.08 }, m.corridor);
  root.add(corridor.finish('room-corridor'));
  return { root, door, sash, curtain, curtainPanel: panel, curtainGeometries, interactions: { door_handle: hold, window_latch: latch, curtain_pull: pull } };
}
