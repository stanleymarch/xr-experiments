import type { ImportFailure } from '../runtime/contracts.js';
import type { Change, Checkpoint, SessionEnvelope, SharedControls, WorldEvent, WorldState } from './types.js';
import { HUMAN_ACTOR_ID, LIMITS } from './types.js';
import { SessionEnvelopeSchema, WorldStateSchema, PersistedObservationSchema } from './schemas.js';
import { applyChange, computeExtents, createInitialState, postureForZone, travelExtents } from './state.js';

/** Structural equality for plain domain data; independent of object key order. */
export function equalData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => equalData(value, b[index]));
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && equalData(left[key], right[key]));
}
export class ReplayConsistencyError extends Error {
  constructor(readonly seq: number, detail: string) { super(`Event ${seq}: ${detail}`); this.name = 'ReplayConsistencyError'; }
}
function verifyChange(state: WorldState, change: Change, event: WorldEvent, removed: Set<string>): void {
  const fail = (detail: string): never => { throw new ReplayConsistencyError(event.seq, detail); };
  const check = (actual: unknown, before: unknown): void => { if (!equalData(actual, before)) fail(`Inconsistent before for ${change.kind}`); };
  const id = 'actorId' in change ? change.actorId : change.kind === 'leaveRequest' ? change.visitorId : undefined;
  const actor = id === undefined ? undefined : state.agents[id];
  if (id !== undefined && !actor && change.kind !== 'outcome' && change.kind !== 'actorRemove' && !(change.kind === 'actorSound' && removed.has(id))) fail(`Missing actor ${id}`);
  switch (change.kind) {
    case 'control': check(state.controls[change.target], change.before); break;
    case 'phase': check(state.phase, change.before); break;
    case 'actorSpawn': if (state.agents[change.actor.actorId]) fail('Actor already exists'); break;
    case 'actorRemove': if (!state.agents[change.actorId]) fail('Removing absent actor'); removed.add(change.actorId); break;
    case 'actorBody': check(actor!.body, change.before); break;
    case 'actorZone': check(actor!.zoneId, change.before); break;
    case 'actorEmitter': check(actor!.emitter, change.before); break;
    case 'preference': check(actor!.profile.preferences[change.key], change.before); break;
    case 'rules': check(actor!.profile.rules, change.before); break;
    case 'composition': check(actor!.profile.composition, change.before); break;
    case 'intention': check(actor!.intention, change.before); break;
    case 'nextDue': check(actor!.nextDueMs, change.before); break;
    case 'memory': {
      const notes = actor!.profile.memory;
      const oldest = notes.reduce<(typeof notes)[number] | null>((value, note) => !value || note.seq < value.seq ? note : value, null);
      check(notes.length >= LIMITS.memoryNotes ? oldest : null, change.evicted);
      if (notes.some((note) => note.seq === change.added.seq)) fail('Duplicate memory sequence');
      break;
    }
    case 'propAdd': if (state.props[change.prop.id]) fail('Prop already exists'); break;
    case 'propMove': if (!state.props[change.propId]) fail('Moving absent prop'); check(state.props[change.propId].position, change.before); break;
    case 'propRemove': if (!state.props[change.propId]) fail('Removing absent prop'); break;
    case 'outcome': if (change.outcome.seq !== event.seq || change.outcome.status !== event.status) fail('Outcome differs from event'); break;
    case 'actorMotion': case 'actorSound': case 'intent': case 'leaveRequest': break;
  }
}

/** Applies resolved typed fields, never spatial planning or model output. */
export function reduceRecordedEvent(state: WorldState, event: WorldEvent): void {
  if (event.seq !== state.nextSeq) throw new ReplayConsistencyError(event.seq, `Expected sequence ${state.nextSeq}`);
  if (event.simulationTimeMs < state.simulationTimeMs) throw new ReplayConsistencyError(event.seq, 'Time decreased');
  const removed = new Set<string>();
  for (const change of event.changes) {
    verifyChange(state, change, event, removed);
    applyChange(state, change, event);
  }
  if (!event.derived && event.status === 'accepted') {
    state.revision += 1;
    if (event.action !== 'WAIT') state.acceptedOperations += 1;
    const actor = state.agents[event.actorId];
    if (event.action === 'LEAVE' && actor?.kind === 'visitor') actor.exiting = true;
  }
  state.nextSeq = event.seq + 1;
  state.simulationTimeMs = event.simulationTimeMs;
}
export function replayEvents(initialState: WorldState, events: readonly WorldEvent[], toSeq?: number): WorldState {
  const state = completeState(structuredClone(initialState));
  for (const event of events) {
    if (toSeq !== undefined && event.seq > toSeq) break;
    reduceRecordedEvent(state, event);
  }
  return state;
}
/**
 * A state saved before storage and the door's contact model gets what later
 * code reads from every state: the closed storage it never had, and for each
 * control-history entry the aperture it ended at, accumulated from the
 * session's first controls. A state saved before bodies grew gets the body
 * model it was recorded with: a recording and a stored session arrive as
 * they were saved, outside the schema whose default says the same. A state
 * that already has all of it is returned as it is, apart from that.
 */
export function completeState<T extends WorldState>(state: T, initial?: Partial<SharedControls>): T {
  const defaults = createInitialState().controls;
  const controls = { ...defaults, ...state.controls } as SharedControls;
  const recorded = { ...state, bodyModel: state.bodyModel ?? 'legacy', controls };
  if (state.controlHistory.every((entry) => entry.after !== undefined)) return recorded;
  const running = { ...defaults, ...initial };
  const controlHistory = state.controlHistory.map((entry) => {
    if (entry.after !== undefined) {
      running[entry.target] = entry.after;
      return entry;
    }
    const after = running[entry.target] + entry.delta;
    running[entry.target] = after;
    return { ...entry, after };
  });
  return { ...recorded, controlHistory };
}

export function seekToTime(initialState: WorldState, checkpoints: readonly Checkpoint[], events: readonly WorldEvent[], simulationTimeMs: number): WorldState {
  const first = completeState(initialState);
  const saved = checkpoints.map((checkpoint) => ({ ...checkpoint, state: completeState(checkpoint.state, first.controls) }));
  let checkpoint: Checkpoint | undefined;
  for (const candidate of saved) if (candidate.simulationTimeMs <= simulationTimeMs && (!checkpoint || candidate.seq > checkpoint.seq)) checkpoint = candidate;
  const state = structuredClone(checkpoint?.state ?? first);
  for (const event of events) {
    if (event.seq < state.nextSeq) continue;
    if (event.simulationTimeMs > simulationTimeMs) break;
    reduceRecordedEvent(state, event);
  }
  state.simulationTimeMs = Math.max(state.simulationTimeMs, simulationTimeMs);
  return state;
}
type Validation = { ok: true } | { ok: false; failure: ImportFailure; detail: string };
function checkpointMatches(live: WorldState, checkpoint: Checkpoint): boolean {
  // Tracking is ephemeral, not an event stream. A checkpoint clock may be
  // later than its last event; advance it without deriving new events.
  const comparable = { ...live, human: checkpoint.state.human, simulationTimeMs: checkpoint.simulationTimeMs };
  // The aperture a history entry ended at is completed for old recordings by adding deltas, which
  // carries rounding: a checkpoint must prove the recorded change, not that sum.
  const withoutAperture = (state: WorldState) => state.controlHistory.map(({ after: _after, ...entry }) => entry);
  comparable.controlHistory = withoutAperture(comparable);
  const recorded = { ...checkpoint.state, controlHistory: withoutAperture(checkpoint.state) };
  return checkpoint.state.nextSeq === checkpoint.seq + 1 && checkpoint.state.simulationTimeMs === checkpoint.simulationTimeMs && checkpoint.simulationTimeMs >= live.simulationTimeMs && equalData(comparable, recorded);
}

/** Structural invariants only: replay never re-plans against current geometry. */
function stateProblem(state: WorldState): string | null {
  const actors = Object.values(state.agents);
  if (actors.filter((actor) => actor.kind === 'resident').length > LIMITS.residents || actors.filter((actor) => actor.kind === 'visitor' && actor.present).length > LIMITS.visitors) return 'Too many inhabitants.';
  if (Object.keys(state.props).length > LIMITS.looseProps) return 'Too many loose props.';
  if (actors.filter((actor) => actor.sound !== null).length > LIMITS.continuousSounds) return 'Too many active sound sources.';
  for (const [id, actor] of Object.entries(state.agents)) {
    if (id !== actor.actorId || id === HUMAN_ACTOR_ID) return 'Actor identity differs from its record key.';
    if (!equalData(actor.body.extents, actor.motion ? travelExtents(id, actor.body.scale, actor.body.form, actor.zoneId, actor.motion.reservedZone, state.bodyModel) : computeExtents(id, actor.body.scale, actor.body.form, postureForZone(actor.zoneId), state.bodyModel))) return 'Body extents differ from its form, scale and posture.';
    if (actor.reservation !== (actor.motion?.reservedZone ?? null)) return 'Reservation differs from motion.';
    if (actor.kind === 'visitor' && Number(id.slice('VISITOR//'.length)) > state.counters.visitor) return 'Visitor counter moved backwards.';
    const motion = actor.motion;
    if (motion) {
      if (motion.path.length !== motion.cumulative.length || motion.cumulative[0] !== 0 || !equalData(motion.from, motion.path[0]) || !equalData(motion.to, motion.path[motion.path.length - 1])) return 'Invalid motion arc metadata.';
      for (let index = 1; index < motion.path.length; index += 1) {
        const a = motion.path[index - 1], b = motion.path[index];
        const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        if (length <= 0 || Math.abs(motion.cumulative[index] - motion.cumulative[index - 1] - length) > 1e-6) return 'Invalid cumulative motion length.';
      }
    }
  }
  for (const [id, prop] of Object.entries(state.props)) if (id !== prop.id || Number(id.slice(5)) > state.counters.prop) return 'Prop identity or counter is inconsistent.';
  return null;
}

export function validateEnvelope(envelope: unknown, expectedLayoutVersion: number): Validation {
  const input = envelope as Partial<SessionEnvelope> | null;
  if (input?.version !== undefined && input.version !== 1) return { ok: false, failure: 'unsupported-version', detail: 'Unsupported session version.' };
  if (Array.isArray(input?.events) && input.events.length > LIMITS.maxEvents) return { ok: false, failure: 'too-many-events', detail: 'Session exceeds 10000 events.' };
  const parsed = SessionEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) return { ok: false, failure: 'invalid', detail: parsed.error.issues[0]?.message ?? 'Invalid session envelope.' };
  const data = parsed.data as SessionEnvelope;
  // A recording made before storage and the door's contact model is completed here, once, for every check below.
  data.initialState = completeState(data.initialState);
  data.checkpoints = data.checkpoints.map((checkpoint) => ({ ...checkpoint, state: completeState(checkpoint.state, data.initialState.controls) }));
  if (data.initialState.layoutVersion !== expectedLayoutVersion || data.session.layoutVersion !== expectedLayoutVersion || data.checkpoints.some((checkpoint) => checkpoint.state.layoutVersion !== expectedLayoutVersion)) return { ok: false, failure: 'layout-mismatch', detail: 'Session uses a different room layout.' };
  const invalid = (detail: string): Validation => ({ ok: false, failure: 'invalid', detail });
  const initialProblem = stateProblem(data.initialState);
  if (initialProblem) return invalid(initialProblem);
  let time = data.initialState.simulationTimeMs;
  for (let index = 0; index < data.events.length; index += 1) {
    const event = data.events[index];
    if (event.seq !== data.initialState.nextSeq + index) return invalid('Non-consecutive event sequence.');
    if (event.simulationTimeMs < time) return invalid('Event time decreased.');
    time = event.simulationTimeMs;
    if (event.status === 'rejected' && event.changes.some((change) => change.kind !== 'outcome' && change.kind !== 'nextDue')) return invalid('Rejected event changes a resource.');
    if (event.observation && !PersistedObservationSchema.safeParse(event.observation).success) return invalid('Observation contains invalid or physical fields.');
  }
  const state = structuredClone(data.initialState), checkpoints = [...data.checkpoints].sort((a, b) => a.seq - b.seq);
  let cursor = 0;
  try {
    for (let index = 0; index <= data.events.length; index += 1) {
      while (cursor < checkpoints.length && checkpoints[cursor].seq === state.nextSeq - 1) {
        if (!checkpointMatches(state, checkpoints[cursor])) return invalid('Checkpoint differs from recorded transitions.');
        if (index < data.events.length && checkpoints[cursor].simulationTimeMs > data.events[index].simulationTimeMs) return invalid('Checkpoint time passes an unapplied event.');
        cursor += 1;
      }
      if (index < data.events.length) {
        reduceRecordedEvent(state, data.events[index]);
        const problem = stateProblem(state);
        if (problem) return invalid(problem);
      }
    }
    if (cursor !== checkpoints.length) return invalid('Checkpoint has no corresponding event state.');
  } catch (error) {
    if (error instanceof ReplayConsistencyError) return invalid(error.message);
    throw error;
  }
  if (!WorldStateSchema.safeParse(state).success) return invalid('Recorded transitions produce invalid state.');
  return { ok: true };
}
