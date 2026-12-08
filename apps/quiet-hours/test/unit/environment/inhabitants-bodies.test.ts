import { describe, expect, it } from 'vitest';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3 } from '@iwsdk/core';
import type { Group, MeshStandardMaterial } from '@iwsdk/core';
import type { BodyForm } from '../../../src/simulation/types.js';
import { computeExtents } from '../../../src/simulation/state.js';
import { createBodyView } from '../../../src/environment/bodies/index.js';
import type { BodyKind } from '../../../src/environment/bodies/index.js';
import { signedVolume } from '../../../src/environment/bodies/common.js';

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
  it('keeps low materials opaque and bounded instanced part counts', () => {
    for (const quality of qualities) for (const kind of kinds) for (const seed of [7531, 2000, 100000]) {
      const body = createBodyView(kind, seed, quality);
      if (kind === 'RESIDENT//01') {
        const mesh = body.root.getObjectByName('body-r01-shell') as Mesh;
        const verticesPerLobe = quality === 'high' ? 262 : 86;
        const lobes = mesh.geometry.getAttribute('position').count / verticesPerLobe;
        expect(lobes).toBeGreaterThanOrEqual(3); expect(lobes).toBeLessThanOrEqual(5);
        expect(signedVolume(mesh.geometry)).toBeGreaterThan(0);
      }
      body.root.traverse(object => {
        if (object instanceof InstancedMesh) expect(object.count).toBeLessThanOrEqual(kind === 'visitor' ? 24 : object.name.endsWith('links') ? 21 : 14);
        if (object instanceof Mesh && quality === 'low') for (const material of Array.isArray(object.material) ? object.material : [object.material]) expect(material.transparent).toBe(false);
      });
      // Worst-case budgets: R01 5 lobes = 4,040 / 840; R02 <= 1,456 / 330; visitor <= 192.
      expect(triangles(body.root)).toBeLessThanOrEqual(kind === 'RESIDENT//01' ? quality === 'high' ? 4040 : 840 : kind === 'RESIDENT//02' ? quality === 'high' ? 1456 : 330 : 192);
      console.info(`${kind} ${quality} seed ${seed}: ${triangles(body.root)} triangles`); body.dispose();
    }
  });
  it('preserves seeded identity and changes surface geometry with sound and time', () => {
    for (const kind of kinds) {
      const a = createBodyView(kind, 999, 'high'), b = createBodyView(kind, 999, 'high');
      a.update(0.1, 1); b.update(0.1, 1);
      const first = a.root.getObjectByProperty('isMesh', true) as Mesh, second = b.root.getObjectByProperty('isMesh', true) as Mesh;
      expect(Array.from(first.geometry.getAttribute('position').array)).toEqual(Array.from(second.geometry.getAttribute('position').array));
      const before = first instanceof InstancedMesh ? Array.from(first.instanceMatrix.array) : Array.from(first.geometry.getAttribute('position').array);
      a.setEmitter(1); a.setSound('pulse', 1, 160); for (let i = 0; i < 10; i++) a.update(0.1, 2 + i * 0.1);
      const after = first instanceof InstancedMesh ? Array.from(first.instanceMatrix.array) : Array.from(first.geometry.getAttribute('position').array);
      expect(after).not.toEqual(before);
      expect((first.material as MeshStandardMaterial).emissiveIntensity).toBeGreaterThan(0.5);
      expect(after.every(Number.isFinite)).toBe(true); a.dispose(); b.dispose();
    }
  });
});
