import { describe, expect, it } from 'vitest';
import type { ActionCommand, ActionContext, AgentObservation, Checkpoint, SessionEnvelope, WorldEvent, WorldState } from '../../src/simulation/types.js';
import { HUMAN_ACTOR_ID } from '../../src/simulation/types.js';
import { createInitialState } from '../../src/simulation/state.js';
import { applyAction, applyRevision } from '../../src/simulation/apply-action.js';
import { advanceWorld } from '../../src/simulation/advance.js';
import { computeMetrics } from '../../src/simulation/metrics.js';
import { replayEvents, reduceRecordedEvent, ReplayConsistencyError, seekToTime, validateEnvelope } from '../../src/simulation/replay.js';
import { CognitiveRevisionSchema, SessionEnvelopeSchema } from '../../src/simulation/schemas.js';

const A = 'RESIDENT//01', B = 'RESIDENT//02';
const ctx: ActionContext = { mode: 'C', layer: 'behaviour' };
function envelope(initialState: WorldState, events: WorldEvent[], checkpoints: Checkpoint[] = []): SessionEnvelope {
  return { format: 'quiet-hours/session', version: 1, initialState, events, checkpoints, session: {
    id: 'integration', createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z', mode: 'C', provenance: 'scripted-demo', seed: 1, layoutVersion: initialState.layoutVersion,
    remoteAttemptsUsed: 0, remoteSessionCap: 30, consents: { remoteSignals: false, persistPhysical: false }, language: 'en', paused: true,
  } };
}
function start(): WorldState {
  const state = createInitialState();
  state.controls.ceiling_light = 0.6;
  state.controls.curtain = 0;
  state.human.position = { x: 0.15, y: 0, z: 0.12 };
  applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { ...ctx, layer: 'human' });
  return state;
}
function observation(state: WorldState): AgentObservation {
  const agent = state.agents[A];
  return { actorId: A, revision: state.revision, simTimeSec: state.simulationTimeMs / 1000, mode: 'C', self: {
    zone: agent.zoneId, scale: 1, form: 'compact', emitter: 0, sound: null, moving: false, reservedZone: null,
  }, profile: { preferences: agent.profile.preferences, rules: [], composition: null, memory: [] }, world: { ceilingLight: 0.6, curtain: 0, window: 0, door: 0, laptop: null, localEmitters: 0, looseProps: 0 }, others: [], visitorsPresent: 0, changes: [], dedications: [], leaveRequestedBy: null, affordances: [], recentOutcomes: [], physical: {
    status: 'enabled', source: 'desktop-simulated', movementBand: 'small', stillnessSec: 1,
    mic: { status: 'enabled', source: 'microphone', rms: 0.7, bands: { low: 0.3, mid: 0.4, high: 0.3 }, silenceSec: 0 },
  } };
}

describe('recorded transitions and deterministic seeks', () => {
  it('replays a forty-event shared-control sequence and seeks from several checkpoints', () => {
    const state = start();
    const move = applyAction(state, B, { action: 'MOVE', target: 'entrance_zone' }, ctx);
    expect(move.status).toBe('accepted');
    advanceWorld(state, state.agents[B].motion!.durationMs);
    const initial = structuredClone(state), events: WorldEvent[] = [], checkpoints: Checkpoint[] = [], snapshots: WorldState[] = [];
    for (let step = 0; step < 10; step += 1) {
      advanceWorld(state, initial.simulationTimeMs + (step + 1) * 2000, { onDerived: (event) => events.push(event) });
      const commands: [string, ActionCommand, ActionContext][] = [
        [B, { action: 'SET_LIGHT', target: 'ceiling_light', value: step % 2 }, ctx],
        [A, { action: 'UPDATE_PREFERENCE', target: 'space', value: step % 2 ? 0.8 : 0.2 }, { ...ctx, layer: 'cognitive', decisionId: `d-${step}` }],
        [A, { action: 'WAIT', waitSec: 20 + step }, ctx],
        [A, { action: 'UPDATE_MEMORY', value: `Shared light revision ${step}.` }, { ...ctx, layer: 'cognitive', decisionId: `d-${step}` }],
      ];
      for (const [id, command, context] of commands) {
        const result = applyAction(state, id, command, context);
        expect(result.status).toBe('accepted');
        events.push(result.event, ...(result.derived ?? []));
      }
      snapshots.push(structuredClone(state));
      if ([2, 6, 9].includes(step)) checkpoints.push({ seq: state.nextSeq - 1, simulationTimeMs: state.simulationTimeMs, state: structuredClone(state) });
    }
    // Forty commands, each light change answered by one click.
    expect(events.filter((event) => event.action !== 'ACOUSTIC_EVENT')).toHaveLength(40);
    expect(events.filter((event) => event.action === 'ACOUSTIC_EVENT')).toHaveLength(10);
    expect(replayEvents(initial, events)).toEqual(state);
    for (const index of [0, 2, 4, 6, 8, 9]) expect(seekToTime(initial, checkpoints, events, snapshots[index].simulationTimeMs)).toEqual(snapshots[index]);
    const data = envelope(initial, events, checkpoints);
    expect(validateEnvelope(JSON.parse(JSON.stringify(data)), initial.layoutVersion)).toEqual({ ok: true });
    const corrupt = structuredClone(data);
    const change = corrupt.events[0].changes.find((item) => item.kind === 'control')!;
    if (change.kind === 'control') change.before = 0.123;
    expect(validateEnvelope(corrupt, initial.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid' });
    const metrics = computeMetrics(events);
    expect(metrics).toMatchObject({ cognitiveRevisions: 10, preferenceChanges: 10, lightEvents: 10, conflicts: 0 });
  });
  it('round-trips movements, visitors, cancellation, exit cascades, memory and sound expiry', () => {
    const state = start(), initial = structuredClone(state), events: WorldEvent[] = [];
    const submit = (actorId: string, command: ActionCommand): void => {
      const result = applyAction(state, actorId, command, ctx);
      expect(result.status).toBe('accepted');
      events.push(result.event, ...(result.derived ?? []));
    };
    const tick = (time: number): void => advanceWorld(state, time, { onDerived: (event) => events.push(event) });
    submit(B, { action: 'MOVE', target: 'entrance_zone' });
    tick(state.agents[B].motion!.startTimeMs + state.agents[B].motion!.durationMs);
    submit(B, { action: 'SET_DOOR', target: 'door', value: 1 });
    submit(B, { action: 'INVITE_VISITOR' });
    submit(B, { action: 'MOVE', target: 'upper_bed' });
    tick(state.agents[B].motion!.startTimeMs + state.agents[B].motion!.durationMs);
    tick(state.agents['VISITOR//01'].motion!.startTimeMs + state.agents['VISITOR//01'].motion!.durationMs);
    submit('VISITOR//01', { action: 'MOVE', target: 'floor_zone_01' });
    tick(state.agents['VISITOR//01'].motion!.startTimeMs + state.agents['VISITOR//01'].motion!.durationMs);
    submit('VISITOR//01', { action: 'MOVE', target: 'far_bed' });
    tick(state.agents['VISITOR//01'].motion!.startTimeMs + state.agents['VISITOR//01'].motion!.durationMs);
    submit('VISITOR//01', { action: 'PLACE_OBJECT', target: 'far_bed', value: { kind: 'token' } });
    submit('VISITOR//01', { action: 'PLAY_SOUND', target: 'VISITOR//01', value: { preset: 'hum', gain: 0.05, frequencyHz: 220, durationSec: 30 } });
    submit('VISITOR//01', { action: 'LEAVE' });
    tick(state.simulationTimeMs + 30000);
    submit(A, { action: 'UPDATE_MEMORY', value: 'The visitor has gone.' });
    expect(replayEvents(initial, events)).toEqual(state);
    const checkpoint = { seq: state.nextSeq - 1, simulationTimeMs: state.simulationTimeMs, state: structuredClone(state) };
    expect(SessionEnvelopeSchema.safeParse(envelope(initial, events, [checkpoint])).success).toBe(true);
    expect(validateEnvelope(envelope(initial, events, [checkpoint]), state.layoutVersion)).toEqual({ ok: true });
    // Next visitor gets a fresh id. Closing the door before entry emits and
    // persists the cancellation and the unentered visitor's departure.
    submit(B, { action: 'MOVE', target: 'entrance_zone' });
    tick(state.agents[B].motion!.startTimeMs + state.agents[B].motion!.durationMs);
    submit(B, { action: 'INVITE_VISITOR' });
    submit(B, { action: 'MOVE', target: 'upper_bed' });
    tick(state.agents[B].motion!.startTimeMs + state.agents[B].motion!.durationMs);
    const shut = applyAction(state, HUMAN_ACTOR_ID, { action: 'SET_DOOR', target: 'door', value: 0 }, { ...ctx, layer: 'human', humanOrigin: { x: 0.95, y: 1.5, z: 0.2 } });
    events.push(shut.event, ...(shut.derived ?? []));
    expect(state.counters.visitor).toBe(2);
    expect(state.agents['VISITOR//02']).toBeUndefined();
    expect(replayEvents(initial, events)).toEqual(state);
  });
  it('keeps strict import validation non-destructive and catches transition/order tampering', () => {
    const initial = start(), state = structuredClone(initial);
    const event = applyAction(state, A, { action: 'UPDATE_PREFERENCE', target: 'space', value: 0.7 }, ctx).event;
    const valid = envelope(initial, [event]);
    const before = structuredClone(valid);
    expect(validateEnvelope(valid, initial.layoutVersion + 1)).toMatchObject({ failure: 'layout-mismatch' });
    expect(valid).toEqual(before);
    const order = structuredClone(valid); order.events[0].seq += 1;
    expect(validateEnvelope(order, initial.layoutVersion)).toMatchObject({ failure: 'invalid' });
    const rejected = structuredClone(valid); rejected.events[0].status = 'rejected';
    expect(validateEnvelope(rejected, initial.layoutVersion)).toMatchObject({ failure: 'invalid' });
    expect(validateEnvelope({ ...valid, version: 2 }, initial.layoutVersion)).toMatchObject({ failure: 'unsupported-version' });
    expect(validateEnvelope({ ...valid, extra: true }, initial.layoutVersion)).toMatchObject({ failure: 'invalid' });
    expect(validateEnvelope({ ...valid, events: Array(10001).fill(event) }, initial.layoutVersion)).toMatchObject({ failure: 'too-many-events' });
    const tampered = structuredClone(event); const change = tampered.changes[0];
    if (change.kind === 'preference') change.before = 1;
    expect(() => reduceRecordedEvent(structuredClone(initial), tampered)).toThrow(ReplayConsistencyError);
  });
  it('strips physical aggregates from every persisted cognitive sub-event', () => {
    const state = start(), seen = observation(state);
    const revision = CognitiveRevisionSchema.parse({ preferences: { space: 0.7 }, memory: 'The visible relation changed.', waitSec: 30 });
    const result = applyRevision(state, A, revision, { ...ctx, observation: seen, provenance: { provider: 'local' } });
    expect(result.status).toBe('accepted');
    for (const event of result.events) expect(event.observation?.physical).toEqual({ status: 'disabled', reason: 'Physical features are excluded from event records.' });
    expect(seen.physical.status).toBe('enabled');
    expect(JSON.stringify(result.events)).not.toContain('"rms"');
  });
});

describe('operational metrics', () => {
  it('counts opposing shared changes by another actor within thirty seconds', () => {
    const state = start(), events: WorldEvent[] = [];
    // The lamp is a rocker: a hand that opposes a body returns it to the state before the body's press, which is what a cancelled change is.
    state.controls.ceiling_light = 0;
    // Use real reachable commands: the resident is at the switch and the
    // human uses an explicit reachable hand origin.
    applyAction(state, B, { action: 'MOVE', target: 'entrance_zone' }, ctx);
    advanceWorld(state, state.agents[B].motion!.durationMs);
    events.push(applyAction(state, B, { action: 'SET_LIGHT', target: 'ceiling_light', value: 1 }, { ...ctx, motive: 'drive:illumination' }).event);
    advanceWorld(state, state.simulationTimeMs + 2000);
    events.push(applyAction(state, HUMAN_ACTOR_ID, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0 }, { mode: 'C', layer: 'human', humanOrigin: { x: 0.95, y: 1.5, z: 0.2 } }).event);
    advanceWorld(state, state.simulationTimeMs + 31000);
    events.push(applyAction(state, B, { action: 'SET_LIGHT', target: 'ceiling_light', value: 1 }, ctx).event);
    const metrics = computeMetrics(events);
    expect(metrics).toMatchObject({ conflicts: 1, cancelledChanges: 1, humanOperations: 1, agentOperations: 2, behaviourByMotive: { drive: 1 } });
  });
});

describe('import structural limits', () => {
  it('rejects forged body extents, excess props and mismatched record identities', () => {
    const state = start();
    const wrongBody = structuredClone(state);
    wrongBody.agents[A].body.extents.y = -1;
    expect(validateEnvelope(envelope(wrongBody, []), state.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid' });
    const excess = structuredClone(state);
    for (let index = 1; index <= 13; index += 1) {
      const id = `prop-${String(index).padStart(4, '0')}`;
      excess.props[id] = { id, kind: 'token', ownerId: A, position: { x: 0.93, y: 0.03, z: 1.5 }, size: 0.06, visualSeed: index, createdSeq: 0 };
    }
    excess.counters.prop = 13;
    expect(validateEnvelope(envelope(excess, []), state.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid' });
    const identity = structuredClone(state);
    identity.agents[A].actorId = B;
    expect(validateEnvelope(envelope(identity, []), state.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid' });
  });
  it('validates monotonic visitor identifiers after visitor 99', () => {
    const state = start();
    applyAction(state, B, { action: 'MOVE', target: 'entrance_zone' }, ctx);
    advanceWorld(state, state.agents[B].motion!.durationMs);
    applyAction(state, B, { action: 'SET_DOOR', target: 'door', value: 1 }, ctx);
    state.counters.visitor = 99;
    const initial = structuredClone(state);
    const result = applyAction(state, B, { action: 'INVITE_VISITOR' }, ctx);
    expect(result.status).toBe('accepted');
    expect(state.agents['VISITOR//100']).toBeDefined();
    expect(validateEnvelope(envelope(initial, [result.event]), state.layoutVersion)).toEqual({ ok: true });
  });
});

describe('recorded body-driven route cancellation', () => {
  it('records resizing during a transfer, the stop it causes, and replays both', () => {
    const state = start(), initial = structuredClone(state), events: WorldEvent[] = [];
    const submit = (actorId: string, command: ActionCommand): void => {
      const result = applyAction(state, actorId, command, ctx);
      expect(result.status).toBe('accepted');
      events.push(result.event, ...(result.derived ?? []));
    };
    submit(A, { action: 'MOVE', target: 'upper_bed' });
    submit(A, { action: 'RECONFIGURE_BODY', value: 'porous' });
    expect(state.agents[A].motion).toBeNull();
    expect(state.agents[A].body.form).toBe('porous');
    expect(replayEvents(initial, events)).toEqual(state);
    expect(validateEnvelope(envelope(initial, events), state.layoutVersion)).toEqual({ ok: true });
  });
});

describe('unknown attempted action provenance', () => {
  it('exports the real rejected action name without admitting it as an executable action', () => {
    const state = start(), initial = structuredClone(state);
    const result = applyAction(state, A, { action: 'UNRECOGNIZED' } as unknown as ActionCommand, ctx);
    expect(result.event).toMatchObject({ action: 'UNRECOGNIZED', status: 'rejected', reasonCode: 'UNKNOWN_ACTION' });
    const data = envelope(initial, [result.event]);
    expect(validateEnvelope(JSON.parse(JSON.stringify(data)), state.layoutVersion)).toEqual({ ok: true });
    const forged = structuredClone(data);
    forged.events[0].status = 'accepted';
    expect(validateEnvelope(forged, state.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid' });
  });
});
