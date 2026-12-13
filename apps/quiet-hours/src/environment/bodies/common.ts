/**
 * QUIET//HOURS — shared helpers for the environment's authored objects:
 * inhabitant bodies, soft goods and loose props.
 *
 * Pure geometry, material and math primitives: no World, ECS, DOM or timers,
 * so these modules import cleanly in unit tests and in the browser runtime
 * alike. Every variation flows from an explicit seed; nothing is random at
 * run time, so the same seed always rebuilds the same object.
 */
import { BufferAttribute, BufferGeometry, Color, CustomBlending, DoubleSide, DynamicDrawUsage, FrontSide, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector3 } from '@iwsdk/core';
import type { Box3, Group, IUniform, Side, Sphere } from '@iwsdk/core';
import type { BodyForm, SoundPreset, Vec3 } from '../../simulation/types.js';

export const TAU = Math.PI * 2;

export const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;
export const clamp01 = (value: number): number => clamp(value, 0, 1);

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * One visible surface excitation driven by a sound command. The audio itself
 * lives in the WebAudio engine; this only shapes the slow, visible response
 * of a body surface, mapped into a preset-specific beat band (a 140 Hz pulse
 * cannot be followed at frame rate, so the surface beats at a subharmonic).
 */
const RATE_BANDS: Record<SoundPreset, { divisor: number; min: number; max: number }> = {
  pulse: { divisor: 80, min: 1.4, max: 2.6 },
  hum: { divisor: 70, min: 2.2, max: 4.4 },
  rustle: { divisor: 100, min: 6, max: 11 },
};

export class PulseDriver {
  private preset: SoundPreset | null = null;
  private target = 0;
  private level = 0;
  private rate = 0;
  private phase = 0;

  set(preset: SoundPreset | null, intensity: number, frequencyHz?: number): void {
    this.preset = preset;
    this.target = Number.isFinite(intensity) ? clamp01(intensity) : 0;
    if (!preset) {
      this.rate = 0;
      return;
    }
    const band = RATE_BANDS[preset];
    const centre = ((band.min + band.max) / 2) * band.divisor;
    const frequency = Number.isFinite(frequencyHz) && frequencyHz! > 0 ? frequencyHz! : centre;
    this.rate = clamp(frequency / band.divisor, band.min, band.max);
  }

  update(dt: number): void {
    const step = clamp(dt, 0, 0.25);
    if (step <= 0) return;
    this.level += (this.target - this.level) * (1 - Math.exp(-step / 0.35));
    if (this.preset) this.phase = (this.phase + this.rate * step) % 1;
  }

  /** Smoothed 0..1 command intensity, independent of the beat shape. */
  get intensity(): number {
    return this.level;
  }

  /** Current 0..1 surface excitation; 0 while silent. */
  sample(): number {
    if (!this.preset || this.level <= 0) return 0;
    let shape: number;
    if (this.preset === 'pulse') {
      shape = 0.5 + 0.5 * Math.sin(TAU * this.phase);
      shape = shape * shape * shape;
    } else if (this.preset === 'hum') {
      shape = 0.5 - 0.5 * Math.cos(TAU * this.phase);
    } else {
      shape = 0.5 + 0.29 * Math.sin(TAU * this.phase) + 0.21 * Math.sin(TAU * 1.618 * this.phase + 1.7);
    }
    return clamp01(shape) * this.level;
  }
}

/** Recompute smooth normals of an indexed geometry without allocating. */
const _e0 = new Float64Array(3);
const _e1 = new Float64Array(3);
const _face = new Float64Array(3);

export function accumulateNormals(geometry: BufferGeometry): void {
  const position = geometry.getAttribute('position') as BufferAttribute;
  const normal = geometry.getAttribute('normal') as BufferAttribute;
  if (!position || !normal) return;
  const p = position.array as Float32Array;
  const n = normal.array as Float32Array;
  n.fill(0);
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  for (let i = 0; i < count; i += 3) {
    const a = (index ? index.getX(i) : i) * 3;
    const b = (index ? index.getX(i + 1) : i + 1) * 3;
    const c = (index ? index.getX(i + 2) : i + 2) * 3;
    _e0[0] = p[b] - p[a];
    _e0[1] = p[b + 1] - p[a + 1];
    _e0[2] = p[b + 2] - p[a + 2];
    _e1[0] = p[c] - p[a];
    _e1[1] = p[c + 1] - p[a + 1];
    _e1[2] = p[c + 2] - p[a + 2];
    _face[0] = _e0[1] * _e1[2] - _e0[2] * _e1[1];
    _face[1] = _e0[2] * _e1[0] - _e0[0] * _e1[2];
    _face[2] = _e0[0] * _e1[1] - _e0[1] * _e1[0];
    for (let k = 0; k < 3; k++) {
      n[a + k] += _face[k];
      n[b + k] += _face[k];
      n[c + k] += _face[k];
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const length = Math.hypot(n[i], n[i + 1], n[i + 2]);
    if (length > 1e-12) {
      n[i] /= length;
      n[i + 1] /= length;
      n[i + 2] /= length;
    } else {
      n[i + 1] = 1;
    }
  }
  normal.needsUpdate = true;
}

/** Signed volume sign helper (units irrelevant): > 0 means outward winding. */
export function signedVolume(geometry: BufferGeometry): number {
  const position = geometry.getAttribute('position') as BufferAttribute;
  const index = geometry.getIndex();
  if (!position || !index) return 0;
  const p = position.array as Float32Array;
  let volume = 0;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i) * 3;
    const b = index.getX(i + 1) * 3;
    const c = index.getX(i + 2) * 3;
    const bx = p[b] - p[a], by = p[b + 1] - p[a + 1], bz = p[b + 2] - p[a + 2];
    const cx = p[c] - p[a], cy = p[c + 1] - p[a + 1], cz = p[c + 2] - p[a + 2];
    volume += p[a] * (by * cz - bz * cy) + p[a + 1] * (bz * cx - bx * cz) + p[a + 2] * (bx * cy - by * cx);
  }
  return volume;
}

/** Reverse the winding of every triangle, for closed lofts built in a mirrored basis. */
export function flipWinding(geometry: BufferGeometry): void {
  const index = geometry.getIndex();
  if (!index) return;
  const array = index.array as Uint32Array | Uint16Array;
  for (let i = 0; i < array.length; i += 3) {
    const swap = array[i + 1];
    array[i + 1] = array[i + 2];
    array[i + 2] = swap;
  }
  index.needsUpdate = true;
}

/** Ensure a closed loft winds outward, regardless of the basis it was authored in. */
export function orientOutward(geometry: BufferGeometry): BufferGeometry {
  if (signedVolume(geometry) < 0) {
    flipWinding(geometry);
    accumulateNormals(geometry);
  }
  return geometry;
}

/**
 * Seam-free unit sphere topology with vertices at the six axis directions
 * (widthSegments must be a multiple of 4 and heightSegments even, so the
 * silhouette of an axis-aligned ellipsoid touches its bounds exactly).
 */
export interface SphereTopology {
  positions: Float32Array;
  index: Uint32Array;
}

export function sphereTopology(widthSegments: number, heightSegments: number): SphereTopology {
  const rings = heightSegments - 1;
  const vertexCount = 2 + rings * widthSegments;
  const positions = new Float32Array(vertexCount * 3);
  positions[1] = 1;
  for (let iy = 1; iy < heightSegments; iy++) {
    const theta = (Math.PI * iy) / heightSegments;
    const sinTheta = Math.sin(theta);
    const base = (1 + (iy - 1) * widthSegments) * 3;
    for (let ix = 0; ix < widthSegments; ix++) {
      const phi = (TAU * ix) / widthSegments;
      positions[base + ix * 3] = sinTheta * Math.cos(phi);
      positions[base + ix * 3 + 1] = Math.cos(theta);
      positions[base + ix * 3 + 2] = sinTheta * Math.sin(phi);
    }
  }
  positions[(vertexCount - 1) * 3 + 1] = -1;
  const triangleCount = 2 * widthSegments * rings;
  const index = new Uint32Array(triangleCount * 3);
  let cursor = 0;
  const top = 0;
  const firstRing = 1;
  const bottom = vertexCount - 1;
  const lastRing = 1 + (rings - 1) * widthSegments;
  for (let ix = 0; ix < widthSegments; ix++) {
    const a = firstRing + ix;
    const b = firstRing + ((ix + 1) % widthSegments);
    index[cursor++] = top;
    index[cursor++] = b;
    index[cursor++] = a;
    const c = bottom;
    const d = lastRing + ((ix + 1) % widthSegments);
    const e = lastRing + ix;
    index[cursor++] = c;
    index[cursor++] = e;
    index[cursor++] = d;
  }
  for (let iy = 0; iy < rings - 1; iy++) {
    const upper = 1 + iy * widthSegments;
    const lower = upper + widthSegments;
    for (let ix = 0; ix < widthSegments; ix++) {
      const a = upper + ix;
      const b = upper + ((ix + 1) % widthSegments);
      const c = lower + ((ix + 1) % widthSegments);
      const d = lower + ix;
      index[cursor++] = a;
      index[cursor++] = b;
      index[cursor++] = c;
      index[cursor++] = a;
      index[cursor++] = c;
      index[cursor++] = d;
    }
  }
  return { positions, index };
}

/** Publish measured bounds so frustum culling and Box3.setFromObject stay honest. */
export function publishBounds(geometry: BufferGeometry, box: Box3, sphere: Sphere): void {
  sphere.center.set((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2);
  const dx = box.max.x - box.min.x;
  const dy = box.max.y - box.min.y;
  const dz = box.max.z - box.min.z;
  sphere.radius = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2 + 1e-4;
  geometry.boundingBox = box;
  geometry.boundingSphere = sphere;
}

/**
 * Reference-counted cache for loose prop geometry and materials. The last
 * release disposes; a later acquire rebuilds, so spawn/remove cycles do not
 * retain unused GPU resources.
 */
interface SharedEntry {
  resource: { dispose(): void };
  refs: number;
}
const sharedResources = new Map<string, SharedEntry>();

export function acquireShared<T extends { dispose(): void }>(key: string, create: () => T): T {
  const entry = sharedResources.get(key);
  if (entry) {
    entry.refs += 1;
    return entry.resource as T;
  }
  const resource = create();
  sharedResources.set(key, { resource, refs: 1 });
  return resource;
}

export function releaseShared(key: string): void {
  const entry = sharedResources.get(key);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs <= 0) {
    sharedResources.delete(key);
    entry.resource.dispose();
  }
}

/** Internal contract every body kind implements; `createBodyView` wraps it. */
export interface BodyModel {
  readonly group: Group;
  rebuild(extents: Vec3, form: BodyForm): void;
  deform(time: number, pulse: number, level: number): void;
  setEmitter(value: number): void;
  measureBounds(target: Box3): Box3;
  dispose(): void;
}

/** One merged geometry of unit spheres: every block is one sphere and remembers the part it renders. */
export interface SphereUnit {
  topology: SphereTopology;
  part: number;
}
export interface SphereBlock {
  start: number;
  count: number;
  part: number;
}

export function packSpheres(units: readonly SphereUnit[]): { geometry: BufferGeometry; blocks: SphereBlock[] } {
  let vertices = 0;
  let indices = 0;
  for (const unit of units) {
    vertices += unit.topology.positions.length / 3;
    indices += unit.topology.index.length;
  }
  const dirs = new Float32Array(vertices * 3);
  const index = new Uint32Array(indices);
  const blocks: SphereBlock[] = [];
  let vertexCursor = 0;
  let indexCursor = 0;
  for (const unit of units) {
    const count = unit.topology.positions.length / 3;
    blocks.push({ start: vertexCursor, count, part: unit.part });
    dirs.set(unit.topology.positions, vertexCursor * 3);
    for (let i = 0; i < unit.topology.index.length; i++) {
      index[indexCursor++] = unit.topology.index[i] + vertexCursor;
    }
    vertexCursor += count;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('aDir', new BufferAttribute(dirs, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return { geometry, blocks };
}

// ---------------------------------------------------------------------------
// Luminous surfaces
// ---------------------------------------------------------------------------

/** Uniforms that drive a body's radiance: the emitter level and the sound beat. */
export const GLOW_UNIFORM = { glow: 'uGlow', pulse: 'uPulse' } as const;

/**
 * Radiance drivers of one body. Every material of that body holds the same
 * uniform objects, so `setEmitter` and the sound beat each write once.
 */
export interface GlowState {
  glow: IUniform<number>;
  pulse: IUniform<number>;
}

export function createGlowState(): GlowState {
  return { glow: { value: 0 }, pulse: { value: 0 } };
}

/** One luminous layer: `deep` where it is thin or grazing, `bright` at its core. */
export interface GlowLook {
  deep: number;
  bright: number;
  /** Radiance at rest, added by a full emitter, and added on a sound beat. */
  gain: number;
  emit: number;
  beat: number;
}

/** Shading of one open fold; `aUv` runs 0..1 along it and -1..1 across it. */
export interface SheetShape {
  /** Opacity of a fold seen face-on. */
  fill: number;
  /** Opacity added at grazing angles: the rim. */
  rim: number;
  rimPower: number;
  /** Glowing border along both long edges. */
  edge: number;
  /** Extra radiance at the root (along 0), gone at the tip. */
  root: number;
  /** Gauze threads per unit length along and across, and their strength (0: none). */
  weave: [number, number, number];
}

/**
 * Painter order inside a body. three sorts transparent objects by
 * `renderOrder` before distance (`reversePainterSortStable`, the stable
 * painter order IWSDK's UIKit guide recommends), so cores are laid down
 * first and folds and strands composite over them from any viewpoint.
 */
export const GLOW_ORDER = { core: 10, sheet: 11, strand: 12 } as const;

const RADIANCE = '(uGain + uEmit * uGlow + uBeat * uPulse)';
/** The scene tone-maps (ACES, `main.iwsdk.scene.json`): the output transform built-in materials get. */
const OUTPUT = '#include <tonemapping_fragment>\n  #include <colorspace_fragment>';
const COLOUR_UNIFORMS = /* glsl */ `
  uniform vec3 uDeep;
  uniform vec3 uBright;
  uniform float uGain;
  uniform float uEmit;
  uniform float uBeat;
  uniform float uGlow;
  uniform float uPulse;
`;
/**
 * View-space normal and position through the chunks that carry instancing.
 * They are statements: they belong inside `main`, after `common`'s declarations.
 */
const SURFACE_VERTEX = /* glsl */ `
  #include <beginnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <project_vertex>
`;
const SHEET_VERTEX = /* glsl */ `
  #include <common>
  attribute vec2 aUv;
  attribute float aTint;
  varying vec2 vUv;
  varying float vTint;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    ${SURFACE_VERTEX}
    vUv = aUv;
    vTint = aTint;
    vNormal = transformedNormal;
    vView = -mvPosition.xyz;
  }
`;
const SHEET_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  uniform float uFill;
  uniform float uRim;
  uniform float uRimPower;
  uniform float uEdge;
  uniform float uRoot;
  uniform vec3 uWeave;
  varying vec2 vUv;
  varying float vTint;
  varying vec3 vNormal;
  varying vec3 vView;
  /** Coverage of a thread on every cell edge, faded once it is thinner than ~2 pixels. */
  float thread(vec2 cell) {
    vec2 width = fwidth(cell) + 1e-5;
    vec2 cover = vec2(1.0) - smoothstep(vec2(0.1) - width, vec2(0.1) + width, abs(fract(cell + 0.5) - 0.5));
    vec2 faded = cover * (vec2(1.0) - smoothstep(vec2(0.2), vec2(0.6), width));
    return max(faded.x, faded.y);
  }
  void main() {
    // Two-sided: the far side of a fold is lit by the same rule as the near side.
    vec3 normal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    float rim = pow(1.0 - clamp(dot(normal, normalize(vView)), 0.0, 1.0), uRimPower);
    float edge = smoothstep(0.45, 1.0, vUv.y * vUv.y);
    float weave = uWeave.z * thread(vUv * uWeave.xy + vec2(0.0, uWeave.y * 0.5));
    float alpha = clamp(uFill + uRim * rim + uEdge * edge + 0.3 * weave, 0.0, 1.0);
    vec3 colour = mix(uDeep, uBright, clamp(0.3 * vTint + rim + edge + weave, 0.0, 1.0));
    colour *= ${RADIANCE} * (1.0 + uRoot * pow(1.0 - vUv.x, 3.0));
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;
const SOFT_VERTEX = /* glsl */ `
  #include <common>
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    ${SURFACE_VERTEX}
    vNormal = transformedNormal;
    vView = -mvPosition.xyz;
  }
`;
const SOFT_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  uniform float uPower;
  uniform float uOpacity;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = clamp(dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
    float alpha = pow(facing, uPower) * uOpacity;
    vec3 colour = mix(uDeep, uBright, pow(facing, uPower * 0.5)) * ${RADIANCE};
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;
const STRAND_VERTEX = /* glsl */ `
  attribute vec3 aTangent;
  attribute float aSide;
  attribute float aWidth;
  attribute float aTint;
  uniform float uRadius;
  varying float vAcross;
  varying float vWidth;
  varying float vTint;
  void main() {
    vec4 centre = modelViewMatrix * vec4(position, 1.0);
    vec3 tangent = normalize((modelViewMatrix * vec4(aTangent, 0.0)).xyz);
    vec3 across = cross(tangent, centre.xyz);
    float span = length(across);
    // Seen end-on the cross product collapses; any unit vector across the view then does.
    centre.xyz += (span > 1e-6 ? across / span : vec3(0.0, 1.0, 0.0)) * (aSide * uRadius);
    gl_Position = projectionMatrix * centre;
    vAcross = aSide;
    vWidth = aWidth;
    vTint = aTint;
  }
`;
const STRAND_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  varying float vAcross;
  varying float vWidth;
  varying float vTint;
  void main() {
    float core = exp(-vAcross * vAcross * 16.0);
    float alpha = (0.8 * core + 0.22 * exp(-vAcross * vAcross * 3.0)) * vWidth;
    vec3 colour = mix(uDeep, uBright, clamp(core + 0.4 * vTint, 0.0, 1.0)) * ${RADIANCE};
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;

function glowMaterial(vertexShader: string, fragmentShader: string, uniforms: Record<string, IUniform>, side: Side): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    side,
    transparent: true,
    depthWrite: false,
    // Premultiplied alpha over whatever is behind: a fold replaces bright bedding with its own colour, and only adds light in a dark room.
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
  });
}

function glowUniforms(look: GlowLook, state: GlowState): Record<string, IUniform> {
  return {
    uDeep: { value: new Color(look.deep) },
    uBright: { value: new Color(look.bright) },
    uGain: { value: look.gain },
    uEmit: { value: look.emit },
    uBeat: { value: look.beat },
    uGlow: state.glow,
    uPulse: state.pulse,
  };
}

/** An open translucent fold: fresnel rim, glowing edges, optional gauze threads. Two-sided, so the far side of a fold shows through the near one. */
export function createSheet(look: GlowLook, state: GlowState, shape: SheetShape): ShaderMaterial {
  return glowMaterial(SHEET_VERTEX, SHEET_FRAGMENT, {
    ...glowUniforms(look, state),
    uFill: { value: shape.fill },
    uRim: { value: shape.rim },
    uRimPower: { value: shape.rimPower },
    uEdge: { value: shape.edge },
    uRoot: { value: shape.root },
    uWeave: { value: new Vector3(shape.weave[0], shape.weave[1], shape.weave[2]) },
  }, DoubleSide);
}

/** A soft radiance shell, brightest where it faces the viewer and gone at its silhouette. */
export function createSoftShell(look: GlowLook, state: GlowState, power: number, opacity: number): ShaderMaterial {
  return glowMaterial(SOFT_VERTEX, SOFT_FRAGMENT, {
    ...glowUniforms(look, state),
    uPower: { value: power },
    uOpacity: { value: opacity },
  }, FrontSide);
}

/** A glowing strand extruded toward the camera: `aTangent` follows it, `aSide` (-1..1) and `aWidth` (its taper) give it width. */
export function createStrand(look: GlowLook, state: GlowState, radius: number): ShaderMaterial {
  return glowMaterial(STRAND_VERTEX, STRAND_FRAGMENT, { ...glowUniforms(look, state), uRadius: { value: radius } }, DoubleSide);
}
