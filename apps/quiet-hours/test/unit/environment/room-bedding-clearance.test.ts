import { describe, expect, it } from 'vitest';
import { Mesh, Texture, Vector3 } from '@iwsdk/core';
import { ROOM } from '../../../src/environment/room-layout.js';
import { buildFurniture } from '../../../src/environment/room/furniture.js';
import { createMaterials } from '../../../src/environment/room/materials.js';
import type { RoomTextures } from '../../../src/environment/room/materials.js';

/**
 * The visual 0.14 m mattresses come from soft-goods/bedding.ts, whose extents
 * these volumes mirror: a slab inset from the bed frames, centred on each
 * support plane with a 4 mm proud crest. Any furniture vertex above a support
 * plane inside its footprint would poke through the mattress top.
 */
interface MattressVolume {
  name: string;
  x: readonly [number, number];
  z: readonly [number, number];
  supportY: number;
}

function mattressVolumes(): MattressVolume[] {
  const b = ROOM.bunk, far = ROOM.farBed;
  const bx = (b.x[0] + b.x[1]) / 2, bz = (b.z[0] + b.z[1]) / 2;
  const bw = b.x[1] - b.x[0] - 2 * b.postSize - 0.008;
  const bd = b.z[1] - b.z[0] - 0.218;
  const fx = (far.x[0] + far.x[1]) / 2, fz = (far.z[0] + far.z[1]) / 2;
  const fw = far.x[1] - far.x[0] - 0.008;
  const fd = far.z[1] - far.z[0] - 0.008;
  return [
    { name: 'lower bunk mattress', x: [bx - bw / 2, bx + bw / 2], z: [bz - bd / 2, bz + bd / 2], supportY: b.lowerMattressY },
    { name: 'upper bunk mattress', x: [bx - bw / 2, bx + bw / 2], z: [bz - bd / 2, bz + bd / 2], supportY: b.upperMattressY },
    { name: 'far bed mattress', x: [fx - fw / 2, fx + fw / 2], z: [fz - fd / 2, fz + fd / 2], supportY: far.mattressY },
  ];
}

describe('bedding clearance', () => {
  it('keeps every furniture vertex at or below the mattress support planes inside the footprints', () => {
    const sets = ['floor', 'plaster', 'wood', 'fabric'] as const;
    const textures = {} as RoomTextures;
    for (const set of sets) textures[set] = { color: new Texture(), normal: new Texture(), roughness: new Texture() };
    const furniture = buildFurniture(createMaterials(textures));
    const volumes = mattressVolumes();
    const vertex = new Vector3();
    const violations: string[] = [];
    furniture.traverse(object => {
      if (!(object instanceof Mesh)) return;
      const position = object.geometry.getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        vertex.fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld);
        // Geometry is authored in native scene coordinates; volumes are layout.
        const layoutX = vertex.x, layoutY = vertex.y, layoutZ = -vertex.z;
        for (const volume of volumes) {
          const insideFootprint = layoutX >= volume.x[0] && layoutX <= volume.x[1] && layoutZ >= volume.z[0] && layoutZ <= volume.z[1];
          if (insideFootprint && layoutY > volume.supportY + 0.001) {
            violations.push(`${volume.name}: ${object.name} vertex (${layoutX.toFixed(3)}, ${layoutY.toFixed(3)}, ${layoutZ.toFixed(3)})`);
          }
        }
      }
    });
    expect(violations).toEqual([]);
  });
});
