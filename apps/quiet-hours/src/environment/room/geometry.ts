import { BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh } from '@iwsdk/core';
import type { Material } from '@iwsdk/core';
import type { Vec3 } from '../../simulation/types.js';
import { toScene } from '../room-layout.js';
import { bevelBox } from '../../scene-assets/lib/hardsurface.js';

/** Planar metre-based UV projection on manufactured faces; no stretched box UVs. */
export function metreUV(geometry: BufferGeometry, tileM: number): void {
  const p = geometry.getAttribute('position');
  const n = geometry.getAttribute('normal');
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = Math.abs(n.getX(i)), y = Math.abs(n.getY(i)), z = Math.abs(n.getZ(i));
    uv[i * 2] = (x > y && x > z ? p.getZ(i) : p.getX(i)) / tileM;
    uv[i * 2 + 1] = (y >= x && y >= z ? p.getZ(i) : p.getY(i)) / tileM;
  }
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
}

/** One manufactured box in root-local native coordinates, shared by the batch and by named single-part meshes. */
export function partBoxGeometry(position: Vec3, size: Vec3, tileM = 2): BufferGeometry {
  const g = new BoxGeometry(size.x, size.y, size.z);
  metreUV(g, tileM);
  if (size.y > Math.max(size.x, size.z)) {
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) { const u = uv.getX(i); uv.setXY(i, uv.getY(i), u); }
  }
  const p = toScene(position);
  g.translate(p.x, p.y, p.z);
  return g;
}

/** Static parts merge by material and shadow policy, rather than one draw per rail. */
export class GeometryBatch {
  private entries = new Map<string, { material: Material; cast: boolean; geometries: BufferGeometry[] }>();
  add(geometry: BufferGeometry, material: Material, cast = false): void {
    const key = `${material.uuid}:${cast}`;
    let entry = this.entries.get(key);
    if (!entry) { entry = { material, cast, geometries: [] }; this.entries.set(key, entry); }
    entry.geometries.push(geometry);
  }
  box(position: Vec3, size: Vec3, material: Material, cast = false, tileM = 2): void {
    this.add(partBoxGeometry(position, size, tileM), material, cast);
  }
  finish(name: string): Group {
    const root = new Group(); root.name = name;
    for (const entry of this.entries.values()) {
      let vertices = 0, indices = 0, coloured = false;
      for (const g of entry.geometries) { vertices += g.getAttribute('position').count; indices += g.index?.count ?? g.getAttribute('position').count; coloured ||= g.getAttribute('color') !== undefined; }
      const p = new Float32Array(vertices * 3), n = new Float32Array(vertices * 3), uv = new Float32Array(vertices * 2), ix = new Uint32Array(indices);
      // A vertex-coloured material reads black from a mesh that lost its colours; parts without colours merge as white.
      const c = coloured ? new Float32Array(vertices * 3).fill(1) : null;
      let v = 0, j = 0;
      for (const g of entry.geometries) {
        const gp = g.getAttribute('position'), gn = g.getAttribute('normal'), gu = g.getAttribute('uv'), gc = g.getAttribute('color');
        p.set(gp.array, v * 3); n.set(gn.array, v * 3); if (gu) uv.set(gu.array, v * 2); if (c && gc) c.set(gc.array, v * 3);
        const count = g.index?.count ?? gp.count;
        for (let k = 0; k < count; k++) ix[j++] = v + (g.index ? g.index.getX(k) : k);
        v += gp.count; g.dispose();
      }
      const merged = new BufferGeometry();
      merged.setAttribute('position', new BufferAttribute(p, 3)); merged.setAttribute('normal', new BufferAttribute(n, 3)); merged.setAttribute('uv', new BufferAttribute(uv, 2)); merged.setIndex(new BufferAttribute(ix, 1));
      if (c) merged.setAttribute('color', new BufferAttribute(c, 3));
      merged.computeBoundingSphere();
      const mesh = new Mesh(merged, entry.material); mesh.name = `${name}-${entry.material.type}-${root.children.length}`;
      mesh.castShadow = entry.cast; mesh.receiveShadow = true; root.add(mesh);
    }
    this.entries.clear(); return root;
  }
}

export function placedBox(name: string, position: Vec3, size: Vec3, material: Material, tileM = 2): Mesh {
  const g = bevelBox(size.x, size.y, size.z, Math.min(size.x, size.y, size.z) * 0.1, 0, 2); metreUV(g, tileM);
  const mesh = new Mesh(g, material); mesh.name = name;
  const p = toScene(position); mesh.position.set(p.x, p.y, p.z); mesh.receiveShadow = true;
  return mesh;
}

/** A plane authored in layout coordinates; explicit winding avoids mirrored roots. */
export function surface(points: readonly Vec3[], tileM = 2): BufferGeometry {
  const values: number[] = [];
  for (const point of points) { const p = toScene(point); values.push(p.x, p.y, p.z); }
  const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(values), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]); g.computeVertexNormals(); metreUV(g, tileM); return g;
}

