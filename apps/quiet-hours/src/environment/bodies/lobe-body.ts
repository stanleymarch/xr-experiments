/**
 * RESIDENT//01 — three to five viscous, slowly deforming lobes around opaque
 * inner structures, in milky turquoise. The shell is translucent in the high
 * preset and opaque in the low preset.
 *
 * Slow travelling dents and sound contractions reshape the shell. A child
 * fitting group maps its measured visible envelope onto the simulated
 * extents after deformation, keeping contact at the supporting surface
 * and preventing cosmetic animation from changing collider dimensions.
 */
import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, Mesh, MeshStandardMaterial, Sphere } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import type { QualityPreset } from '../room/materials.js';
import { TAU, clamp, publishBounds, sphereTopology, accumulateNormals } from './common.js';
import type { BodyModel, SphereTopology } from './common.js';

/** Inward dent depth as a fraction of the local lobe radius (kept < 1 cm). */
const IDLE_AMP = 0.035;
/** Extra inward contraction while a sound plays, as a fraction of the local radius. */
const PULSE_AMP = 0.16;
/** Idle dent speed in rad/s: one slow wave roughly every 8 seconds. */
const IDLE_RATE = 0.75;
/** Contact flattening band, as a fraction of the body height. */
const CONTACT = 0.22;

const SHELL_COLOR = 0xa9d8cd;
const SHELL_EMISSIVE = 0x2f8f80;
const CORE_COLOR = 0x74b7a9;

/** One copied sphere topology inside one lobe. */
interface Unit {
  topology: SphereTopology;
  lobe: number;
  offset: Float32Array;
  radiusFactor: number;
  response: number;
}

const FORM_MODIFIERS: Record<BodyForm, { spread: [number, number, number]; radius: [number, number, number] }> = {
  compact: { spread: [1, 1, 1], radius: [1, 1, 1] },
  extended: { spread: [0.82, 0.96, 1.42], radius: [0.88, 1, 1.18] },
  porous: { spread: [1.28, 1.12, 1.28], radius: [0.8, 0.86, 0.8] },
};

/** Translucent shell opacity per form; the low preset renders opaque. */
const FORM_OPACITY: Record<BodyForm, number> = { compact: 0.62, extended: 0.54, porous: 0.44 };

/** Normalized lobe plan in body-box units: x,z in [-0.5, 0.5], y in [0, 1]. */
interface LobePlan {
  cx: number;
  cy: number;
  cz: number;
  rx: number;
  ry: number;
  rz: number;
}

interface Lobe {
  cx: number;
  cy: number;
  cz: number;
  rx: number;
  ry: number;
  rz: number;
  tilt: Float32Array;
  phase: number;
}

interface Block {
  start: number;
  count: number;
  lobe: number;
}

function packUnits(units: readonly Unit[]): { geometry: BufferGeometry; blocks: Block[] } {
  let vertices = 0;
  let indices = 0;
  for (const unit of units) {
    vertices += unit.topology.positions.length / 3;
    indices += unit.topology.index.length;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const dirs = new Float32Array(vertices * 3);
  const offsets = new Float32Array(vertices * 3);
  const radii = new Float32Array(vertices);
  const responses = new Float32Array(vertices);
  const index = new Uint32Array(indices);
  const blocks: Block[] = [];
  let vertexCursor = 0;
  let indexCursor = 0;
  for (const unit of units) {
    const count = unit.topology.positions.length / 3;
    blocks.push({ start: vertexCursor, count, lobe: unit.lobe });
    dirs.set(unit.topology.positions, vertexCursor * 3);
    for (let i = 0; i < count; i++) {
      offsets[(vertexCursor + i) * 3] = unit.offset[0];
      offsets[(vertexCursor + i) * 3 + 1] = unit.offset[1];
      offsets[(vertexCursor + i) * 3 + 2] = unit.offset[2];
      radii[vertexCursor + i] = unit.radiusFactor;
      responses[vertexCursor + i] = unit.response;
    }
    for (let i = 0; i < unit.topology.index.length; i++) {
      index[indexCursor++] = unit.topology.index[i] + vertexCursor;
    }
    vertexCursor += count;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('aDir', new BufferAttribute(dirs, 3));
  geometry.setAttribute('aOffset', new BufferAttribute(offsets, 3));
  geometry.setAttribute('aRadius', new BufferAttribute(radii, 1));
  geometry.setAttribute('aResponse', new BufferAttribute(responses, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  return { geometry, blocks };
}

export function createLobeBody(seed: number, quality: QualityPreset): BodyModel {
  const group = new Group();
  group.name = 'body-r01';
  const fit = new Group(); fit.name = 'body-r01-fit'; group.add(fit);

  const rand = makeRandom(seed);
  const lobeCount = 3 + Math.floor(rand() * 3);
  const jx = rand() * 2 - 1;
  const jz = rand() * 2 - 1;
  const jy = rand() * 2 - 1;
  const plans: LobePlan[] = [
    { cx: 0, cy: 0.32, cz: 0, rx: 0.5, ry: 0.32, rz: 0.5 },
    { cx: 0.13 * jx, cy: 0.67, cz: 0.11 * jz, rx: 0.3, ry: 0.34, rz: 0.3 },
    { cx: -0.21 * jx, cy: 0.52, cz: -0.23 * jz, rx: 0.24, ry: 0.27, rz: 0.24 },
    { cx: 0.12 * jy, cy: 0.42, cz: -0.34 * jz, rx: 0.2, ry: 0.23, rz: 0.2 },
    { cx: -0.07 * jy, cy: 0.82, cz: 0.09 * jz, rx: 0.16, ry: 0.19, rz: 0.16 },
  ].slice(0, lobeCount);

  const shellTopology = quality === 'high' ? sphereTopology(20, 14) : sphereTopology(12, 8);
  const kernelTopology = quality === 'high' ? sphereTopology(10, 7) : null;
  const organelleTopology = quality === 'high' ? sphereTopology(7, 5) : null;
  const zero = new Float32Array(3);
  const shellUnits: Unit[] = [];
  const innerUnits: Unit[] = [];
  const tilts: Float32Array[] = [];
  const phases: number[] = [];
  for (let lobe = 0; lobe < lobeCount; lobe++) {
    shellUnits.push({ topology: shellTopology, lobe, offset: zero, radiusFactor: 1, response: 1 });
    const tilt = new Float32Array(9);
    const axisX = rand() * 2 - 1;
    const axisZ = rand() * 2 - 1;
    const angle = (rand() * 2 - 1) * 0.22;
    const ny = 0.35 + rand() * 0.4;
    const length = Math.hypot(axisX, ny, axisZ);
    const ux = axisX / length;
    const uy = ny / length;
    const uz = axisZ / length;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    // Rodrigues rotation matrix, fixed per lobe for the life of the body.
    tilt[0] = c + ux * ux * (1 - c);
    tilt[1] = ux * uy * (1 - c) - uz * s;
    tilt[2] = ux * uz * (1 - c) + uy * s;
    tilt[3] = uy * ux * (1 - c) + uz * s;
    tilt[4] = c + uy * uy * (1 - c);
    tilt[5] = uy * uz * (1 - c) - ux * s;
    tilt[6] = uz * ux * (1 - c) - uy * s;
    tilt[7] = uz * uy * (1 - c) + ux * s;
    tilt[8] = c + uz * uz * (1 - c);
    tilts.push(tilt);
    phases.push(rand() * TAU);
    const offsets = new Float32Array(9);
    const base = rand() * TAU;
    for (let organelle = 0; organelle < 3; organelle++) {
      const around = base + (organelle * TAU) / 3;
      offsets[organelle * 3] = 0.2 * Math.cos(around);
      offsets[organelle * 3 + 1] = 0.1 * (organelle === 1 ? -0.6 : 0.8);
      offsets[organelle * 3 + 2] = 0.2 * Math.sin(around);
    }
    if (kernelTopology && organelleTopology) {
      innerUnits.push({ topology: kernelTopology, lobe, offset: zero, radiusFactor: 0.42, response: 0.55 });
      for (let organelle = 0; organelle < 3; organelle++) {
        innerUnits.push({
          topology: organelleTopology,
          lobe,
          offset: offsets.subarray(organelle * 3, organelle * 3 + 3),
          radiusFactor: 0.15,
          response: 0.4,
        });
      }
    }
  }

  const shell = packUnits(shellUnits);
  const inner = quality === 'high' ? packUnits(innerUnits) : null;
  const shellMaterial = new MeshStandardMaterial({
    color: SHELL_COLOR,
    emissive: SHELL_EMISSIVE,
    emissiveIntensity: 0.05,
    roughness: 0.34,
    metalness: 0.02,
    transparent: quality === 'high',
    opacity: quality === 'high' ? FORM_OPACITY.compact : 1,
    depthWrite: quality === 'low',
  });
  const shellMesh = new Mesh(shell.geometry, shellMaterial);
  shellMesh.name = 'body-r01-shell';
  shellMesh.receiveShadow = true;
  fit.add(shellMesh);
  let innerMaterial: MeshStandardMaterial | null = null;
  let innerMesh: Mesh | null = null;
  if (inner) {
    innerMaterial = new MeshStandardMaterial({
      color: CORE_COLOR,
      emissive: SHELL_EMISSIVE,
      emissiveIntensity: 0.08,
      roughness: 0.5,
      metalness: 0.05,
    });
    innerMesh = new Mesh(inner.geometry, innerMaterial);
    innerMesh.name = 'body-r01-core';
    innerMesh.castShadow = true;
    innerMesh.receiveShadow = true;
    fit.add(innerMesh);
  }

  const lobes: Lobe[] = [];
  const shellBox = new Box3();
  const shellSphere = new Sphere();
  const innerBox = new Box3();
  const innerSphere = new Sphere();
  let time = 0;
  let extents: Vec3 = { x: 0, y: 0, z: 0 };

  function rebuild(nextExtents: Vec3, nextForm: BodyForm): void {
    const ex = clamp(nextExtents.x, 0.05, 1.4);
    const ey = clamp(nextExtents.y, 0.05, 1.4);
    const ez = clamp(nextExtents.z, 0.05, 1.4);
    extents = { x: ex, y: ey, z: ez };
    shellMaterial.opacity = quality === 'high' ? FORM_OPACITY[nextForm] : 1;
    const modifier = FORM_MODIFIERS[nextForm];
    // Normalized plan under the form modifier, then an affine remap of the
    // union of the lobe ellipsoids onto the extents box, so the assembly
    // always fills exactly the volume the simulation describes.
    const cx: number[] = [];
    const cy: number[] = [];
    const cz: number[] = [];
    const rx: number[] = [];
    const ry: number[] = [];
    const rz: number[] = [];
    for (let lobe = 0; lobe < lobeCount; lobe++) {
      const plan = plans[lobe];
      cx.push(plan.cx * modifier.spread[0]);
      cy.push(plan.cy * modifier.spread[1]);
      cz.push(plan.cz * modifier.spread[2]);
      rx.push(plan.rx * modifier.radius[0]);
      ry.push(plan.ry * modifier.radius[1]);
      rz.push(plan.rz * modifier.radius[2]);
    }
    const bounds = [0, 1, 2].map((axis) => {
      const centres = [cx, cy, cz][axis];
      const radii = [rx, ry, rz][axis];
      let min = Infinity;
      let max = -Infinity;
      for (let lobe = 0; lobe < lobeCount; lobe++) {
        min = Math.min(min, centres[lobe] - radii[lobe]);
        max = Math.max(max, centres[lobe] + radii[lobe]);
      }
      return { min, max };
    });
    const target = [
      { lo: -ex / 2, hi: ex / 2 },
      { lo: 0, hi: ey },
      { lo: -ez / 2, hi: ez / 2 },
    ];
    lobes.length = 0;
    for (let lobe = 0; lobe < lobeCount; lobe++) {
      const scale = [
        (target[0].hi - target[0].lo) / (bounds[0].max - bounds[0].min),
        (target[1].hi - target[1].lo) / (bounds[1].max - bounds[1].min),
        (target[2].hi - target[2].lo) / (bounds[2].max - bounds[2].min),
      ];
      lobes.push({
        cx: target[0].lo + (cx[lobe] - bounds[0].min) * scale[0],
        cy: target[1].lo + (cy[lobe] - bounds[1].min) * scale[1],
        cz: target[2].lo + (cz[lobe] - bounds[2].min) * scale[2],
        rx: rx[lobe] * scale[0],
        ry: ry[lobe] * scale[1],
        rz: rz[lobe] * scale[2],
        tilt: tilts[lobe],
        phase: phases[lobe],
      });
    }
    deform(time, 0, 0);
  }

  function deformInto(
    geometry: BufferGeometry,
    blocks: readonly Block[],
    pulse: number,
    contactHeight: number,
    box: Box3,
  ): void {
    const position = geometry.getAttribute('position');
    const p = position.array as Float32Array;
    const dirs = (geometry.getAttribute('aDir').array as Float32Array);
    const offsets = (geometry.getAttribute('aOffset').array as Float32Array);
    const radii = (geometry.getAttribute('aRadius').array as Float32Array);
    const responses = (geometry.getAttribute('aResponse').array as Float32Array);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const block of blocks) {
      const lobe = lobes[block.lobe];
      const idlePhase = IDLE_RATE * time + lobe.phase;
      const tilt = lobe.tilt;
      for (let i = 0; i < block.count; i++) {
        const v = block.start + i;
        const dx = dirs[v * 3];
        const dy = dirs[v * 3 + 1];
        const dz = dirs[v * 3 + 2];
        const dent = 0.5 + 0.5 * Math.sin(idlePhase + 2.1 * dy + 1.7 * dx + 0.9 * dz);
        const throb = pulse * responses[v] * (0.35 + 0.65 * (0.5 + 0.5 * dy));
        const scale = 1 - IDLE_AMP * dent - PULSE_AMP * throb;
        const qx = offsets[v * 3] + dx * radii[v];
        const qy = offsets[v * 3 + 1] + dy * radii[v];
        const qz = offsets[v * 3 + 2] + dz * radii[v];
        const tx = tilt[0] * qx + tilt[1] * qy + tilt[2] * qz;
        const ty = tilt[3] * qx + tilt[4] * qy + tilt[5] * qz;
        const tz = tilt[6] * qx + tilt[7] * qy + tilt[8] * qz;
        let px = lobe.cx + tx * lobe.rx * scale;
        let py = lobe.cy + ty * lobe.ry * scale;
        const pz = lobe.cz + tz * lobe.rz * scale;
        if (py < contactHeight) {
          // A resting viscous body flattens where it meets the surface.
          const u = py / contactHeight;
          py = contactHeight * (2 * u - u * u);
        }
        p[v * 3] = px;
        p[v * 3 + 1] = py;
        p[v * 3 + 2] = pz;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
    }
    box.min.set(minX, minY, minZ);
    box.max.set(maxX, maxY, maxZ);
    position.needsUpdate = true;
    accumulateNormals(geometry);
  }

  function deform(nextTime: number, pulse: number, _level: number): void {
    time = nextTime;
    const contactHeight = CONTACT * extents.y;
    deformInto(shell.geometry, shell.blocks, pulse, contactHeight, shellBox);
    publishBounds(shell.geometry, shellBox, shellSphere);
    if (inner && innerMesh) {
      deformInto(inner.geometry, inner.blocks, pulse, contactHeight, innerBox);
      publishBounds(inner.geometry, innerBox, innerSphere);
    }
    const sx = extents.x / (shellBox.max.x - shellBox.min.x);
    const sy = extents.y / (shellBox.max.y - shellBox.min.y);
    const sz = extents.z / (shellBox.max.z - shellBox.min.z);
    fit.scale.set(sx, sy, sz);
    fit.position.set(-extents.x / 2 - sx * shellBox.min.x, -sy * shellBox.min.y, -extents.z / 2 - sz * shellBox.min.z);
  }

  return {
    group,
    rebuild,
    deform,
    setEmitter(value) {
      shellMaterial.emissiveIntensity = 0.05 + value * 0.9;
      if (innerMaterial) innerMaterial.emissiveIntensity = 0.08 + value * 2;
    },
    measureBounds(target) {
      target.min.set(-extents.x / 2, 0, -extents.z / 2);
      target.max.set(extents.x / 2, extents.y, extents.z / 2);
      return target;
    },
    dispose() {
      shell.geometry.dispose();
      shellMaterial.dispose();
      if (inner && innerMaterial) {
        inner.geometry.dispose();
        innerMaterial.dispose();
      }
      group.clear();
    },
  };
}
