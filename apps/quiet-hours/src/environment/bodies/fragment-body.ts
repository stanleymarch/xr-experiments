import { Box3, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Sphere, Vector3 } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import type { QualityPreset } from '../room/materials.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import { accumulateNormals, orientOutward, TAU } from './common.js';
import type { BodyModel } from './common.js';

/** A closed scalene shard, shared by every fragment inside one visitor. */
function shardGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([
    0.95, 0.1, 0.08, -0.5, 0.1, 0.6, -0.42, 0.1, -0.55,
    0.76, -0.1, 0.064, -0.4, -0.1, 0.48, -0.336, -0.1, -0.44,
  ]), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(18), 3));
  geometry.setIndex([0, 1, 2, 5, 4, 3, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0]);
  orientOutward(geometry);
  accumulateNormals(geometry);
  return geometry;
}

/** Seeded swarm body: at most 24 fragments, with no autonomous decisions. */
export function createFragmentBody(seed: number, quality: QualityPreset): BodyModel {
  const rand = makeRandom(seed);
  const count = quality === 'high' ? 20 + Math.floor(rand() * 5) : 12 + Math.floor(rand() * 4);
  const group = new Group(); group.name = 'body-visitor';
  const fit = new Group(); fit.name = 'body-visitor-fit'; group.add(fit);
  const geometry = shardGeometry();
  const material = new MeshStandardMaterial({ color: 0xffffff, emissive: 0xbf9668, emissiveIntensity: 0.04, roughness: 0.64, metalness: 0.08 });
  const fragments = new InstancedMesh(geometry, material, count); fragments.name = 'body-visitor-fragments';
  fragments.instanceMatrix.setUsage(DynamicDrawUsage); fragments.castShadow = true; fragments.receiveShadow = true; fit.add(fragments);
  const plans = new Float32Array(count * 3), sizes = new Float32Array(count * 3), phases = new Float32Array(count);
  const axes: Vector3[] = [], rotations: Quaternion[] = [], positions: Vector3[] = [], scales: Vector3[] = [], matrices: Matrix4[] = [];
  const anchors = [[-0.42, 0, 0], [0.42, 0, 0], [0, -0.42, 0], [0, 0.42, 0], [0, 0, -0.42], [0, 0, 0.42]];
  const tint = new Color(), warm = new Color(0xd8b48c), pale = new Color(0xb9ad92);
  for (let i = 0; i < count; i++) {
    const point = i < anchors.length ? anchors[i] : [rand() * 0.8 - 0.4, rand() * 0.8 - 0.4, rand() * 0.8 - 0.4];
    plans.set(point, i * 3);
    sizes.set([0.07 + rand() * 0.035, 0.10 + rand() * 0.10, 0.06 + rand() * 0.04], i * 3);
    phases[i] = rand() * TAU;
    const axis = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5); if (axis.lengthSq() < 1e-5) axis.set(0, 1, 0); axis.normalize(); axes.push(axis);
    rotations.push(new Quaternion()); positions.push(new Vector3()); scales.push(new Vector3()); matrices.push(new Matrix4());
    fragments.setColorAt(i, tint.copy(warm).lerp(pale, rand()));
  }
  const box = new Box3(), sphere = new Sphere(), bounds = new Box3(), scratch = new Vector3();
  const vertices = geometry.getAttribute('position').array as Float32Array;
  let ex = 0.28, ey = 0.45, ez = 0.28, spreadX = 1, spreadY = 1, spreadZ = 1, fragmentScale = 1, time = 0;
  function deform(nextTime: number, pulse: number, _level: number): void {
    time = nextTime; box.makeEmpty();
    for (let i = 0; i < count; i++) {
      const phase = phases[i];
      positions[i].set((plans[i * 3] * spreadX + 0.035 * Math.sin(time * 0.45 + phase)) * ex,
        (plans[i * 3 + 1] * spreadY + 0.025 * Math.sin(time * 0.31 + phase * 1.3)) * ey + ey / 2,
        (plans[i * 3 + 2] * spreadZ + 0.035 * Math.cos(time * 0.38 + phase)) * ez);
      rotations[i].setFromAxisAngle(axes[i], phase + time * (0.18 + i * 0.013));
      const breathe = fragmentScale * (1 - 0.18 * pulse);
      scales[i].set(sizes[i * 3] * ex * breathe, sizes[i * 3 + 1] * ey * breathe, sizes[i * 3 + 2] * ez * breathe);
      matrices[i].compose(positions[i], rotations[i], scales[i]); fragments.setMatrixAt(i, matrices[i]);
      const e = matrices[i].elements;
      for (let v = 0; v < vertices.length; v += 3) {
        scratch.set(e[0] * vertices[v] + e[4] * vertices[v + 1] + e[8] * vertices[v + 2] + e[12],
          e[1] * vertices[v] + e[5] * vertices[v + 1] + e[9] * vertices[v + 2] + e[13],
          e[2] * vertices[v] + e[6] * vertices[v + 1] + e[10] * vertices[v + 2] + e[14]); box.expandByPoint(scratch);
      }
    }
    fragments.instanceMatrix.needsUpdate = true;
    const sx = ex / (box.max.x - box.min.x), sy = ey / (box.max.y - box.min.y), sz = ez / (box.max.z - box.min.z);
    fit.scale.set(sx, sy, sz); fit.position.set(-ex / 2 - sx * box.min.x, -sy * box.min.y, -ez / 2 - sz * box.min.z);
    fragments.boundingBox = box; sphere.center.copy(box.min).add(box.max).multiplyScalar(0.5); sphere.radius = box.getSize(scratch).length() / 2; fragments.boundingSphere = sphere;
  }
  return { group, deform,
    rebuild(extents: Vec3, form: BodyForm) {
      ex = extents.x; ey = extents.y; ez = extents.z;
      spreadX = form === 'extended' ? 0.7 : form === 'porous' ? 1.2 : 1;
      spreadY = form === 'porous' ? 1.15 : 1; spreadZ = form === 'extended' ? 1.4 : form === 'porous' ? 1.2 : 1;
      fragmentScale = form === 'porous' ? 0.75 : 1;
      bounds.min.set(-ex / 2, 0, -ez / 2); bounds.max.set(ex / 2, ey, ez / 2); deform(time, 0, 0);
    },
    setEmitter(value) { material.emissiveIntensity = 0.04 + value * 1.1; },
    measureBounds(target) { return target.copy(bounds); },
    dispose() { fragments.dispose(); geometry.dispose(); material.dispose(); group.clear(); },
  };
}
