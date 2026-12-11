import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial } from '@iwsdk/core';
import { GeometryBatch } from '../../../src/environment/room/geometry.js';
import { softSlab } from '../../../src/environment/soft-goods/geometry.js';

describe('GeometryBatch', () => {
  it('keeps per-vertex colours through a merge: a vertex-coloured material reads black without them', () => {
    const material = new MeshStandardMaterial({ vertexColors: true });
    const slab = softSlab({ size: { x: 0.5, y: 0.1, z: 0.3 }, centre: { x: 0, y: 0, z: 0 }, radius: 0.03, cell: 0.12, band: 1, yaw: 0, displace: () => 0 });
    const tinted = slab.getAttribute('color');
    expect(tinted).toBeDefined();
    const batch = new GeometryBatch();
    batch.add(slab, material);
    batch.box({ x: 1, y: 0, z: 0 }, { x: 0.2, y: 0.2, z: 0.2 }, material);
    const root = batch.finish('test');
    expect(root.children).toHaveLength(1);
    const colours = root.children[0].geometry.getAttribute('color');
    expect(colours?.count).toBe(root.children[0].geometry.getAttribute('position').count);
    let darkest = Infinity;
    for (let i = 0; i < tinted!.count; i += 1) darkest = Math.min(darkest, colours!.getX(i));
    expect(darkest).toBeGreaterThan(0.7);
    for (let i = tinted!.count; i < colours!.count; i += 1) expect(colours!.getX(i)).toBe(1);
  });

  it('adds no colour attribute to parts that never had one', () => {
    const batch = new GeometryBatch();
    batch.box({ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, new MeshStandardMaterial());
    expect(batch.finish('plain').children[0].geometry.getAttribute('color')).toBeUndefined();
  });
});
