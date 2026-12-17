/**
 * RESIDENT//01 — three to five lobes of cyan-teal light, each a translucent
 * bell: a nucleus inside a veil whose fresnel rim is its brightest line,
 * with thin bright ribbons wandering over the veil. The veil is see-through,
 * so the bedding, the other lobes and the far side of the same lobe stay
 * visible through the body.
 *
 * Slow travelling dents reshape a bell, its nucleus breathes inside it and
 * a sound draws both in. A child fitting group maps the measured visible
 * envelope onto the simulated extents after deformation, keeping contact
 * with the supporting surface and preventing cosmetic animation from
 * changing collider dimensions.
 */
import { Box3, BufferAttribute, DynamicDrawUsage, Group, Mesh, Sphere, Vector3 } from '@iwsdk/core';
import type { BufferGeometry } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import type { QualityPreset } from '../room/materials.js';
import {
  GLOW_ORDER, TAU, accumulateNormals, createCore, createGlowState, createHalo, createStrand, createVeil, packSpheres, publishBounds, shellReach,
  sphereTopology, strandGeometry,
} from './common.js';
import type { BodyModel, CoreShape, GlowLook, SphereBlock, SphereTopology, VeilShape } from './common.js';

/** Inward dent depth as a fraction of the local lobe radius. */
const IDLE_AMP = 0.035;
/** Extra inward contraction while a sound plays, strongest at the top of a lobe. */
const PULSE_AMP = 0.16;
/** Idle dent speed in rad/s: one slow wave roughly every 8 seconds. */
const IDLE_RATE = 0.75;
/** Contact flattening band, as a fraction of the body height. */
const CONTACT = 0.22;
/** Latitude wander and fine flutter of a ribbon, in radians; a sound stirs the flutter. */
const WANDER = 0.3;
const FLUTTER = 0.05;
/** Nucleus radius as a fraction of its lobe. */
const CORE_RADIUS = 0.8;
/** A ribbon rides this far above the veil it wanders on, as a fraction of the lobe. */
const RIBBON_LIFT = 1.02;
/** Ribbons over one lobe and segments along one. */
const RIBBONS = { high: 2, low: 1 } as const;
const ROWS = { high: 16, low: 10 } as const;
/** Half-width of a ribbon in metres, whatever the body's scale. */
const RIBBON_RADIUS = 0.006;
/** Tessellation by preset: segments around a shell and from pole to pole. The veil's polygon stands past the bell so its light can end at the smooth silhouette. */
const VEIL_SHELL = { high: [20, 10] as const, low: [12, 6] as const };
const NUCLEUS_SHELL = { high: [12, 6] as const, low: [8, 5] as const };

/**
 * Cyan-teal under blacklight: the hue is the whole bell; white is a point at each nucleus's heart and the thread of a ribbon.
 * A full emitter roughly doubles the radiance and no more: the scene's tone mapping turns a brighter saturated hue toward white.
 */
const VEIL: GlowLook = { hue: 0x00e6d8, hot: 0xc9fff7, rim: 0x8dfff2, gain: 0.8, emit: 1, beat: 0.8 };
const CORE: GlowLook = { hue: 0x00dcd2, hot: 0xc8fff8, rim: 0x5affea, gain: 0.9, emit: 1, beat: 0.8 };
const RIBBON: GlowLook = { hue: 0x1af0dc, hot: 0xdcfff9, rim: 0x8afff0, gain: 1, emit: 1.1, beat: 0.9 };
/** The bell: a tint one sees through, and a rim that is its brightest line from every side. */
const BELL: Omit<VeilShape, 'reach'> = { fill: 0.1, rim: 0.95, rimPower: 2.6, rimLight: 1.3, soft: 0.03 };
const NUCLEUS: CoreShape = { power: 1.6, opacity: 0.9, hotness: 0.8, rim: 0.6, rimLight: 0.7 };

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

interface Ribbon {
  lobe: number;
  /** Orthonormal basis: a and b span the ribbon's great circle, n is across it. */
  a: Float32Array;
  b: Float32Array;
  n: Float32Array;
  /** First vertex; a ribbon owns consecutive rows of two vertices. */
  start: number;
  theta0: number;
  sweep: number;
  wanderRate: number;
  wanderFrequency: number;
  flutter: number;
  phase: number;
}

/** A great circle: `azimuth` and a seeded tilt turn it. A meridian stands upright, a rim lies flat. */
function ribbonBasis(meridian: boolean, azimuth: number, tilt: number): [Float32Array, Float32Array, Float32Array] {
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

/** Where a ribbon stands on its lobe's unit sphere at `theta` along its great circle: a slow latitude wander and a fine flutter carry it across. */
function ride(ribbon: Ribbon, theta: number, flutter: number, time: number, out: Float32Array): void {
  const phi = WANDER * Math.sin(ribbon.wanderFrequency * theta + ribbon.wanderRate * time + ribbon.phase)
    + flutter * Math.sin(ribbon.flutter * theta + 1.3 * time + ribbon.phase);
  const ct = Math.cos(theta), st = Math.sin(theta), cp = Math.cos(phi), sp = Math.sin(phi);
  const { a, b, n } = ribbon;
  out[0] = cp * (ct * a[0] + st * b[0]) + sp * n[0];
  out[1] = cp * (ct * a[1] + st * b[1]) + sp * n[1];
  out[2] = cp * (ct * a[2] + st * b[2]) + sp * n[2];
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

  // One tilted rim and, at high quality, an upright meridian over every lobe: ribbons a viewer reads from any side.
  const ribbonCount = RIBBONS[quality];
  const rows = ROWS[quality];
  const ribbons: Ribbon[] = [];
  for (let lobe = 0; lobe < lobeCount; lobe++) {
    for (let k = 0; k < ribbonCount; k++) {
      const [a, b, n] = ribbonBasis(k > 0, rand() * TAU, (rand() * 2 - 1) * 0.34);
      ribbons.push({
        lobe, a, b, n, start: 0,
        theta0: -0.85 * Math.PI + rand() * 0.3 * Math.PI,
        sweep: 1.5 * Math.PI + rand() * 0.4 * Math.PI,
        wanderRate: 0.35 + rand() * 0.3,
        wanderFrequency: 1.5 + rand(),
        flutter: 5 + rand() * 3,
        phase: rand() * TAU,
      });
    }
  }

  const [width, height] = VEIL_SHELL[quality];
  const veilTopology: SphereTopology = sphereTopology(width, height);
  const veilPack = packSpheres(plans.map((_, part) => ({ topology: veilTopology, part })));
  const veilGeometry = veilPack.geometry;
  veilGeometry.setAttribute('aUnit', new BufferAttribute(new Float32Array(veilTopology.positions.length * lobeCount), 3).setUsage(DynamicDrawUsage));
  const veilRadius = new BufferAttribute(new Float32Array(veilTopology.positions.length * lobeCount), 3);
  veilGeometry.setAttribute('aRadius', veilRadius);
  const reach = shellReach(width);
  const veilMaterial = createVeil(VEIL, state, { ...BELL, reach });
  const veil = new Mesh(veilGeometry, veilMaterial);
  veil.name = 'body-r01-veil'; veil.renderOrder = GLOW_ORDER.sheet; fit.add(veil);
  const [coreWidth, coreHeight] = NUCLEUS_SHELL[quality];
  const coreTopology: SphereTopology = sphereTopology(coreWidth, coreHeight);
  const core = packSpheres(plans.map((_, part) => ({ topology: coreTopology, part })));
  const coreMaterial = createCore(CORE, state, NUCLEUS);
  const coreMesh = new Mesh(core.geometry, coreMaterial);
  coreMesh.name = 'body-r01-core'; coreMesh.renderOrder = GLOW_ORDER.core;
  const ribbonGeometry = strandGeometry(ribbons.length, rows, (along) => Math.pow(Math.sin(Math.PI * along), 0.35));
  ribbons.forEach((ribbon, i) => { ribbon.start = i * (rows + 1) * 2; });
  const ribbonMaterial = createStrand(RIBBON, state, RIBBON_RADIUS);
  const ribbonMesh = new Mesh(ribbonGeometry, ribbonMaterial);
  ribbonMesh.name = 'body-r01-ribbons'; ribbonMesh.renderOrder = GLOW_ORDER.strand;
  fit.add(coreMesh, ribbonMesh);
  const halo = createHalo(VEIL, state);
  group.add(halo.mesh);

  const veilPosition = veilGeometry.getAttribute('position') as BufferAttribute;
  const veilUnit = veilGeometry.getAttribute('aUnit').array as Float32Array;
  const veilDirs = veilGeometry.getAttribute('aDir').array as Float32Array;
  const corePosition = core.geometry.getAttribute('position') as BufferAttribute;
  const coreDirs = core.geometry.getAttribute('aDir').array as Float32Array;
  const ribbonPosition = ribbonGeometry.getAttribute('position') as BufferAttribute;
  const ribbonTangent = ribbonGeometry.getAttribute('aTangent') as BufferAttribute;
  const lobes: Lobe[] = [];
  const veilBox = new Box3(), coreBox = new Box3(), ribbonBox = new Box3(), cullBox = new Box3();
  const veilSphere = new Sphere(), coreSphere = new Sphere(), ribbonSphere = new Sphere();
  /** A ribbon's point on its lobe, and the two points either side of it that give its direction. */
  const here = new Float32Array(3), back = new Float32Array(3), forth = new Float32Array(3);
  const corner = new Vector3();
  let time = 0;
  let extents: Vec3 = { x: 0, y: 0, z: 0 };

  function rebuild(nextExtents: Vec3, nextForm: BodyForm): void {
    const ex = nextExtents.x;
    const ey = nextExtents.y;
    const ez = nextExtents.z;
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
    // The veil shader reads each vertex against its own lobe's ellipsoid.
    const radii = veilRadius.array as Float32Array;
    veilPack.blocks.forEach((block, part) => {
      const lobe = lobes[part];
      for (let i = 0; i < block.count; i++) radii.set([lobe.rx, lobe.ry, lobe.rz], (block.start + i) * 3);
    });
    veilRadius.needsUpdate = true;
    halo.place(extents);
    deform(time, 0, 0, 0);
  }

  /** Places one shell's vertices on their lobes: the veil's polygon at `reach` (its unit positions go to the shader), or the nucleus breathing inside it. */
  function shell(position: BufferAttribute, unit: Float32Array | null, dirs: Float32Array, blocks: readonly SphereBlock[], box: Box3, contactHeight: number, pulse: number, breath: number): void {
    const out = position.array as Float32Array;
    box.makeEmpty();
    for (const block of blocks) {
      const lobe = lobes[block.part];
      const idle = IDLE_RATE * time + lobe.phase;
      for (let i = 0; i < block.count; i++) {
        const v = block.start + i;
        const dx = dirs[v * 3], dy = dirs[v * 3 + 1], dz = dirs[v * 3 + 2];
        const dent = 0.5 + 0.5 * Math.sin(idle + 2.1 * dy + 1.7 * dx + 0.9 * dz);
        const drawn = IDLE_AMP * dent + PULSE_AMP * pulse * (0.35 + 0.65 * (0.5 + 0.5 * dy));
        const scale = unit ? reach * (1 - drawn) : CORE_RADIUS * (1 + 0.03 * breath - 0.5 * drawn);
        const px = lobe.cx + dx * lobe.rx * scale;
        let py = lobe.cy + dy * lobe.ry * scale;
        const pz = lobe.cz + dz * lobe.rz * scale;
        if (py < contactHeight) {
          // A resting bell flattens where it meets the surface.
          const u = py / contactHeight;
          py = contactHeight * (2 * u - u * u);
        }
        out[v * 3] = px; out[v * 3 + 1] = py; out[v * 3 + 2] = pz;
        if (unit) { unit[v * 3] = dx * scale; unit[v * 3 + 1] = dy * scale; unit[v * 3 + 2] = dz * scale; }
        box.expandByPoint(corner.set(px, py, pz));
      }
    }
    position.needsUpdate = true;
  }

  function deform(nextTime: number, pulse: number, level: number, breath: number): void {
    time = nextTime;
    state.pulse.value = pulse;
    const contactHeight = CONTACT * extents.y;
    const flutter = FLUTTER * (1 + level);
    shell(veilPosition, veilUnit, veilDirs, veilPack.blocks, veilBox, contactHeight, pulse, breath);
    accumulateNormals(veilGeometry);
    shell(corePosition, null, coreDirs, core.blocks, coreBox, contactHeight, pulse, breath);
    accumulateNormals(core.geometry);

    const r = ribbonPosition.array as Float32Array;
    const t = ribbonTangent.array as Float32Array;
    ribbonBox.makeEmpty();
    for (const ribbon of ribbons) {
      const lobe = lobes[ribbon.lobe];
      const half = ribbon.sweep / (2 * rows);
      for (let row = 0; row <= rows; row++) {
        const theta = ribbon.theta0 + (row / rows) * ribbon.sweep;
        ride(ribbon, theta, flutter, time, here);
        ride(ribbon, theta - half, flutter, time, back);
        ride(ribbon, theta + half, flutter, time, forth);
        const px = lobe.cx + here[0] * lobe.rx * RIBBON_LIFT, py = lobe.cy + here[1] * lobe.ry * RIBBON_LIFT, pz = lobe.cz + here[2] * lobe.rz * RIBBON_LIFT;
        const tx = (forth[0] - back[0]) * lobe.rx, ty = (forth[1] - back[1]) * lobe.ry, tz = (forth[2] - back[2]) * lobe.rz;
        for (let col = 0; col < 2; col++) {
          const at = (ribbon.start + row * 2 + col) * 3;
          r[at] = px; r[at + 1] = py; r[at + 2] = pz;
          t[at] = tx; t[at + 1] = ty; t[at + 2] = tz;
        }
        ribbonBox.expandByPoint(corner.set(px, py, pz));
      }
    }
    ribbonPosition.needsUpdate = true;
    ribbonTangent.needsUpdate = true;

    // Whatever reaches furthest, bell, nucleus or ribbon, sets the envelope.
    cullBox.copy(veilBox).union(coreBox).union(ribbonBox);
    const sx = extents.x / (cullBox.max.x - cullBox.min.x);
    const sy = extents.y / (cullBox.max.y - cullBox.min.y);
    const sz = extents.z / (cullBox.max.z - cullBox.min.z);
    fit.scale.set(sx, sy, sz);
    fit.position.set(-extents.x / 2 - sx * cullBox.min.x, -sy * cullBox.min.y, -extents.z / 2 - sz * cullBox.min.z);
    publishBounds(veilGeometry, veilBox, veilSphere);
    publishBounds(core.geometry, coreBox, coreSphere);
    // A ribbon is extruded toward the camera after its box is scaled: leave room for its width.
    publishBounds(ribbonGeometry, ribbonBox.expandByScalar(4 * RIBBON_RADIUS / Math.min(sx, sy, sz)), ribbonSphere);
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
      veilGeometry.dispose(); core.geometry.dispose(); ribbonGeometry.dispose();
      veilMaterial.dispose(); coreMaterial.dispose(); ribbonMaterial.dispose(); halo.dispose();
      group.clear();
    },
  };
}
