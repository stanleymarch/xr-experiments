import { AssetManager, BoxGeometry, CatmullRomCurve3, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, SphereGeometry, TorusGeometry, TubeGeometry, Vector3 } from '@iwsdk/core';
import type { Object3D } from '@iwsdk/core';
import { ROOM, toScene } from '../room-layout.js';
import { GeometryBatch, placedBox } from './geometry.js';
import type { RoomMaterials } from './materials.js';

/** These critical GLBs must be loaded by World.create before creating the view. */
export const ROOM_MODEL_IDS = ['room-laptop', 'room-bottle', 'room-cup', 'room-lamp-cage', 'room-charger'] as const;
export interface Fixtures { root: Group; lid: Group; screen: Mesh; rocker: Mesh; interactions: Record<string, Object3D>; detail: Group }
/** Rocker tilt about its horizontal axis (radians): lamp off presses the lower half in, lamp on the upper. */
export const ROCKER_TILT = { off: -0.2, on: 0.2 } as const;

export function buildFixtures(m: RoomMaterials): Fixtures {
  const root = new Group(); root.name = 'room-fixtures'; const detail = new Group(); detail.name = 'room-fine-details'; root.add(detail);
  const models = new Map<string, Group>();
  for (const id of ROOM_MODEL_IDS) {
    const gltf = AssetManager.getGLTF(id);
    if (!gltf) throw new Error(`Room manifest asset not preloaded: ${id}`);
    models.set(id, gltf.scene);
    gltf.scene.traverse((object) => { if (object instanceof Mesh) { object.receiveShadow = true; object.castShadow = false; object.userData.roomSharedAsset = true; } });
  }
  const laptop = models.get('room-laptop')!; laptop.name = 'laptop'; const lp = toScene(ROOM.laptop.position); laptop.position.set(lp.x, lp.y, lp.z); root.add(laptop);
  const lidMesh = laptop.getObjectByName('lid'); if (!lidMesh) throw new Error('Forma laptop GLB is missing named lid');
  const lid = new Group(); lid.name = 'room-laptop-lid-pivot'; lid.position.set(0, 0.018, -ROOM.laptop.baseSize.z / 2); laptop.add(lid); lid.add(lidMesh); lidMesh.position.sub(lid.position);
  const screen = placedBox('laptop_screen', { x: 0, y: -0.0015, z: -ROOM.laptop.baseSize.z / 2 }, { x: ROOM.laptop.baseSize.x - 0.025, y: 0.001, z: ROOM.laptop.lidHeight - 0.025 }, m.screen); lid.add(screen);
  const keyboard = new InstancedMesh(new BoxGeometry(0.016, 0.001, 0.013), m.black, 40); keyboard.name = 'room-laptop-keys'; const matrix = new Matrix4();
  for (let i = 0; i < 40; i++) { matrix.makeTranslation(-0.122 + i % 10 * 0.027, 0.0147, -0.06 + Math.floor(i / 10) * 0.02); keyboard.setMatrixAt(i, matrix); } laptop.add(keyboard);
  laptop.add(placedBox('room-laptop-trackpad', { x: 0, y: 0.0148, z: -0.066 }, { x: 0.08, y: 0.001, z: 0.035 }, m.metal));
  const bottle = models.get('room-bottle')!; const bp = toScene({ x: 0.22, y: ROOM.nightstandA.height, z: 1.48 }); bottle.position.set(bp.x, bp.y, bp.z); bottle.name = 'room-bottle'; root.add(bottle);
  const cup = models.get('room-cup')!; const cupPos = toScene({ x: 0.28, y: ROOM.nightstandB.height, z: 2.06 }); cup.position.set(cupPos.x, cupPos.y, cupPos.z); cup.rotation.y = -0.6; cup.name = 'room-cup'; root.add(cup);
  const charger = models.get('room-charger')!; const chargerPos = toScene({ x: 2.14, y: ROOM.bunk.upperMattressY, z: ROOM.laptop.position.z + 0.05 }); charger.position.set(chargerPos.x, chargerPos.y, chargerPos.z); charger.name = 'room-charger'; root.add(charger);
  const cage = models.get('room-lamp-cage')!; const cagePos = toScene(ROOM.ceilingLamp); cage.position.set(cagePos.x, cagePos.y, cagePos.z); cage.name = 'room-ceiling-lamp-cage'; root.add(cage);
  const bulb = new Mesh(new SphereGeometry(0.047, 12, 8), m.bulb); bulb.name = 'room-ceiling-bulb'; bulb.position.set(cagePos.x, cagePos.y - 0.075, cagePos.z); root.add(bulb);
  const rail = new Mesh(new CylinderGeometry(0.012, 0.012, ROOM.cornice.x[1] - ROOM.cornice.x[0], 10), m.metal); rail.name = 'room-curtain-rail'; const rp = toScene({ x: (ROOM.cornice.x[0] + ROOM.cornice.x[1]) / 2, y: ROOM.cornice.y, z: ROOM.cornice.z }); rail.position.set(rp.x, rp.y, rp.z); rail.rotation.z = Math.PI / 2; root.add(rail);
  const rings = new InstancedMesh(new TorusGeometry(0.019, 0.0025, 4, 10), m.metal, 14); rings.name = 'room-curtain-rings';
  const ringTransform = new Group(); ringTransform.rotation.y = Math.PI / 2;
  // Room-view re-parents this detail group under the curtain pivot, so these
  // are curtain-local coordinates: rings ride the cornice pole (y offset to
  // cornice.y, z back to cornice.z) and bunch with the fabric when it opens.
  for (let i = 0; i < 14; i++) {
    ringTransform.position.set(
      (i * (ROOM.curtain.x[1] - ROOM.curtain.x[0])) / 13,
      ROOM.cornice.y - ROOM.curtain.railY,
      ROOM.curtain.z - ROOM.cornice.z,
    );
    ringTransform.updateMatrix(); rings.setMatrixAt(i, ringTransform.matrix);
  }
  detail.add(rings);
  const plates = new GeometryBatch();
  for (const outlet of ROOM.outlets) {
    plates.box({ x: outlet.x + (outlet.wall === 'x-min' ? 0.008 : -0.008), y: outlet.y, z: outlet.z }, { x: 0.017, y: 0.08, z: 0.08 }, m.trim);
    for (const z of [-0.012, 0.012]) plates.box({ x: outlet.x + (outlet.wall === 'x-min' ? 0.019 : -0.019), y: outlet.y, z: outlet.z + z }, { x: 0.002, y: 0.007, z: 0.006 }, m.black);
  }
  root.add(plates.finish('room-outlets'));
  const switchPlate = placedBox('light_switch', { x: ROOM.switch.x, y: ROOM.switch.y, z: 0.014 }, { x: 0.075, y: 0.09, z: 0.025 }, m.trim); root.add(switchPlate);
  const rocker = placedBox('room-switch-rocker', { x: 0, y: 0, z: 0.017 }, { x: 0.041, y: 0.054, z: 0.007 }, m.trim); switchPlate.add(rocker);
  const cablePoints = [
    { x: 2.28, y: 0.3, z: 1.1 }, { x: 2.27, y: 0.22, z: 1.14 }, { x: 2.27, y: 1.33, z: 1.16 },
    { x: 2.22, y: 1.47, z: 1.1 }, { x: 2.14, y: 1.47, z: 0.95 }, { x: 2.02, y: 1.465, z: 0.95 }, { x: 1.83, y: 1.46, z: 0.9 },
  ].map(p => { const s = toScene(p); return new Vector3(s.x, s.y, s.z); });
  const wire = new Mesh(new TubeGeometry(new CatmullRomCurve3(cablePoints, false, 'centripetal'), 48, 0.0025, 6, false), m.black); wire.name = 'room-laptop-external-wire'; root.add(wire);
  return { root, lid, screen, rocker, interactions: { light_switch: switchPlate, laptop, laptop_screen: screen }, detail };
}
