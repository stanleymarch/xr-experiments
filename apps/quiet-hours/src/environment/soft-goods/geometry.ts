import { BufferAttribute, BufferGeometry } from '@iwsdk/core';
import type { Vec3 } from '../../simulation/types.js';
import { accumulateNormals, clamp, orientOutward, smoothstep } from '../bodies/common.js';

export interface SoftSlabSpec {
  size: Vec3;
  centre: Vec3;
  radius: number;
  cell: number;
  band: number;
  yaw?: number;
  /** Displacement along the rounded surface normal, in local layout metres. */
  displace?: (x: number, y: number, z: number) => number;
}

/** Extra sampling inside the round-over band preserves the close silhouette. */
function axisSamples(length: number, radius: number, cell: number, band: number): number[] {
  const half = length / 2, inner = Math.max(0, half - radius);
  const positive: number[] = [0];
  const count = Math.max(1, Math.ceil(inner / cell));
  for (let i = 1; i <= count; i++) positive.push(inner * i / count);
  for (let i = 1; i <= band; i++) positive.push(inner + radius * Math.sin(i / band * Math.PI / 2));
  const result: number[] = [];
  for (let i = positive.length - 1; i > 0; i--) result.push(-positive[i]);
  result.push(...positive); return result;
}

/**
 * A rounded slab with real round-overs, not a chamfered cube. Coincident face
 * vertices receive the same analytic normals, so face seams remain smooth.
 * It emits native scene coordinates from layout dimensions and centre.
 */
export function softSlab(spec: SoftSlabSpec): BufferGeometry {
  const half = [spec.size.x / 2, spec.size.y / 2, spec.size.z / 2];
  const radius = Math.min(spec.radius, ...half) * 0.98;
  const axes = half.map(value => axisSamples(value * 2, radius, spec.cell, spec.band));
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
  const cos = Math.cos(spec.yaw ?? 0), sin = Math.sin(spec.yaw ?? 0);
  const point = [0, 0, 0], inner = [0, 0, 0], offset = [0, 0, 0];
  for (let fixed = 0; fixed < 3; fixed++) for (const sign of [-1, 1]) {
    const u = (fixed + 1) % 3, v = (fixed + 2) % 3, us = axes[u], vs = axes[v];
    const start = positions.length / 3;
    for (let j = 0; j < vs.length; j++) for (let i = 0; i < us.length; i++) {
      point[fixed] = half[fixed] * sign; point[u] = us[i]; point[v] = vs[j];
      for (let k = 0; k < 3; k++) { inner[k] = clamp(point[k], -half[k] + radius, half[k] - radius); offset[k] = point[k] - inner[k]; }
      const length = Math.hypot(...offset);
      let nx = offset[0] / length, ny = offset[1] / length, nz = offset[2] / length;
      let x = inner[0] + nx * radius, y = inner[1] + ny * radius, z = inner[2] + nz * radius;
      const displacement = spec.displace?.(x, y, z) ?? 0;
      if (spec.displace) {
        const h = 0.002, fn = spec.displace;
        const gx = (fn(x + h, y, z) - fn(x - h, y, z)) / (2 * h);
        const gy = (fn(x, y + h, z) - fn(x, y - h, z)) / (2 * h);
        const gz = (fn(x, y, z + h) - fn(x, y, z - h)) / (2 * h);
        const dot = gx * nx + gy * ny + gz * nz;
        x += nx * displacement; y += ny * displacement; z += nz * displacement;
        nx -= gx - dot * nx; ny -= gy - dot * ny; nz -= gz - dot * nz;
        const n = Math.hypot(nx, ny, nz); nx /= n; ny /= n; nz /= n;
      }
      positions.push(spec.centre.x + cos * x - sin * z, spec.centre.y + y, -(spec.centre.z + sin * x + cos * z));
      normals.push(cos * nx - sin * nz, ny, -(sin * nx + cos * nz));
      const tint = 0.92 + 0.08 * Math.max(0, ny); colors.push(tint, tint, tint);
    }
    for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < us.length - 1; i++) {
      const a = start + j * us.length + i, b = a + 1, d = a + us.length, c = d + 1;
      if (sign > 0) indices.push(a, d, b, b, d, c); else indices.push(a, b, d, b, c, d);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(indices); orientOutward(geometry); geometry.computeBoundingBox(); geometry.computeBoundingSphere(); return geometry;
}

export interface DrapeSpec {
  x: readonly [number, number]; z: readonly [number, number]; baseY: number;
  thickness: number; segments: readonly [number, number];
  height: (u: number, v: number) => number;
}

/** Closed thin cloth: a folded top and bottom meet along a soft knife edge. */
export function drapedSheet(spec: DrapeSpec): BufferGeometry {
  const [sx, sz] = spec.segments, columns = sx + 1, layer = columns * (sz + 1);
  const positions = new Float32Array(layer * 6), colors = new Float32Array(layer * 6), indices: number[] = [];
  const heights = new Float32Array(layer);
  for (let j = 0; j <= sz; j++) for (let i = 0; i <= sx; i++) heights[j * columns + i] = spec.height(i / sx, j / sz);
  for (let side = 0; side < 2; side++) for (let j = 0; j <= sz; j++) for (let i = 0; i <= sx; i++) {
    const index = j * columns + i, v = (side * layer + index) * 3;
    const taper = smoothstep(0, 2, Math.min(i, sx - i, j, sz - j));
    positions[v] = spec.x[0] + (spec.x[1] - spec.x[0]) * i / sx;
    positions[v + 1] = spec.baseY + heights[index] - side * spec.thickness * taper;
    positions[v + 2] = -(spec.z[0] + (spec.z[1] - spec.z[0]) * j / sz);
    const lap = i > 0 && i < sx && j > 0 && j < sz ? heights[index - 1] + heights[index + 1] + heights[index - columns] + heights[index + columns] - 4 * heights[index] : 0;
    const tint = clamp(1 - 12 * lap, 0.78, 1.06); colors[v] = colors[v + 1] = colors[v + 2] = tint;
  }
  for (let j = 0; j < sz; j++) for (let i = 0; i < sx; i++) {
    const a = j * columns + i, b = a + 1, d = a + columns, c = d + 1;
    indices.push(a, b, d, b, c, d, a + layer, d + layer, b + layer, b + layer, d + layer, c + layer);
  }
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(positions.length), 3)); geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.setIndex(indices); accumulateNormals(geometry); geometry.computeBoundingBox(); geometry.computeBoundingSphere(); return geometry;
}
