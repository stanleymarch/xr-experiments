/**
 * visitor — a small cluster of glowing motes in warm white and amber: sharp
 * shards and soft orbs drifting around each other. A shard keeps its facets
 * (flat normals, a shallow facing falloff); an orb is a soft radiance shell.
 * A sound draws the cluster in and brightens it.
 */
import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh, Quaternion, Sphere, Vector3 } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import type { QualityPreset } from '../room/materials.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import { GLOW_ORDER, TAU, accumulateNormals, createGlowState, createSoftShell, orientOutward, sphereTopology } from './common.js';
import type { BodyModel, GlowLook } from './common.js';

const SHARD: GlowLook = { deep: 0xffa259, bright: 0xfff6e6, gain: 1.2, emit: 1.4, beat: 1 };
const ORB: GlowLook = { deep: 0xff8a2e, bright: 0xffe2b8, gain: 0.9, emit: 1.1, beat: 0.9 };

/** A closed scalene shard with flat facets, shared by every shard inside one visitor. */
function shardGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([
    0.95, 0.1, 0.08, -0.5, 0.1, 0.6, -0.42, 0.1, -0.55,
    0.76, -0.1, 0.064, -0.4, -0.1, 0.48, -0.336, -0.1, -0.44,
  ]), 3));
  geometry.setIndex([0, 1, 2, 5, 4, 3, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0]);
  orientOutward(geometry);
  const flat = geometry.toNonIndexed();
  geometry.dispose();
  flat.computeVertexNormals();
  return flat;
}

/** A smooth unit sphere: the surface an orb's radiance falls off from. */
function orbGeometry(): BufferGeometry {
  const topology = sphereTopology(8, 6);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(topology.positions.slice(), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(topology.positions.length), 3));
  geometry.setIndex(new BufferAttribute(topology.index, 1));
  accumulateNormals(geometry);
  return geometry;
}

/** Seeded cluster of at most BODY_BUDGETS.fragments motes, with no autonomous decisions. */
export function createFragmentBody(seed: number, quality: QualityPreset): BodyModel {
  const rand = makeRandom(seed);
  const count = quality === 'high' ? 14 + Math.floor(rand() * 5) : 8 + Math.floor(rand() * 3);
  const orbCount = Math.ceil(count * 0.4);
  const group = new Group(); group.name = 'body-visitor';
  const fit = new Group(); fit.name = 'body-visitor-fit'; group.add(fit);
  const state = createGlowState();
  const shardMaterial = createSoftShell(SHARD, state, 0.7, 0.95), orbMaterial = createSoftShell(ORB, state, 1.8, 0.85);
  const shard = new InstancedMesh(shardGeometry(), shardMaterial, count - orbCount);
  shard.name = 'body-visitor-shards';
  const orb = new InstancedMesh(orbGeometry(), orbMaterial, orbCount);
  orb.name = 'body-visitor-orbs';
  const shardVertices = shard.geometry.getAttribute('position').array as Float32Array;
  const orbVertices = orb.geometry.getAttribute('position').array as Float32Array;
  for (const mesh of [shard, orb]) { mesh.instanceMatrix.setUsage(DynamicDrawUsage); mesh.renderOrder = GLOW_ORDER.core; fit.add(mesh); }
  // Motes 0..orbCount-1 are orbs and take the six axes, so the soft glows outline the cluster.
  const plans = new Float32Array(count * 3), sizes = new Float32Array(count * 3), phases = new Float32Array(count);
  const axes: Vector3[] = [], rotations: Quaternion[] = [], positions: Vector3[] = [], scales: Vector3[] = [], matrices: Matrix4[] = [];
  const anchors = [[-0.42, 0, 0], [0.42, 0, 0], [0, -0.42, 0], [0, 0.42, 0], [0, 0, -0.42], [0, 0, 0.42]];
  for (let i = 0; i < count; i++) {
    const point = i < anchors.length ? anchors[i] : [rand() * 0.8 - 0.4, rand() * 0.8 - 0.4, rand() * 0.8 - 0.4];
    plans.set(point, i * 3);
    if (i < orbCount) sizes.set([0.07 + rand() * 0.03, 0.07 + rand() * 0.03, 0.07 + rand() * 0.03], i * 3);
    else sizes.set([0.07 + rand() * 0.035, 0.1 + rand() * 0.1, 0.06 + rand() * 0.04], i * 3);
    phases[i] = rand() * TAU;
    const axis = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5); if (axis.lengthSq() < 1e-5) axis.set(0, 1, 0); axis.normalize(); axes.push(axis);
    rotations.push(new Quaternion()); positions.push(new Vector3()); scales.push(new Vector3()); matrices.push(new Matrix4());
  }
  const box = new Box3(), sphere = new Sphere(), bounds = new Box3(), scratch = new Vector3();
  let ex = 0.28, ey = 0.45, ez = 0.28, spreadX = 1, spreadY = 1, spreadZ = 1, moteScale = 1, time = 0;
  function deform(nextTime: number, pulse: number, level: number): void {
    time = nextTime; state.pulse.value = pulse; box.makeEmpty();
    const drift = 1 + 0.5 * level;
    for (let i = 0; i < count; i++) {
      const isOrb = i < orbCount, phase = phases[i];
      positions[i].set((plans[i * 3] * spreadX + 0.035 * drift * Math.sin(time * 0.45 + phase)) * ex,
        (plans[i * 3 + 1] * spreadY + 0.025 * drift * Math.sin(time * 0.31 + phase * 1.3)) * ey + ey / 2,
        (plans[i * 3 + 2] * spreadZ + 0.035 * drift * Math.cos(time * 0.38 + phase)) * ez);
      rotations[i].setFromAxisAngle(axes[i], phase + time * (0.18 + i * 0.013) * (1 + 0.8 * level));
      // A sound shrinks every mote; the cluster keeps its footprint around them.
      const breathe = moteScale * (1 - 0.2 * pulse);
      scales[i].set(sizes[i * 3] * ex * breathe, sizes[i * 3 + 1] * ey * breathe, sizes[i * 3 + 2] * ez * breathe);
      matrices[i].compose(positions[i], rotations[i], scales[i]);
      (isOrb ? orb : shard).setMatrixAt(isOrb ? i : i - orbCount, matrices[i]);
      const e = matrices[i].elements, vertices = isOrb ? orbVertices : shardVertices;
      for (let v = 0; v < vertices.length; v += 3) {
        box.expandByPoint(scratch.set(e[0] * vertices[v] + e[4] * vertices[v + 1] + e[8] * vertices[v + 2] + e[12],
          e[1] * vertices[v] + e[5] * vertices[v + 1] + e[9] * vertices[v + 2] + e[13],
          e[2] * vertices[v] + e[6] * vertices[v + 1] + e[10] * vertices[v + 2] + e[14]));
      }
    }
    shard.instanceMatrix.needsUpdate = true; orb.instanceMatrix.needsUpdate = true;
    const sx = ex / (box.max.x - box.min.x), sy = ey / (box.max.y - box.min.y), sz = ez / (box.max.z - box.min.z);
    fit.scale.set(sx, sy, sz); fit.position.set(-ex / 2 - sx * box.min.x, -sy * box.min.y, -ez / 2 - sz * box.min.z);
    sphere.center.copy(box.min).add(box.max).multiplyScalar(0.5); sphere.radius = box.getSize(scratch).length() / 2;
    shard.boundingBox = box; shard.boundingSphere = sphere; orb.boundingBox = box; orb.boundingSphere = sphere;
  }
  return { group, deform,
    rebuild(extents: Vec3, form: BodyForm) {
      ex = extents.x; ey = extents.y; ez = extents.z;
      spreadX = form === 'extended' ? 0.7 : form === 'porous' ? 1.2 : 1;
      spreadY = form === 'porous' ? 1.15 : 1; spreadZ = form === 'extended' ? 1.4 : form === 'porous' ? 1.2 : 1;
      moteScale = form === 'porous' ? 0.75 : 1;
      bounds.min.set(-ex / 2, 0, -ez / 2); bounds.max.set(ex / 2, ey, ez / 2); deform(time, 0, 0);
    },
    setEmitter(value) { state.glow.value = value; },
    measureBounds(target) { return target.copy(bounds); },
    dispose() { shard.dispose(); orb.dispose(); shard.geometry.dispose(); orb.geometry.dispose(); shardMaterial.dispose(); orbMaterial.dispose(); group.clear(); },
  };
}
