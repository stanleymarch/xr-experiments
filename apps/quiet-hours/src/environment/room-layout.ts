/**
 * QUIET//HOURS — the single editable source of the room in metres.
 *
 * Layout convention (not the native Three basis): X runs left→right seen
 * from the door, Y is up, Z runs door→window. Every number below is an
 * author's estimate, not a measurement. The simulation validates against
 * this data, the renderer builds from it, and `toScene`/`toLayout` are the
 * only place the two bases meet.
 *
 * This module is pure data and pure functions: no Three, IWSDK or DOM.
 */
import type { AABB, Vec3, ZoneId } from '../simulation/types.js';

export const LAYOUT_VERSION = 1;

export interface Rect {
  x: [number, number];
  z: [number, number];
}

export interface ZoneDef {
  id: ZoneId;
  kind: 'floor' | 'surface';
  rect: Rect;
  /** Height of the supporting surface. */
  y: number;
  capacity: number;
  /** Collider whose footprint this surface lies on (null for floor zones). */
  hostCollider: string | null;
  /** Where the visitor stands when they come to this floor zone: its centre, unless a control needs them closer. */
  stand?: Vec3;
}

export interface SurfaceDef {
  id: string;
  rect: Rect;
  y: number;
  hostCollider: string | null;
  /** How many loose props fit in total. */
  propCapacity: number;
}

export type ControlId =
  | 'ceiling_light'
  | 'door'
  | 'window'
  | 'curtain'
  | 'laptop_lid'
  | 'laptop_screen';

export interface AnchorDef {
  id: string;
  control: ControlId;
  /** Layout-space point a hand or ray must reach (<= LIMITS.reach). */
  position: Vec3;
  /** Interaction origin the human stands/sits at to use it. */
  approachZones: ZoneId[];
}

export interface ColliderDef {
  id: string;
  box: AABB;
  /** Blocks floor navigation of body footprints. */
  floor: boolean;
  /** Blocks interaction rays (walls and solid furniture). */
  occluder: boolean;
}

export interface NavEdgeDef {
  id: string;
  a: ZoneId;
  b: ZoneId;
  /** Layout-space waypoints from inside `a` to inside `b`, inclusive. */
  waypoints: Vec3[];
  kind: 'walk' | 'climb' | 'ladder' | 'door';
  /** Authored clearance limits for the transfer. */
  maxBodyHeight?: number;
  maxBodyRadius?: number;
}

export interface ViewpointDef {
  id: string;
  stance: 'floor' | 'lower_bed' | 'upper_bed';
  eyes: Vec3;
  /** Layout yaw: 0 looks toward the window (+Z), +π/2 toward the bunk (+X). */
  yaw: number;
  seated: boolean;
}

// ---------------------------------------------------------------------------
// Architecture and furniture
// ---------------------------------------------------------------------------

/**
 * Shared controls (`WorldState.controls`) are all apertures on 0..1 with the
 * same meaning: 1 = fully open, 0 = closed. `curtain` 1 = pulled aside,
 * 0 = drawn across the window; `window` 1 = open sash; `door` 1 = open leaf
 * (opens outward); `laptop_lid` 1 = fully open. `ceiling_light` and
 * `laptop_screen` are levels on 0..1.
 *
 * The window opening tops out at 2.20 so its header stays under the soffit
 * edge (2.25); the cornice and the curtain rail hang below the soffit.
 */
export const ROOM = {
  interior: { width: 2.3, depth: 3.35, height: 2.55 },
  wallThickness: 0.12,
  door: {
    openingX: [0.65, 1.43] as [number, number],
    height: 2.02,
    hingeX: 0.65,
    /** Opens outward so the leaf never covers the start position. */
    swing: 'outward' as const,
    leafThickness: 0.04,
  },
  window: {
    openingX: [0.65, 1.65] as [number, number],
    openingY: [1.1, 2.2] as [number, number],
    sillY: 1.08,
  },
  slopes: {
    /** Right slope: ceiling drops from Y=2.55 at X=1.60 to Y=2.10 at X=2.30. */
    right: { x0: 1.6, y0: 2.55, x1: 2.3, y1: 2.1 },
    /** Window soffit: a ledge above the window, edge lowered to Y=2.25. */
    soffit: { z0: 2.85, y0: 2.55, z1: 3.35, y1: 2.25 },
  },
  bunk: {
    x: [1.3, 2.25] as [number, number],
    z: [0.25, 2.3] as [number, number],
    lowerMattressY: 0.45,
    upperMattressY: 1.45,
    railY: 1.75,
    mattressThickness: 0.14,
    postSize: 0.07,
    frameThickness: 0.06,
    /**
     * Two rails at `z`, rungs between them, hung on the bunk's aisle side by
     * the window end, where a climber in the aisle takes them. `x` is the
     * mounted plane: the rails stand 2.5 mm off the aisle face of the posts,
     * so no two faces share one plane (see buildFurniture); the climb volume
     * uses this plane.
     */
    ladder: { z: [1.86, 2.08] as [number, number], x: 1.27, rungs: 4 },
  },
  farBed: {
    x: [0.15, 2.15] as [number, number],
    z: [2.45, 3.3] as [number, number],
    mattressY: 0.45,
    mattressThickness: 0.14,
    frameThickness: 0.06,
  },
  wardrobe: {
    x: [0.02, 0.55] as [number, number],
    z: [0.28, 1.08] as [number, number],
    height: 1.85,
    plinthHeight: 0.06,
  },
  nightstandA: {
    x: [0.04, 0.46] as [number, number],
    z: [1.25, 1.65] as [number, number],
    height: 0.58,
    openShelf: true,
  },
  nightstandB: {
    x: [0.04, 0.46] as [number, number],
    z: [1.85, 2.25] as [number, number],
    height: 0.58,
    openShelf: false,
  },
  ceilingLamp: { x: 1.15, y: 2.55, z: 1.65, cageRadius: 0.14, cageHeight: 0.16 },
  cornice: { x: [0.55, 1.75] as [number, number], y: 2.2, z: 3.31 },
  outlets: [
    { x: 0, y: 0.3, z: 1.45, wall: 'x-min' as const },
    { x: 2.3, y: 0.3, z: 1.1, wall: 'x-max' as const },
  ],
  laptop: {
    position: { x: 1.66, y: 1.45, z: 0.9 },
    baseSize: { x: 0.32, z: 0.22 },
    lidHeight: 0.22,
    /** Lid angle in radians at value=1 (about 105 degrees). */
    openAngle: 1.83,
  },
  switch: { x: 1.56, y: 1.2, z: 0 },
  curtain: { railY: 2.16, x: [0.58, 1.72] as [number, number], z: 3.27 },
} as const;

/** Base body extents (X, Y, Z) before scale and form. */
export const BODY_BASE = {
  'RESIDENT//01': { x: 0.36, y: 0.52, z: 0.5 },
  'RESIDENT//02': { x: 0.42, y: 0.55, z: 0.42 },
  visitor: { x: 0.28, y: 0.45, z: 0.28 },
} as const;

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

// ---------------------------------------------------------------------------
// Zones, surfaces, anchors
// ---------------------------------------------------------------------------

const AISLE_X: [number, number] = [0.6, 1.26];

export const ZONES: readonly ZoneDef[] = [
  // A step aside toward the switch by the door, so the first control is within reach from the first moment.
  { id: 'entrance_zone', kind: 'floor', rect: { x: AISLE_X, z: [0.06, 0.58] }, y: 0, capacity: 2, hostCollider: null, stand: v(1.08, 0, 0.32) },
  { id: 'cabinet_zone', kind: 'floor', rect: { x: AISLE_X, z: [0.64, 1.14] }, y: 0, capacity: 1, hostCollider: null },
  { id: 'floor_zone_01', kind: 'floor', rect: { x: AISLE_X, z: [1.2, 1.72] }, y: 0, capacity: 1, hostCollider: null },
  { id: 'floor_zone_02', kind: 'floor', rect: { x: AISLE_X, z: [1.8, 2.12] }, y: 0, capacity: 1, hostCollider: null },
  { id: 'floor_zone_03', kind: 'floor', rect: { x: AISLE_X, z: [2.2, 2.42] }, y: 0, capacity: 1, hostCollider: null },
  { id: 'window_zone', kind: 'surface', rect: { x: [0.7, 1.65], z: [2.5, 3.25] }, y: 0.45, capacity: 1, hostCollider: 'far_bed' },
  { id: 'lower_bed', kind: 'surface', rect: { x: [1.34, 2.23], z: [0.3, 2.25] }, y: 0.45, capacity: 2, hostCollider: 'bunk' },
  { id: 'upper_bed', kind: 'surface', rect: { x: [1.34, 2.23], z: [0.3, 2.25] }, y: 1.45, capacity: 1, hostCollider: 'bunk' },
  { id: 'far_bed', kind: 'surface', rect: { x: [0.17, 2.13], z: [2.47, 3.28] }, y: 0.45, capacity: 2, hostCollider: 'far_bed' },
];

export const ZONE_IDS = ZONES.map((zone) => zone.id);

/** Surfaces a loose prop can rest on. */
export const PROP_SURFACES: readonly SurfaceDef[] = [
  { id: 'floor', rect: { x: [0.03, 2.27], z: [0.03, 3.32] }, y: 0, hostCollider: null, propCapacity: 8 },
  { id: 'nightstand_a_top', rect: { x: [0.06, 0.44], z: [1.27, 1.63] }, y: 0.58, hostCollider: 'nightstand_a', propCapacity: 2 },
  { id: 'nightstand_b_top', rect: { x: [0.06, 0.44], z: [1.87, 2.23] }, y: 0.58, hostCollider: 'nightstand_b', propCapacity: 2 },
  { id: 'lower_mattress', rect: { x: [1.36, 2.21], z: [0.32, 2.23] }, y: 0.45, hostCollider: 'bunk', propCapacity: 3 },
  { id: 'upper_mattress', rect: { x: [1.36, 2.21], z: [0.32, 2.23] }, y: 1.45, hostCollider: 'bunk', propCapacity: 2 },
  { id: 'far_mattress', rect: { x: [0.19, 2.11], z: [2.49, 3.26] }, y: 0.45, hostCollider: 'far_bed', propCapacity: 4 },
];

export const ANCHORS: readonly AnchorDef[] = [
  { id: 'light_switch', control: 'ceiling_light', position: v(1.56, 1.2, 0.03), approachZones: ['entrance_zone'] },
  { id: 'door_handle', control: 'door', position: v(1.36, 1.0, 0.04), approachZones: ['entrance_zone'] },
  { id: 'window_latch', control: 'window', position: v(1.15, 1.14, 3.32), approachZones: ['window_zone', 'far_bed'] },
  { id: 'curtain_pull', control: 'curtain', position: v(0.72, 1.3, 3.29), approachZones: ['window_zone', 'far_bed'] },
  { id: 'laptop', control: 'laptop_lid', position: v(1.66, 1.47, 0.9), approachZones: ['upper_bed', 'floor_zone_01', 'lower_bed'] },
  { id: 'laptop_screen', control: 'laptop_screen', position: v(1.66, 1.55, 0.9), approachZones: ['upper_bed', 'floor_zone_01', 'lower_bed'] },
];

// ---------------------------------------------------------------------------
// Colliders and navigation
// ---------------------------------------------------------------------------

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): AABB => ({
  min: v(x0, y0, z0),
  max: v(x1, y1, z1),
});

export const COLLIDERS: readonly ColliderDef[] = [
  { id: 'bunk', box: box(ROOM.bunk.x[0], 0, ROOM.bunk.z[0], ROOM.bunk.x[1], ROOM.bunk.railY, ROOM.bunk.z[1]), floor: true, occluder: true },
  { id: 'far_bed', box: box(ROOM.farBed.x[0], 0, ROOM.farBed.z[0], ROOM.farBed.x[1], ROOM.farBed.mattressY, ROOM.farBed.z[1]), floor: true, occluder: true },
  { id: 'wardrobe', box: box(ROOM.wardrobe.x[0], 0, ROOM.wardrobe.z[0], ROOM.wardrobe.x[1], ROOM.wardrobe.height, ROOM.wardrobe.z[1]), floor: true, occluder: true },
  { id: 'nightstand_a', box: box(ROOM.nightstandA.x[0], 0, ROOM.nightstandA.z[0], ROOM.nightstandA.x[1], ROOM.nightstandA.height, ROOM.nightstandA.z[1]), floor: true, occluder: true },
  { id: 'nightstand_b', box: box(ROOM.nightstandB.x[0], 0, ROOM.nightstandB.z[0], ROOM.nightstandB.x[1], ROOM.nightstandB.height, ROOM.nightstandB.z[1]), floor: true, occluder: true },
  // Walls only occlude; room bounds are enforced separately.
  { id: 'wall_z_min', box: box(-0.12, 0, -0.12, 2.42, 2.55, 0), floor: false, occluder: true },
  { id: 'wall_z_max', box: box(-0.12, 0, 3.35, 2.42, 2.55, 3.47), floor: false, occluder: true },
  { id: 'wall_x_min', box: box(-0.12, 0, -0.12, 0, 2.55, 3.47), floor: false, occluder: true },
  { id: 'wall_x_max', box: box(2.3, 0, -0.12, 2.42, 2.55, 3.47), floor: false, occluder: true },
];

export const NAV_EDGES: readonly NavEdgeDef[] = [
  { id: 'entrance-cabinet', a: 'entrance_zone', b: 'cabinet_zone', kind: 'walk', waypoints: [v(0.93, 0, 0.58), v(0.93, 0, 0.64)] },
  { id: 'cabinet-floor01', a: 'cabinet_zone', b: 'floor_zone_01', kind: 'walk', waypoints: [v(0.93, 0, 1.14), v(0.93, 0, 1.2)] },
  { id: 'floor01-floor02', a: 'floor_zone_01', b: 'floor_zone_02', kind: 'walk', waypoints: [v(0.93, 0, 1.72), v(0.93, 0, 1.8)] },
  { id: 'floor02-floor03', a: 'floor_zone_02', b: 'floor_zone_03', kind: 'walk', waypoints: [v(0.93, 0, 2.12), v(0.93, 0, 2.2)] },
  {
    id: 'floor01-lower',
    a: 'floor_zone_01',
    b: 'lower_bed',
    kind: 'climb',
    waypoints: [v(0.93, 0, 1.4), v(1.24, 0, 1.4), v(1.5, 0.45, 1.4)],
    maxBodyRadius: 0.3,
  },
  {
    id: 'floor02-lower',
    a: 'floor_zone_02',
    b: 'lower_bed',
    kind: 'climb',
    waypoints: [v(0.93, 0, 1.95), v(1.24, 0, 1.95), v(1.5, 0.45, 1.95)],
    maxBodyRadius: 0.3,
  },
  {
    id: 'floor02-ladder',
    a: 'floor_zone_02',
    b: 'upper_bed',
    kind: 'ladder',
    waypoints: [v(0.93, 0, 1.97), v(1.05, 0, 1.97), v(1.1, 0.7, 1.97), v(1.2, 1.45, 1.97), v(1.56, 1.45, 1.3)],
    maxBodyHeight: 0.7,
    maxBodyRadius: 0.26,
  },
  { id: 'floor03-far', a: 'floor_zone_03', b: 'far_bed', kind: 'climb', waypoints: [v(0.93, 0, 2.34), v(0.93, 0.45, 2.62)], maxBodyRadius: 0.3 },
  { id: 'floor02-far', a: 'floor_zone_02', b: 'far_bed', kind: 'climb', waypoints: [v(0.93, 0, 2.1), v(0.93, 0, 2.36), v(0.93, 0.45, 2.62)], maxBodyRadius: 0.3 },
  { id: 'far-window', a: 'far_bed', b: 'window_zone', kind: 'walk', waypoints: [v(1.6, 0.45, 2.86), v(1.3, 0.45, 2.86)] },
  { id: 'far-floor03', a: 'far_bed', b: 'floor_zone_03', kind: 'climb', waypoints: [v(0.93, 0.45, 2.62), v(0.93, 0, 2.34)], maxBodyRadius: 0.3 },
  { id: 'lower-floor01', a: 'lower_bed', b: 'floor_zone_01', kind: 'climb', waypoints: [v(1.5, 0.45, 1.4), v(1.24, 0, 1.4), v(0.93, 0, 1.4)], maxBodyRadius: 0.3 },
  {
    id: 'upper-ladder',
    a: 'upper_bed',
    b: 'floor_zone_02',
    kind: 'ladder',
    waypoints: [v(1.56, 1.45, 1.3), v(1.2, 1.45, 1.97), v(1.1, 0.7, 1.97), v(1.05, 0, 1.97), v(0.93, 0, 1.97)],
    maxBodyHeight: 0.7,
    maxBodyRadius: 0.26,
  },
  { id: 'window-far', a: 'window_zone', b: 'far_bed', kind: 'walk', waypoints: [v(1.3, 0.45, 2.86), v(1.6, 0.45, 2.86)] },
  { id: 'entrance-outside', a: 'entrance_zone', b: 'outside', kind: 'door', waypoints: [v(0.93, 0, 0.32), v(1.04, 0, 0.14), v(1.04, 0, -0.6)] },
  { id: 'outside-entrance', a: 'outside', b: 'entrance_zone', kind: 'door', waypoints: [v(1.04, 0, -0.6), v(1.04, 0, 0.14), v(0.93, 0, 0.32)] },
];

// ---------------------------------------------------------------------------
// Human viewpoints
// ---------------------------------------------------------------------------

export const HUMAN_START = { x: 0.95, z: 0.18, yaw: 0 };

export const VIEWPOINTS: readonly ViewpointDef[] = [
  { id: 'floor_standing', stance: 'floor', eyes: v(0.95, 1.6, 0.18), yaw: 0, seated: false },
  { id: 'floor_seated', stance: 'floor', eyes: v(0.95, 1.1, 0.55), yaw: 0, seated: true },
  { id: 'lower_bed', stance: 'lower_bed', eyes: v(1.72, 0.82, 1.4), yaw: -Math.PI / 2, seated: true },
  // The only stance from which the curtain pull and the window latch are within
  // the visitor's reach: both hang over the far bed, a metre past the aisle's end.
  { id: 'window_bed', stance: 'lower_bed', eyes: v(0.95, 1.08, 2.78), yaw: Math.PI, seated: true },
  { id: 'upper_bed', stance: 'upper_bed', eyes: v(1.68, 2.05, 1.05), yaw: -Math.PI / 2, seated: true },
];

/** Allowed head envelope while seated on the upper berth. */
export const UPPER_SEATED_ENVELOPE = {
  x: [1.32, 2.1] as [number, number],
  z: [0.55, 1.55] as [number, number],
  eyesYMin: 1.65,
  ceilingMargin: 0.12,
};

// ---------------------------------------------------------------------------
// Initial inhabitants (Cohabitation creates them)
// ---------------------------------------------------------------------------

export const INITIAL_AGENTS = {
  'RESIDENT//01': { zoneId: 'lower_bed', position: v(1.78, 0.45, 1.27), perception: 'spatial-fine' },
  'RESIDENT//02': { zoneId: 'far_bed', position: v(1.85, 0.45, 2.86), perception: 'spectral-fine' },
} as const;

export const VISITOR_ENTRY = { zoneId: 'entrance_zone', position: v(0.93, 0, 0.36), perception: 'neutral' };
export const VISITOR_OUTSIDE_POSITION = v(1.04, 0, -0.6);

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Layout → native scene. The only place the Z sign flips. */
export const toScene = (p: Vec3): Vec3 => ({ x: p.x, y: p.y, z: -p.z });
/** Native scene → layout, for tracking, grab, raycast and audio. */
export const toLayout = (p: Vec3): Vec3 => ({ x: p.x, y: p.y, z: -p.z });
/** Layout direction (XZ) → scene direction. */
export const dirToScene = (d: { x: number; z: number }): { x: number; z: number } => ({ x: d.x, z: -d.z });
/**
 * Layout yaw → Three Y rotation. Layout yaw measures from +Z toward +X, so
 * yaw 0 looks at the window; a Three object rotated by `yawToScene(yaw)`
 * looks along the same layout direction (its -Z forward).
 */
export const yawToScene = (yaw: number): number => -yaw;
export const yawToLayout = (rotationY: number): number => -rotationY;
/** Layout direction for a yaw: (sin yaw, 0, cos yaw). */
export const yawDirection = (yaw: number): Vec3 => ({ x: Math.sin(yaw), y: 0, z: Math.cos(yaw) });

export const aabbToScene = (b: AABB): AABB => ({
  min: { x: b.min.x, y: b.min.y, z: -b.max.z },
  max: { x: b.max.x, y: b.max.y, z: -b.min.z },
});

/** Ceiling height at a layout point: right slope and window soffit combined. */
export function ceilingY(x: number, z: number): number {
  const { right, soffit } = ROOM.slopes;
  let y: number = ROOM.interior.height;
  if (x > right.x0) {
    const t = Math.min(1, (x - right.x0) / (right.x1 - right.x0));
    y = Math.min(y, right.y0 + (right.y1 - right.y0) * t);
  }
  if (z > soffit.z0) {
    const t = Math.min(1, (z - soffit.z0) / (soffit.z1 - soffit.z0));
    y = Math.min(y, soffit.y0 + (soffit.y1 - soffit.y0) * t);
  }
  return y;
}

export const zoneById = (id: ZoneId): ZoneDef | undefined => ZONES.find((zone) => zone.id === id);
export const anchorByControl = (control: ControlId): AnchorDef | undefined =>
  ANCHORS.find((anchor) => anchor.control === control);
export const colliderById = (id: string): ColliderDef | undefined =>
  COLLIDERS.find((collider) => collider.id === id);

export function rectCenter(rect: Rect, y: number): Vec3 {
  return v((rect.x[0] + rect.x[1]) / 2, y, (rect.z[0] + rect.z[1]) / 2);
}

export function rectContains(rect: Rect, x: number, z: number): boolean {
  return x >= rect.x[0] && x <= rect.x[1] && z >= rect.z[0] && z <= rect.z[1];
}

/** Neighbours of a zone through the navigation graph. */
export function adjacentZones(zoneId: ZoneId): ZoneId[] {
  const result = new Set<ZoneId>();
  for (const edge of NAV_EDGES) {
    if (edge.a === zoneId) result.add(edge.b);
    if (edge.b === zoneId) result.add(edge.a);
  }
  return [...result];
}

export const dist = (a: Vec3, b: Vec3): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * The room root sits in the scene so that the human start stands at the
 * scene origin (the XR player origin). Meshes are built with `toScene` in
 * the root's local space; world-space queries use the pair below.
 */
export const ROOM_ORIGIN_SCENE: Vec3 = { x: -HUMAN_START.x, y: 0, z: HUMAN_START.z };

export const layoutToWorld = (p: Vec3): Vec3 => {
  const scene = toScene(p);
  return { x: scene.x + ROOM_ORIGIN_SCENE.x, y: scene.y, z: scene.z + ROOM_ORIGIN_SCENE.z };
};

export const worldToLayout = (w: Vec3): Vec3 =>
  toLayout({ x: w.x - ROOM_ORIGIN_SCENE.x, y: w.y, z: w.z - ROOM_ORIGIN_SCENE.z });
