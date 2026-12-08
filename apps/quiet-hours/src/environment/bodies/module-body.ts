/**
 * RESIDENT//02 — a lattice of instanced modules and the links between them,
 * in smoky blue and violet. Modules drift, tumble and breathe; links follow
 * the drifting nodes like a frame being re-hung.
 *
 * The whole assembly lives inside a normalizer group whose scale is fitted
 * every update so the visible bounds equal the extents handed over by the
 * simulation, exactly: the lattice never pokes outside its collider, and it
 * always touches all six faces of the extents box.
 */
import {
  Box3,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Sphere,
  Vector3,
} from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import type { QualityPreset } from '../room/materials.js';
import { TAU, clamp } from './common.js';
import type { BodyModel } from './common.js';

const MODULE_COLOR_A = 0x6d7ab8;
const MODULE_COLOR_B = 0x8a6fae;
const LINK_COLOR = 0x52466f;
const MODULE_EMISSIVE = 0x5c6398;

/** Normalized node plan relative to the box centre; faces at +-0.5. */
const NODE_PLAN: readonly { x: number; y: number; z: number }[] = [
  { x: 0, y: -0.1, z: 0 },
  { x: 0.02, y: 0.16, z: 0.04 },
  { x: 0.34, y: -0.3, z: 0.3 },
  { x: -0.34, y: -0.3, z: 0.3 },
  { x: 0.34, y: -0.3, z: -0.3 },
  { x: -0.34, y: -0.3, z: -0.3 },
  { x: 0.36, y: 0.02, z: -0.12 },
  { x: -0.36, y: 0.02, z: 0.12 },
  { x: 0.1, y: 0.02, z: 0.4 },
  { x: -0.1, y: 0.02, z: -0.4 },
  { x: 0.16, y: 0.34, z: 0.1 },
  { x: -0.16, y: 0.34, z: -0.1 },
  { x: 0, y: 0.42, z: 0.06 },
  { x: 0, y: 0.06, z: 0.46 },
];
/** Node indices kept in the low preset (must span all six faces). */
const LOW_NODES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12];
const LOW_LINKS = 13;
const HIGH_LINKS = 21;

const FORM_SPREAD: Record<BodyForm, [number, number, number]> = {
  compact: [1, 1, 1],
  extended: [0.72, 0.94, 1.45],
  porous: [1.3, 1.12, 1.3],
};
const FORM_MODULE: Record<BodyForm, [number, number, number]> = {
  compact: [1, 1, 1],
  extended: [0.85, 1, 1.15],
  porous: [0.78, 0.9, 0.78],
};

/** Distinct vertex positions of a geometry (for exact instance bounds). */
function uniqueVertices(geometry: BufferGeometry): Float32Array {
  const position = geometry.getAttribute('position');
  const seen = new Set<string>();
  const out: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(x, y, z);
    }
  }
  return new Float32Array(out);
}

export function createModuleBody(seed: number, quality: QualityPreset): BodyModel {
  const group = new Group();
  group.name = 'body-r02';

  const rand = makeRandom(seed);
  const nodeIndices = quality === 'high' ? NODE_PLAN.map((_, index) => index) : LOW_NODES;
  const nodeCount = nodeIndices.length;
  const linkBudget = quality === 'high' ? HIGH_LINKS : LOW_LINKS;
  const sides = quality === 'high' ? 8 : 5;

  // Seeded per-node character: jitter, tumble axis and rate, drift phases.
  const jitter: Float32Array[] = [];
  const tumbleAxis: Vector3[] = [];
  const tumbleRate: number[] = [];
  const driftPhase: Float32Array[] = [];
  const sizeJitter: number[] = [];
  for (let node = 0; node < nodeCount; node++) {
    const jx = (rand() * 2 - 1) * 0.045;
    const jy = (rand() * 2 - 1) * 0.03;
    const jz = (rand() * 2 - 1) * 0.045;
    jitter.push(new Float32Array([jx, jy, jz]));
    const ax = rand() * 2 - 1;
    const ay = rand() * 2 - 1;
    const az = rand() * 2 - 1;
    const axis = new Vector3(ax, ay, az);
    if (axis.lengthSq() < 1e-4) axis.set(0, 1, 0);
    axis.normalize();
    tumbleAxis.push(axis);
    tumbleRate.push((0.18 + rand() * 0.3) * (rand() < 0.5 ? -1 : 1));
    driftPhase.push(new Float32Array([rand() * TAU, rand() * TAU, rand() * TAU]));
    sizeJitter.push(0.88 + rand() * 0.24);
  }

  // Normalized positions (after jitter and a seeded yaw), fixed for the body.
  const layoutYaw = rand() * TAU;
  const cosYaw = Math.cos(layoutYaw);
  const sinYaw = Math.sin(layoutYaw);
  const plan: { x: number; y: number; z: number }[] = nodeIndices.map((index, node) => {
    const source = NODE_PLAN[index];
    const x = source.x + jitter[node][0];
    const z = source.z + jitter[node][2];
    return {
      x: x * cosYaw - z * sinYaw,
      y: source.y + jitter[node][1],
      z: x * sinYaw + z * cosYaw,
    };
  });

  // A minimum spanning tree first: no module floats without a load path.
  const pairs: { a: number; b: number; d: number }[] = [];
  for (let a = 0; a < nodeCount; a++) {
    for (let b = a + 1; b < nodeCount; b++) {
      const dx = plan[a].x - plan[b].x;
      const dy = plan[a].y - plan[b].y;
      const dz = plan[a].z - plan[b].z;
      pairs.push({ a, b, d: dx * dx + dy * dy + dz * dz });
    }
  }
  pairs.sort((left, right) => left.d - right.d);
  const degree = new Array<number>(nodeCount).fill(0);
  const components = Array.from({ length: nodeCount }, (_, index) => index);
  const connected = new Set<number>();
  const links: { a: number; b: number }[] = [];
  for (const pair of pairs) {
    const from = components[pair.a], to = components[pair.b];
    if (from === to) continue;
    for (let node = 0; node < nodeCount; node++) if (components[node] === to) components[node] = from;
    links.push({ a: pair.a, b: pair.b }); connected.add(pair.a * nodeCount + pair.b);
    degree[pair.a]++; degree[pair.b]++;
  }
  // Extra local braces stay sparse and respect the per-preset link budget.
  for (const pair of pairs) {
    if (links.length >= linkBudget) break;
    if (connected.has(pair.a * nodeCount + pair.b) || degree[pair.a] >= 3 || degree[pair.b] >= 3) continue;
    links.push({ a: pair.a, b: pair.b }); degree[pair.a]++; degree[pair.b]++;
  }

  const moduleGeometry = new IcosahedronGeometry(1, quality === 'high' ? 1 : 0);
  moduleGeometry.computeVertexNormals();
  const linkGeometry = new CylinderGeometry(1, 1, 1, sides, 1, true);
  const moduleVertices = uniqueVertices(moduleGeometry);
  const linkVertices = new Float32Array(sides * 6);
  for (let i = 0; i < sides; i++) {
    const angle = (TAU * i) / sides;
    const x = Math.cos(angle);
    const z = Math.sin(angle);
    linkVertices[i * 6] = x;
    linkVertices[i * 6 + 1] = 0.5;
    linkVertices[i * 6 + 2] = z;
    linkVertices[i * 6 + 3] = x;
    linkVertices[i * 6 + 4] = -0.5;
    linkVertices[i * 6 + 5] = z;
  }

  const material = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: MODULE_EMISSIVE,
    emissiveIntensity: 0.06,
    roughness: 0.42,
    metalness: 0.08,
  });
  const modules = new InstancedMesh(moduleGeometry, material, nodeCount);
  modules.name = 'body-r02-modules';
  modules.instanceMatrix.setUsage(DynamicDrawUsage);
  modules.castShadow = true;
  modules.receiveShadow = true;
  const linksMesh = new InstancedMesh(linkGeometry, material, Math.max(1, links.length));
  linksMesh.name = 'body-r02-links';
  linksMesh.instanceMatrix.setUsage(DynamicDrawUsage);
  linksMesh.count = links.length;
  linksMesh.receiveShadow = true;

  const normalizer = new Group();
  normalizer.name = 'body-r02-fit';
  normalizer.add(modules, linksMesh);
  group.add(normalizer);

  const tint = new Color();
  const moduleA = new Color(MODULE_COLOR_A);
  const moduleB = new Color(MODULE_COLOR_B);
  const linkTint = new Color(LINK_COLOR);
  for (let node = 0; node < nodeCount; node++) {
    modules.setColorAt(node, tint.copy(moduleA).lerp(moduleB, rand()));
  }
  for (let link = 0; link < links.length; link++) {
    linksMesh.setColorAt(link, linkTint);
  }

  // Preallocated working state.
  const rest: Float32Array = new Float32Array(nodeCount * 3);
  const half: Float32Array = new Float32Array(nodeCount * 3);
  const drift = new Float32Array(nodeCount * 3);
  const positions: Vector3[] = [];
  const quaternions: Quaternion[] = [];
  const scales: Vector3[] = [];
  const matrices: Matrix4[] = [];
  const scratchVector = new Vector3();
  const up = new Vector3(0, 1, 0);
  for (let node = 0; node < nodeCount; node++) {
    positions.push(new Vector3());
    quaternions.push(new Quaternion());
    scales.push(new Vector3());
    matrices.push(new Matrix4());
  }
  const linkPositions: Vector3[] = [];
  const linkQuats: Quaternion[] = [];
  const linkScales: Vector3[] = [];
  const linkMatrices: Matrix4[] = [];
  for (let link = 0; link < links.length; link++) {
    linkPositions.push(new Vector3());
    linkQuats.push(new Quaternion());
    linkScales.push(new Vector3());
    linkMatrices.push(new Matrix4());
  }
  const naturalBox = new Box3();
  const moduleBox = new Box3();
  const moduleSphere = new Sphere();
  const linkBox = new Box3();
  const linkSphere = new Sphere();
  const extentsBox = new Box3();
  let driftAmplitude = 0.02;
  let time = 0;
  let extents: Vec3 = { x: 0, y: 0, z: 0 };
  let linkRadius = 0.011;

  function writeInstance(mesh: InstancedMesh, vertices: Float32Array, index: number, matrix: Matrix4, box: Box3): void {
    const e = matrix.elements;
    for (let i = 0; i < vertices.length; i += 3) {
      const x = e[0] * vertices[i] + e[4] * vertices[i + 1] + e[8] * vertices[i + 2] + e[12];
      const y = e[1] * vertices[i] + e[5] * vertices[i + 1] + e[9] * vertices[i + 2] + e[13];
      const z = e[2] * vertices[i] + e[6] * vertices[i + 1] + e[10] * vertices[i + 2] + e[14];
      box.min.x = Math.min(box.min.x, x);
      box.max.x = Math.max(box.max.x, x);
      box.min.y = Math.min(box.min.y, y);
      box.max.y = Math.max(box.max.y, y);
      box.min.z = Math.min(box.min.z, z);
      box.max.z = Math.max(box.max.z, z);
    }
    mesh.setMatrixAt(index, matrix);
  }

  function rebuild(nextExtents: Vec3, form: BodyForm): void {
    const ex = clamp(nextExtents.x, 0.05, 1.4);
    const ey = clamp(nextExtents.y, 0.05, 1.4);
    const ez = clamp(nextExtents.z, 0.05, 1.4);
    extents = { x: ex, y: ey, z: ez };
    extentsBox.min.set(-ex / 2, 0, -ez / 2);
    extentsBox.max.set(ex / 2, ey, ez / 2);
    driftAmplitude = 0.05 * Math.min(ex, ey, ez);
    linkRadius = 0.025 * Math.min(ex, ez);
    const spread = FORM_SPREAD[form];
    const moduleForm = FORM_MODULE[form];
    for (let node = 0; node < nodeCount; node++) {
      rest[node * 3] = plan[node].x * spread[0] * ex;
      rest[node * 3 + 1] = plan[node].y * spread[1] * ey + ey / 2;
      rest[node * 3 + 2] = plan[node].z * spread[2] * ez;
      const size = sizeJitter[node];
      half[node * 3] = 0.1 * ex * moduleForm[0] * size;
      half[node * 3 + 1] = 0.085 * ey * moduleForm[1] * size;
      half[node * 3 + 2] = 0.1 * ez * moduleForm[2] * size;
    }
    deform(time, 0, 0);
  }

  function supportRadius(node: number): number {
    const dx = scratchVector.x / half[node * 3];
    const dy = scratchVector.y / half[node * 3 + 1];
    const dz = scratchVector.z / half[node * 3 + 2];
    return 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function deform(nextTime: number, pulse: number, level: number): void {
    time = nextTime;
    naturalBox.min.set(Infinity, Infinity, Infinity);
    naturalBox.max.set(-Infinity, -Infinity, -Infinity);
    for (let node = 0; node < nodeCount; node++) {
      const phase = driftPhase[node];
      const amp = driftAmplitude;
      drift[node * 3] = amp * Math.sin(0.42 * time + phase[0]);
      drift[node * 3 + 1] = 0.6 * amp * Math.sin(0.31 * time + phase[1]);
      drift[node * 3 + 2] = amp * Math.cos(0.36 * time + phase[2]);
      positions[node].set(rest[node * 3] + drift[node * 3], rest[node * 3 + 1] + drift[node * 3 + 1], rest[node * 3 + 2] + drift[node * 3 + 2]);
      quaternions[node].setFromAxisAngle(tumbleAxis[node], tumbleRate[node] * time);
      const breathe = 1 - 0.1 * pulse * (0.5 + 0.5 * Math.sin(0.8 * time + phase[0]));
      scales[node].set(half[node * 3] * breathe, half[node * 3 + 1] * breathe, half[node * 3 + 2] * breathe);
      matrices[node].compose(positions[node], quaternions[node], scales[node]);
      writeInstance(modules, moduleVertices, node, matrices[node], naturalBox);
    }
    const linkScale = 1 + 0.5 * pulse;
    for (let link = 0; link < links.length; link++) {
      const a = links[link].a;
      const b = links[link].b;
      scratchVector.copy(positions[b]).sub(positions[a]);
      const distance = scratchVector.length();
      if (distance < 1e-5) continue;
      scratchVector.divideScalar(distance);
      const tuck = 0.55 * (supportRadius(a) + supportRadius(b));
      const length = Math.max(distance - tuck, 0.004);
      linkPositions[link].copy(positions[a]).addScaledVector(scratchVector, distance / 2);
      linkQuats[link].setFromUnitVectors(up, scratchVector);
      linkScales[link].set(linkRadius * linkScale, length, linkRadius * linkScale);
      linkMatrices[link].compose(linkPositions[link], linkQuats[link], linkScales[link]);
      writeInstance(linksMesh, linkVertices, link, linkMatrices[link], naturalBox);
    }
    modules.instanceMatrix.needsUpdate = true;
    linksMesh.instanceMatrix.needsUpdate = true;

    // Fit the normalizer so the assembly's bounds become the extents box.
    const sx = extents.x / Math.max(naturalBox.max.x - naturalBox.min.x, 1e-6);
    const sy = extents.y / Math.max(naturalBox.max.y - naturalBox.min.y, 1e-6);
    const sz = extents.z / Math.max(naturalBox.max.z - naturalBox.min.z, 1e-6);
    normalizer.scale.set(sx, sy, sz);
    normalizer.position.set(
      -sx * naturalBox.min.x - extents.x / 2,
      -sy * naturalBox.min.y,
      -sz * naturalBox.min.z - extents.z / 2,
    );
    moduleBox.copy(naturalBox);
    linkBox.copy(naturalBox);
    modules.boundingBox = moduleBox;
    modules.boundingSphere = moduleSphere;
    linksMesh.boundingBox = linkBox;
    linksMesh.boundingSphere = linkSphere;
    moduleSphere.center.set((naturalBox.min.x + naturalBox.max.x) / 2, (naturalBox.min.y + naturalBox.max.y) / 2, (naturalBox.min.z + naturalBox.max.z) / 2);
    moduleSphere.radius = naturalBox.getSize(scratchVector).length() / 2 + 1e-4;
    linkSphere.copy(moduleSphere);
  }

  return {
    group,
    rebuild,
    deform,
    setEmitter(value) {
      material.emissiveIntensity = 0.06 + value * 1.2;
    },
    measureBounds(target) {
      return target.copy(extentsBox);
    },
    dispose() {
      moduleGeometry.dispose();
      linkGeometry.dispose();
      material.dispose();
      modules.dispose();
      linksMesh.dispose();
      group.clear();
    },
  };
}
