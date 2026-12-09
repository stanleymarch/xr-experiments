import { Group, LatheGeometry, Mesh, MeshStandardMaterial, Vector2 } from '@iwsdk/core';
import type { BufferGeometry } from '@iwsdk/core';
import type { PropKind } from '../../simulation/types.js';
import { acquireShared, releaseShared } from '../bodies/common.js';
import { drapedSheet, softSlab } from '../soft-goods/geometry.js';

export const PROP_SIZES = { token: 0.06, cloth: 0.16, container: 0.1 } as const;
export interface LoosePropView { root: Group; size: number; dispose(): void }

const COLORS: Record<PropKind, readonly number[]> = {
  token: [0xa7bab2, 0x9c9b8c, 0x7d939a, 0xb7a58d],
  cloth: [0xb4a68d, 0x8f9494, 0x6c7b8a, 0x5d6b57],
  container: [0xb9b3a6, 0x8b8378, 0x6e7a74, 0x8b969b],
};

function lathe(profile: readonly (readonly [number, number])[], restingY: number): BufferGeometry {
  const geometry = new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), 20);
  geometry.translate(0, restingY, 0); geometry.computeBoundingBox(); geometry.computeBoundingSphere(); return geometry;
}

function shape(kind: PropKind, variant: number): BufferGeometry {
  const size = PROP_SIZES[kind];
  if (kind === 'token') {
    if (variant === 2) return softSlab({ size: { x: 0.052, y: 0.052, z: 0.052 }, centre: { x: 0, y: -0.004, z: 0 }, radius: 0.012, cell: 0.03, band: 2 });
    const h = variant === 0 ? 0.014 : 0.021;
    return lathe([[0, 0], [0.023, 0], [0.029, h * 0.2], [0.03, h * 0.48], [0.026, h * 0.86], [0.014, h], [0, h]], -size / 2);
  }
  if (kind === 'cloth') {
    const phase = variant * 2.1;
    // Bottom layer never drops below the cell's resting plane, even though
    // this object is flat: callers use the same surface + size/2 convention.
    const geometry = drapedSheet({ x: [-size / 2, size / 2], z: [-size / 2, size / 2], baseY: -size / 2,
      thickness: 0.003, segments: [14, 14],
      height: (u, v) => 0.004 + 0.007 * Math.sin(u * 9 + Math.sin(v * 7) + phase) ** 2 + 0.004 * Math.sin(v * 12 - phase) ** 2,
    });
    geometry.computeBoundingBox(); const bottom = geometry.boundingBox!.min.y;
    geometry.translate(0, -size / 2 - bottom, 0); geometry.computeBoundingBox(); geometry.computeBoundingSphere(); return geometry;
  }
  const profiles: readonly (readonly (readonly [number, number])[])[] = [
    [[0, 0], [0.034, 0], [0.045, 0.007], [0.049, 0.03], [0.047, 0.06], [0.043, 0.06], [0.041, 0.03], [0.032, 0.012], [0, 0.01]],
    [[0, 0], [0.029, 0], [0.035, 0.008], [0.039, 0.076], [0.035, 0.078], [0.031, 0.074], [0.029, 0.014], [0, 0.012]],
    [[0, 0], [0.03, 0], [0.047, 0.008], [0.05, 0.027], [0.046, 0.03], [0.041, 0.013], [0, 0.008]],
  ];
  return lathe(profiles[variant], -size / 2);
}

/**
 * Small, authored markers, textiles and open vessels. Origin is the centre
 * of the simulation's resting cell: min local Y is always -size/2, including
 * a flat cloth. Set root.position.y = surface + size/2 to rest it correctly.
 * Geometry and materials share across equal variants and release on removal.
 */
export function createLooseProp(kind: PropKind, seed: number): LoosePropView {
  const variant = (seed >>> 0) % 3, palette = ((seed >>> 3) % 4);
  const geometryKey = `qh-prop-geometry:${kind}:${variant}`, materialKey = `qh-prop-material:${kind}:${palette}:${variant === 2 && kind === 'token'}`;
  const geometry = acquireShared(geometryKey, () => shape(kind, variant));
  const material = acquireShared(materialKey, () => new MeshStandardMaterial({ color: COLORS[kind][palette], roughness: kind === 'container' ? 0.6 : 0.93, metalness: kind === 'container' ? 0.08 : 0, vertexColors: kind === 'cloth' || (kind === 'token' && variant === 2) }));
  const root = new Group(); root.name = `loose-prop-${kind}`;
  const mesh = new Mesh(geometry, material); mesh.name = `loose-prop-${kind}-surface`; mesh.receiveShadow = true; root.add(mesh);
  let disposed = false;
  return { root, size: PROP_SIZES[kind], dispose() {
    if (disposed) return; disposed = true; root.removeFromParent(); root.clear(); releaseShared(geometryKey); releaseShared(materialKey);
  } };
}
