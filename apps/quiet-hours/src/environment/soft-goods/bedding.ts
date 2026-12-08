import { Group, Mesh, MeshStandardMaterial } from '@iwsdk/core';
import type { Material } from '@iwsdk/core';
import type { Vec3 } from '../../simulation/types.js';
import { ROOM } from '../room-layout.js';
import { GeometryBatch } from '../room/geometry.js';
import type { QualityPreset } from '../room/materials.js';
import { clamp01, smoothstep } from '../bodies/common.js';
import { drapedSheet, softSlab } from './geometry.js';

export interface BeddingView {
  root: Group;
  update(dt: number, time: number): void;
  dispose(): void;
}

const farLinen = (u: number, v: number): number => {
  const envelope = 0.3 + 0.7 * (1 - u);
  return 0.013 + envelope * (0.014 * (1 + Math.sin(v * 14 + Math.sin(u * 15))) + 0.009 * Math.sin(u * 26 + v * 13) ** 2 + 0.024 * Math.exp(-(((u - 0.19) / 0.17) ** 2)) * Math.sin(v * 8) ** 2);
};

/**
 * Static, authored bedding. The nominal support stays at ROOM.*.mattressY;
 * the middle sags to that height and the round-over crests sit 4 mm proud,
 * covering the existing support slats without swallowing the laptop base.
 * Static pieces merge by material and shadow policy, rather than one draw
 * per pillow, seam or folded layer. update() intentionally does not animate
 * linen: only the curtain and inhabitants move without a physical action.
 */
export function createBedding(quality: QualityPreset): BeddingView {
  const high = quality === 'high', cell = high ? 0.12 : 0.24, band = high ? 3 : 1;
  const batch = new GeometryBatch();
  const materials = {
    ticking: new MeshStandardMaterial({ color: 0xd7d3c8, roughness: 0.95, vertexColors: true }),
    white: new MeshStandardMaterial({ color: 0xe9e5db, roughness: 0.94, vertexColors: true }),
    blanket: new MeshStandardMaterial({ color: 0x7d8b91, roughness: 1, vertexColors: true }),
    green: new MeshStandardMaterial({ color: 0x394d3d, roughness: 1, vertexColors: true }),
    grey: new MeshStandardMaterial({ color: 0x979b98, roughness: 1, vertexColors: true }),
    blue: new MeshStandardMaterial({ color: 0x748391, roughness: 1, vertexColors: true }),
  };
  function slab(size: Vec3, centre: Vec3, radius: number, material: Material, kind: 'mattress' | 'pillow' | 'folded', yaw = 0): void {
    const hx = size.x / 2, hy = size.y / 2, hz = size.z / 2;
    const displace = (x: number, y: number, z: number): number => {
      const top = clamp01((y + hy) / (2 * hy));
      const edge = smoothstep(0, Math.min(0.055, hx * 0.35), hx - Math.abs(x)) * smoothstep(0, Math.min(0.055, hz * 0.35), hz - Math.abs(z));
      if (kind === 'mattress') return top * edge * (-0.003 + 0.002 * Math.sin(x * 13) * Math.sin(z * 11));
      if (kind === 'pillow') return top * edge * (0.018 + 0.004 * Math.sin(x * 19) * Math.sin(z * 22)) - 0.008 * Math.exp(-(((y / hy) / 0.32) ** 2));
      return top * edge * (0.004 + 0.003 * Math.sin(x * 25 + z * 11));
    };
    batch.add(softSlab({ size, centre, radius, cell, band, yaw, displace }), material, kind === 'pillow' && high);
  }
  function sheet(x: readonly [number, number], z: readonly [number, number], baseY: number, height: (u: number, v: number) => number, material: Material, small = false): void {
    const segments: [number, number] = small ? high ? [20, 16] : [10, 8] : high ? [40, 28] : [18, 12];
    batch.add(drapedSheet({ x, z, baseY, height, thickness: small ? 0.004 : 0.009, segments }), material, false);
  }
  const b = ROOM.bunk, far = ROOM.farBed;
  const bx = (b.x[0] + b.x[1]) / 2, bz = (b.z[0] + b.z[1]) / 2;
  const bw = b.x[1] - b.x[0] - 2 * b.postSize - 0.008, bd = b.z[1] - b.z[0] - 0.218;
  for (const y of [b.lowerMattressY, b.upperMattressY]) slab({ x: bw, y: b.mattressThickness + 0.004, z: bd }, { x: bx, y: y - b.mattressThickness / 2 + 0.002, z: bz }, 0.035, materials.ticking, 'mattress');
  slab({ x: far.x[1] - far.x[0] - 0.008, y: far.mattressThickness + 0.004, z: far.z[1] - far.z[0] - 0.008 }, { x: (far.x[0] + far.x[1]) / 2, y: far.mattressY - far.mattressThickness / 2 + 0.002, z: (far.z[0] + far.z[1]) / 2 }, 0.035, materials.ticking, 'mattress');
  slab({ x: 0.5, y: 0.1, z: 0.33 }, { x: bx, y: b.lowerMattressY + 0.052, z: b.z[1] - 0.29 }, 0.048, materials.white, 'pillow', 0.11);
  slab({ x: 0.5, y: 0.1, z: 0.32 }, { x: bx, y: b.upperMattressY + 0.052, z: b.z[0] + 0.31 }, 0.048, materials.white, 'pillow', -0.08);
  slab({ x: 0.46, y: 0.1, z: 0.33 }, { x: far.x[0] + 0.37, y: far.mattressY + 0.087, z: far.z[0] + 0.44 }, 0.048, materials.white, 'pillow', 0.16);
  sheet([b.x[0] + 0.09, b.x[1] - 0.09], [b.z[0] + 0.17, b.z[0] + 1.17], b.lowerMattressY + 0.001,
    (u, v) => 0.01 + 0.021 * Math.sin(u * Math.PI) ** 0.6 * Math.sin(v * 12 + Math.sin(u * 9)) ** 2 + 0.015 * Math.exp(-(((v - 0.91) / 0.055) ** 2)), materials.blanket);
  sheet([b.x[0] + 0.09, b.x[1] - 0.09], [b.z[0] + 0.47, ROOM.laptop.position.z - 0.24], b.upperMattressY + 0.001,
    (u, v) => 0.011 + 0.015 * (Math.exp(-(((v - 0.3) / 0.07) ** 2)) + Math.exp(-(((v - 0.67) / 0.06) ** 2))) + 0.004 * Math.sin(u * 18) ** 2, materials.blanket);
  const lx: [number, number] = [far.x[0] + 0.09, far.x[1] - 0.09], lz: [number, number] = [far.z[0] + 0.07, far.z[1] - 0.06];
  sheet(lx, lz, far.mattressY + 0.001, farLinen, materials.white);
  const gx: [number, number] = [far.x[0] + 0.87, far.x[0] + 1.13], gz: [number, number] = [far.z[0] + 0.54, far.z[0] + 0.74];
  sheet(gx, gz, far.mattressY + 0.001, (u, v) => {
    const x = gx[0] + u * (gx[1] - gx[0]), z = gz[0] + v * (gz[1] - gz[0]);
    return farLinen((x - lx[0]) / (lx[1] - lx[0]), (z - lz[0]) / (lz[1] - lz[0])) + 0.008 + 0.009 * Math.sin(u * 11 + v * 6) ** 2;
  }, materials.green, true);
  // Folded garments on the open shelf, not on simulated prop surfaces.
  const a = ROOM.nightstandA, ax = a.x[0] + 0.14, az = (a.z[0] + a.z[1]) / 2;
  slab({ x: 0.19, y: 0.034, z: 0.145 }, { x: ax, y: 0.173 + 0.017, z: az }, 0.012, materials.grey, 'folded', 0.04);
  slab({ x: 0.17, y: 0.03, z: 0.13 }, { x: ax + 0.005, y: 0.207 + 0.015, z: az + 0.01 }, 0.012, materials.blue, 'folded', -0.1);
  const w = ROOM.wardrobe, wx = (w.x[0] + w.x[1]) / 2, wz = (w.z[0] + w.z[1]) / 2;
  let pileY = w.height - 0.02;
  for (let layer = 0; layer < 3; layer++) {
    const h = 0.045 - layer * 0.003;
    slab({ x: 0.4 - layer * 0.035, y: h, z: 0.3 - layer * 0.02 }, { x: wx, y: pileY + h / 2, z: wz + (layer % 2 ? -0.01 : 0.01) }, 0.016, materials.white, 'folded', layer % 2 ? 0.08 : -0.06); pileY += h;
  }
  const root = batch.finish('soft-goods-bedding'); let disposed = false;
  return { root,
    update(_dt, _time) { /* Authored bedding stays still; no decorative breathing. */ },
    dispose() {
      if (disposed) return; disposed = true;
      root.traverse(object => { if (object instanceof Mesh) object.geometry.dispose(); });
      for (const material of Object.values(materials)) material.dispose(); root.removeFromParent(); root.clear();
    },
  };
}
