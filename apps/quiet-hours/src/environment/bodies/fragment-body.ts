/**
 * visitor — a cluster of amber-orange light in one skin: long crystals of
 * neon glass and soft orbs drifting inside a translucent envelope, so the
 * cluster reads as one creature. A crystal keeps its facets (flat normals:
 * each facet one brightness, only the one that faces the viewer toward
 * white) and lies along the box's longest side, a splinter in an amber
 * shell; an orb is a dense centre of the hue. A sound draws the cluster in
 * and brightens it.
 */
import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh, Quaternion, Sphere, Vector3 } from '@iwsdk/core';
import type { BodyForm, Vec3 } from '../../simulation/types.js';
import type { QualityPreset } from '../room/materials.js';
import { makeRandom } from '../../scene-assets/lib/hardsurface.js';
import { GLOW_ORDER, TAU, accumulateNormals, createCore, createGlowState, createHalo, createVeil, orientOutward, packSpheres, shellReach, sphereTopology } from './common.js';
import type { BodyModel, CoreShape, GlowLook, VeilShape } from './common.js';

/**
 * Amber-orange under blacklight: the hue carries every crystal and orb; white is one facet and the heart of an orb.
 * A full emitter roughly doubles the radiance and no more: the scene's tone mapping turns a brighter saturated hue toward white.
 */
const SHARD: GlowLook = { hue: 0xff8c1a, hot: 0xffefd8, rim: 0xffc766, gain: 1.1, emit: 1.1, beat: 0.9 };
const ORB: GlowLook = { hue: 0xff7a10, hot: 0xffe2b0, rim: 0xffb35c, gain: 1, emit: 1.1, beat: 0.9 };
const SKIN: GlowLook = { hue: 0xff9a2e, hot: 0xffe6c4, rim: 0xffc870, gain: 0.8, emit: 1, beat: 0.8 };
const CRYSTAL: CoreShape = { power: 1.2, opacity: 0.95, hotness: 0.9, rim: 0.6, rimLight: 0.8 };
const GLOW_ORB: CoreShape = { power: 1.6, opacity: 0.9, hotness: 0.8, rim: 0.7, rimLight: 0.8 };
/** The skin: a tint the crystals are seen through, brightest at its rim. Tessellated with an even count pole to pole, so a ring lies on the equator and reaches the box faces. */
const ENVELOPE: Omit<VeilShape, 'reach'> = { fill: 0.09, rim: 0.9, rimPower: 3, rimLight: 1.2, soft: 0.03 };
const ENVELOPE_SHELL = { high: [12, 6] as const, low: [8, 4] as const };
/**
 * Mote sizes as fractions of the box's smallest half-extent, so a mote stays
 * a mote in a tall box and in a flat one: a crystal's length, thickness and
 * width (its geometry is 1.45 long), an orb's radius.
 */
const CRYSTAL_SIZE: [number, number, number] = [1.4, 0.5, 0.63];
const ORB_RADIUS = 0.32;
/** Motes sit within this share of the box's half-extents along and across its longest side, so the longest crystal stays inside the skin. */
const ALONG = 0.2;
const ACROSS = 0.12;
/** A crystal tilts off the box's longest side by at most this, in radians, and turns about it. */
const TILT = 0.26;

/** A closed scalene shard with flat facets, centred on its own middle, shared by every crystal inside one visitor. */
function shardGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([
    0.725, 0.1, 0.055, -0.725, 0.1, 0.575, -0.645, 0.1, -0.575,
    0.535, -0.1, 0.039, -0.625, -0.1, 0.455, -0.561, -0.1, -0.465,
  ]), 3));
  geometry.setIndex([0, 1, 2, 5, 4, 3, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0]);
  orientOutward(geometry);
  const flat = geometry.toNonIndexed();
  geometry.dispose();
  flat.computeVertexNormals();
  return flat;
}

/** A smooth unit sphere: the surface an orb's density falls off from. */
function orbGeometry(): BufferGeometry {
  const topology = sphereTopology(8, 5);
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
  const state = createGlowState();
  const shardMaterial = createCore(SHARD, state, CRYSTAL), orbMaterial = createCore(ORB, state, GLOW_ORB);
  const shard = new InstancedMesh(shardGeometry(), shardMaterial, count - orbCount);
  shard.name = 'body-visitor-shards';
  const orb = new InstancedMesh(orbGeometry(), orbMaterial, orbCount);
  orb.name = 'body-visitor-orbs';
  for (const mesh of [shard, orb]) { mesh.instanceMatrix.setUsage(DynamicDrawUsage); mesh.renderOrder = GLOW_ORDER.core; group.add(mesh); }
  // The skin's polygon stands `reach` past the true one, so its axis vertices land on the box faces while its light ends at the smooth silhouette.
  const [shellWidth, shellHeight] = ENVELOPE_SHELL[quality];
  const skinTopology = sphereTopology(shellWidth, shellHeight);
  const skinGeometry = packSpheres([{ topology: skinTopology, part: 0 }]).geometry;
  skinGeometry.setAttribute('aUnit', new BufferAttribute(new Float32Array(skinTopology.positions.length), 3));
  const skinRadius = new BufferAttribute(new Float32Array(skinTopology.positions.length), 3);
  skinGeometry.setAttribute('aRadius', skinRadius);
  const reach = shellReach(shellWidth);
  const skinMaterial = createVeil(SKIN, state, { ...ENVELOPE, reach });
  const skin = new Mesh(skinGeometry, skinMaterial);
  skin.name = 'body-visitor-skin'; skin.renderOrder = GLOW_ORDER.sheet; group.add(skin);
  const halo = createHalo(SKIN, state);
  group.add(halo.mesh);

  // A mote's plan is (along the longest side, across, across), the first orbs on the six axes so the soft centres outline the cluster.
  const plans = new Float32Array(count * 3), variations = new Float32Array(count), phases = new Float32Array(count);
  const tilts: Quaternion[] = [], rotations: Quaternion[] = [], positions: Vector3[] = [], scales: Vector3[] = [], matrices: Matrix4[] = [];
  const anchors = [[-ALONG, 0, 0], [ALONG, 0, 0], [0, -ACROSS, 0], [0, ACROSS, 0], [0, 0, -ACROSS], [0, 0, ACROSS]];
  for (let i = 0; i < count; i++) {
    const point = i < anchors.length ? anchors[i] : [rand() * 0.36 - 0.18, rand() * 0.2 - 0.1, rand() * 0.2 - 0.1];
    plans.set(point, i * 3);
    variations[i] = 0.85 + rand() * 0.3;
    phases[i] = rand() * TAU;
    // Each crystal leans off the longest side by its own seeded angle, about an axis across its length.
    tilts.push(new Quaternion().setFromAxisAngle(new Vector3(0, Math.cos(phases[i]), Math.sin(phases[i])), (rand() * 2 - 1) * TILT));
    rotations.push(new Quaternion()); positions.push(new Vector3()); scales.push(new Vector3()); matrices.push(new Matrix4());
  }
  const sphere = new Sphere(), bounds = new Box3(), scratch = new Vector3();
  const skinPosition = skinGeometry.getAttribute('position') as BufferAttribute;
  const skinDirs = skinGeometry.getAttribute('aDir').array as Float32Array;
  // The longest side of the box, as an axis index and a direction: crystals lie along it.
  let extents: Vec3 = { x: 0.28, y: 0.45, z: 0.28 };
  let longAxis = 1;
  /** The box's sides, and the two axes across its longest one. */
  let sides: number[] = [], across: number[] = [];
  const along = new Vector3(0, 1, 0), base = new Quaternion(), spin = new Quaternion();
  let spreadX = 1, spreadY = 1, spreadZ = 1, moteScale = 1, time = 0;
  function deform(nextTime: number, pulse: number, level: number, breath: number): void {
    time = nextTime; state.pulse.value = pulse;
    const drift = 1 + 0.5 * level;
    const ex = extents.x, ey = extents.y, ez = extents.z;
    // Mote sizes follow the box's smallest half-extent: a crystal spans about a fifth of a person-sized box.
    const metre = Math.min(ex, ey, ez) / 2;
    for (let i = 0; i < count; i++) {
      const isOrb = i < orbCount, phase = phases[i];
      // The plan in the box: along its longest side, then across the other two.
      scratch.set(0, 0, 0);
      scratch.setComponent(longAxis, plans[i * 3] * sides[longAxis] + 0.03 * drift * Math.sin(time * 0.45 + phase));
      scratch.setComponent(across[0], plans[i * 3 + 1] * sides[across[0]] * (across[0] === 0 ? spreadX : spreadY) + 0.03 * drift * Math.sin(time * 0.31 + phase * 1.3));
      scratch.setComponent(across[1], plans[i * 3 + 2] * sides[across[1]] * (across[1] === 2 ? spreadZ : across[1] === 0 ? spreadX : spreadY) + 0.03 * drift * Math.cos(time * 0.38 + phase));
      scratch.y += ey / 2;
      positions[i].copy(scratch);
      spin.setFromAxisAngle(along, phase + time * (0.18 + i * 0.013) * (1 + 0.8 * level));
      rotations[i].copy(spin).multiply(tilts[i]).multiply(base);
      // A sound shrinks every mote. An orb breathes; a crystal does not.
      const swell = moteScale * variations[i] * (1 - 0.2 * pulse + (isOrb ? 0.04 * breath : 0)) * metre;
      if (isOrb) scales[i].set(ORB_RADIUS * swell, ORB_RADIUS * swell, ORB_RADIUS * swell);
      else scales[i].set(CRYSTAL_SIZE[0] * swell, CRYSTAL_SIZE[1] * swell, CRYSTAL_SIZE[2] * swell);
      matrices[i].compose(positions[i], rotations[i], scales[i]);
      (isOrb ? orb : shard).setMatrixAt(isOrb ? i : i - orbCount, matrices[i]);
    }
    shard.instanceMatrix.needsUpdate = true; orb.instanceMatrix.needsUpdate = true;
    sphere.center.set(0, ey / 2, 0); sphere.radius = Math.hypot(ex, ey, ez) / 2;
    shard.boundingBox = bounds; shard.boundingSphere = sphere; orb.boundingBox = bounds; orb.boundingSphere = sphere;
  }
  return { group, deform,
    rebuild(next: Vec3, form: BodyForm) {
      extents = { x: next.x, y: next.y, z: next.z };
      const { x: ex, y: ey, z: ez } = extents;
      bounds.min.set(-ex / 2, 0, -ez / 2); bounds.max.set(ex / 2, ey, ez / 2);
      spreadX = form === 'extended' ? 0.7 : form === 'porous' ? 1.2 : 1;
      spreadY = form === 'porous' ? 1.15 : 1; spreadZ = form === 'extended' ? 1.4 : form === 'porous' ? 1.2 : 1;
      moteScale = form === 'porous' ? 0.75 : 1;
      // Crystals lie along the longest side: upright that is the height, folded on a bed the length.
      longAxis = ey >= ex && ey >= ez ? 1 : ex >= ez ? 0 : 2;
      along.set(0, 0, 0); along.setComponent(longAxis, 1);
      sides = [ex, ey, ez];
      across = [0, 1, 2].filter(axis => axis !== longAxis);
      base.setFromAxisAngle(new Vector3(0, 0, 1), longAxis === 1 ? Math.PI / 2 : 0);
      if (longAxis === 2) base.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);
      // One ellipsoid for the skin, its polygon reaching the box faces.
      const radii = [ex / 2 / reach, ey / 2 / reach, ez / 2 / reach];
      const p = skinPosition.array as Float32Array, unit = skinGeometry.getAttribute('aUnit').array as Float32Array, radius = skinRadius.array as Float32Array;
      for (let v = 0; v < p.length / 3; v++) {
        for (let axis = 0; axis < 3; axis++) {
          p[v * 3 + axis] = (axis === 1 ? ey / 2 : 0) + skinDirs[v * 3 + axis] * radii[axis] * reach;
          unit[v * 3 + axis] = skinDirs[v * 3 + axis] * reach;
          radius[v * 3 + axis] = radii[axis];
        }
      }
      skinPosition.needsUpdate = true; skinRadius.needsUpdate = true;
      accumulateNormals(skinGeometry);
      halo.place(extents);
      deform(time, 0, 0, 0);
    },
    setEmitter(value) { state.glow.value = value; },
    measureBounds(target) { return target.copy(bounds); },
    dispose() {
      shard.dispose(); orb.dispose(); shard.geometry.dispose(); orb.geometry.dispose();
      skinGeometry.dispose(); shardMaterial.dispose(); orbMaterial.dispose(); skinMaterial.dispose(); halo.dispose();
      group.clear();
    },
  };
}
