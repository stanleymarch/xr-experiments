import { describe, expect, it } from 'vitest';
import { Box3, InstancedMesh, Matrix4, Mesh, Vector3 } from '@iwsdk/core';
import type { Group } from '@iwsdk/core';
import { createBodyView } from '../../../../src/environment/bodies/index.js';
import type { BodyKind } from '../../../../src/environment/bodies/index.js';

const kinds: BodyKind[] = ['RESIDENT//01', 'RESIDENT//02', 'visitor'];
const UPRIGHT = { x: 0.46, y: 1.58, z: 0.34 };
const SETTLED = { x: 0.95, y: 0.34, z: 0.46 };
/** The fold's duration in frames of the fixed step the views are updated with. */
const FRAME = 1 / 60;
const FOLD_FRAMES = 48;

/** Independent vertex measurement of the box a body occupies now: deliberately does not trust the reported one. */
function occupied(root: Group): Box3 {
  root.updateMatrixWorld(true);
  const box = new Box3(), vertex = new Vector3(), instance = new Matrix4(), matrix = new Matrix4();
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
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

/** The boxes all stand on the root's support and share its centre, so their union is the tallest one's height and the widest one's footprint. */
function unionOf(...boxes: { x: number; y: number; z: number }[]): Box3 {
  const x = Math.max(...boxes.map(box => box.x)), y = Math.max(...boxes.map(box => box.y)), z = Math.max(...boxes.map(box => box.z));
  return new Box3(new Vector3(-x / 2, 0, -z / 2), new Vector3(x / 2, y, z / 2));
}

describe('a body folding from one posture to another', () => {
  for (const kind of kinds) {
    it(`${kind} shown upright reaches a settled box after 0.8 s of updates and never occupies anything outside the two boxes`, () => {
      const body = createBodyView(kind, 4242, 'high');
      body.setExtents(UPRIGHT);
      for (let frame = 0; frame < 10; frame++) body.update(FRAME, frame * FRAME);
      // A fit lands its faces within the centimetre the extents themselves are checked at.
      const union = unionOf(UPRIGHT, SETTLED).expandByScalar(0.01);
      body.setExtents(SETTLED);
      let between = false;
      for (let frame = 1; frame <= FOLD_FRAMES; frame++) {
        body.update(FRAME, 1 + frame * FRAME);
        const reported = body.getBounds(new Box3()), measured = occupied(body.root);
        expect(union.containsBox(reported)).toBe(true);
        expect(union.containsBox(measured)).toBe(true);
        // Halfway the body is in neither posture: it folds, it does not snap into the new box.
        if (frame === FOLD_FRAMES / 2) between = Math.abs(reported.getSize(new Vector3()).y - UPRIGHT.y) > 0.1 && Math.abs(reported.getSize(new Vector3()).y - SETTLED.y) > 0.1;
      }
      expect(between).toBe(true);
      for (const box of [body.getBounds(new Box3()), occupied(body.root)]) {
        const size = box.getSize(new Vector3());
        expect(size.x).toBeCloseTo(SETTLED.x, 6);
        expect(size.y).toBeCloseTo(SETTLED.y, 6);
        expect(size.z).toBeCloseTo(SETTLED.z, 6);
        expect(box.min.y).toBeCloseTo(0, 6);
      }
      body.dispose();
    });
  }

  it('takes its box at once while it has never been shown, so a body appears where the simulation puts it', () => {
    for (const kind of kinds) {
      const body = createBodyView(kind, 7, 'low');
      body.setExtents(UPRIGHT);
      body.setExtents(SETTLED);
      body.update(FRAME, 0);
      const size = body.getBounds(new Box3()).getSize(new Vector3());
      expect(size.x).toBeCloseTo(SETTLED.x, 6);
      expect(size.y).toBeCloseTo(SETTLED.y, 6);
      body.dispose();
    }
  });

  it('a second box landing mid-fold continues from the box the body occupies, and the body ends exactly in the last box', () => {
    // One trip gathers a body low and compact before it rises or folds at its destination.
    const GATHERED = { x: 0.5, y: 0.34, z: 0.34 };
    for (const kind of kinds) {
      const body = createBodyView(kind, 99, 'high');
      body.setExtents(UPRIGHT);
      for (let frame = 0; frame < 10; frame++) body.update(FRAME, frame * FRAME);
      const union = unionOf(UPRIGHT, SETTLED, GATHERED).expandByScalar(0.01);
      body.setExtents(SETTLED);
      let before = new Vector3();
      for (let frame = 1; frame <= FOLD_FRAMES / 2; frame++) { body.update(FRAME, 1 + frame * FRAME); before = body.getBounds(new Box3()).getSize(before); }
      body.setExtents(GATHERED);
      for (let frame = 1; frame <= FOLD_FRAMES; frame++) {
        body.update(FRAME, 1.5 + frame * FRAME);
        const reported = body.getBounds(new Box3()), measured = occupied(body.root);
        expect(union.containsBox(reported)).toBe(true);
        expect(union.containsBox(measured)).toBe(true);
        // The interrupted fold goes on from where it was: no snap when the second box lands.
        if (frame === 1) expect(reported.getSize(new Vector3()).distanceTo(before)).toBeLessThan(0.03);
      }
      const size = body.getBounds(new Box3()).getSize(new Vector3());
      expect(size.x).toBeCloseTo(GATHERED.x, 6);
      expect(size.y).toBeCloseTo(GATHERED.y, 6);
      expect(size.z).toBeCloseTo(GATHERED.z, 6);
      // The fold ended on a model built for the last box: nothing is still scaled.
      expect(body.root.getObjectByName('body-posture')!.scale.toArray()).toEqual([1, 1, 1]);
      body.dispose();
    }
  });
});
