import { CatmullRomCurve3, Group, Mesh, MeshStandardMaterial, TubeGeometry, Vector3 } from '@iwsdk/core';
import type { QualityPreset } from '../room/materials.js';
import { ROOM, toScene } from '../room-layout.js';
import { GeometryBatch } from '../room/geometry.js';
import { clamp01 } from '../bodies/common.js';
import { softSlab } from './geometry.js';

/** A small slouched canvas bag wedged neatly between the rear stand and bed. */
export function createDayClothes(quality: QualityPreset): { root: Group; dispose(): void } {
  const high = quality === 'high', batch = new GeometryBatch();
  const canvas = new MeshStandardMaterial({ color: 0x857f70, roughness: 1, vertexColors: true });
  const strap = new MeshStandardMaterial({ color: 0x504d45, roughness: 0.96 });
  const stand = ROOM.nightstandB, far = ROOM.farBed;
  const x = (stand.x[0] + stand.x[1]) / 2, z = (stand.z[1] + far.z[0]) / 2;
  const depth = far.z[0] - stand.z[1] - 0.018;
  batch.add(softSlab({ size: { x: 0.36, y: 0.235, z: depth }, centre: { x, y: 0.1175, z }, radius: 0.075, cell: high ? 0.06 : 0.14, band: high ? 3 : 1,
    displace: (px, py, pz) => clamp01((py + 0.1175) / 0.235) * (-0.014 * Math.exp(-((px / 0.11) ** 2 + (pz / 0.07) ** 2)) + 0.006 * Math.sin(px * 19) * Math.sin(pz * 25)),
  }), canvas, high);
  const handle = [
    { x: x - 0.12, y: 0.17, z: z - 0.02 }, { x: x - 0.07, y: 0.27, z },
    { x: x + 0.07, y: 0.275, z: z + 0.01 }, { x: x + 0.12, y: 0.16, z: z + 0.02 },
  ].map(point => { const p = toScene(point); return new Vector3(p.x, p.y, p.z); });
  batch.add(new TubeGeometry(new CatmullRomCurve3(handle), high ? 24 : 12, 0.006, high ? 6 : 4, false), strap);
  const root = batch.finish('soft-goods-bag'); let disposed = false;
  return { root, dispose() {
    if (disposed) return; disposed = true; root.traverse(object => { if (object instanceof Mesh) object.geometry.dispose(); });
    canvas.dispose(); strap.dispose(); root.removeFromParent(); root.clear();
  } };
}
