import { describe, expect, it } from 'vitest';
import { Box3, Mesh, Vector3 } from '@iwsdk/core';
import { createBedding, createCurtain, createDayClothes } from '../../../src/environment/soft-goods/index.js';
import { createLooseProp, PROP_SIZES } from '../../../src/environment/props/index.js';
import { ROOM } from '../../../src/environment/room-layout.js';
import type { PropKind } from '../../../src/simulation/types.js';

describe('inhabitant soft goods and loose objects', () => {
  for (const quality of ['high', 'low'] as const) {
    it(`${quality} gathers the curtain left, with a sill-clearing hem and opaque cloth`, () => {
      const curtain = createCurtain(quality);
      expect(curtain.root.children.length).toBeGreaterThan(0);
      const widths: number[] = [];
      for (const aperture of [0, 0.25, 0.5, 0.75, 1]) {
        expect(() => curtain.setOpen(aperture)).not.toThrow();
        for (let i = 0; i < 30; i++) curtain.update(0.1, i / 10);
        curtain.root.updateMatrixWorld(true);
        const box = new Box3().setFromObject(curtain.root);
        widths.push(box.getSize(new Vector3()).x);
        expect(box.min.x).toBeCloseTo(ROOM.curtain.x[0], 2);
        expect(box.min.y).toBeGreaterThan(ROOM.window.sillY + 0.0175);
        expect(box.min.z).toBeGreaterThan(-ROOM.interior.depth);
      }
      expect(widths[0]).toBeCloseTo(ROOM.curtain.x[1] - ROOM.curtain.x[0], 2);
      expect(widths.at(-1)!).toBeLessThan(widths[0] * 0.15);
      curtain.dispose();
    });
    it(`${quality} builds finite rounded bedding, folds and a tidy bag`, () => {
      const bedding = createBedding(quality), bag = createDayClothes(quality);
      bedding.update(0.1, 1);
      for (const root of [bedding.root, bag.root]) root.traverse(object => {
        if (object instanceof Mesh) {
          expect(Array.from(object.geometry.getAttribute('position').array).every(Number.isFinite)).toBe(true);
          expect(Array.from(object.geometry.getAttribute('normal').array).every(Number.isFinite)).toBe(true);
        }
      });
      bag.root.updateMatrixWorld(true);
      const box = new Box3().setFromObject(bag.root);
      expect(box.min.y).toBeGreaterThanOrEqual(-0.002);
      expect(box.min.z).toBeGreaterThanOrEqual(-ROOM.farBed.z[0]);
      expect(box.max.z).toBeLessThanOrEqual(-ROOM.nightstandB.z[1]);
      bedding.dispose(); bag.dispose();
    });
  }
  for (const kind of ['token', 'cloth', 'container'] as PropKind[]) for (const seed of [0, 1, 2, 255]) {
    it(`${kind} seed ${seed} follows the resting-cell convention`, () => {
      const prop = createLooseProp(kind, seed); prop.root.updateMatrixWorld(true);
      expect(prop.size).toBe(PROP_SIZES[kind]);
      expect(prop.size).toBe(kind === 'token' ? 0.06 : kind === 'cloth' ? 0.16 : 0.1);
      const box = new Box3().setFromObject(prop.root);
      expect(box.min.y).toBeCloseTo(-prop.size / 2, 3);
      expect(box.max.x - box.min.x).toBeLessThanOrEqual(prop.size + 0.001);
      expect(box.max.z - box.min.z).toBeLessThanOrEqual(prop.size + 0.001);
      prop.dispose(); prop.dispose();
    });
  }
  it('shares prop geometry and keeps one sibling alive after removal', () => {
    const a = createLooseProp('cloth', 44), b = createLooseProp('cloth', 44);
    const first = a.root.children[0] as Mesh, second = b.root.children[0] as Mesh;
    expect(first.geometry).toBe(second.geometry); expect(first.material).toBe(second.material);
    a.dispose(); expect(second.geometry.getAttribute('position').count).toBeGreaterThan(0); b.dispose();
  });
});
