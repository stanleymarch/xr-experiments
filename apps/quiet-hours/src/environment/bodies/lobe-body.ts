/**
 * RESIDENT//01 — three to five lobes of soft inner glow wrapped in a loose
 * net of luminous gauze bands, teal. Every band is an open translucent
 * strip, so the bedding, the other lobes and the far side of the same lobe
 * stay visible through the body.
 *
 * Slow travelling dents, a latitude wander and a fine flutter reshape the
 * bands; a sound draws them in. A child fitting group maps the measured
 * visible envelope onto the simulated extents after deformation, keeping
 * contact with the supporting surface and preventing cosmetic animation
 * from changing collider dimensions.
 */
import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, Mesh, Sphere } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import type { QualityPreset } from '../room/materials.js';
import {
  GLOW_ORDER, TAU, accumulateNormals, clamp, createGlowState, createSheet, createSoftShell, packSpheres, publishBounds, sphereTopology,
} from './common.js';
import type { BodyModel, GlowLook, GlowState, SheetShape, SphereTopology } from './common.js';

/** Inward dent depth as a fraction of the local lobe radius. */
const IDLE_AMP = 0.035;
/** Extra inward contraction while a sound plays, strongest at the top of a lobe. */
const PULSE_AMP = 0.16;
/** Idle dent speed in rad/s: one slow wave roughly every 8 seconds. */
const IDLE_RATE = 0.75;
/** Contact flattening band, as a fraction of the body height. */
const CONTACT = 0.22;
/** Band half-width in radians by form: `porous` opens the net. */
const BAND_WIDTH: Record<BodyForm, number> = { compact: 1, extended: 1.1, porous: 0.74 };
/** Latitude wander and fine flutter of a band, in radians; a sound stirs the flutter. */
const WANDER = 0.3;
const FLUTTER = 0.05;
/** Inner glow radius as a fraction of its lobe. */
const CORE_RADIUS = 0.84;
/** Bands around one lobe and quad rows along one band; a row has three vertices. */
const BANDS = { high: 3, low: 2 } as const;
const ROWS = { high: 30, low: 18 } as const;
const COLUMNS = 3;

const VEIL: GlowLook = { deep: 0x0e7f82, bright: 0xa8fff4, gain: 1, emit: 1.5, beat: 1.1 };
const CORE: GlowLook = { deep: 0x0a5c66, bright: 0x5ae9dc, gain: 0.6, emit: 1.1, beat: 0.8 };
const GAUZE: SheetShape = { fill: 0.34, rim: 0.5, rimPower: 2.4, edge: 0.7, root: 0, weave: [9, 30, 0.8] };

const FORM_MODIFIERS: Record<BodyForm, { spread: [number, number, number]; radius: [number, number, number] }> = {
  compact: { spread: [1, 1, 1], radius: [1, 1, 1] },
  extended: { spread: [0.82, 0.96, 1.42], radius: [0.88, 1, 1.18] },
  porous: { spread: [1.28, 1.12, 1.28], radius: [0.8, 0.86, 0.8] },
};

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
  phase: number;
}

interface Band {
  lobe: number;
  /** Orthonormal basis: a and b span the band's great circle, n is across it. */
  a: Float32Array;
  b: Float32Array;
  n: Float32Array;
  /** First vertex; a band owns consecutive rows of `COLUMNS` vertices. */
  start: number;
  theta0: number;
  sweep: number;
  /** Half-width in radians, at rest and as the current form leaves it. */
  restWidth: number;
  width: number;
  wanderRate: number;
  wanderFrequency: number;
  flutter: number;
  phase: number;
  tint: number;
}

/** `aUv` is static (along 0..1, across -1..1); positions and normals are rewritten every update. */
function bandGeometry(bands: Band[], rows: number): BufferGeometry {
  const rowVertices = COLUMNS;
  const vertexCount = bands.length * (rows + 1) * rowVertices;
  const uv = new Float32Array(vertexCount * 2);
  const tints = new Float32Array(vertexCount);
  const index = new Uint32Array(bands.length * rows * (rowVertices - 1) * 6);
  let cursor = 0;
  bands.forEach((band, b) => {
    const base = b * (rows + 1) * rowVertices;
    band.start = base;
    for (let v = base; v < base + (rows + 1) * rowVertices; v++) {
      uv[v * 2] = Math.floor((v - base) / rowVertices) / rows;
      uv[v * 2 + 1] = (((v - base) % rowVertices) / (rowVertices - 1)) * 2 - 1;
      tints[v] = band.tint;
    }
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < rowVertices - 1; col++) {
        const p = base + row * rowVertices + col, far = p + rowVertices;
        index[cursor++] = p;
        index[cursor++] = p + 1;
        index[cursor++] = far + 1;
        index[cursor++] = p;
        index[cursor++] = far + 1;
        index[cursor++] = far;
      }
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertexCount * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(vertexCount * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('aUv', new BufferAttribute(uv, 2));
  geometry.setAttribute('aTint', new BufferAttribute(tints, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** A great circle: `azimuth` and a seeded tilt turn it. A meridian stands upright, a rim lies flat. */
function bandBasis(meridian: boolean, azimuth: number, tilt: number): [Float32Array, Float32Array, Float32Array] {
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const n = meridian ? [ct * Math.cos(azimuth), st, ct * Math.sin(azimuth)] : [st * Math.cos(azimuth), ct, st * Math.sin(azimuth)];
  // The reference pole is the axis furthest from n, so their cross product never collapses.
  const r = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const a = [r[1] * n[2] - r[2] * n[1], r[2] * n[0] - r[0] * n[2], r[0] * n[1] - r[1] * n[0]];
  const length = Math.hypot(a[0], a[1], a[2]);
  return [
    new Float32Array([a[0] / length, a[1] / length, a[2] / length]),
    new Float32Array([n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]]),
    new Float32Array(n),
  ];
}

export function createLobeBody(seed: number, quality: QualityPreset): BodyModel {
  const group = new Group();
  group.name = 'body-r01';
  const fit = new Group(); fit.name = 'body-r01-fit'; group.add(fit);
  const state = createGlowState();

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
  const phases: number[] = [];
  for (let lobe = 0; lobe < lobeCount; lobe++) phases.push(rand() * TAU);

  // One flat rim and upright meridians around every lobe: together they reach all six faces of the lobe.
  const bandCount = BANDS[quality];
  const rows = ROWS[quality];
  const bands: Band[] = [];
  for (let lobe = 0; lobe < lobeCount; lobe++) {
    const first = rand() * TAU;
    for (let k = 0; k < bandCount; k++) {
      const meridian = k > 0;
      const azimuth = k === 0 ? rand() * TAU : k === 1 ? first : first + 0.35 * Math.PI + rand() * 0.3 * Math.PI;
      const [a, b, n] = bandBasis(meridian, azimuth, (rand() * 2 - 1) * 0.34);
      bands.push({
        lobe, a, b, n, start: 0,
        theta0: -0.85 * Math.PI + rand() * 0.3 * Math.PI,
        sweep: 1.5 * Math.PI + rand() * 0.4 * Math.PI,
        restWidth: (0.3 + rand() * 0.12) * (meridian ? 1 : 1.3),
        width: 0,
        wanderRate: 0.35 + rand() * 0.3,
        wanderFrequency: 1.5 + rand(),
        flutter: 5 + rand() * 3,
        phase: rand() * TAU,
        tint: rand(),
      });
    }
  }

  const veilGeometry = bandGeometry(bands, rows);
  const veilMaterial = createSheet(VEIL, state, GAUZE);
  const veil = new Mesh(veilGeometry, veilMaterial);
  veil.name = 'body-r01-veil'; veil.renderOrder = GLOW_ORDER.sheet; fit.add(veil);
  const coreTopology: SphereTopology = sphereTopology(quality === 'high' ? 16 : 8, quality === 'high' ? 10 : 6);
  const core = packSpheres(plans.map((_, part) => ({ topology: coreTopology, part })));
  const coreMaterial = createSoftShell(CORE, state, 1.6, 0.8);
  const coreMesh = new Mesh(core.geometry, coreMaterial);
  coreMesh.name = 'body-r01-core'; coreMesh.renderOrder = GLOW_ORDER.core; fit.add(coreMesh);

  const veilPosition = veilGeometry.getAttribute('position') as BufferAttribute;
  const veilUv = veilGeometry.getAttribute('aUv').array as Float32Array;
  const corePosition = core.geometry.getAttribute('position') as BufferAttribute;
  const coreDirs = core.geometry.getAttribute('aDir').array as Float32Array;
  const lobes: Lobe[] = [];
  const veilBox = new Box3(), coreBox = new Box3();
  const veilSphere = new Sphere(), coreSphere = new Sphere();
  let time = 0;
  let extents: Vec3 = { x: 0, y: 0, z: 0 };

  function rebuild(nextExtents: Vec3, nextForm: BodyForm): void {
    const ex = clamp(nextExtents.x, 0.05, 1.4);
    const ey = clamp(nextExtents.y, 0.05, 1.4);
    const ez = clamp(nextExtents.z, 0.05, 1.4);
    extents = { x: ex, y: ey, z: ez };
    const modifier = FORM_MODIFIERS[nextForm];
    // Normalized plan under the form modifier, then an affine remap of the
    // union of the lobe ellipsoids onto the extents box, so the assembly
    // always fills exactly the volume the simulation describes.
    const cx: number[] = [], cy: number[] = [], cz: number[] = [], rx: number[] = [], ry: number[] = [], rz: number[] = [];
    for (let lobe = 0; lobe < lobeCount; lobe++) {
      const plan = plans[lobe];
      cx.push(plan.cx * modifier.spread[0]);
      cy.push(plan.cy * modifier.spread[1]);
      cz.push(plan.cz * modifier.spread[2]);
      rx.push(plan.rx * modifier.radius[0]);
      ry.push(plan.ry * modifier.radius[1]);
      rz.push(plan.rz * modifier.radius[2]);
    }
    const bounds = [cx, cy, cz].map((centres, axis) => {
      const radii = [rx, ry, rz][axis];
      let min = Infinity, max = -Infinity;
      for (let lobe = 0; lobe < lobeCount; lobe++) {
        min = Math.min(min, centres[lobe] - radii[lobe]);
        max = Math.max(max, centres[lobe] + radii[lobe]);
      }
      return [min, max];
    });
    const target = [[-ex / 2, ex / 2], [0, ey], [-ez / 2, ez / 2]];
    const scale = [0, 1, 2].map(axis => (target[axis][1] - target[axis][0]) / (bounds[axis][1] - bounds[axis][0]));
    lobes.length = 0;
    for (let lobe = 0; lobe < lobeCount; lobe++) {
      lobes.push({
        cx: target[0][0] + (cx[lobe] - bounds[0][0]) * scale[0],
        cy: target[1][0] + (cy[lobe] - bounds[1][0]) * scale[1],
        cz: target[2][0] + (cz[lobe] - bounds[2][0]) * scale[2],
        rx: rx[lobe] * scale[0],
        ry: ry[lobe] * scale[1],
        rz: rz[lobe] * scale[2],
        phase: phases[lobe],
      });
    }
    for (const band of bands) band.width = band.restWidth * BAND_WIDTH[nextForm];
    deform(time, 0, 0);
  }

  function deform(nextTime: number, pulse: number, level: number): void {
    time = nextTime;
    state.pulse.value = pulse;
    const contactHeight = CONTACT * extents.y;
    const flutter = FLUTTER * (1 + level);
    const p = veilPosition.array as Float32Array;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const band of bands) {
      const lobe = lobes[band.lobe];
      const idle = IDLE_RATE * time + lobe.phase;
      const a = band.a, b = band.b, n = band.n;
      const end = band.start + (rows + 1) * COLUMNS;
      for (let v = band.start; v < end; v++) {
        const along = veilUv[v * 2];
        const across = veilUv[v * 2 + 1];
        const theta = band.theta0 + along * band.sweep;
        const taper = Math.pow(Math.max(Math.sin(Math.PI * along), 0), 0.45);
        const phi = WANDER * Math.sin(band.wanderFrequency * theta + band.wanderRate * time + band.phase)
          + across * band.width * taper * (0.85 + 0.15 * Math.sin(3 * theta + band.phase))
          + flutter * Math.sin(band.flutter * theta + 2.2 * across + 1.3 * time + band.phase);
        const ct = Math.cos(theta), st = Math.sin(theta), cp = Math.cos(phi), sp = Math.sin(phi);
        const dx = cp * (ct * a[0] + st * b[0]) + sp * n[0];
        const dy = cp * (ct * a[1] + st * b[1]) + sp * n[1];
        const dz = cp * (ct * a[2] + st * b[2]) + sp * n[2];
        const dent = 0.5 + 0.5 * Math.sin(idle + 2.1 * dy + 1.7 * dx + 0.9 * dz);
        const scale = 1 - IDLE_AMP * dent - PULSE_AMP * pulse * (0.35 + 0.65 * (0.5 + 0.5 * dy));
        const px = lobe.cx + dx * lobe.rx * scale;
        let py = lobe.cy + dy * lobe.ry * scale;
        const pz = lobe.cz + dz * lobe.rz * scale;
        if (py < contactHeight) {
          // A resting veil flattens where it meets the surface.
          const u = py / contactHeight;
          py = contactHeight * (2 * u - u * u);
        }
        p[v * 3] = px; p[v * 3 + 1] = py; p[v * 3 + 2] = pz;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
    }
    veilPosition.needsUpdate = true;
    accumulateNormals(veilGeometry);
    veilBox.min.set(minX, minY, minZ);
    veilBox.max.set(maxX, maxY, maxZ);

    const q = corePosition.array as Float32Array;
    minX = minY = minZ = Infinity; maxX = maxY = maxZ = -Infinity;
    for (const block of core.blocks) {
      const lobe = lobes[block.part];
      const idle = IDLE_RATE * time + lobe.phase;
      for (let i = 0; i < block.count; i++) {
        const v = block.start + i;
        const dx = coreDirs[v * 3], dy = coreDirs[v * 3 + 1], dz = coreDirs[v * 3 + 2];
        const dent = 0.5 + 0.5 * Math.sin(idle + 2.1 * dy + 1.7 * dx + 0.9 * dz);
        const scale = CORE_RADIUS * (1 - IDLE_AMP * dent - 0.5 * PULSE_AMP * pulse * (0.35 + 0.65 * (0.5 + 0.5 * dy)));
        const px = lobe.cx + dx * lobe.rx * scale;
        const py = lobe.cy + dy * lobe.ry * scale;
        const pz = lobe.cz + dz * lobe.rz * scale;
        q[v * 3] = px; q[v * 3 + 1] = py; q[v * 3 + 2] = pz;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
    }
    corePosition.needsUpdate = true;
    accumulateNormals(core.geometry);
    coreBox.min.set(minX, minY, minZ);
    coreBox.max.set(maxX, maxY, maxZ);

    publishBounds(veilGeometry, veilBox, veilSphere);
    publishBounds(core.geometry, coreBox, coreSphere);
    // Whatever reaches furthest, band or glow, sets the envelope.
    veilBox.union(coreBox);
    const sx = extents.x / (veilBox.max.x - veilBox.min.x);
    const sy = extents.y / (veilBox.max.y - veilBox.min.y);
    const sz = extents.z / (veilBox.max.z - veilBox.min.z);
    fit.scale.set(sx, sy, sz);
    fit.position.set(-extents.x / 2 - sx * veilBox.min.x, -sy * veilBox.min.y, -extents.z / 2 - sz * veilBox.min.z);
  }

  return {
    group,
    rebuild,
    deform,
    setEmitter(value) { state.glow.value = value; },
    measureBounds(target) {
      target.min.set(-extents.x / 2, 0, -extents.z / 2);
      target.max.set(extents.x / 2, extents.y, extents.z / 2);
      return target;
    },
    dispose() {
      veilGeometry.dispose(); veilMaterial.dispose();
      core.geometry.dispose(); coreMaterial.dispose();
      group.clear();
    },
  };
}
