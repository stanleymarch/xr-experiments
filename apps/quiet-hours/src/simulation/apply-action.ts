import {
  INITIAL_AGENTS, VISITOR_OUTSIDE_POSITION, ZONES, adjacentZones, anchorByControl, dist, zoneById,
} from '../environment/room-layout.js';
import { STORAGE, storageHandle, storageObstacles, storageStruck } from '../environment/room-layout.js';
import type { ControlId } from '../environment/room-layout.js';
import {
  CognitiveRevisionSchema, CompositionInputSchema, RuleInputSchema,
} from './schemas.js';
import type {
  ActionCommand, ActionContext, ActionResult, ActionType, ActorId, Affordance, AgentObservation,
  AgentState, Change, CognitiveRevision, Composition, ReasonCode, RevisionResult, Rule,
  Vec3, WorldEvent, WorldState,
} from './types.js';
import { HUMAN_ACTOR_ID, LIMITS, OUTSIDE_ZONE_ID, PREFERENCE_KEYS } from './types.js';
import { consequenceEvents, consequenceSpecs } from './consequences.js';
import { initialPreferences } from './profiles.js';
import {
  commitEvent, computeExtents, exitCascadeChanges, newDerivedEvent, postureForZone, stableHash, toJsonData, travelExtents,
} from './state.js';
import { planMemory } from './memory.js';
import {
  actorCanReach, bodyBox, bodyFits, bodyGap, createMotion, doorCorridorBlocked, finiteVec,
  footprintRadius, grownBox, humanCanReach, isValidPropPosition, lastRestingWaypoint, listPropSpots,
  pathCrossesDoor, pathHitsBox, planRoute, remainingPath, someoneInTransit,
} from './spatial.js';

const ACTIONS: Record<ActionType, true> = {
  WAIT: true, MOVE: true, OCCUPY: true, LEAVE: true, RESIZE_BODY: true,
  RECONFIGURE_BODY: true, SET_LIGHT: true, SET_LOCAL_LIGHT: true, SET_CURTAIN: true,
  SET_WINDOW: true, SET_DOOR: true, SET_LAPTOP: true, PLAY_SOUND: true, STOP_SOUND: true,
  MODULATE_SOUND: true, PLACE_OBJECT: true, MOVE_OBJECT: true, REMOVE_OWN_OBJECT: true,
  INVITE_VISITOR: true, INVITE_INTENT: true, REQUEST_VISITOR_LEAVE: true,
  UPDATE_PREFERENCE: true, UPDATE_MEMORY: true, SET_RULES: true, SET_COMPOSITION: true,
  BEGIN_COHABITATION: true, SET_STORAGE: true,
};

/** A standing visitor at the shoulders: what a leaf or a drawer front would push through. */
const HUMAN_EXTENTS: Vec3 = { x: 0.4, y: 1.7, z: 0.3 };
/** The refusal of a part that would open through the visitor, for an inhabitant: the one a body answers with a pulse. */
export const VISITOR_IN_THE_WAY = 'The visitor stands where it would open.';
const PROP_SIZES = { token: 0.06, cloth: 0.16, container: 0.1 } as const;
/**
 * The level the shared ceiling lamp takes from anybody, a hand, a body's drive, a composition or a
 * model's word: it hangs on a rocker, so on from half up and off below, never a dim level. A body
 * that wants dim light has its own emitter for that.
 */
export const rockerLevel = (level: number): 0 | 1 => (level >= 0.5 ? 1 : 0);
/** Invitation failures that consume the intention (a later revision may raise a new one). */
const TERMINAL_INVITE: Partial<Record<ReasonCode, true>> = { BLOCKED: true, LIMIT_VISITORS: true, DOOR_CLOSED: true, BUSY: true, CAPACITY: true };
class Rejection extends Error {
  constructor(readonly code: ReasonCode, readonly detail?: string) { super(detail ?? code); }
}
function reject(code: ReasonCode, detail?: string): never { throw new Rejection(code, detail); }
function numeric(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) reject('MALFORMED_VALUE', `Expected finite number ${min}..${max}`);
  return value;
}
function persistedObservation(observation?: AgentObservation): AgentObservation | undefined {
  if (!observation) return undefined;
  return { ...structuredClone(observation), physical: { status: 'disabled', reason: 'Physical features are excluded from event records.' } };
}
function makeEvent(state: WorldState, actorId: ActorId, command: ActionCommand, ctx: ActionContext): WorldEvent {
  const event: WorldEvent = { seq: state.nextSeq++, simulationTimeMs: state.simulationTimeMs, actorId, layer: ctx.layer, action: command.action, status: 'accepted', changes: [] };
  if ('target' in command) event.target = String(command.target).slice(0, 48);
  if ('value' in command) event.value = toJsonData(command.value);
  if (ctx.addressee !== undefined) event.addressee = ctx.addressee;
  if (ctx.baseRevision !== undefined) event.baseRevision = ctx.baseRevision;
  if (ctx.motive !== undefined) event.motive = ctx.motive.slice(0, 160);
  if (ctx.decisionId !== undefined) event.decisionId = ctx.decisionId.slice(0, 64);
  if (ctx.provenance !== undefined) event.provenance = { ...ctx.provenance };
  if (ctx.raw !== undefined) event.raw = ctx.raw.slice(0, 8000);
  if (ctx.note !== undefined) event.note = ctx.note.slice(0, LIMITS.noteChars);
  if (ctx.observation) event.observation = persistedObservation(ctx.observation);
  return event;
}
function finish(state: WorldState, event: WorldEvent, code?: ReasonCode, detail?: string): void {
  if (code) {
    event.status = 'rejected'; event.reasonCode = code;
    if (detail) event.reasonDetail = detail.slice(0, 400);
    event.changes = [];
  }
  event.changes.push({ kind: 'outcome', actorId: event.actorId, outcome: {
    seq: event.seq, simulationTimeMs: event.simulationTimeMs, action: event.action,
    status: event.status, layer: event.layer, ...(code ? { reasonCode: code } : {}),
  } });
  commitEvent(state, event);
}
function canReach(state: WorldState, actorId: ActorId, point: Vec3, ctx: ActionContext): boolean {
  return actorId === HUMAN_ACTOR_ID ? ctx.humanOrigin !== undefined && humanCanReach(state, ctx.humanOrigin, point) : actorCanReach(state, actorId, point);
}
function requireReach(state: WorldState, actorId: ActorId, control: ControlId, ctx: ActionContext): void {
  const anchor = anchorByControl(control)!;
  if (!canReach(state, actorId, anchor.position, ctx)) reject('OUT_OF_REACH');
}
function profileActor(state: WorldState, actorId: ActorId): AgentState {
  const agent = state.agents[actorId];
  if (!agent) reject('UNKNOWN_ACTION', 'This operation requires an agent body/profile.');
  return agent;
}
function spawnAgent(state: WorldState, actorId: string, now: number, invitedBy?: string): AgentState {
  const resident = INITIAL_AGENTS[actorId as keyof typeof INITIAL_AGENTS];
  const zoneId = resident?.zoneId ?? OUTSIDE_ZONE_ID;
  return {
    actorId, kind: resident ? 'resident' : 'visitor', present: true,
    zoneId, position: { ...(resident?.position ?? VISITOR_OUTSIDE_POSITION) },
    // A body is born in the posture of the place it appears in: folded on its bed, on its feet outside the door.
    body: { scale: 1, form: 'compact', extents: computeExtents(actorId, 1, 'compact', postureForZone(zoneId), state.bodyModel) },
    motion: null, reservation: null, emitter: 0, sound: null,
    profile: { preferences: initialPreferences(actorId), rules: [], composition: null, memory: [], inviteIntent: false },
    perception: resident?.perception ?? 'neutral', visualSeed: stableHash(actorId), recentOutcomes: [],
    nextDueMs: now + (resident ? actorId === 'RESIDENT//01' ? 1500 : 4500 : 3000),
    intention: null, ...(invitedBy ? { invitedBy } : {}), leaveRequestedBy: null, exiting: false,
  };
}
function originFor(ctx: ActionContext): Rule['origin'] {
  return ctx.provenance?.provider === 'procedural-baseline' ? 'procedural' : ctx.layer === 'cognitive' ? 'cognitive' : 'initial';
}
function changesFor(state: WorldState, actorId: ActorId, command: ActionCommand, ctx: ActionContext, event: WorldEvent): Change[] {
  const human = actorId === HUMAN_ACTOR_ID, now = state.simulationTimeMs;
  if (!human && !state.agents[actorId]?.present) reject('UNKNOWN_ACTOR');
  if (human && ctx.mode === 'B' && ctx.layer !== 'system' && command.action !== 'WAIT' && command.action !== 'BEGIN_COHABITATION') reject('HUMAN_INTERVENTION_DISABLED');
  switch (command.action) {
    case 'WAIT': {
      const waitSec = numeric(command.waitSec, 0, LIMITS.waitSecMax);
      event.waitSec = waitSec;
      if (human) return [];
      const agent = profileActor(state, actorId), after = now + waitSec * 1000;
      event.nextDueMs = after;
      return [{ kind: 'nextDue', actorId, before: agent.nextDueMs, after }];
    }
    case 'MOVE': case 'OCCUPY': {
      const agent = profileActor(state, actorId), zone = zoneById(command.target);
      if (!zone || (command.action === 'OCCUPY' && zone.kind !== 'surface')) reject('UNKNOWN_TARGET');
      const plan = planRoute(state, agent, zone.id, false);
      if (!plan.ok) reject(plan.reason, plan.blockedBy === undefined ? undefined : `${plan.blockedBy} stands in the way.`);
      return [{ kind: 'actorMotion', actorId, motion: createMotion(plan, now, event.seq, command.action, zone.id) }];
    }
    case 'LEAVE': {
      const agent = profileActor(state, actorId);
      if (agent.motion || someoneInTransit(state, actorId)) reject('BUSY');
      const destinations = agent.kind === 'visitor' ? [agent.zoneId === 'entrance_zone' ? OUTSIDE_ZONE_ID : 'entrance_zone'] : adjacentZones(agent.zoneId).filter((id) => id !== OUTSIDE_ZONE_ID).sort((a, b) => Number(zoneById(b)?.kind === 'floor') - Number(zoneById(a)?.kind === 'floor'));
      if (destinations[0] === OUTSIDE_ZONE_ID && state.controls.door < LIMITS.doorOpenThreshold) reject('DOOR_CLOSED');
      // Asked to go before it came in: it goes from where it stands and never crosses the doorstep.
      if (agent.kind === 'visitor' && agent.zoneId === OUTSIDE_ZONE_ID && agent.leaveRequestedBy !== null) return exitCascadeChanges(state, actorId, OUTSIDE_ZONE_ID, agent.position);
      for (const target of destinations) {
        const plan = planRoute(state, agent, target, target === OUTSIDE_ZONE_ID);
        if (plan.ok) {
          event.target = target;
          return [{ kind: 'actorMotion', actorId, motion: createMotion(plan, now, event.seq, 'LEAVE', target) }];
        }
        if (agent.kind === 'visitor') reject(plan.reason, plan.blockedBy === undefined ? undefined : `${plan.blockedBy} stands in the way.`);
      }
      reject('OCCUPIED');
    }
    case 'RESIZE_BODY': case 'RECONFIGURE_BODY': {
      const agent = profileActor(state, actorId);
      const scale = command.action === 'RESIZE_BODY' ? numeric(command.value, LIMITS.bodyScaleMin, LIMITS.bodyScaleMax) : agent.body.scale;
      const form = command.action === 'RECONFIGURE_BODY' ? command.value : agent.body.form;
      if (!['compact', 'extended', 'porous'].includes(form)) reject('MALFORMED_VALUE');
      if (scale === agent.body.scale && form === agent.body.form) reject('NO_CHANGE');
      // On its way a body stays the gathered body it was swept for, in its new size or form.
      const after = { scale, form, extents: agent.motion ? travelExtents(actorId, scale, form, agent.zoneId, agent.motion.reservedZone, state.bodyModel) : computeExtents(actorId, scale, form, postureForZone(agent.zoneId), state.bodyModel) };
      const rest = agent.motion ? lastRestingWaypoint(agent.motion, now, agent.zoneId) : null;
      const problem = bodyFits(state, rest ? { actorId, zoneId: rest.zone, position: rest.point } : agent, after.extents);
      if (problem) reject(problem);
      return [{ kind: 'actorBody', actorId, before: agent.body, after }];
    }
    case 'SET_LIGHT': case 'SET_CURTAIN': case 'SET_WINDOW': case 'SET_DOOR': case 'SET_LAPTOP': {
      const mapping = { SET_LIGHT: ['ceiling_light', 'ceiling_light'], SET_CURTAIN: ['curtain', 'curtain'], SET_WINDOW: ['window', 'window'], SET_DOOR: ['door', 'door'], SET_LAPTOP: ['laptop', 'laptop_lid'] } as const;
      const [target, control] = mapping[command.action];
      if (command.target !== target) reject('UNKNOWN_TARGET');
      const asked = numeric(command.value, 0, 1), before = state.controls[control];
      const value = control === 'ceiling_light' ? rockerLevel(asked) : asked;
      if (Math.abs(value - before) < 0.01) reject('NO_CHANGE');
      requireReach(state, actorId, control, ctx);
      if (control === 'ceiling_light' && now - state.lastLightChangeMs < LIMITS.lightMinIntervalMs - 1e-6) reject('RATE_LIMITED');
      const changes: Change[] = [{ kind: 'control', target: control, before, after: value }];
      if (control === 'laptop_lid' && value < 0.1 && state.controls.laptop_screen > 0) changes.push({ kind: 'control', target: 'laptop_screen', before: state.controls.laptop_screen, after: 0 });
      return changes;
    }
    case 'SET_LOCAL_LIGHT': {
      const value = numeric(command.value, 0, 1);
      if (command.target === 'own_emitter') {
        const agent = profileActor(state, actorId);
        if (Math.abs(agent.emitter - value) < 0.01) reject('NO_CHANGE');
        return [{ kind: 'actorEmitter', actorId, before: agent.emitter, after: value }];
      }
      if (command.target !== 'laptop_screen') reject('UNKNOWN_TARGET');
      if (Math.abs(state.controls.laptop_screen - value) < 0.01) reject('NO_CHANGE');
      requireReach(state, actorId, 'laptop_screen', ctx);
      return [{ kind: 'control', target: 'laptop_screen', before: state.controls.laptop_screen, after: value }];
    }
    case 'SET_STORAGE': {
      // The wardrobe's leaves and the nightstands' drawers: one aperture each, taken at the handle a hand would hold.
      const value = numeric(command.value, 0, 1), before = state.controls[command.target];
      if (Math.abs(value - before) < 0.01) reject('NO_CHANGE');
      const agent = human ? undefined : state.agents[actorId];
      if (!canReach(state, actorId, storageHandle(command.target, state.controls, human ? ctx.humanOrigin : agent?.position), ctx)) reject('OUT_OF_REACH');
      if (before < STORAGE.openThreshold && value >= STORAGE.openThreshold) {
        // Nothing opens through a body, neither on the way nor where the part comes to rest.
        const struck = (point: Vec3, extents: Vec3): boolean => storageStruck(command.target, value, point, extents);
        const others = Object.values(state.agents).filter((other) => other.present && other.actorId !== actorId);
        const standing = others.find((other) => (other.motion ? [other.position, other.motion.to] : [other.position]).some((point) => struck(point, other.body.extents)));
        // Who it is, is said: a body can be called over, and the visitor can step aside.
        if (standing !== undefined) reject('OCCUPIED', `${standing.actorId} stands where it would open.`);
        if (!human && struck(state.human.position, HUMAN_EXTENTS)) reject('OCCUPIED', VISITOR_IN_THE_WAY);
        // Whoever opens it must have room to stand beside what opens.
        if (agent && struck(agent.position, agent.body.extents)) reject('OCCUPIED', 'No room to stand beside what opens.');
      }
      return [{ kind: 'control', target: command.target, before, after: value }];
    }
    case 'PLAY_SOUND': case 'STOP_SOUND': case 'MODULATE_SOUND': {
      const agent = profileActor(state, actorId);
      if (command.target !== actorId) reject('NOT_SELF');
      if (command.action === 'STOP_SOUND') {
        if (!agent.sound) reject('NO_CHANGE');
        return [{ kind: 'actorSound', actorId, sound: null }];
      }
      const value = command.value;
      const gain = numeric(value?.gain, 0, LIMITS.soundGainMax), frequencyHz = numeric(value?.frequencyHz, LIMITS.soundFreqMin, LIMITS.soundFreqMax);
      if (command.action === 'MODULATE_SOUND') {
        if (!agent.sound) reject('NO_CHANGE');
        // A composition may also change the timbre of a sound that is already running.
        const preset = command.value?.preset ?? agent.sound.preset;
        if (!['pulse', 'hum', 'rustle'].includes(preset)) reject('MALFORMED_VALUE');
        return [{ kind: 'actorSound', actorId, sound: { ...agent.sound, preset, gain, frequencyHz, endsAtMs: now + agent.sound.durationSec * 1000 } }];
      }
      if (!['pulse', 'hum', 'rustle'].includes(command.value?.preset)) reject('MALFORMED_VALUE');
      const durationSec = numeric(command.value?.durationSec, LIMITS.soundDurationSecMin, LIMITS.soundDurationSecMax);
      if (!agent.sound && Object.values(state.agents).filter((actor) => actor.sound).length >= LIMITS.continuousSounds) reject('CAPACITY');
      return [{ kind: 'actorSound', actorId, sound: { preset: command.value.preset, gain, frequencyHz, durationSec, startedAtMs: now, endsAtMs: now + durationSec * 1000 } }];
    }
    case 'PLACE_OBJECT': {
      const zone = zoneById(command.target), kind = command.value?.kind;
      if (!zone) reject('UNKNOWN_TARGET');
      if (!Object.prototype.hasOwnProperty.call(PROP_SIZES, kind)) reject('MALFORMED_VALUE');
      if (Object.keys(state.props).length >= LIMITS.looseProps) reject('LIMIT_PROPS');
      const size = PROP_SIZES[kind], spots = listPropSpots(state, zone.id, size);
      if (human && !ctx.humanOrigin) reject('OUT_OF_REACH');
      const reachable = spots.filter((point) => canReach(state, actorId, point, ctx));
      if (!reachable.length) reject(spots.length ? 'OUT_OF_REACH' : 'OCCUPIED');
      const origin = human ? ctx.humanOrigin! : state.agents[actorId].position;
      reachable.sort((a, b) => dist(a, origin) - dist(b, origin));
      const id = `prop-${String(state.counters.prop + 1).padStart(4, '0')}`;
      return [{ kind: 'propAdd', prop: { id, kind, ownerId: actorId, position: reachable[0], size, visualSeed: stableHash(id), createdSeq: event.seq } }];
    }
    case 'MOVE_OBJECT': case 'REMOVE_OWN_OBJECT': {
      const prop = state.props[command.target];
      if (!prop) reject('UNKNOWN_TARGET');
      if (command.action === 'REMOVE_OWN_OBJECT' && prop.ownerId !== actorId) reject('NOT_OWNER');
      if (!canReach(state, actorId, prop.position, ctx)) reject('OUT_OF_REACH');
      if (command.action === 'REMOVE_OWN_OBJECT') return [{ kind: 'propRemove', propId: prop.id }];
      const position = command.value?.position;
      if (!finiteVec(position)) reject('MALFORMED_VALUE');
      if (!canReach(state, actorId, position, ctx)) reject('OUT_OF_REACH');
      if (!isValidPropPosition(state, position, prop.size, prop.id)) reject('INVALID_POSITION');
      if (dist(prop.position, position) < 1e-8) reject('NO_CHANGE');
      return [{ kind: 'propMove', propId: prop.id, before: prop.position, after: position }];
    }
    case 'INVITE_VISITOR': {
      const agent = profileActor(state, actorId);
      if (state.phase !== 'cohabitation') reject('BLOCKED');
      if (Object.values(state.agents).filter((actor) => actor.present && actor.kind === 'visitor').length >= LIMITS.visitors) reject('LIMIT_VISITORS');
      if (state.controls.door < LIMITS.doorOpenThreshold) reject('DOOR_CLOSED');
      requireReach(state, actorId, 'door', ctx);
      if (someoneInTransit(state)) reject('BUSY');
      if (doorCorridorBlocked(state, actorId)) reject('BLOCKED');
      const id = `VISITOR//${String(state.counters.visitor + 1).padStart(2, '0')}`;
      const visitor = spawnAgent(state, id, now, actorId), plan = planRoute(state, visitor, 'entrance_zone', false);
      // Where the inviter's own body fills the doorway the guest cannot come in yet: it waits outside while the inviter makes room, and enters once it has.
      const makesRoom = !plan.ok && plan.blockedBy === actorId && agent.zoneId === 'entrance_zone';
      if (!plan.ok && !makesRoom) reject(plan.reason === 'PATH_BLOCKED' ? 'BLOCKED' : plan.reason);
      if (plan.ok) visitor.motion = createMotion(plan, now, event.seq, 'INVITE_VISITOR', 'entrance_zone');
      visitor.reservation = plan.ok ? 'entrance_zone' : null;
      const changes: Change[] = [{ kind: 'actorSpawn', actor: visitor }];
      if (agent.profile.inviteIntent) changes.push({ kind: 'intent', actorId, invite: false });
      return changes;
    }
    case 'INVITE_INTENT': {
      const agent = profileActor(state, actorId);
      if (agent.profile.inviteIntent) reject('NO_CHANGE');
      return [{ kind: 'intent', actorId, invite: true }];
    }
    case 'REQUEST_VISITOR_LEAVE': {
      const visitor = state.agents[command.target];
      if (!visitor?.present || visitor.kind !== 'visitor') reject('UNKNOWN_TARGET');
      if (visitor.leaveRequestedBy === actorId) reject('NO_CHANGE');
      return [{ kind: 'leaveRequest', visitorId: visitor.actorId, by: actorId }];
    }
    case 'UPDATE_PREFERENCE': {
      const agent = profileActor(state, actorId);
      if (!PREFERENCE_KEYS.includes(command.target)) reject('UNKNOWN_TARGET');
      const value = numeric(command.value, 0, 1), before = agent.profile.preferences[command.target];
      if (Math.abs(value - before) < 0.001) reject('NO_CHANGE');
      return [{ kind: 'preference', actorId, key: command.target, before, after: value }];
    }
    case 'UPDATE_MEMORY': {
      const agent = profileActor(state, actorId), text = command.value;
      if (typeof text !== 'string' || !text.trim() || text.length > LIMITS.memoryChars) reject('MALFORMED_VALUE');
      return [{ kind: 'memory', actorId, ...planMemory(agent.profile.memory, text, event.seq, now) }];
    }
    case 'SET_RULES': {
      const agent = profileActor(state, actorId), value = command.value;
      if (!value || !Array.isArray(value.rules) || value.rules.length > LIMITS.rulesPerRevision || typeof value.clear !== 'boolean') reject('MALFORMED_VALUE');
      const parsed = value.rules.map((rule) => RuleInputSchema.safeParse(rule));
      if (parsed.some((result) => !result.success)) reject('MALFORMED_VALUE');
      const before = agent.profile.rules, after = value.clear ? before.filter((rule) => rule.origin === 'initial') : [...before];
      let counter = state.counters.rule;
      for (const result of parsed) {
        if (!result.success) continue;
        after.push({ ...result.data, id: `r-${String(++counter).padStart(4, '0')}`, seq: event.seq, origin: originFor(ctx) });
      }
      while (after.length > LIMITS.rules) {
        const index = after.findIndex((rule) => rule.origin === 'cognitive' && rule.seq < event.seq);
        if (index < 0) reject('LIMIT_RULES');
        after.splice(index, 1);
      }
      if (JSON.stringify(before) === JSON.stringify(after)) reject('NO_CHANGE');
      return [{ kind: 'rules', actorId, before, after }];
    }
    case 'SET_COMPOSITION': {
      const agent = profileActor(state, actorId), value = command.value;
      if (value === null) {
        if (!agent.profile.composition) reject('NO_CHANGE');
        return [{ kind: 'composition', actorId, before: agent.profile.composition, after: null }];
      }
      const parsed = CompositionInputSchema.safeParse(value);
      if (!parsed.success) reject('MALFORMED_VALUE');
      const input = parsed.data;
      if (input.audience !== 'self' && (input.audience === actorId || !state.agents[input.audience]?.present)) reject('UNKNOWN_TARGET');
      if (input.spatial && input.spatial.anchor !== 'actor' && !zoneById(input.spatial.anchor)) reject('UNKNOWN_TARGET');
      if (!input.spatial && !input.light && !input.acoustic) reject('MALFORMED_VALUE');
      // A composition of the shared lamp asks of it what anybody may, one of its two states: any other level would come back as no change every time it was due.
      const light = input.light?.target === 'ceiling_light' ? { ...input.light, level: rockerLevel(input.light.level) } : input.light ?? null;
      const after: Composition = { audience: input.audience, spatial: input.spatial ?? null, light, acoustic: input.acoustic ?? null, id: `comp-${String(state.counters.composition + 1).padStart(4, '0')}`, seq: event.seq, origin: originFor(ctx) };
      return [{ kind: 'composition', actorId, before: agent.profile.composition, after }];
    }
    case 'BEGIN_COHABITATION': {
      if (!human && ctx.layer !== 'system') reject('UNKNOWN_ACTION');
      if (state.phase !== 'alone') reject('NO_CHANGE');
      return [{ kind: 'phase', before: 'alone', after: 'cohabitation' }, { kind: 'actorSpawn', actor: spawnAgent(state, 'RESIDENT//01', now) }, { kind: 'actorSpawn', actor: spawnAgent(state, 'RESIDENT//02', now) }];
    }
  }
}

/** One command event, plus any separately sequenced derived cancellations. */
export function applyAction(state: WorldState, actorId: ActorId, command: ActionCommand, ctx: ActionContext): ActionResult {
  const requested = command?.action, known = Object.prototype.hasOwnProperty.call(ACTIONS, requested);
  const recorded = known ? command : { ...command, action: String(requested).slice(0, 32) || 'UNKNOWN' } as ActionCommand;
  const event = makeEvent(state, actorId, recorded, ctx);
  try {
    if (!known) reject('UNKNOWN_ACTION', `Unknown action: ${String(requested)}`);
    event.changes = changesFor(state, actorId, command, ctx, event);
    finish(state, event);
  } catch (error) {
    if (!(error instanceof Rejection)) throw error;
    finish(state, event, error.code, error.detail);
    if (command.action === 'INVITE_VISITOR' && TERMINAL_INVITE[error.code] && state.agents[actorId]?.profile.inviteIntent) {
      return { status: 'rejected', event, derived: [newDerivedEvent(state, actorId, 'INVITE_INTENT', state.simulationTimeMs, [{ kind: 'intent', actorId, invite: false }])] };
    }
    return { status: 'rejected', event };
  }
  // What the room does with the act comes first in the log, each answer linked to the act by `causeSeq`.
  const derived: WorldEvent[] = consequenceEvents(state, event, consequenceSpecs(event, state));
  const changedBody = command.action === 'RESIZE_BODY' || command.action === 'RECONFIGURE_BODY' ? state.agents[actorId] : undefined;
  const closedDoor = command.action === 'SET_DOOR' && command.value < LIMITS.doorOpenThreshold;
  // Storage that has just opened is furniture now: a route plotted before it existed may run through it.
  const openedStorage = command.action === 'SET_STORAGE' && command.value >= STORAGE.openThreshold
    && event.changes.some((change) => change.kind === 'control' && change.before < STORAGE.openThreshold);
  if (changedBody || closedDoor || openedStorage) {
    for (const other of Object.values(state.agents).sort((a, b) => a.actorId.localeCompare(b.actorId))) {
      if (!other.motion) continue;
      const remaining = remainingPath(other.motion, state.simulationTimeMs);
      // A body's own transfer was validated for its old dimensions. Stop at
      // its last supported waypoint rather than carrying new bounds onward.
      const sweep = { radius: footprintRadius(other.body.extents), height: other.body.extents.y };
      const sweptByDoor = !changedBody && !openedStorage && pathCrossesDoor(remaining);
      const blocked = changedBody ? other.actorId === changedBody.actorId || pathHitsBox(remaining, sweep, grownBox(bodyBox(changedBody.position, changedBody.body.extents), bodyGap(state)))
        : sweptByDoor || (openedStorage && storageObstacles(state.controls).some((box) => pathHitsBox(remaining, sweep, box)));
      if (!blocked) continue;
      const rest = lastRestingWaypoint(other.motion, state.simulationTimeMs, other.zoneId);
      const cause = { seq: event.seq, decisionId: event.decisionId };
      const halted = newDerivedEvent(state, other.actorId, 'MOVE', state.simulationTimeMs, [
        { kind: 'actorMotion', actorId: other.actorId, motion: null },
        { kind: 'actorZone', actorId: other.actorId, before: other.zoneId, after: rest.zone, position: rest.point },
      ], undefined, cause);
      // Not a body arrived: the journal tells the two apart.
      halted.motive = 'interrupted';
      derived.push(halted);
      // A drawer opened in its path only turns a walking guest back: it waits at the door and walks in again once the way is clear. Only a door shut in its face sends it away.
      if (other.kind === 'visitor' && rest.zone === OUTSIDE_ZONE_ID && sweptByDoor) derived.push(newDerivedEvent(state, other.actorId, 'LEAVE', state.simulationTimeMs, exitCascadeChanges(state, other.actorId, rest.zone, rest.point), undefined, cause));
    }
  }
  return derived.length ? { status: 'accepted', event, derived } : { status: 'accepted', event };
}

/** Atomic own-profile revision; no resource commands are accepted from cognition. */
export function applyRevision(state: WorldState, actorId: ActorId, revision: CognitiveRevision, ctx: ActionContext): RevisionResult {
  const decisionId = `rev-${state.nextSeq}`, cognitive = { ...ctx, layer: 'cognitive' as const, decisionId, note: revision?.note ?? ctx.note };
  const parsed = CognitiveRevisionSchema.safeParse(revision);
  const failure = (reason: string, command: ActionCommand = { action: 'WAIT', waitSec: 0 }): RevisionResult => {
    const event = makeEvent(state, actorId, command, cognitive);
    finish(state, event, 'INVALID_DECISION', reason);
    return { status: 'rejected', events: [event], reasonCode: 'INVALID_DECISION', reasonDetail: reason };
  };
  if (!parsed.success) return failure(`MALFORMED_VALUE: ${parsed.error.issues[0]?.message ?? 'Invalid revision'}`);
  if (!state.agents[actorId]?.present) return failure('UNKNOWN_ACTOR');
  const input = parsed.data, commands: ActionCommand[] = [];
  for (const key of PREFERENCE_KEYS) {
    const value = input.preferences?.[key];
    if (value !== undefined && Math.abs(state.agents[actorId].profile.preferences[key] - value) >= 0.001) commands.push({ action: 'UPDATE_PREFERENCE', target: key, value });
  }
  if (input.rules?.length || input.clearRules) commands.push({ action: 'SET_RULES', value: { rules: input.rules ?? [], clear: input.clearRules ?? false } });
  if (input.composition !== undefined) commands.push({ action: 'SET_COMPOSITION', value: input.composition });
  // A model that keeps everything fills the strict schema's keys with empty
  // values (seen live); an empty note is no memory update, not a malformed one.
  if (input.memory !== undefined && input.memory.trim() !== '') commands.push({ action: 'UPDATE_MEMORY', value: input.memory });
  if (input.invite) commands.push({ action: 'INVITE_INTENT' });
  const clone = structuredClone(state), accepted: ActionCommand[] = [];
  for (const command of commands) {
    const result = applyAction(clone, actorId, command, cognitive);
    if (result.status === 'accepted') accepted.push(command);
    else if (result.event.reasonCode !== 'NO_CHANGE') return failure(`${command.action}: ${result.event.reasonCode}`, command);
  }
  return { status: 'accepted', events: accepted.map((command) => applyAction(state, actorId, command, cognitive).event) };
}

/** Evaluates the executor's pure planning phase without copying or mutating state. */
export function listAffordances(state: WorldState, actorId: ActorId, humanOrigin?: Vec3): Affordance[] {
  const human = actorId === HUMAN_ACTOR_ID, actor = state.agents[actorId];
  if (!human && !actor?.present) return [];
  const context: ActionContext = { mode: 'C', layer: human ? 'human' : 'behaviour', ...(humanOrigin ? { humanOrigin } : {}) };
  const output: Affordance[] = [];
  const probe = (command: ActionCommand, values?: string[]): void => {
    let reason: ReasonCode | undefined;
    try {
      changesFor(state, actorId, command, context, { seq: state.nextSeq, simulationTimeMs: state.simulationTimeMs, actorId, layer: context.layer, action: command.action, status: 'accepted', changes: [] });
    } catch (error) {
      if (!(error instanceof Rejection)) throw error;
      reason = error.code;
    }
    const item: Affordance = { action: command.action, status: reason ? 'unavailable' : 'available' };
    if ('target' in command) item.targets = [command.target];
    if (values) item.values = values;
    if (reason) item.reason = reason;
    output.push(item);
  };
  probe({ action: 'WAIT', waitSec: 20 });
  if (!human) {
    for (const zone of ZONES) probe({ action: 'MOVE', target: zone.id });
    for (const zone of ZONES.filter((item) => item.kind === 'surface')) probe({ action: 'OCCUPY', target: zone.id });
    probe({ action: 'LEAVE' });
    for (const scale of [0.6, 0.8, 1, 1.2, 1.4]) probe({ action: 'RESIZE_BODY', value: scale }, [String(scale)]);
    for (const form of ['compact', 'extended', 'porous'] as const) probe({ action: 'RECONFIGURE_BODY', value: form }, [form]);
    probe({ action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: actor.emitter > 0.5 ? 0 : 1 });
    probe({ action: 'PLAY_SOUND', target: actorId, value: { preset: 'hum', gain: 0.05, frequencyHz: 220, durationSec: 2 } }, ['pulse', 'hum', 'rustle']);
    probe({ action: 'STOP_SOUND', target: actorId });
    probe({ action: 'MODULATE_SOUND', target: actorId, value: { gain: 0.05, frequencyHz: 330 } });
    probe({ action: 'INVITE_VISITOR' });
    probe({ action: 'INVITE_INTENT' });
    output.push({ action: 'UPDATE_PREFERENCE', targets: [...PREFERENCE_KEYS], status: 'available' }, { action: 'UPDATE_MEMORY', status: 'available' }, { action: 'SET_RULES', status: 'available' }, { action: 'SET_COMPOSITION', status: 'available' });
  }
  probe({ action: 'SET_LIGHT', target: 'ceiling_light', value: state.controls.ceiling_light > 0.5 ? 0 : 1 });
  probe({ action: 'SET_LOCAL_LIGHT', target: 'laptop_screen', value: state.controls.laptop_screen > 0.5 ? 0 : 1 });
  probe({ action: 'SET_CURTAIN', target: 'curtain', value: state.controls.curtain > 0.5 ? 0 : 1 });
  probe({ action: 'SET_WINDOW', target: 'window', value: state.controls.window > 0.5 ? 0 : 1 });
  probe({ action: 'SET_DOOR', target: 'door', value: state.controls.door > 0.5 ? 0 : 1 });
  probe({ action: 'SET_LAPTOP', target: 'laptop', value: state.controls.laptop_lid > 0.5 ? 0 : 1 });
  for (const target of STORAGE.controls) probe({ action: 'SET_STORAGE', target, value: state.controls[target] > 0.5 ? 0 : 1 });
  for (const zone of ZONES) probe({ action: 'PLACE_OBJECT', target: zone.id, value: { kind: 'token' } }, ['token', 'cloth', 'container']);
  for (const prop of Object.values(state.props)) {
    const reachable = canReach(state, actorId, prop.position, context);
    output.push({ action: 'MOVE_OBJECT', targets: [prop.id], status: reachable ? 'available' : 'unavailable', ...(reachable ? {} : { reason: 'OUT_OF_REACH' as const }) });
    probe({ action: 'REMOVE_OWN_OBJECT', target: prop.id });
  }
  for (const visitor of Object.values(state.agents).filter((item) => item.present && item.kind === 'visitor')) probe({ action: 'REQUEST_VISITOR_LEAVE', target: visitor.actorId });
  if (human) probe({ action: 'BEGIN_COHABITATION' });
  return output;
}
