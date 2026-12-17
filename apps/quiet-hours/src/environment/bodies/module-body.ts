/**
 * RESIDENT//02 — an anemone of light in violet: a brighter lumpy core, a
 * crown of thin translucent petals rising from it and curling outward, and
 * hair-fine filaments that crest the crown and hook at their tips. A petal
 * is an open blade with a hot line down each edge and down its middle; a
 * filament is a strand extruded toward the camera, so it keeps its width
 * from every side. Nothing is opaque: the bedding stays visible through the
 * crown.
 *
 * The crown is laid out in body-box units, so it fills the height and the
 * footprint the simulation gives it and nothing leaves them: the petals
 * reach 0.86 of the height and the filaments crest a little above. Blade
 * widths are metres, so a blade stays a blade in a tall box and in a flat
 * one. A normalizer group then fits the measured bounds onto the extents
 * exactly, whatever the sway.
 */
import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, Mesh, Sphere, Vector3 } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import type { QualityPreset } from '../room/materials.js';
import {
  GLOW_ORDER, TAU, accumulateNormals, createCore, createGlowState, createHalo, createSheet, createStrand, packSpheres, publishBounds,
  sphereTopology, strandGeometry,
} from './common.js';
import type { BodyModel, CoreShape, GlowLook, SheetShape } from './common.js';

/**
 * Violet under blacklight: the hue carries the crown; white touches only the lines of a blade and the heart of the mound.
 * A full emitter roughly doubles the radiance and no more: the scene's tone mapping turns a brighter saturated hue toward white.
 */
const PETAL: GlowLook = { hue: 0x8a2dff, hot: 0xeadcff, rim: 0xc48aff, gain: 0.8, emit: 1, beat: 0.9 };
const FILAMENT: GlowLook = { hue: 0x9a4bff, hot: 0xf0e2ff, rim: 0xd0a6ff, gain: 1, emit: 1.1, beat: 1 };
const CORE: GlowLook = { hue: 0x8426f0, hot: 0xe6d4ff, rim: 0xbe86ff, gain: 0.9, emit: 1.1, beat: 1 };
/** A blade is a translucent fold of the hue closing on hot lines: both edges and the midrib. */
const BLADE: SheetShape = { fill: 0.3, rim: 0.9, rimPower: 2.4, edge: 0.95, vein: 0.7, root: 0.6, rimLight: 1.2 };
const MOUND: CoreShape = { power: 1.4, opacity: 0.94, hotness: 0.6, rim: 0.5, rimLight: 0.8 };

/** Elements per preset: petals answer to BODY_BUDGETS.modules, filaments to its links. */
const PETALS = { high: 14, low: 10 } as const;
const FILAMENTS = { high: 21, low: 13 } as const;
const PETAL_ROWS = { high: 18, low: 10 } as const;
const FILAMENT_ROWS = { high: 16, low: 8 } as const;
const COLUMNS = 3;
/** Half-width of a filament in metres, whatever the body's scale. */
const FILAMENT_RADIUS = 0.005;
/** A filament leaves its root whole and thins out over the last sixth of its length. */
const FILAMENT_TIP = 0.85;
/** A sound draws a blade's tip in by this fraction of its reach and stirs its sway. */
const TIGHTEN = 0.3;
const STIR = 0.6;
/** A blade sways about its root; its control points follow the tip's lag. */
const LAG = [0.4, 0.75, 1];
/**
 * Petal tiers in body-box units (the height is 1), half the petals each: `elevation` and `curl` bend one
 * from its root, `length` is its arc, `width` its half-width as a fraction of the box's smaller horizontal side.
 * The inner tier fills the crown to 0.86 of the height; the filaments crest above it, a strand of light, not grass.
 */
const TIERS = [
  { elevation: 0.96, curl: 1.22, length: 0.2, root: 0.2, height: 0.02, width: 0.035 },
  { elevation: 1.36, curl: 0.63, length: 1.28, root: 0.12, height: 0.03, width: 0.11 },
] as const;
/** How a form reshapes the crown beyond the extents it changes: `extended` splays and thins it, `porous` closes and fattens it. */
const FORM: Record<BodyForm, { splay: number; length: number; width: number; coreXz: number; coreY: number }> = {
  compact: { splay: 1, length: 1, width: 1, coreXz: 1, coreY: 1 },
  extended: { splay: 1.35, length: 1.1, width: 0.8, coreXz: 0.9, coreY: 0.9 },
  porous: { splay: 0.7, length: 0.82, width: 1.15, coreXz: 1.08, coreY: 1.25 },
};

/** The path of one petal or filament: a cubic curve from its root through three control offsets, all in body-box units. */
interface Blade {
  /** First vertex; a petal owns consecutive rows of `COLUMNS` vertices, a filament of two. */
  start: number;
  azimuth: number;
  sway: number;
  phase: number;
  rootRadius: number;
  rootHeight: number;
  /** Control points off the root in the blade's radial plane (radial, up, lateral): at rest, and under the current form. */
  rest: Float32Array;
  points: Float32Array;
}

interface Petal extends Blade {
  /** Half-width at the widest point in body-box units, at rest, and in metres under the current form and extents. */
  restWidth: number;
  width: number;
  cup: number;
  twist: number;
}

interface Lump {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  phase: number;
}

/** Rows of three vertices per petal. `aUv` (along 0..1, across -1..1) is static; positions are rewritten every update. */
function petalGeometry(petals: readonly Petal[], rows: number): BufferGeometry {
  const vertexCount = petals.length * (rows + 1) * COLUMNS;
  const uv = new Float32Array(vertexCount * 2);
  const index = new Uint32Array(petals.length * rows * (COLUMNS - 1) * 6);
  let cursor = 0;
  petals.forEach((petal, b) => {
    const base = b * (rows + 1) * COLUMNS;
    petal.start = base;
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col < COLUMNS; col++) {
        const v = base + row * COLUMNS + col;
        uv[v * 2] = row / rows;
        uv[v * 2 + 1] = col - 1;
        if (row === rows || col === COLUMNS - 1) continue;
        const far = v + COLUMNS;
        index[cursor++] = v;
        index[cursor++] = v + 1;
        index[cursor++] = far + 1;
        index[cursor++] = v;
        index[cursor++] = far + 1;
        index[cursor++] = far;
      }
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertexCount * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('aUv', new BufferAttribute(uv, 2));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(vertexCount * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

export function createModuleBody(seed: number, quality: QualityPreset): BodyModel {
  const group = new Group();
  group.name = 'body-r02';
  const state = createGlowState();
  const rand = makeRandom(seed);

  const petals: Petal[] = [];
  const petalCount = PETALS[quality];
  const half = petalCount / 2;
  for (let i = 0; i < petalCount; i++) {
    const outer = i < half;
    const tier = TIERS[outer ? 0 : 1];
    const count = outer ? half : petalCount - half;
    const elevation = tier.elevation + (rand() * 2 - 1) * 0.12;
    const curl = tier.curl + (rand() * 2 - 1) * 0.2;
    const length = tier.length * (0.88 + rand() * 0.24);
    const end = elevation - curl;
    const rest = new Float32Array(9);
    rest.set([length / 3 * Math.cos(elevation), length / 3 * Math.sin(elevation), 0], 0);
    rest.set([length * Math.cos((elevation + end) / 2), length * Math.sin((elevation + end) / 2), 0], 3);
    rest.set([rest[3] - length / 3 * Math.cos(end), rest[4] - length / 3 * Math.sin(end), 0], 6);
    petals.push({
      start: 0,
      azimuth: (outer ? i : i - half + 0.5) * (TAU / count) + (rand() - 0.5) * 0.3,
      sway: 0.1 + rand() * 0.08,
      phase: rand() * TAU,
      rootRadius: tier.root,
      rootHeight: tier.height,
      rest,
      points: new Float32Array(9),
      restWidth: tier.width * (0.88 + rand() * 0.24),
      width: 0,
      cup: 0.25 + rand() * 0.2,
      twist: (rand() * 2 - 1) * 0.9,
    });
  }

  const filaments: Blade[] = [];
  const filamentCount = FILAMENTS[quality];
  for (let i = 0; i < filamentCount; i++) {
    const rise = 0.98 + rand() * 0.06;
    const reach = 0.09 + rand() * 0.05;
    const lateral = (rand() * 2 - 1) * 0.03;
    filaments.push({
      start: 0,
      azimuth: i * (TAU / filamentCount) + (rand() - 0.5) * 0.4,
      sway: 0.16 + rand() * 0.12,
      phase: rand() * TAU,
      rootRadius: 0.1 + rand() * 0.1,
      rootHeight: 0.04,
      rest: new Float32Array([0.02, 0.42 * rise, 0, 0.3 * reach, 0.93 * rise, 0.5 * lateral, reach, rise * (0.98 - rand() * 0.3), lateral]),
      points: new Float32Array(9),
    });
  }

  // The core is one centre lump with three satellites: lumpy, and at rest on the support.
  const lumps: Lump[] = [];
  const satellites = [0, 0, 0].map(() => ({ radius: 0.14 + rand() * 0.05, height: 0.045 + rand() * 0.02, phase: rand() * TAU }));
  const around = rand() * TAU;
  lumps.push({ x: 0, y: 0.075, z: 0, rx: 0.3, ry: 0.075, rz: 0.3, phase: rand() * TAU });
  satellites.forEach((satellite, k) => {
    const angle = around + (k * TAU) / 3;
    lumps.push({ x: 0.17 * Math.cos(angle), y: satellite.height, z: 0.17 * Math.sin(angle), rx: satellite.radius, ry: satellite.height, rz: satellite.radius, phase: satellite.phase });
  });
  const restCore = lumps.map(lump => [lump.rx, lump.ry, lump.rz]);

  const petalRows = PETAL_ROWS[quality];
  const filamentRows = FILAMENT_ROWS[quality];
  const petalMesh = petalGeometry(petals, petalRows);
  const filamentMesh = strandGeometry(filamentCount, filamentRows, (along) => (along < FILAMENT_TIP ? 1 : (1 - along) / (1 - FILAMENT_TIP)));
  filaments.forEach((filament, i) => { filament.start = i * (filamentRows + 1) * 2; });
  const core = packSpheres(lumps.map((_, part) => ({ topology: sphereTopology(quality === 'high' ? 12 : 8, quality === 'high' ? 8 : 5), part })));
  const petalMaterial = createSheet(PETAL, state, BLADE);
  const filamentMaterial = createStrand(FILAMENT, state, FILAMENT_RADIUS);
  const coreMaterial = createCore(CORE, state, MOUND);
  const crown = new Mesh(petalMesh, petalMaterial);
  crown.name = 'body-r02-petals'; crown.renderOrder = GLOW_ORDER.sheet;
  const strands = new Mesh(filamentMesh, filamentMaterial);
  strands.name = 'body-r02-filaments'; strands.renderOrder = GLOW_ORDER.strand;
  const mound = new Mesh(core.geometry, coreMaterial);
  mound.name = 'body-r02-core'; mound.renderOrder = GLOW_ORDER.core;

  const normalizer = new Group();
  normalizer.name = 'body-r02-fit';
  normalizer.add(mound, crown, strands);
  group.add(normalizer);
  const halo = createHalo(PETAL, state);
  group.add(halo.mesh);

  const petalPosition = petalMesh.getAttribute('position') as BufferAttribute;
  const filamentPosition = filamentMesh.getAttribute('position') as BufferAttribute;
  const filamentTangent = filamentMesh.getAttribute('aTangent') as BufferAttribute;
  const corePosition = core.geometry.getAttribute('position') as BufferAttribute;
  const coreDirs = core.geometry.getAttribute('aDir').array as Float32Array;
  const naturalBox = new Box3(), cullBox = new Box3();
  const crownBox = new Box3(), strandBox = new Box3(), moundBox = new Box3();
  const crownSphere = new Sphere(), strandSphere = new Sphere(), moundSphere = new Sphere();
  const extentsBox = new Box3();
  const corner = new Vector3();
  /** Root and three control points of the blade being traced, then one sampled row: position and unit tangent, in metres. */
  const points = new Float32Array(12);
  const row = new Float32Array(6);
  let time = 0;
  let extents: Vec3 = { x: 0, y: 0, z: 0 };
  let form = FORM.compact;

  /** The blade swayed about its root at `angle` and drawn in by `draw`: its box-unit path, laid into the box's metres. */
  function trace(blade: Blade, angle: number, draw: number): void {
    const ex = extents.x, ey = extents.y, ez = extents.z;
    points[0] = blade.rootRadius * Math.cos(blade.azimuth) * ex;
    points[1] = blade.rootHeight * ey;
    points[2] = blade.rootRadius * Math.sin(blade.azimuth) * ez;
    for (let k = 0; k < 3; k++) {
      const heading = blade.azimuth + angle * LAG[k];
      const radial = blade.points[k * 3] * draw;
      const lateral = blade.points[k * 3 + 2];
      points[(k + 1) * 3] = points[0] + (radial * Math.cos(heading) - lateral * Math.sin(heading)) * ex;
      points[(k + 1) * 3 + 1] = points[1] + blade.points[k * 3 + 1] * ey;
      points[(k + 1) * 3 + 2] = points[2] + (radial * Math.sin(heading) + lateral * Math.cos(heading)) * ez;
    }
  }

  /** Position and unit tangent of the traced blade at `s` along it (cubic Bézier and its derivative). */
  function sample(s: number): void {
    const u = 1 - s;
    const b0 = u * u * u, b1 = 3 * u * u * s, b2 = 3 * u * s * s, b3 = s * s * s;
    const d0 = 3 * u * u, d1 = 6 * u * s, d2 = 3 * s * s;
    for (let axis = 0; axis < 3; axis++) {
      const a = points[axis], b = points[3 + axis], c = points[6 + axis], d = points[9 + axis];
      row[axis] = a * b0 + b * b1 + c * b2 + d * b3;
      row[3 + axis] = d0 * (b - a) + d1 * (c - b) + d2 * (d - c);
    }
    const norm = 1 / Math.hypot(row[3], row[4], row[5]);
    row[3] *= norm; row[4] *= norm; row[5] *= norm;
  }

  function grow(box: Box3, x: number, y: number, z: number): void {
    box.expandByPoint(corner.set(x, y, z));
  }

  function rebuild(nextExtents: Vec3, nextForm: BodyForm): void {
    extents = { x: nextExtents.x, y: nextExtents.y, z: nextExtents.z };
    extentsBox.min.set(-extents.x / 2, 0, -extents.z / 2);
    extentsBox.max.set(extents.x / 2, extents.y, extents.z / 2);
    form = FORM[nextForm];
    const pose = (blade: Blade): void => {
      for (let k = 0; k < 3; k++) {
        blade.points[k * 3] = blade.rest[k * 3] * form.splay * form.length;
        blade.points[k * 3 + 1] = blade.rest[k * 3 + 1] * form.length;
        blade.points[k * 3 + 2] = blade.rest[k * 3 + 2] * form.length;
      }
    };
    petals.forEach(pose);
    filaments.forEach(pose);
    // A blade keeps its width in metres whatever the box: a share of its smaller horizontal side.
    const metre = Math.min(extents.x, extents.z);
    for (const petal of petals) petal.width = petal.restWidth * metre * form.width;
    lumps.forEach((lump, k) => {
      lump.rx = restCore[k][0] * form.coreXz;
      lump.ry = restCore[k][1] * form.coreY;
      lump.rz = restCore[k][2] * form.coreXz;
    });
    halo.place(extents);
    deform(time, 0, 0, 0);
  }

  function deform(nextTime: number, pulse: number, level: number, breath: number): void {
    time = nextTime;
    state.pulse.value = pulse;
    const stir = 1 + STIR * level;
    const draw = 1 - TIGHTEN * pulse;
    const p = petalPosition.array as Float32Array;
    crownBox.makeEmpty();
    for (const petal of petals) {
      const sway = petal.sway * stir * Math.sin(0.7 * time + petal.phase);
      trace(petal, sway, draw);
      for (let r = 0; r <= petalRows; r++) {
        const s = r / petalRows;
        sample(s);
        // The blade lies across its path: `lateral` is horizontal and perpendicular to it, turned about the tangent by the twist.
        const heading = petal.azimuth + sway;
        const twist = petal.twist * s;
        const lateralX = -Math.sin(heading), lateralZ = Math.cos(heading);
        const normalX = row[4] * lateralZ, normalY = row[5] * lateralX - row[3] * lateralZ, normalZ = -row[4] * lateralX;
        const acrossX = lateralX * Math.cos(twist) + normalX * Math.sin(twist);
        const acrossY = normalY * Math.sin(twist);
        const acrossZ = lateralZ * Math.cos(twist) + normalZ * Math.sin(twist);
        const width = petal.width * Math.pow(Math.max(Math.sin(Math.PI * Math.pow(s, 0.72)), 0), 0.85);
        for (let col = 0; col < COLUMNS; col++) {
          const v = petal.start + r * COLUMNS + col;
          const side = col - 1;
          const cup = petal.cup * (1 - side * side);
          const px = row[0] + (acrossX * side + normalX * cup) * width;
          const py = row[1] + (acrossY * side + normalY * cup) * width;
          const pz = row[2] + (acrossZ * side + normalZ * cup) * width;
          p[v * 3] = px; p[v * 3 + 1] = py; p[v * 3 + 2] = pz;
          grow(crownBox, px, py, pz);
        }
      }
    }
    petalPosition.needsUpdate = true;
    accumulateNormals(petalMesh);

    const q = filamentPosition.array as Float32Array;
    const t = filamentTangent.array as Float32Array;
    strandBox.makeEmpty();
    for (const filament of filaments) {
      trace(filament, filament.sway * stir * Math.sin(0.55 * time + filament.phase), draw);
      for (let r = 0; r <= filamentRows; r++) {
        sample(r / filamentRows);
        const at = (filament.start + r * 2) * 3;
        for (let col = 0; col < 2; col++) {
          q[at + col * 3] = row[0]; q[at + col * 3 + 1] = row[1]; q[at + col * 3 + 2] = row[2];
          t[at + col * 3] = row[3]; t[at + col * 3 + 1] = row[4]; t[at + col * 3 + 2] = row[5];
        }
        grow(strandBox, row[0], row[1], row[2]);
      }
    }
    filamentPosition.needsUpdate = true;
    filamentTangent.needsUpdate = true;

    const c = corePosition.array as Float32Array;
    moundBox.makeEmpty();
    // The mound breathes under the crown; the crown keeps the box the simulation gave it.
    const breathe = 1 + 0.03 * breath + 0.1 * pulse;
    const contactHeight = 0.6 * lumps[0].ry * form.coreY * extents.y * breathe;
    core.blocks.forEach(block => {
      const lump = lumps[block.part];
      for (let i = 0; i < block.count; i++) {
        const v = block.start + i;
        const px = (lump.x + coreDirs[v * 3] * lump.rx * breathe) * extents.x;
        let py = (lump.y + coreDirs[v * 3 + 1] * lump.ry * breathe) * extents.y;
        const pz = (lump.z + coreDirs[v * 3 + 2] * lump.rz * breathe) * extents.z;
        if (py < contactHeight) {
          // A resting core flattens where it meets the surface.
          const u = py / contactHeight;
          py = contactHeight * (2 * u - u * u);
        }
        c[v * 3] = px; c[v * 3 + 1] = py; c[v * 3 + 2] = pz;
        grow(moundBox, px, py, pz);
      }
    });
    corePosition.needsUpdate = true;
    accumulateNormals(core.geometry);

    // Fit the normalizer so the assembly's bounds become the extents box.
    // The fit reads back the vertices written this frame: it must see exactly the points a measurement of the meshes sees.
    naturalBox.makeEmpty();
    for (const attribute of [petalPosition, filamentPosition, corePosition]) {
      const written = attribute.array as Float32Array;
      for (let i = 0; i < written.length; i += 3) grow(naturalBox, written[i], written[i + 1], written[i + 2]);
    }
    const sx = extents.x / Math.max(naturalBox.max.x - naturalBox.min.x, 1e-6);
    const sy = extents.y / Math.max(naturalBox.max.y - naturalBox.min.y, 1e-6);
    const sz = extents.z / Math.max(naturalBox.max.z - naturalBox.min.z, 1e-6);
    normalizer.scale.set(sx, sy, sz);
    normalizer.position.set(
      -sx * naturalBox.min.x - extents.x / 2,
      -sy * naturalBox.min.y,
      -sz * naturalBox.min.z - extents.z / 2,
    );
    publishBounds(petalMesh, crownBox, crownSphere);
    publishBounds(core.geometry, moundBox, moundSphere);
    // A strand is extruded toward the camera after this box is scaled: leave room for its width.
    publishBounds(filamentMesh, cullBox.copy(strandBox).expandByScalar(4 * FILAMENT_RADIUS / Math.min(sx, sy, sz)), strandSphere);
  }

  return {
    group,
    rebuild,
    deform,
    setEmitter(value) { state.glow.value = value; },
    measureBounds(target) {
      return target.copy(extentsBox);
    },
    dispose() {
      petalMesh.dispose(); filamentMesh.dispose(); core.geometry.dispose();
      petalMaterial.dispose(); filamentMaterial.dispose(); coreMaterial.dispose(); halo.dispose();
      group.clear();
    },
  };
}
