/**
 * QUIET//HOURS — world state factory, body extents and the single mutation
 * path shared by live execution and replay.
 *
 * A command never touches the state directly: it builds typed `Change`s and
 * `commitEvent` applies them. The replay reducer verifies every `before`
 * against the state and then calls the same `commitEvent`, which is why a
 * recorded session reproduces the live state exactly. No Three, no DOM, no
 * asynchronous work: everything here is synchronous and deterministic.
 */
import {
  BODY_BASE,
  HUMAN_START,
  LAYOUT_VERSION,
  ROOM,
  ZONES,
  rectContains,
  zoneById,
} from '../environment/room-layout.js';
import type {
  ActionType,
  BodyForm,
  BodyModel,
  BodyPosture,
  Change,
  ConsequenceAction,
  EventLayer,
  Preferences,
  Vec3,
  WorldEvent,
  WorldState,
} from './types.js';
import { HUMAN_ACTOR_ID, LIMITS, OUTSIDE_ZONE_ID } from './types.js';
import { writeMemory } from './memory.js';

/** Body travel speeds in metres per second. */
export const MOVE_SPEED = { horizontal: 0.22, vertical: 0.15 } as const;
/** No motion is shorter than this, however close the destination. */
export const MIN_MOTION_MS = 1000;
/** Clearance kept between a body top and the ceiling. */
export const CEILING_MARGIN = 0.03;
/** Underside of the upper mattress above the lower berth. */
export const LOWER_BERTH_CLEARANCE =
  ROOM.bunk.upperMattressY - ROOM.bunk.mattressThickness - 0.02;
/** The published bodies, before scale and form: what every recording and stored session made before bodies grew still runs with. */
export const BODY_BASE_LEGACY = {
  'RESIDENT//01': { x: 0.36, y: 0.52, z: 0.5 },
  'RESIDENT//02': { x: 0.42, y: 0.55, z: 0.42 },
  visitor: { x: 0.28, y: 0.45, z: 0.28 },
} as const;
/**
 * A body folded onto a bed, before scale: thick enough to be a body, thin
 * enough for the berth under the slope and for the ladder that lets 0.7 m
 * down; two of them, end to end, lie along the lower bunk's 1.95 m.
 */
export const SETTLED = { thick: 0.34, along: 0.95 } as const;
export const UPRIGHT: BodyPosture = { kind: 'upright' };


export function defaultPreferences(): Preferences {
  return { illumination: 0.5, acousticActivity: 0.5, density: 0.5, space: 0.5, stability: 0.5, contact: 0.5, novelty: 0.5, form: 0.5 };
}

/**
 * Full body extents (X, Y, Z) in metres. Scale multiplies the base body of
 * the session's model. Upright, a body stands as tall as its base; settled,
 * it lies as a volume `SETTLED.thick` high and `SETTLED.along` long along the
 * bed's long side, as wide across as its shoulders. `extended` stretches
 * what is long by a fifth and thins what is across, keeping the volume;
 * `porous` narrows the footprint and grows by a tenth. A legacy body is
 * always upright: that is the shape it was recorded in.
 */
export function computeExtents(actorId: string, scale: number, form: BodyForm, posture: BodyPosture = UPRIGHT, model: BodyModel = 'posture'): Vec3 {
  const bodies = model === 'legacy' ? BODY_BASE_LEGACY : BODY_BASE;
  const base = actorId.startsWith('VISITOR//')
    ? bodies.visitor
    : bodies[actorId as keyof typeof bodies] ?? bodies.visitor;
  let across = base.x * scale;
  let thick = base.y * scale;
  let along = base.z * scale;
  const shape: BodyPosture = model === 'posture' ? posture : UPRIGHT;
  if (shape.kind === 'settled') {
    thick = SETTLED.thick * scale;
    along = SETTLED.along * scale;
  }
  if (form === 'extended') {
    along *= 1.2;
    across /= 1.2;
  } else if (form === 'porous') {
    across *= 0.9;
    along *= 0.9;
    thick *= 1.1;
  }
  return shape.kind === 'settled' && shape.along === 'x' ? { x: along, y: thick, z: across } : { x: across, y: thick, z: along };
}

/** The posture a body takes in a zone: on its feet on the floor and outside, folded along the long side of a surface. */
export function postureForZone(zoneId: string): BodyPosture {
  const zone = zoneById(zoneId);
  if (zone?.kind !== 'surface') return UPRIGHT;
  const alongX = zone.rect.x[1] - zone.rect.x[0] > zone.rect.z[1] - zone.rect.z[0];
  return { kind: 'settled', along: alongX ? 'x' : 'z' };
}

/** On every axis the smaller of two extents: the body that climbs down. */
export function gatheredExtents(left: Vec3, landing: Vec3): Vec3 {
  return { x: Math.min(left.x, landing.x), y: Math.min(left.y, landing.y), z: Math.min(left.z, landing.z) };
}

/**
 * The body on its way from `fromZone` to `toZone`: gathered between the
 * posture it left, standing, and the one it lands in, the shape its way is
 * swept for. Folded on the far bed a body is 0.95 m across; gathered it is
 * the width of the aisle. From one berth to the other it is standing that is
 * gathered too, since the way down and up is taken on the floor. A legacy
 * body is what it was.
 */
export function travelExtents(actorId: string, scale: number, form: BodyForm, fromZone: string, toZone: string, model: BodyModel): Vec3 {
  const posture = (zoneId: string): Vec3 => computeExtents(actorId, scale, form, postureForZone(zoneId), model);
  const standing = posture(OUTSIDE_ZONE_ID);
  return gatheredExtents(gatheredExtents(posture(fromZone), standing), toZone === OUTSIDE_ZONE_ID ? standing : posture(toZone));
}

/** FNV-1a over a string: the stable identity seed of an actor or prop id. */
export function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Initial room: nobody home, door and window shut, lid open, screen dark. */
export function createInitialState(): WorldState {
  const startZone = ZONES.find(
    (zone) => zone.kind === 'floor' && rectContains(zone.rect, HUMAN_START.x, HUMAN_START.z),
  );
  return {
    bodyModel: 'posture',
    layoutVersion: LAYOUT_VERSION,
    revision: 0,
    simulationTimeMs: 0,
    nextSeq: 0,
    phase: 'alone',
    controls: { ceiling_light: 1, curtain: 1, window: 0, door: 0, laptop_lid: 1, laptop_screen: 0, wardrobe: 0, drawer_a: 0, drawer_b: 0 },
    lastLightChangeMs: -LIMITS.lightMinIntervalMs,
    agents: {},
    props: {},
    human: {
      actorId: HUMAN_ACTOR_ID,
      position: { x: HUMAN_START.x, y: 0, z: HUMAN_START.z },
      zoneId: startZone?.id ?? null,
      stance: 'floor',
      eyesY: 1.6,
      yaw: HUMAN_START.yaw,
    },
    counters: { prop: 0, visitor: 0, composition: 0, rule: 0 },
    acceptedOperations: 0,
    controlHistory: [],
  };
}

/**
 * Copies a value into plain JSON data an event may carry. Non-finite numbers
 * and anything that is not JSON become marker strings, so a malformed command
 * can never make the session record unexportable.
 */
export function toJsonData(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(toJsonData);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = toJsonData(item);
    }
    return out;
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// The single mutation path
// ---------------------------------------------------------------------------

type EventRef = Pick<WorldEvent, 'seq' | 'simulationTimeMs' | 'actorId'>;

/**
 * Applies one typed change. Fields that have no change kind of their own are
 * derived here as well, identically for live execution and replay: the
 * reservation follows the motion, light timing and control history follow
 * control changes, counters follow ids, recent outcomes are trimmed.
 */
export function applyChange(state: WorldState, change: Change, event: EventRef): void {
  const agentId = 'actorId' in change ? change.actorId : undefined;
  const agent = agentId === undefined ? undefined : state.agents[agentId];
  switch (change.kind) {
    case 'control': {
      state.controls[change.target] = change.after;
      state.controlHistory.push({
        seq: event.seq,
        simulationTimeMs: event.simulationTimeMs,
        actorId: event.actorId,
        target: change.target,
        delta: change.after - change.before,
        after: change.after,
      });
      if (change.target === 'ceiling_light') state.lastLightChangeMs = event.simulationTimeMs;
      return;
    }
    case 'phase':
      state.phase = change.after;
      return;
    case 'actorSpawn':
      state.agents[change.actor.actorId] = structuredClone(change.actor);
      if (change.actor.kind === 'visitor') state.counters.visitor += 1;
      return;
    case 'actorRemove':
      delete state.agents[change.actorId];
      return;
    case 'actorBody':
      if (agent) agent.body = structuredClone(change.after);
      return;
    case 'actorMotion': {
      if (!agent) return;
      agent.motion = change.motion ? structuredClone(change.motion) : null;
      agent.reservation = change.motion ? change.motion.reservedZone : null;
      // A body gathers when it sets off, into the shape its way was swept for; it rises into the posture of the place when it arrives.
      if (change.motion) agent.body.extents = travelExtents(change.actorId, agent.body.scale, agent.body.form, agent.zoneId, change.motion.reservedZone, state.bodyModel);
      return;
    }
    case 'actorZone':
      if (agent) {
        agent.zoneId = change.after;
        agent.position = { ...change.position };
        // A body takes the posture of the place it arrives in, or is stopped in. A legacy body never changes shape.
        if (state.bodyModel === 'posture') agent.body.extents = computeExtents(change.actorId, agent.body.scale, agent.body.form, postureForZone(change.after), 'posture');
      }
      return;
    case 'actorEmitter':
      if (agent) agent.emitter = change.after;
      return;
    case 'actorSound':
      if (agent) agent.sound = change.sound ? structuredClone(change.sound) : null;
      return;
    case 'preference':
      if (agent) agent.profile.preferences[change.key] = change.after;
      return;
    case 'rules': {
      if (!agent) return;
      state.counters.rule = Math.max(state.counters.rule, ...change.after.map((rule) => Number(rule.id.slice(2))));
      agent.profile.rules = structuredClone(change.after);
      return;
    }
    case 'composition':
      if (agent) {
        agent.profile.composition = change.after ? structuredClone(change.after) : null;
        if (change.after) state.counters.composition += 1;
      }
      return;
    case 'memory':
      if (agent) writeMemory(agent.profile.memory, change);
      return;
    case 'intent':
      if (agent) agent.profile.inviteIntent = change.invite;
      return;
    case 'intention':
      if (agent) agent.intention = change.after ? structuredClone(change.after) : null;
      return;
    case 'propAdd':
      state.props[change.prop.id] = structuredClone(change.prop);
      state.counters.prop += 1;
      return;
    case 'propMove': {
      const prop = state.props[change.propId];
      if (prop) prop.position = { ...change.after };
      return;
    }
    case 'propRemove':
      delete state.props[change.propId];
      return;
    case 'leaveRequest':
      if (state.agents[change.visitorId]) state.agents[change.visitorId].leaveRequestedBy = change.by;
      return;
    case 'nextDue':
      if (agent) agent.nextDueMs = change.after;
      return;
    case 'outcome':
      if (agent) {
        agent.recentOutcomes.push(structuredClone(change.outcome));
        if (agent.recentOutcomes.length > LIMITS.recentOutcomes) {
          agent.recentOutcomes.splice(0, agent.recentOutcomes.length - LIMITS.recentOutcomes);
        }
      }
      return;
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/**
 * Applies an event's changes and keeps the aggregate counters. Only accepted
 * commands move the revision; clock-derived events change bodies, not the
 * world's revision.
 */
export function commitEvent(state: WorldState, event: WorldEvent): void {
  for (const change of event.changes) applyChange(state, change, event);
  if (event.derived || event.status !== 'accepted') return;
  state.revision += 1;
  if (event.action !== 'WAIT') state.acceptedOperations += 1;
  // A visitor that commits to leaving stays on its way out.
  const agent = state.agents[event.actorId];
  if (event.action === 'LEAVE' && agent?.kind === 'visitor') agent.exiting = true;
}


/** Allocates the next sequence number and commits a clock-derived event. */
export function newDerivedEvent(
  state: WorldState,
  actorId: string,
  action: ActionType | ConsequenceAction,
  simulationTimeMs: number,
  changes: Change[],
  target?: string,
  /** The event this one follows from, with the decision that led to it. */
  cause?: { seq: number; decisionId?: string },
): WorldEvent {
  const event: WorldEvent = {
    seq: state.nextSeq,
    simulationTimeMs,
    actorId,
    layer: 'system' satisfies EventLayer,
    action,
    status: 'accepted',
    derived: true,
    changes,
  };
  if (target !== undefined) event.target = target;
  if (cause) {
    event.causeSeq = cause.seq;
    if (cause.decisionId !== undefined) event.decisionId = cause.decisionId;
  }
  state.nextSeq = event.seq + 1;
  commitEvent(state, event);
  return event;
}

/**
 * Changes that retire a visitor standing at the door: its zone becomes the
 * outside, then its entity, its props and its sound are released.
 */
export function exitCascadeChanges(
  state: WorldState,
  visitorId: string,
  fromZone: string,
  position: Vec3,
): Change[] {
  const changes: Change[] = [
    { kind: 'actorZone', actorId: visitorId, before: fromZone, after: OUTSIDE_ZONE_ID, position: { ...position } },
    { kind: 'actorRemove', actorId: visitorId },
  ];
  for (const propId of Object.keys(state.props).sort()) {
    if (state.props[propId]?.ownerId === visitorId) changes.push({ kind: 'propRemove', propId });
  }
  changes.push({ kind: 'actorSound', actorId: visitorId, sound: null });
  return changes;
}
