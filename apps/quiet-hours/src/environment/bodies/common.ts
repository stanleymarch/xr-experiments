/**
 * QUIET//HOURS — shared helpers for the environment's authored objects:
 * inhabitant bodies, soft goods and loose props.
 *
 * Pure geometry, material and math primitives: no World, ECS, DOM or timers,
 * so these modules import cleanly in unit tests and in the browser runtime
 * alike. Every variation flows from an explicit seed; nothing is random at
 * run time, so the same seed always rebuilds the same object.
 */
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, CustomBlending, DoubleSide, DynamicDrawUsage, FrontSide, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Sphere, Vector2, Vector3 } from '@iwsdk/core';
import type { Box3, Group, IUniform, Side } from '@iwsdk/core';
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
  /** `breath` is the breath's swing, -1..1: a body swells its core and its radiance with it, never its bounds. */
  deform(time: number, pulse: number, level: number, breath: number): void;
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
 * uniform objects, so the emitter, the sound beat and the breath are each
 * written once.
 */
export interface GlowState {
  glow: IUniform<number>;
  pulse: IUniform<number>;
  /** The breath's swing this frame, -1..1. */
  breath: IUniform<number>;
}

export function createGlowState(): GlowState {
  return { glow: { value: 0 }, pulse: { value: 0 }, breath: { value: 0 } };
}

/**
 * The three colours of a fluorescent body, as under blacklight, and how its
 * radiance answers the emitter and a sound.
 */
export interface GlowLook {
  /** Its substance: the saturated hue. */
  hue: number;
  /** What its densest centre turns into: the hue taken toward white. */
  hot: number;
  /** Rim, edge and strand colour: the hue lifted, never white. */
  rim: number;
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
  /** Glowing line along both long edges. */
  edge: number;
  /** Glowing line down the middle (0: none). */
  vein: number;
  /** Extra radiance at the root (along 0), gone at the tip. */
  root: number;
  /** Light the rim and the lines add past their own cover: what makes them glow rather than shine. */
  rimLight: number;
}

/** Shading of one dense centre: a nucleus, an orb, a crystal. */
export interface CoreShape {
  /** Facing falloff of the body: 1 face-on, 0 at the silhouette. */
  power: number;
  /** Opacity face-on; it falls to 0 at the silhouette. */
  opacity: number;
  /** How far the centre turns from the hue toward `hot`. */
  hotness: number;
  /** Opacity of the thin rim at the silhouette. */
  rim: number;
  rimLight: number;
}

/** Shading of one closed translucent shell: a bell. Its geometry stands `reach` times its true size, so the fragment shader can end its light at the smooth silhouette. */
export interface VeilShape {
  /** Opacity seen face-on: the room shows through it, tinted. */
  fill: number;
  /** Opacity added at grazing angles: the rim, the bell's brightest line. */
  rim: number;
  rimPower: number;
  rimLight: number;
  /** Width of the soft band, as a fraction of the radius, over which the rim's light ends at the silhouette. */
  soft: number;
  reach: number;
}

/** A halo's light is gone by this multiple of the box's largest half-extent. */
export const HALO_REACH = 1.25;

/** How far a shell of `segments` around must stand past its true silhouette for a polygon edge to touch it everywhere: 1 / cos(pi / segments). */
export const shellReach = (segments: number): number => 1 / Math.cos(Math.PI / segments);

/**
 * Painter order inside a body. three sorts transparent objects by
 * `renderOrder` before distance (`reversePainterSortStable`, the stable
 * painter order IWSDK's UIKit guide recommends), so cores are laid down
 * first and folds and strands composite over them from any viewpoint.
 */
export const GLOW_ORDER = { core: 10, sheet: 11, strand: 12, halo: 13 } as const;

/** The breath swings a body's radiance by five per cent: seen, never a flicker. */
const BREATH_RADIANCE = 0.05;
const RADIANCE = `((uGain + uEmit * uGlow + uBeat * uPulse) * (1.0 + ${BREATH_RADIANCE.toFixed(2)} * uBreath))`;
/** The scene tone-maps (ACES, `main.iwsdk.scene.json`): the output transform built-in materials get. */
const OUTPUT = '#include <tonemapping_fragment>\n  #include <colorspace_fragment>';
const COLOUR_UNIFORMS = /* glsl */ `
  uniform vec3 uHue;
  uniform vec3 uHot;
  uniform vec3 uRim;
  uniform float uGain;
  uniform float uEmit;
  uniform float uBeat;
  uniform float uGlow;
  uniform float uPulse;
  uniform float uBreath;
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
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    ${SURFACE_VERTEX}
    vUv = aUv;
    vNormal = transformedNormal;
    vView = -mvPosition.xyz;
  }
`;
const SHEET_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  uniform float uFill;
  uniform float uRimOpacity;
  uniform float uRimPower;
  uniform float uEdge;
  uniform float uVein;
  uniform float uRoot;
  uniform float uRimLight;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    // Two-sided: the far side of a fold is lit by the same rule as the near side.
    vec3 normal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    float facing = clamp(dot(normal, normalize(vView)), 0.0, 1.0);
    float rim = pow(1.0 - facing, uRimPower);
    float edge = smoothstep(0.7, 1.0, abs(vUv.y));
    float vein = uVein * exp(-vUv.y * vUv.y * 40.0);
    float alpha = clamp(uFill + uRimOpacity * rim + uEdge * edge + vein, 0.0, 1.0);
    // The fold is a translucent hue; its rim and its lines are light, and add past what they cover.
    float light = uEdge * edge + vein + uRimOpacity * rim;
    vec3 colour = (mix(uHue, uRim, clamp(light + 0.5 * rim, 0.0, 1.0)) + uRim * uRimLight * light) * ${RADIANCE};
    colour *= 1.0 + uRoot * pow(1.0 - vUv.x, 3.0);
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;
const CORE_VERTEX = /* glsl */ `
  #include <common>
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    ${SURFACE_VERTEX}
    vNormal = transformedNormal;
    vView = -mvPosition.xyz;
  }
`;
const CORE_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  uniform float uPower;
  uniform float uOpacity;
  uniform float uHotness;
  uniform float uRimOpacity;
  uniform float uRimLight;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float facing = clamp(dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
    float body = pow(facing, uPower);
    float rim = pow(1.0 - facing, 3.0);
    float alpha = clamp(uOpacity * body + uRimOpacity * rim, 0.0, 1.0);
    // The pure hue through the body; white only where it is densest, the inner eighth of a nucleus's radius, or the one facet that squares to the viewer.
    vec3 colour = (mix(uHue, uHot, uHotness * pow(facing, 36.0)) + uRim * uRimLight * rim) * ${RADIANCE};
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;
/** A line extruded toward the camera: `aTangent` follows it, `aSide` (-1..1) spans it and `aWidth` is its taper. */
const STRAND_VERTEX = /* glsl */ `
  attribute vec3 aTangent;
  attribute float aSide;
  attribute float aWidth;
  uniform float uRadius;
  varying float vAcross;
  varying float vWidth;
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
  }
`;
const STRAND_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  varying float vAcross;
  varying float vWidth;
  void main() {
    float core = exp(-vAcross * vAcross * 16.0);
    float alpha = (0.85 * core + 0.2 * exp(-vAcross * vAcross * 3.0)) * vWidth;
    // A white-hot thread inside a softer skirt of the hue.
    vec3 colour = mix(uHue, uHot, core * core) * ${RADIANCE} * (1.0 + 0.8 * core);
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;

function glowMaterial(vertexShader: string, fragmentShader: string, uniforms: Record<string, IUniform>, side: Side): ShaderMaterial {
  const material = new ShaderMaterial({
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
  // Both faces of a fold in one draw: the folds are too faint for their order to show.
  material.forceSinglePass = true;
  return material;
}

function glowUniforms(look: GlowLook, state: GlowState): Record<string, IUniform> {
  return {
    uHue: { value: new Color(look.hue) },
    uHot: { value: new Color(look.hot) },
    uRim: { value: new Color(look.rim) },
    uGain: { value: look.gain },
    uEmit: { value: look.emit },
    uBeat: { value: look.beat },
    uGlow: state.glow,
    uPulse: state.pulse,
    uBreath: state.breath,
  };
}

/** An open translucent fold: saturated where it is thin, a bright rim, glowing lines. Two-sided, so the far side of a fold shows through the near one. */
export function createSheet(look: GlowLook, state: GlowState, shape: SheetShape): ShaderMaterial {
  return glowMaterial(SHEET_VERTEX, SHEET_FRAGMENT, {
    ...glowUniforms(look, state),
    uFill: { value: shape.fill },
    uRimOpacity: { value: shape.rim },
    uRimPower: { value: shape.rimPower },
    uEdge: { value: shape.edge },
    uVein: { value: shape.vein },
    uRoot: { value: shape.root },
    uRimLight: { value: shape.rimLight },
  }, DoubleSide);
}

/** A dense centre: the pure hue at its edge, turning toward white where it faces the viewer. */
export function createCore(look: GlowLook, state: GlowState, shape: CoreShape): ShaderMaterial {
  return glowMaterial(CORE_VERTEX, CORE_FRAGMENT, {
    ...glowUniforms(look, state),
    uPower: { value: shape.power },
    uOpacity: { value: shape.opacity },
    uHotness: { value: shape.hotness },
    uRimOpacity: { value: shape.rim },
    uRimLight: { value: shape.rimLight },
  }, FrontSide);
}

/** A glowing line `radius` metres wide in the view, whatever the body's scale: a filament or a ribbon. */
export function createStrand(look: GlowLook, state: GlowState, radius: number): ShaderMaterial {
  return glowMaterial(STRAND_VERTEX, STRAND_FRAGMENT, { ...glowUniforms(look, state), uRadius: { value: radius } }, DoubleSide);
}

const VEIL_VERTEX = /* glsl */ `
  #include <common>
  attribute vec3 aUnit;
  attribute vec3 aRadius;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vUnit;
  varying vec3 vSight;
  void main() {
    ${SURFACE_VERTEX}
    vNormal = transformedNormal;
    vView = -mvPosition.xyz;
    vUnit = aUnit;
    // The camera as the shell's own ellipsoid sees it: in that space the shell is a unit sphere and its silhouette is radius 1.
    vec3 toCamera = -(inverse(mat3(modelViewMatrix)) * modelViewMatrix[3].xyz) - position;
    vSight = normalize(toCamera / aRadius);
  }
`;
const VEIL_FRAGMENT = /* glsl */ `
  ${COLOUR_UNIFORMS}
  uniform float uFill;
  uniform float uRimOpacity;
  uniform float uRimPower;
  uniform float uRimLight;
  uniform float uSoft;
  uniform float uReach;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vUnit;
  varying vec3 vSight;
  void main() {
    vec3 normal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    float facing = clamp(dot(normal, normalize(vView)), 0.0, 1.0);
    float rim = pow(1.0 - facing, uRimPower);
    // The polygon stands to uReach, past the true silhouette (radius 1 across the sight line): its light ends at the smooth one.
    vec3 sight = normalize(vSight);
    float across = length(vUnit - sight * dot(vUnit, sight));
    float edge = 1.0 - smoothstep(1.0 - uSoft, uReach, across);
    float alpha = (uFill + uRimOpacity * rim) * edge;
    // A tint one sees through; a rim that is light and adds past what it covers.
    vec3 colour = (mix(uHue, uRim, rim) + uRim * uRimLight * rim) * ${RADIANCE};
    gl_FragColor = vec4(colour * alpha, alpha);
    ${OUTPUT}
  }
`;
const HALO_VERTEX = /* glsl */ `
  uniform vec2 uReach;
  varying vec2 vUv;
  void main() {
    // A billboard: laid across the view around the anchor quad's centre, as wide as the anchor is in the world.
    vec4 centre = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    centre.xy += position.xy * vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz)) * uReach;
    gl_Position = projectionMatrix * centre;
    vUv = position.xy;
  }
`;
const HALO_FRAGMENT = /* glsl */ `
  uniform vec3 uHue;
  uniform float uGlow;
  uniform float uBreath;
  varying vec2 vUv;
  void main() {
    // A rim of light around the silhouette: the body's edge is at 0.8 of the reach. Over the body itself the halo stays low,
    // so what the body is made of keeps its own contrast; outside it falls to nothing by the reach.
    float r = length(vUv);
    float halo = smoothstep(0.2, 0.8, r) * (1.0 - smoothstep(0.8, 1.0, r)) + 0.16 * (1.0 - smoothstep(0.0, 0.8, r));
    vec3 colour = uHue * (0.6 + 0.6 * uGlow) * (1.0 + ${BREATH_RADIANCE.toFixed(2)} * uBreath) * halo;
    gl_FragColor = vec4(colour, 0.25 + 0.55 * uGlow);
    ${OUTPUT}
    // A dark room shows 8-bit steps in a soft falloff: half a step of noise hides them.
    gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  }
`;

/**
 * A closed translucent bell, two-sided in one draw: a tint one sees through, a bright rim that follows the smooth
 * silhouette whatever the tessellation. The geometry carries `aUnit` (each vertex as the bell's own unit sphere
 * places it, times the reach) and `aRadius` (the bell's radii).
 */
export function createVeil(look: GlowLook, state: GlowState, shape: VeilShape): ShaderMaterial {
  return glowMaterial(VEIL_VERTEX, VEIL_FRAGMENT, {
    ...glowUniforms(look, state),
    uFill: { value: shape.fill },
    uRimOpacity: { value: shape.rim },
    uRimPower: { value: shape.rimPower },
    uRimLight: { value: shape.rimLight },
    uSoft: { value: shape.soft },
    uReach: { value: shape.reach },
  }, DoubleSide);
}

/**
 * The body's halo: one additive billboard, full over the body and gone by HALO_REACH times the box's largest
 * half-extent. Its mesh is a unit quad scaled to the box's cross-section, so a measurement of the body still
 * finds the box; the vertex shader lays the light around that anchor, across the view.
 */
export function createHalo(look: GlowLook, state: GlowState): { mesh: Mesh; place(extents: Vec3): void; dispose(): void } {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  // The light is wider than its anchor: keep the quad in the frustum while any of it can show.
  geometry.boundingSphere = new Sphere(new Vector3(), Math.SQRT2 * HALO_REACH);
  const reach = new Vector2(HALO_REACH, HALO_REACH);
  const material = new ShaderMaterial({
    vertexShader: HALO_VERTEX,
    fragmentShader: HALO_FRAGMENT,
    uniforms: { uHue: { value: new Color(look.hue) }, uGlow: state.glow, uBreath: state.breath, uReach: { value: reach } },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'body-halo';
  mesh.renderOrder = GLOW_ORDER.halo;
  return {
    mesh,
    place(extents) {
      mesh.scale.set(extents.x / 2, extents.y / 2, 1);
      mesh.position.set(0, extents.y / 2, 0);
      // Across the view the wider horizontal half-extent counts, whichever way the body is seen from.
      reach.set((HALO_REACH * Math.max(extents.x, extents.z)) / extents.x, HALO_REACH);
    },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}

/**
 * Geometry for `count` lines of `rows` segments, two vertices per row: the
 * strand shader spans each line from `aSide` -1 to 1. `taper` gives a line's
 * width along it, 0..1, so a line can leave its root whole and fade at its tip.
 */
export function strandGeometry(count: number, rows: number, taper: (along: number) => number): BufferGeometry {
  const vertexCount = count * (rows + 1) * 2;
  const side = new Float32Array(vertexCount);
  const width = new Float32Array(vertexCount);
  const index = new Uint32Array(count * rows * 6);
  let cursor = 0;
  for (let line = 0; line < count; line++) {
    const base = line * (rows + 1) * 2;
    for (let r = 0; r <= rows; r++) {
      const w = taper(r / rows);
      side[base + r * 2] = -1;
      side[base + r * 2 + 1] = 1;
      width[base + r * 2] = w;
      width[base + r * 2 + 1] = w;
      if (r === rows) continue;
      const a = base + r * 2;
      index[cursor++] = a;
      index[cursor++] = a + 1;
      index[cursor++] = a + 3;
      index[cursor++] = a;
      index[cursor++] = a + 3;
      index[cursor++] = a + 2;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertexCount * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('aTangent', new BufferAttribute(new Float32Array(vertexCount * 3), 3).setUsage(DynamicDrawUsage));
  geometry.setAttribute('aSide', new BufferAttribute(side, 1));
  geometry.setAttribute('aWidth', new BufferAttribute(width, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}
