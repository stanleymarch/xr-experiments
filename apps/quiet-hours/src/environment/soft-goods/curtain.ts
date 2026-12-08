import { Box3, BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Group, Mesh, MeshStandardMaterial, Sphere } from '@iwsdk/core';
import type { QualityPreset } from '../room/materials.js';
import { ROOM, toScene } from '../room-layout.js';
import { accumulateNormals, clamp01, publishBounds, smoothstep, TAU } from '../bodies/common.js';

export interface CurtainView { root: Group; setOpen(aperture: number): void; update(dt: number, time: number): void; dispose(): void }

/**
 * Dense sill-length navy cloth: gathered at the left end, not a scaled flat
 * plane. Pleat depth increases as the fabric gathers. The hem clears the
 * projecting sill rather than passing through it. The existing room rail
 * and rings can remain; hide its old panel before attaching this root.
 */
export function createCurtain(quality: QualityPreset): CurtainView {
  const root = new Group(); root.name = 'soft-goods-curtain';
  const sx = quality === 'high' ? 96 : 32, sy = quality === 'high' ? 14 : 5, pleats = 8;
  const width = ROOM.curtain.x[1] - ROOM.curtain.x[0];
  const top = ROOM.curtain.railY + 0.028;
  // Sill thickness is 35 mm in the room joinery; 12 mm allows the hem scallop.
  const bottom = ROOM.window.sillY + 0.035 / 2 + 0.012, drop = top - bottom;
  const count = (sx + 1) * (sy + 1), positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), colors = new Float32Array(count * 3), uv = new Float32Array(count * 2), indices: number[] = [];
  for (let j = 0; j <= sy; j++) for (let i = 0; i <= sx; i++) {
    const v = j * (sx + 1) + i; uv[v * 2] = i / sx * width / 0.6; uv[v * 2 + 1] = j / sy * drop / 0.6;
    if (i < sx && j < sy) { const a = v, b = a + 1, d = a + sx + 1, c = d + 1; indices.push(a, d, b, b, d, c); }
  }
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new BufferAttribute(positions, 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3).setUsage(DynamicDrawUsage)); geometry.setAttribute('color', new BufferAttribute(colors, 3).setUsage(DynamicDrawUsage)); geometry.setAttribute('uv', new BufferAttribute(uv, 2)); geometry.setIndex(indices);
  const material = new MeshStandardMaterial({ color: 0x22334a, roughness: 1, side: DoubleSide, vertexColors: true });
  const panel = new Mesh(geometry, material); panel.name = 'soft-goods-curtain-panel'; panel.receiveShadow = true;
  const pivot = toScene({ x: ROOM.curtain.x[0], y: top, z: ROOM.curtain.z }); panel.position.set(pivot.x, pivot.y, pivot.z); root.add(panel);
  const box = new Box3(), sphere = new Sphere(); let aperture = 0, target = 0, disposed = false;
  function update(dt: number, time: number): void {
    if (disposed) return;
    aperture += (target - aperture) * (1 - Math.exp(-Math.max(0, dt) / 0.22));
    const span = width * (1 - aperture * 0.87), amplitude = 0.028 * (1 + aperture * 0.3);
    box.makeEmpty();
    for (let j = 0; j <= sy; j++) for (let i = 0; i <= sx; i++) {
      const u = i / sx, v = j / sy, index = (j * (sx + 1) + i) * 3;
      const phase = TAU * pleats * u, down = smoothstep(0, 0.17, v);
      const x = span * u + 0.0015 * Math.sin(time * 0.5 + v * 3) * down;
      const y = -drop * v - 0.008 * (0.5 - 0.5 * Math.cos(phase)) * v * v;
      const z = amplitude * Math.sin(phase) * (0.12 + 0.88 * down + 0.12 * v * v) + 0.003 * Math.sin(time * 0.65 + u * 5 + v) * down;
      positions[index] = x; positions[index + 1] = y; positions[index + 2] = z;
      const tint = 0.88 + 0.12 * (0.5 + 0.5 * Math.sin(phase)); colors[index] = colors[index + 1] = colors[index + 2] = tint;
      box.min.x = Math.min(box.min.x, x); box.max.x = Math.max(box.max.x, x);
      box.min.y = Math.min(box.min.y, y); box.max.y = Math.max(box.max.y, y);
      box.min.z = Math.min(box.min.z, z); box.max.z = Math.max(box.max.z, z);
    }
    geometry.getAttribute('position').needsUpdate = true; geometry.getAttribute('color').needsUpdate = true;
    accumulateNormals(geometry); publishBounds(geometry, box, sphere);
  }
  update(0, 0);
  return { root, update, setOpen(value) { target = clamp01(value); }, dispose() { if (disposed) return; disposed = true; geometry.dispose(); material.dispose(); root.removeFromParent(); root.clear(); } };
}
