/**
 * QUIET//HOURS — shared helpers for the environment's authored objects:
 * inhabitant bodies, soft goods and loose props.
 *
 * Pure geometry, material and math primitives: no World, ECS, DOM or timers,
 * so these modules import cleanly in unit tests and in the browser runtime
 * alike. Every variation flows from an explicit seed; nothing is random at
 * run time, so the same seed always rebuilds the same object.
 */
import type { Box3, BufferAttribute, BufferGeometry, Group, Sphere } from '@iwsdk/core';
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
