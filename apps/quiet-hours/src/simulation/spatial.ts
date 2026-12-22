import {
  ANCHORS, COLLIDERS, NAV_EDGES, PROP_SURFACES, ROOM, STORAGE, VISITOR_OUTSIDE_POSITION,
  ZONES, ceilingY, dist, rectCenter, rectContains, storageObstacles, storageStruck, wardrobeHandles, zoneById,
} from '../environment/room-layout.js';
import type { Rect } from '../environment/room-layout.js';
import type { AABB, ActorId, AgentState, MotionState, ReasonCode, Vec3, WorldState, ZoneId } from './types.js';
import { LIMITS, OUTSIDE_ZONE_ID } from './types.js';
import { CEILING_MARGIN, LOWER_BERTH_CLEARANCE, MIN_MOTION_MS, MOVE_SPEED, computeExtents, postureForZone, travelExtents } from './state.js';

const EPS = 1e-8;
export interface ZoneOccupancy {
  occupants: ActorId[];
  reservations: ActorId[];
  human: boolean;
  used: number;
  capacity: number;
}
export type PathPlan = { ok: true; path: Vec3[]; durationMs: number; cumulative: number[] }
  | { ok: false; reason: ReasonCode; /** The resting body that refused the way or the place, when it was a body. */ blockedBy?: ActorId };
export interface BodySweep { radius: number; height: number }

export function bodyBox(p: Vec3, e: Vec3): AABB {
  return { min: { x: p.x - e.x / 2, y: p.y, z: p.z - e.z / 2 }, max: { x: p.x + e.x / 2, y: p.y + e.y, z: p.z + e.z / 2 } };
}
export function boxesOverlap(a: AABB, b: AABB): boolean {
  return (['x', 'y', 'z'] as const).every((axis) => Math.min(a.max[axis], b.max[axis]) - Math.max(a.min[axis], b.min[axis]) > EPS);
}
export function pointBoxDistance(p: Vec3, b: AABB): number {
  return Math.hypot(...(['x', 'y', 'z'] as const).map((axis) => Math.max(b.min[axis] - p[axis], p[axis] - b.max[axis], 0)));
}
export function footprintRadius(extents: Vec3): number {
  return Math.max(extents.x, extents.z) / 2;
}
/** A box grown by `by` on every side: what nothing may come nearer than. */
export function grownBox(box: AABB, by: number): AABB {
  return { min: { x: box.min.x - by, y: box.min.y - by, z: box.min.z - by }, max: { x: box.max.x + by, y: box.max.y + by, z: box.max.z + by } };
}
/** The room kept between two bodies: a hand's width where bodies are solid to each other, none in a legacy session, where they pass through one another as they were recorded. */
export function bodyGap(state: WorldState): number {
  return state.bodyModel === 'posture' ? LIMITS.bodyGap : 0;
}
export function finiteVec(value: unknown): value is Vec3 {
  return typeof value === 'object' && value !== null && ['x', 'y', 'z'].every((key) => typeof (value as Record<string, unknown>)[key] === 'number' && Number.isFinite((value as Record<string, unknown>)[key]));
}
export function pointSegmentDistanceXZ(p: Vec3, a: Vec3, b: Vec3): number {
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = dx * dx + dz * dz;
  const t = length <= EPS ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / length));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
}
function segmentIntersectsBox(a: Vec3, b: Vec3, box: AABB): boolean {
  let lo = 0, hi = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    const delta = b[axis] - a[axis];
    if (Math.abs(delta) < EPS) {
      if (a[axis] <= box.min[axis] || a[axis] >= box.max[axis]) return false;
    } else {
      const x = (box.min[axis] - a[axis]) / delta, y = (box.max[axis] - a[axis]) / delta;
      lo = Math.max(lo, Math.min(x, y)); hi = Math.min(hi, Math.max(x, y));
      if (hi - lo <= EPS) return false;
    }
  }
  return hi - lo > EPS;
}
function rectDistance(p: Vec3, rect: Rect): number {
  return Math.hypot(Math.max(rect.x[0] - p.x, p.x - rect.x[1], 0), Math.max(rect.z[0] - p.z, p.z - rect.z[1], 0));
}
function segmentRectDistance(a: Vec3, b: Vec3, rect: Rect): number {
  // Clip against the rectangle; a nonempty interval means intersection.
  let lo = 0, hi = 1;
  for (const axis of ['x', 'z'] as const) {
    const delta = b[axis] - a[axis], range = rect[axis];
    if (Math.abs(delta) < EPS) {
      if (a[axis] < range[0] || a[axis] > range[1]) { hi = -1; break; }
    } else {
      const x = (range[0] - a[axis]) / delta, y = (range[1] - a[axis]) / delta;
      lo = Math.max(lo, Math.min(x, y)); hi = Math.min(hi, Math.max(x, y));
    }
  }
  if (lo <= hi) return 0;
  let distance = Math.min(rectDistance(a, rect), rectDistance(b, rect));
  for (const x of rect.x) for (const z of rect.z) distance = Math.min(distance, pointSegmentDistanceXZ({ x, y: 0, z }, a, b));
  return distance;
}
export function sweepHitsBox(a: Vec3, b: Vec3, sweep: BodySweep, box: AABB): boolean {
  const dy = b.y - a.y, low = box.min.y - sweep.height, high = box.max.y;
  let lo = 0, hi = 1;
  if (Math.abs(dy) < EPS) {
    if (a.y <= low + EPS || a.y >= high - EPS) return false;
  } else {
    const x = (low - a.y) / dy, y = (high - a.y) / dy;
    lo = Math.max(0, Math.min(x, y)); hi = Math.min(1, Math.max(x, y));
    if (hi - lo <= EPS) return false;
  }
  const p = { x: a.x + (b.x - a.x) * lo, y: 0, z: a.z + (b.z - a.z) * lo };
  const q = { x: a.x + (b.x - a.x) * hi, y: 0, z: a.z + (b.z - a.z) * hi };
  return segmentRectDistance(p, q, { x: [box.min.x, box.max.x], z: [box.min.z, box.max.z] }) < sweep.radius - EPS;
}
/**
 * The resting body that a body of `sweep` would enter, gap and all, on its
 * way from `a` to `b`: the first one found, or none. A body under way is
 * never met, since one body moves at a time.
 */
function bodyInTheWay(state: WorldState, mover: ActorId, a: Vec3, b: Vec3, sweep: BodySweep, settingOff = false): ActorId | undefined {
  const gap = bodyGap(state);
  const dx = b.x - a.x, dz = b.z - a.z;
  return Object.values(state.agents).find((other) => {
    if (!other.present || other.actorId === mover) return false;
    const box = bodyBox(other.position, other.body.extents);
    // A body sets off from beside another that stands behind it, out of its own footprint: that one is left behind, not met.
    const behind = (other.position.x - a.x) * dx + (other.position.z - a.z) * dz < 0;
    if (settingOff && behind && rectDistance(a, { x: [box.min.x, box.max.x], z: [box.min.z, box.max.z] }) >= sweep.radius - EPS) return false;
    return sweepHitsBox(a, b, sweep, grownBox(box, gap));
  })?.actorId;
}
function segmentClear(state: WorldState, a: Vec3, b: Vec3, sweep: BodySweep, allowed: Set<string>, doorway = false): boolean {
  // A body never crosses the circle around the visitor on its way. The doorway
  // is the one way in and out: a guest may pass the visitor who stands in it,
  // and from inside the circle a body may only walk out of it.
  const radius = LIMITS.headSafetyRadius - EPS;
  if (!doorway && Math.hypot(a.x - state.human.position.x, a.z - state.human.position.z) >= radius && pointSegmentDistanceXZ(state.human.position, a, b) < radius) return false;
  if (COLLIDERS.some((collider) => collider.floor && !allowed.has(collider.id) && sweepHitsBox(a, b, sweep, collider.box))) return false;
  // An open leaf and a pulled-out drawer are furniture for as long as they stand that way.
  return !storageObstacles(state.controls).some((box) => sweepHitsBox(a, b, sweep, box));
}
export function actorCanReach(state: WorldState, actorId: ActorId, point: Vec3): boolean {
  const actor = state.agents[actorId];
  if (!actor?.present || !finiteVec(point)) return false;
  const anchor = ANCHORS.find((item) => dist(item.position, point) < EPS);
  // The wardrobe's handles travel with its leaves: once open, they are the wardrobe's reach point.
  const openHandle = state.controls.wardrobe >= STORAGE.openThreshold && wardrobeHandles(1).some((handle) => dist(handle, point) < 0.01);
  if ((anchor || openHandle) && ANCHORS.find((item) => item.control === 'wardrobe')?.approachZones.includes(actor.zoneId)) return true;
  if (anchor?.approachZones.includes(actor.zoneId)) return true;
  // A room's control is worked from the place set out for it, never from a step away by the tape:
  // a body in the cabinet zone measures 0.7 m from the switch and stands a metre from it in the
  // room, and the author saw the lamp answer nobody. The tape stays for everything that is not a
  // control of the room: a loose object, a spot.
  if (anchor) return false;
  return pointBoxDistance(point, bodyBox(actor.position, actor.body.extents)) <= LIMITS.reach + EPS;
}
/**
 * Whether the visitor's hand reaches `point` from eyes at `origin`. A person
 * bends: a drawer at knee height is out of an upright arm's reach from eyes
 * 1.6 m up, and nobody kneels for what hangs at eye level. A point below the
 * eyes is taken with a stooped body when it lies within 0.7 m of the feet and
 * no lower than a stoop goes; a point at eye level or above keeps the arm's
 * 0.85 m. What blocks the way is judged from where the stooped eyes end up:
 * 0.35 m above the point, or at 0.8 m at the deepest, and never above the
 * visitor's own eyes.
 */
export function humanCanReach(state: WorldState, origin: Vec3, point: Vec3): boolean {
  if (!finiteVec(origin) || !finiteVec(point)) return false;
  const stoopReachM = 0.7, stoopLowestY = 0.15, stoopedEyeAboveM = 0.35, stoopedEyeLowestY = 0.8;
  const stooped = point.y < origin.y && point.y >= stoopLowestY - EPS && Math.hypot(point.x - origin.x, point.z - origin.z) <= stoopReachM + EPS;
  if (!stooped && dist(origin, point) > LIMITS.humanReach + EPS) return false;
  const eye: Vec3 = stooped ? { x: origin.x, y: Math.min(origin.y, Math.max(point.y + stoopedEyeAboveM, stoopedEyeLowestY)), z: origin.z } : origin;
  const occluders = [
    ...COLLIDERS.filter((collider) => collider.occluder).map((collider) => collider.box),
    ...storageObstacles(state.controls),
  ];
  return !occluders.some((box) => {
    // Coarse furniture boxes contain their own controls; reaching a control
    // ends on that furniture rather than being occluded by its host.
    if (pointBoxDistance(point, box) < EPS || pointBoxDistance(eye, box) < EPS) return false;
    return segmentIntersectsBox(eye, point, box);
  });
}
/** Whether a body with these extents would stand inside storage that is open. */
export function intersectsStorage(state: WorldState, position: Vec3, extents: Vec3): boolean {
  const box = bodyBox(position, extents);
  return storageObstacles(state.controls).some((obstacle) => boxesOverlap(box, obstacle));
}
export function zoneOccupancy(state: WorldState, zoneId: ZoneId): ZoneOccupancy {
  const actors = Object.values(state.agents).filter((actor) => actor.present);
  const occupants = actors.filter((actor) => actor.zoneId === zoneId).map((actor) => actor.actorId);
  const reservations = actors.filter((actor) => actor.reservation === zoneId).map((actor) => actor.actorId);
  return { occupants, reservations, human: state.human.zoneId === zoneId, used: new Set([...occupants, ...reservations]).size, capacity: zoneById(zoneId)?.capacity ?? 0 };
}
export function bodyFits(state: WorldState, actor: { actorId: ActorId; zoneId: ZoneId; position: Vec3 }, extents: Vec3): ReasonCode | null {
  const box = bodyBox(actor.position, extents), zone = zoneById(actor.zoneId);
  if (actor.zoneId !== OUTSIDE_ZONE_ID) {
    if (box.min.x < -EPS || box.max.x > ROOM.interior.width + EPS || box.min.z < -EPS || box.max.z > ROOM.interior.depth + EPS || box.min.y < -EPS) return 'OUT_OF_BOUNDS';
    if (COLLIDERS.some((collider) => collider.id !== zone?.hostCollider && boxesOverlap(box, collider.box))) return 'OUT_OF_BOUNDS';
    if (intersectsStorage(state, actor.position, extents)) return 'OUT_OF_BOUNDS';
    for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) if (box.max.y + CEILING_MARGIN > ceilingY(x, z) + EPS) return 'OUT_OF_BOUNDS';
    if (actor.zoneId === 'lower_bed' && box.max.y > LOWER_BERTH_CLEARANCE + EPS) return 'OUT_OF_BOUNDS';
  }
  return bodyWithinGap(state, actor.actorId, actor.position, extents) === undefined ? null : 'OCCUPIED';
}
/** The body within the gap of a body of `extents` resting at `position`, if any; a body under way counts where it is now. */
function bodyWithinGap(state: WorldState, actorId: ActorId, position: Vec3, extents: Vec3): ActorId | undefined {
  const box = bodyBox(position, extents);
  return Object.values(state.agents).find((other) => other.present && other.actorId !== actorId
    && boxesOverlap(box, grownBox(bodyBox(other.motion ? sampleMotion(other.motion, state.simulationTimeMs) : other.position, other.body.extents), bodyGap(state))))?.actorId;
}
function gridAxis(min: number, max: number, step: number): number[] {
  if (max < min - EPS) return [];
  const intervals = Math.max(1, Math.ceil((max - min) / step));
  return Array.from({ length: intervals + 1 }, (_, index) => min + (max - min) * index / intervals);
}

/**
 * The way out of the doorway strip: its door's waypoints inside `zoneId`, from
 * the room out. A guest's way to the door runs from where it rests along them.
 * Nothing in this aisle can be passed: a body resting in that corridor would
 * shut the guest in and be shut in with it. Only a zone with a door has one.
 */
function doorwayOf(zoneId: ZoneId): { line: Vec3[] } | null {
  const edge = NAV_EDGES.find((item) => item.kind === 'door' && item.a === zoneId);
  const zone = zoneById(zoneId);
  if (edge === undefined || !zone) return null;
  const inside = edge.waypoints.filter((point) => point.x >= zone.rect.x[0] - EPS && point.x <= zone.rect.x[1] + EPS && point.z >= zone.rect.z[0] - EPS && point.z <= zone.rect.z[1] + EPS);
  return { line: inside };
}

/** Whether a body resting at `position` lies within `radius` of the corridor `line`. */
function inCorridor(position: Vec3, line: readonly Vec3[], radius: number): boolean {
  for (let index = 1; index < line.length; index++) if (pointSegmentDistanceXZ(position, line[index - 1], line[index]) <= radius) return true;
  return false;
}

/** The sweep a guest of this body makes on its way from `zoneId` out through the door. */
function guestWayRadius(state: WorldState, guest: AgentState, zoneId: ZoneId): number {
  return footprintRadius(travelExtents(guest.actorId, guest.body.scale, guest.body.form, zoneId, OUTSIDE_ZONE_ID, state.bodyModel));
}

/**
 * Where a body of `extents` can rest in `zoneId`, best first. When it can
 * rest nowhere because of another body, that body is named: the journal then
 * says whom the first one waits for.
 */
function scanSpots(state: WorldState, zoneId: ZoneId, extents: Vec3, actorId: ActorId): { spots: Vec3[]; blockedBy?: ActorId } {
  const zone = zoneById(zoneId);
  if (!zone) return { spots: [] };
  const ix = zone.kind === 'surface' ? extents.x / 2 : 0, iz = zone.kind === 'surface' ? extents.z / 2 : 0;
  // A body rests where nothing that can open would pass through it, even while everything is shut.
  const points: { p: Vec3; score: number; centre: number; safe: boolean }[] = [];
  const gap = bodyGap(state);
  // Where bodies are solid to each other, the body that stands where this one would rest is named.
  const crowded = new Map<ActorId, number>();
  // The doorway: a guest resting there keeps its way to the door, and a guest coming to rest there takes a place whose way to the door is clear.
  const doorway = state.bodyModel === 'posture' ? doorwayOf(zoneId) : null;
  const self = state.agents[actorId];
  const keptGuest = doorway !== null && self?.kind !== 'visitor'
    ? Object.values(state.agents).find((other) => other.present && other.kind === 'visitor' && other.zoneId === zoneId && other.motion === null)
    : undefined;
  const resters = doorway !== null && self?.kind === 'visitor'
    ? Object.values(state.agents).filter((other) => other.present && other.actorId !== actorId && other.motion === null && other.zoneId === zoneId)
    : [];
  const keptRadius = doorway !== null && keptGuest !== undefined ? guestWayRadius(state, keptGuest, zoneId) + footprintRadius(extents) + gap : 0;
  const ownRadius = doorway !== null && self !== undefined ? guestWayRadius(state, self, zoneId) + gap : 0;
  for (const x of gridAxis(zone.rect.x[0] + ix, zone.rect.x[1] - ix, 0.05)) {
    for (const z of gridAxis(zone.rect.z[0] + iz, zone.rect.z[1] - iz, 0.05)) {
      const p = { x, y: zone.y, z };
      if (bodyFits(state, { actorId, zoneId, position: p }, extents)) {
        // A place free of everything but a body is that body's doing.
        const body = gap > 0 ? bodyWithinGap(state, actorId, p, extents) : undefined;
        if (body !== undefined) crowded.set(body, (crowded.get(body) ?? 0) + 1);
        continue;
      }
      if (Object.values(state.agents).some((other) => other.actorId !== actorId && other.motion && boxesOverlap(bodyBox(p, extents), grownBox(bodyBox(other.motion.to, other.body.extents), gap)))) continue;
      if (keptGuest !== undefined && inCorridor(p, [keptGuest.position, ...doorway!.line], keptRadius)) {
        crowded.set(keptGuest.actorId, (crowded.get(keptGuest.actorId) ?? 0) + 1);
        continue;
      }
      const wedged = doorway === null ? undefined : resters.find((other) => inCorridor(other.position, [p, ...doorway.line], ownRadius + footprintRadius(other.body.extents)));
      if (wedged !== undefined) {
        crowded.set(wedged.actorId, (crowded.get(wedged.actorId) ?? 0) + 1);
        continue;
      }
      const distance = Math.hypot(x - state.human.position.x, z - state.human.position.z);
      if (distance < LIMITS.headSafetyRadius - EPS) continue;
      points.push({ p, score: Math.min(1, distance), centre: Math.hypot(x - (zone.rect.x[0] + zone.rect.x[1]) / 2, z - (zone.rect.z[0] + zone.rect.z[1]) / 2), safe: !STORAGE.controls.some((control) => storageStruck(control, 1, p, extents)) });
    }
  }
  points.sort((a, b) => Number(b.safe) - Number(a.safe) || b.score - a.score || a.centre - b.centre);
  const spots = points.map((item) => item.p);
  // The body that crowds the most places that were otherwise free is the one standing where this body would rest.
  const blocker = [...crowded].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  return { spots, ...(spots.length || blocker === undefined ? {} : { blockedBy: blocker }) };
}
function freeSpots(state: WorldState, zoneId: ZoneId, extents: Vec3, actorId: ActorId): Vec3[] {
  return scanSpots(state, zoneId, extents, actorId).spots;
}
export function findFreeSpot(state: WorldState, zoneId: ZoneId, extents: Vec3, actorId: ActorId): Vec3 | null {
  return freeSpots(state, zoneId, extents, actorId)[0] ?? null;
}
export function isValidPropPosition(state: WorldState, position: Vec3, size: number, ignorePropId?: string): boolean {
  if (!finiteVec(position) || !Number.isFinite(size) || size <= 0 || size > LIMITS.propFootprint) return false;
  const support = PROP_SURFACES.find((surface) => Math.abs(position.y - surface.y - size / 2) <= 0.03 + EPS && rectContains(surface.rect, position.x - size / 2, position.z - size / 2) && rectContains(surface.rect, position.x + size / 2, position.z + size / 2));
  if (!support) return false;
  const box = bodyBox({ ...position, y: position.y - size / 2 }, { x: size, y: size, z: size });
  if (COLLIDERS.some((collider) => collider.id !== support.hostCollider && boxesOverlap(box, collider.box))) return false;
  if (storageObstacles(state.controls).some((obstacle) => boxesOverlap(box, obstacle))) return false;
  if (Object.values(state.agents).some((actor) => actor.present && boxesOverlap(box, bodyBox(actor.motion?.to ?? actor.position, actor.body.extents)))) return false;
  if (Object.values(state.props).some((prop) => prop.id !== ignorePropId && boxesOverlap(box, bodyBox({ ...prop.position, y: prop.position.y - prop.size / 2 }, { x: prop.size, y: prop.size, z: prop.size })))) return false;
  return support.id !== 'floor' || Math.hypot(position.x - state.human.position.x, position.z - state.human.position.z) >= LIMITS.headSafetyRadius - EPS;
}
export function listPropSpots(state: WorldState, zoneId: ZoneId, size: number): Vec3[] {
  const zone = zoneById(zoneId);
  if (!zone) return [];
  const spots: Vec3[] = [];
  for (const x of gridAxis(zone.rect.x[0] + size / 2, zone.rect.x[1] - size / 2, 0.04)) for (const z of gridAxis(zone.rect.z[0] + size / 2, zone.rect.z[1] - size / 2, 0.04)) {
    const point = { x, y: zone.y + size / 2, z };
    if (isValidPropPosition(state, point, size)) spots.push(point);
  }
  return spots;
}

function hosts(...zoneIds: string[]): Set<string> {
  const result = new Set<string>();
  for (const id of zoneIds) {
    const host = zoneById(id)?.hostCollider;
    if (host) result.add(host);
  }
  return result;
}
export function someoneInTransit(state: WorldState, exceptId?: ActorId): boolean {
  return Object.values(state.agents).some((actor) => actor.present && actor.actorId !== exceptId && actor.motion !== null);
}
interface RouteNode { zone: ZoneId; point: Vec3; parent?: RouteNode; via?: readonly Vec3[]; door?: boolean }
function routeFor(state: WorldState, actor: AgentState, to: ZoneId, sweep: BodySweep, spots: Vec3[]): { path: Vec3[] | null; blockedBy?: ActorId } {
  const queue: RouteNode[] = [{ zone: actor.zoneId, point: actor.position }];
  const seen = new Set<string>();
  const blockers = new Set<ActorId>();
  const open = (from: Vec3, till: Vec3, allowed: Set<string>, doorway: boolean, settingOff: boolean): boolean => {
    // Only bodies that are solid to each other close a way; in a legacy session they pass through one another as they were recorded.
    const body = state.bodyModel === 'posture' ? bodyInTheWay(state, actor.actorId, from, till, sweep, settingOff) : undefined;
    if (body !== undefined) {
      blockers.add(body);
      return false;
    }
    return segmentClear(state, from, till, sweep, allowed, doorway);
  };
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    if (current.zone === to) {
      const target = spots.find((spot) => open(current.point, spot, hosts(to), current.door === true, current.parent === undefined));
      if (target) {
        const chain: RouteNode[] = [];
        for (let node = current; node.parent; node = node.parent) chain.push(node);
        const path: Vec3[] = [{ ...actor.position }];
        for (const node of chain.reverse()) for (const point of node.via!) {
          if (dist(path[path.length - 1], point) > EPS) path.push({ ...point });
        }
        if (dist(path[path.length - 1], target) > EPS) path.push({ ...target });
        return { path };
      }
    }
    for (const edge of NAV_EDGES) {
      if (edge.a !== current.zone && edge.b !== current.zone) continue;
      if (edge.maxBodyHeight !== undefined && sweep.height > edge.maxBodyHeight + EPS) continue;
      if (edge.maxBodyRadius !== undefined && sweep.radius > edge.maxBodyRadius + EPS) continue;
      if (edge.kind === 'door' && state.controls.door < LIMITS.doorOpenThreshold) continue;
      const next = edge.a === current.zone ? edge.b : edge.a;
      if (next === OUTSIDE_ZONE_ID && to !== OUTSIDE_ZONE_ID) continue;
      const waypoints = current.zone === edge.a ? edge.waypoints : [...edge.waypoints].reverse();
      const end = waypoints[waypoints.length - 1], key = `${next}:${end.x}:${end.y}:${end.z}`;
      if (seen.has(key)) continue;
      const internal = edge.kind === 'walk' ? new Set<string>() : hosts(edge.a, edge.b);
      const connector = hosts(current.zone);
      for (const host of internal) connector.add(host);
      if (!open(current.point, waypoints[0], connector, edge.kind === 'door', current.parent === undefined)) continue;
      if (waypoints.some((point, index) => index > 0 && !open(waypoints[index - 1], point, internal, edge.kind === 'door', false))) continue;
      // Arrival waypoint belongs to the search state: distinct entries to a
      // zone can have different clear connectors. A failed shortest connector
      // must not suppress a valid route through another edge.
      seen.add(key);
      queue.push({ zone: next, point: end, parent: current, via: waypoints, door: edge.kind === 'door' });
    }
  }
  // Of the bodies met while searching, the one in the way lies between this body and where it is going, on the line there, and is the nearest to it.
  const centre = to === OUTSIDE_ZONE_ID ? VISITOR_OUTSIDE_POSITION : rectCenter(zoneById(to)!.rect, 0);
  const toward = { x: centre.x - actor.position.x, z: centre.z - actor.position.z };
  const destination = zoneById(to);
  const ahead = [...blockers].filter((id) => {
    const at = state.agents[id].position;
    // A body resting in the zone this body is going to is in its way wherever it stands there.
    if (state.agents[id].zoneId === to) return true;
    return (at.x - actor.position.x) * toward.x + (at.z - actor.position.z) * toward.z > 0 && pointSegmentDistanceXZ(at, actor.position, centre) <= footprintRadius(state.agents[id].body.extents);
  });
  const blocker = ahead.sort((a, b) => pointSegmentDistanceXZ(state.agents[a].position, actor.position, centre) - pointSegmentDistanceXZ(state.agents[b].position, actor.position, centre) || a.localeCompare(b))[0];
  return { path: null, ...(blocker === undefined ? {} : { blockedBy: blocker }) };
}
export function planRoute(state: WorldState, actor: AgentState, toZoneId: ZoneId, allowOutside: boolean): PathPlan {
  const outside = toZoneId === OUTSIDE_ZONE_ID;
  if (outside ? !allowOutside : !zoneById(toZoneId)) return { ok: false, reason: 'UNKNOWN_TARGET' };
  if (actor.motion || someoneInTransit(state, actor.actorId)) return { ok: false, reason: 'BUSY' };
  let spots: Vec3[] = [];
  // A body gathers to climb: the way is swept with the smaller of the posture it left and the one it lands in, axis by axis, while its resting place is searched for the body it will be there.
  const arrival = state.bodyModel === 'posture' && !outside ? computeExtents(actor.actorId, actor.body.scale, actor.body.form, postureForZone(toZoneId)) : actor.body.extents;
  const gathered = travelExtents(actor.actorId, actor.body.scale, actor.body.form, actor.zoneId, toZoneId, state.bodyModel);
  if (!outside) {
    const occupancy = zoneOccupancy(state, toZoneId);
    const holders = new Set([...occupancy.occupants, ...occupancy.reservations]);
    holders.delete(actor.actorId);
    if (holders.size >= occupancy.capacity) return { ok: false, reason: 'CAPACITY' };
    const resting = scanSpots(state, toZoneId, arrival, actor.actorId);
    spots = resting.spots;
    if (!spots.length) return { ok: false, reason: 'OCCUPIED', ...(resting.blockedBy === undefined ? {} : { blockedBy: resting.blockedBy }) };
  }
  const sweep = { radius: footprintRadius(gathered), height: gathered.y };
  const route = routeFor(state, actor, toZoneId, sweep, outside ? [VISITOR_OUTSIDE_POSITION] : spots);
  if (route.path === null) return { ok: false, reason: 'PATH_BLOCKED', ...(route.blockedBy === undefined ? {} : { blockedBy: route.blockedBy }) };
  const points = route.path;
  if (points.length < 2) return { ok: false, reason: 'NO_CHANGE' };
  let secondsPerMetre = 0;
  const cumulative = [0];
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1], b = points[index], length = dist(a, b);
    cumulative.push(cumulative[index - 1] + length);
    secondsPerMetre = Math.max(secondsPerMetre, Math.hypot(b.x - a.x, b.z - a.z) / length / MOVE_SPEED.horizontal, Math.abs(b.y - a.y) / length / MOVE_SPEED.vertical);
  }
  // Uniform arc-length sampling must honor both component speed limits even
  // on a mixed walking/climbing route, not speed up its vertical segments.
  const durationMs = Math.max(MIN_MOTION_MS, cumulative[cumulative.length - 1] * secondsPerMetre * 1000);
  return { ok: true, path: points, durationMs, cumulative };
}
export function planPath(state: WorldState, actorId: ActorId, toZoneId: ZoneId): PathPlan {
  const actor = state.agents[actorId];
  return actor?.present ? planRoute(state, actor, toZoneId, false) : { ok: false, reason: 'UNKNOWN_ACTOR' };
}
export function createMotion(plan: Extract<PathPlan, { ok: true }>, startTimeMs: number, eventSeq: number, kind: MotionState['kind'], reservedZone: string): MotionState {
  return { path: plan.path, startTimeMs, durationMs: plan.durationMs, from: { ...plan.path[0] }, to: { ...plan.path[plan.path.length - 1] }, reservedZone, cumulative: plan.cumulative, eventSeq, kind };
}
export function sampleMotion(motion: MotionState, time: number): Vec3 {
  if (time <= motion.startTimeMs) return { ...motion.from };
  if (time >= motion.startTimeMs + motion.durationMs) return { ...motion.to };
  const total = motion.cumulative[motion.cumulative.length - 1];
  const travelled = Math.max(0, Math.min(1, (time - motion.startTimeMs) / motion.durationMs)) * total;
  for (let index = 1; index < motion.path.length; index += 1) {
    if (travelled <= motion.cumulative[index] || index === motion.path.length - 1) {
      const length = motion.cumulative[index] - motion.cumulative[index - 1];
      const fraction = length > EPS ? (travelled - motion.cumulative[index - 1]) / length : 1;
      const a = motion.path[index - 1], b = motion.path[index];
      return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction, z: a.z + (b.z - a.z) * fraction };
    }
  }
  return { ...motion.to };
}
export function remainingPath(motion: MotionState, time: number): Vec3[] {
  const travelled = Math.max(0, Math.min(1, (time - motion.startTimeMs) / motion.durationMs)) * motion.cumulative[motion.cumulative.length - 1];
  const index = motion.cumulative.findIndex((length) => length > travelled + EPS);
  return [sampleMotion(motion, time), ...(index < 0 ? [] : motion.path.slice(index))];
}
export function lastRestingWaypoint(motion: MotionState, time: number, fallbackZone: string): { point: Vec3; zone: string } {
  const travelled = Math.max(0, Math.min(1, (time - motion.startTimeMs) / motion.durationMs)) * motion.cumulative[motion.cumulative.length - 1];
  for (let index = motion.path.length - 1; index >= 0; index -= 1) {
    if (motion.cumulative[index] > travelled + EPS) continue;
    const point = motion.path[index];
    const zone = ZONES.find((item) => Math.abs(item.y - point.y) < EPS && rectContains(item.rect, point.x, point.z));
    if (zone) return { point: { ...point }, zone: zone.id };
  }
  return { point: { ...motion.from }, zone: fallbackZone };
}
export function pathHitsBox(path: Vec3[], sweep: BodySweep, box: AABB): boolean {
  return path.some((point, index) => index > 0 && sweepHitsBox(path[index - 1], point, sweep, box));
}
export function pathCrossesDoor(path: Vec3[]): boolean {
  return path.some((point) => point.z <= 0.14) && path.some((point) => point.z > 0.14);
}
export function doorCorridorBlocked(state: WorldState, exceptId: ActorId): boolean {
  const edge = NAV_EDGES.find((item) => item.id === 'outside-entrance')!;
  return Object.values(state.agents).some((actor) => actor.present && actor.actorId !== exceptId && edge.waypoints.some((point, index) => index > 0 && pointSegmentDistanceXZ(actor.position, edge.waypoints[index - 1], point) - footprintRadius(actor.body.extents) < 0.3));
}
