import { describe, expect, it } from 'vitest';
import { Box3, InstancedMesh, Matrix4, Mesh, ShaderMaterial, Vector3 } from '@iwsdk/core';
import type { Group } from '@iwsdk/core';
import type { BodyForm } from '../../../src/simulation/types.js';
import { computeExtents } from '../../../src/simulation/state.js';
import { createBodyView } from '../../../src/environment/bodies/index.js';
import type { BodyKind } from '../../../src/environment/bodies/index.js';
import { GLOW_UNIFORM } from '../../../src/environment/bodies/common.js';

const kinds: BodyKind[] = ['RESIDENT//01', 'RESIDENT//02', 'visitor'];
const forms: BodyForm[] = ['compact', 'extended', 'porous'];
const qualities = ['low', 'high'] as const;

/** Independent vertex measurement: deliberately does not trust cached boxes. */
function actualBounds(root: Mesh | Group): Box3 {
  root.updateMatrixWorld(true);
  const box = new Box3(), vertex = new Vector3(), instance = new Matrix4(), matrix = new Matrix4();
  root.traverse(object => {
    if (!(object instanceof Mesh) || !object.visible) return;
    const position = object.geometry.getAttribute('position');
    const count = object instanceof InstancedMesh ? object.count : 1;
    for (let i = 0; i < count; i++) {
      if (object instanceof InstancedMesh) { object.getMatrixAt(i, instance); matrix.multiplyMatrices(object.matrixWorld, instance); }
      else matrix.copy(object.matrixWorld);
      for (let j = 0; j < position.count; j++) box.expandByPoint(vertex.fromBufferAttribute(position, j).applyMatrix4(matrix));
    }
  });
  return box;
}
function triangles(root: Group): number {
  let count = 0;
  root.traverse(object => {
    if (object instanceof Mesh && object.visible) count += (object.geometry.index?.count ?? object.geometry.getAttribute('position').count) / 3 * (object instanceof InstancedMesh ? object.count : 1);
  });
  return count;
}

describe('inhabitant embodied envelopes', () => {
  for (const quality of qualities) for (const kind of kinds) for (const scale of [1, 1.4]) for (const form of forms) {
    it(`${quality} ${kind} ${scale} ${form} matches both measured and reported extents`, () => {
      const body = createBodyView(kind, 7531, quality), extents = computeExtents(kind === 'visitor' ? 'VISITOR//01' : kind, scale, form);
      body.setExtents(extents); body.setForm(form);
      for (const time of [0, 3.7, 11.1]) {
        body.update(0.1, time);
        for (const box of [body.getBounds(new Box3()), actualBounds(body.root)]) {
          const size = box.getSize(new Vector3());
          expect(Math.abs(size.x - extents.x)).toBeLessThan(0.01);
          expect(Math.abs(size.y - extents.y)).toBeLessThan(0.01);
          expect(Math.abs(size.z - extents.z)).toBeLessThan(0.01);
          expect(Math.abs(box.min.y)).toBeLessThan(0.01);
          expect(Math.abs(box.min.x + extents.x / 2)).toBeLessThan(0.01);
          expect(Math.abs(box.min.z + extents.z / 2)).toBeLessThan(0.01);
        }
      }
      body.dispose(); body.dispose();
    });
  }

  /** What a body may cost: light is layered, so a few transparent surfaces, never many. RESIDENT//01 may have five lobes. */
  const DRAWS = { low: 4, high: 8 } as const;
  const TRIANGLES = { 'RESIDENT//01': { low: 1400, high: 3300 }, 'RESIDENT//02': { low: 1000, high: 2600 }, visitor: { low: 400, high: 760 } } as const;

  it('is light on every quality: only transparent luminous surfaces, within the draw and triangle budgets', () => {
    for (const quality of qualities) for (const kind of kinds) for (const seed of [7531, 2000, 100000]) {
      const body = createBodyView(kind, seed, quality);
      let surfaces = 0;
      body.root.traverse(object => {
        if (!(object instanceof Mesh) || !object.visible) return;
        surfaces += 1;
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          // Nothing opaque, and a blended layer never writes depth: the bedding stays visible through the body.
          expect(material.transparent).toBe(true);
          expect(material.depthWrite).toBe(false);
        }
      });
      expect(surfaces).toBeLessThanOrEqual(DRAWS[quality]);
      expect(triangles(body.root)).toBeLessThanOrEqual(TRIANGLES[kind][quality]);
      body.dispose();
    }
  });

  it('preserves seeded identity and answers sound with geometry and radiance', () => {
    for (const kind of kinds) {
      const a = createBodyView(kind, 999, 'high'), b = createBodyView(kind, 999, 'high');
      a.update(0.1, 1); b.update(0.1, 1);
      const first = a.root.getObjectByProperty('isMesh', true) as Mesh, second = b.root.getObjectByProperty('isMesh', true) as Mesh;
      // An instanced swarm moves through its matrices; a veil or a crown rewrites its vertices.
      const geometryOf = (mesh: Mesh) => Array.from(mesh instanceof InstancedMesh ? mesh.instanceMatrix.array : mesh.geometry.getAttribute('position').array);
      expect(geometryOf(first)).toEqual(geometryOf(second));
      const glow = (first.material as ShaderMaterial).uniforms;
      expect(glow[GLOW_UNIFORM.glow].value).toBeLessThan(0.1);
      a.setEmitter(1); a.setSound('pulse', 1, 160); for (let i = 0; i < 10; i++) a.update(0.1, 2 + i * 0.1);
      const after = geometryOf(first);
      expect(after).not.toEqual(geometryOf(second));
      // A sounding body brightens: the emitter level reaches the materials it shares.
      expect(glow[GLOW_UNIFORM.glow].value).toBeGreaterThan(0.5);
      expect(after.every(Number.isFinite)).toBe(true); a.dispose(); b.dispose();
    }
  });
});
