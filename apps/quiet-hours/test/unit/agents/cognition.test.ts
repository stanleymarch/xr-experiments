import { describe, expect, it } from 'vitest';
import { buildMessages, buildObservation, EMITTER_REACH_M, estimateTokens, parseRevision, perceivedLight, stripPhysical } from '../../../src/agents/index.js';
import { effectivePreferences, evaluateRule, RuleActivationEdges } from '../../../src/agents/cognition/rules.js';
import { proceduralRevision, proceduralStartMs } from '../../../src/agents/cognition/procedural.js';
import { LIMITS, HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';
import type { Rule, WorldEvent } from '../../../src/simulation/types.js';
import { A, B, disabled, rig } from './fixtures.js';

function rule(id: string, value: number): Rule {
  return { id, seq: 1, origin: 'cognitive', when: { kind: 'always' }, then: { preferences: { illumination: value } } };
}

describe('declarative rule evaluation', () => {
  it('overrides in order without changing base preferences', () => {
    const { state, runtime } = rig();
    const base = state.agents[A].profile.preferences.illumination;
    state.agents[A].profile.rules = [rule('r1', 0.2), rule('r2', 0.9)];
    expect(effectivePreferences(state.agents[A].profile, { state, actorId: A }).illumination).toBe(0.9);
    expect(state.agents[A].profile.preferences.illumination, 'the base is the body’s own starting inclination, untouched').toBe(base);
    runtime.dispose();
  });
  it('fires invitations once per condition activation, not per tick', () => {
    const { state, runtime } = rig(), edges = new RuleActivationEdges();
    state.agents[A].profile.rules = [{ ...rule('edge', 0.6), when: { kind: 'ceilingLightBelow', value: 0.5 }, then: { invite: true } }];
    const ctx = { state, actorId: A };
    expect(edges.poll(state.agents[A].profile, ctx)).toEqual([]);
    state.controls.ceiling_light = 0.2;
    expect(edges.poll(state.agents[A].profile, ctx)).toEqual(['edge']);
    expect(edges.poll(state.agents[A].profile, ctx)).toEqual([]);
    state.controls.ceiling_light = 0.8;
    edges.poll(state.agents[A].profile, ctx);
    state.controls.ceiling_light = 0.2;
    expect(edges.poll(state.agents[A].profile, ctx)).toEqual(['edge']);
    runtime.dispose();
  });
  it('resolves actor identity, shared-control time windows and active sounds', () => {
    const { state, runtime } = rig(), ctx = { state, actorId: A };
    state.simulationTimeMs = 20_000;
    state.controlHistory.push({ seq: 1, actorId: HUMAN_ACTOR_ID, target: 'door', simulationTimeMs: 16_000, delta: 1 });
    expect(evaluateRule({ when: { kind: 'changedBy', actor: 'human', target: 'door', withinSec: 5 } }, ctx)).toBe(true);
    expect(evaluateRule({ when: { kind: 'changedBy', actor: 'other', target: 'door', withinSec: 5 } }, ctx)).toBe(false);
    state.simulationTimeMs = 22_000;
    expect(evaluateRule({ when: { kind: 'changedBy', actor: 'human', target: 'door', withinSec: 5 } }, ctx)).toBe(false);
    expect(evaluateRule({ when: { kind: 'actorPresent', actor: 'human' } }, ctx)).toBe(true);
    expect(evaluateRule({ when: { kind: 'actorPresent', actor: 'visitor' } }, ctx)).toBe(false);
    state.agents[B].sound = { preset: 'hum', frequencyHz: 500, gain: 0.1, durationSec: 30, startedAtMs: 0, endsAtMs: 30_000 };
    expect(evaluateRule({ when: { kind: 'soundActive', actor: 'other' } }, ctx)).toBe(true);
    state.simulationTimeMs = 31_000;
    expect(evaluateRule({ when: { kind: 'soundActive', actor: 'other' } }, ctx)).toBe(false);
    runtime.dispose();
  });
  it('samples moving bodies and timestamps dedications from the notified event stream', () => {
    const { state, host, events, runtime } = rig();
    host.submit(B, { action: 'MOVE', target: 'entrance_zone' });
    state.simulationTimeMs = state.agents[B].motion!.durationMs;
    const motionEnd = state.agents[B].motion!.to;
    state.agents[A].position = { ...motionEnd, x: motionEnd.x + 0.3 };
    expect(evaluateRule({ when: { kind: 'actorNear', actor: 'other', distanceM: 0.4 } }, { state, actorId: A })).toBe(true);
    state.agents[B].profile.composition = { id: 'comp-1', seq: 99, origin: 'cognitive', audience: A, spatial: null, light: null, acoustic: null };
    const event: WorldEvent = { seq: 99, simulationTimeMs: state.simulationTimeMs - 2000, actorId: B, action: 'SET_COMPOSITION', status: 'accepted', layer: 'cognitive', changes: [] };
    expect(evaluateRule({ when: { kind: 'compositionDedicated', from: 'other', withinSec: 5 } }, { state, actorId: A, events: [...events, event] })).toBe(true);
    state.simulationTimeMs += 6000;
    expect(evaluateRule({ when: { kind: 'compositionDedicated', from: 'other', withinSec: 5 } }, { state, actorId: A, events: [...events, event] })).toBe(false);
    runtime.dispose();
  });
});

describe('light on a surface', () => {
  it('senses the light another inhabitant sheds, fading with distance under the shared lamp', () => {
    const { state } = rig();
    // On the far bed the surface lies open to the light; the lower berth is shaded and has its own case below.
    state.agents[A].zoneId = 'far_bed';
    state.controls.ceiling_light = 0;
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBe(0);
    state.agents[B].emitter = 0.8;
    // The lower and the far bed lie 1.59 m apart.
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBeCloseTo(0.8 * (1 - Math.hypot(1.85 - 1.78, 2.86 - 1.27) / EMITTER_REACH_M), 12);
    // Next to the source almost all of it lands on the surface.
    state.agents[A].position = { x: 1.8, y: 0.45, z: 2.7 };
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBeCloseTo(0.8 * (1 - Math.hypot(0.05, 0.16) / EMITTER_REACH_M), 12);
    // The shared lamp outranks a faint pool; an own emitter counts like any other.
    state.controls.ceiling_light = 0.5;
    state.agents[B].emitter = 0.3;
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBe(0.5);
    state.agents[A].emitter = 0.6;
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBe(0.6);
  });

  it('lets the lower berth lie in the shade of the upper one', () => {
    const { state } = rig();
    state.controls.ceiling_light = 0.5;
    expect(state.agents[A].zoneId).toBe('lower_bed');
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBeCloseTo(0.3, 3);
    state.agents[A].zoneId = 'far_bed';
    expect(perceivedLight(state, A, state.simulationTimeMs)).toBe(0.5);
  });
});

describe('private perception and bounded prompts', () => {
  it('keeps spatial and spectral resolutions distinct, including the human', () => {
    const { state, runtime } = rig();
    state.controls.ceiling_light = 0.63;
    state.agents[A].sound = { preset: 'hum', frequencyHz: 700, gain: 0.1, durationSec: 30, startedAtMs: 0, endsAtMs: 30_000 };
    state.agents[B].sound = { preset: 'pulse', frequencyHz: 249, gain: 0.1, durationSec: 30, startedAtMs: 0, endsAtMs: 30_000 };
    const spatial = buildObservation(state, A, { physical: disabled }), spectral = buildObservation(state, B, { physical: disabled });
    expect(spatial.world.ceilingLight).toBe(0.75);
    expect(spatial.others[0]).toMatchObject({ zone: 'far_bed', soundBand: null });
    expect(spatial.others[0].distanceM).toBeTypeOf('number');
    expect(spectral.world.ceilingLight).toBe(0.63);
    expect(spectral.others[0]).toMatchObject({ zone: 'far', soundBand: 'high' });
    expect(spectral.others[0]).not.toHaveProperty('distanceM');
    expect(spatial.others.find((actor) => actor.kind === 'human')?.actorId).toBe(HUMAN_ACTOR_ID);
    expect(spatial.others.some((actor) => actor.actorId === A)).toBe(false);
    runtime.dispose();
  });
  it('never leaks foreign memory, rules or preferences into observations or messages', () => {
    const { state, runtime } = rig();
    state.agents[B].profile.memory.push({ seq: 1, simulationTimeMs: 0, text: 'FOREIGN_SECRET_SENTINEL' });
    state.agents[B].profile.rules.push({ ...rule('FOREIGN_RULE_SENTINEL', 0.123456), then: { preferences: { novelty: 0.123456 } } });
    state.agents[B].profile.preferences.contact = 0.987654;
    const observation = buildObservation(state, A, { physical: disabled });
    const text = JSON.stringify([observation, buildMessages(observation, { reduced: false })]);
    expect(text).not.toContain('FOREIGN_SECRET_SENTINEL');
    expect(text).not.toContain('FOREIGN_RULE_SENTINEL');
    expect(text).not.toContain('0.987654');
    expect(text).not.toContain('0.123456');
    runtime.dispose();
  });
  it('includes only other actors control changes after the last observed sequence', () => {
    const { state, host, events, runtime } = rig();
    // The visitor starts out of reach of the door, then stands at its handle.
    state.human.position = { x: 0.1, y: 0, z: 0.9 };
    const first = host.submit(HUMAN_ACTOR_ID, { action: 'SET_DOOR', target: 'door', value: 1 }, { }).event;
    state.human.position = { x: 0.71, y: 0, z: 0.04 };
    const next = host.submit(HUMAN_ACTOR_ID, { action: 'SET_DOOR', target: 'door', value: 1 }, { }).event;
    expect(first.status).toBe('rejected');
    expect(next.status).toBe('accepted');
    expect(buildObservation(state, A, { physical: disabled, events, sinceSeq: first.seq }).changes).toEqual([{ seq: next.seq, by: HUMAN_ACTOR_ID, target: 'door', before: 0, after: 1, agoSec: 0 }]);
    expect(buildObservation(state, A, { physical: disabled, events, sinceSeq: next.seq }).changes).toEqual([]);
    runtime.dispose();
  });
  it('strips physical aggregates without altering the input', () => {
    const { state, runtime } = rig();
    const observation = buildObservation(state, A, { physical: { status: 'enabled', source: 'desktop-simulated', movementBand: 'large', stillnessSec: 0, mic: { status: 'unavailable', reason: 'No mic.' } } });
    expect(stripPhysical(observation).physical.status).toBe('disabled');
    expect(observation.physical.status).toBe('enabled');
    runtime.dispose();
  });
  it('bounds a full context and repair to 2048 estimated tokens without mutating its observation', () => {
    const { state, runtime } = rig();
    for (let i = 0; i < LIMITS.memoryNotes; i += 1) state.agents[A].profile.memory.push({ seq: i, simulationTimeMs: 0, text: 'x'.repeat(240) });
    state.agents[A].profile.rules = Array.from({ length: 8 }, (_, i) => rule(`rule-${i}`, 0.1));
    const observation = buildObservation(state, A, { physical: disabled });
    observation.changes = Array.from({ length: 12 }, (_, seq) => ({ seq, by: B, target: 'ceiling_light', before: 0.1234567, after: 0.7654321, agoSec: 123.456 }));
    const messages = buildMessages(observation, { reduced: false, repair: { raw: 'invalid '.repeat(400), error: 'wrong '.repeat(200) } });
    expect(estimateTokens(messages)).toBeLessThanOrEqual(2048);
    expect(observation.profile.memory).toHaveLength(8);
    expect(observation.changes).toHaveLength(12);
    expect(messages.map((message) => message.role)).toEqual(['system', 'user']);
    runtime.dispose();
  });
  it('offers reduced schema without composition or rule examples', () => {
    const { state, runtime } = rig(), observation = buildObservation(state, A, { physical: disabled });
    const messages = buildMessages(observation, { reduced: true });
    const schema = messages[1].content.split('Output schema')[1];
    expect(schema).not.toContain('composition');
    expect(schema).not.toContain('rules');
    runtime.dispose();
  });
  it('gives visitors neutral named-zone perception and resolves coarse spectral thresholds', () => {
    const { state, runtime } = rig();
    state.agents['VISITOR//01'] = { ...structuredClone(state.agents[B]), actorId: 'VISITOR//01', kind: 'visitor', perception: 'neutral', zoneId: 'entrance_zone', position: { x: 0.8, y: 0, z: 0.3 } };
    state.controls.ceiling_light = 0.63;
    state.agents[A].sound = { preset: 'hum', frequencyHz: 250, gain: 0.08, durationSec: 30, startedAtMs: 0, endsAtMs: 30_000 };
    const neutral = buildObservation(state, 'VISITOR//01', { physical: disabled });
    expect(neutral.world.ceilingLight).toBe(0.63);
    expect(neutral.others.find((other) => other.actorId === A)).toMatchObject({ zone: 'lower_bed', soundBand: 'mid' });
    expect(neutral.others.find((other) => other.actorId === A)).not.toHaveProperty('distanceM');
    state.agents[A].zoneId = state.agents[B].zoneId;
    expect(buildObservation(state, B, { physical: disabled }).others.find((other) => other.actorId === A)?.zone).toBe('same-surface');
    state.agents[A].zoneId = 'floor_zone_03';
    state.agents[A].position = { ...state.agents[B].position, z: state.agents[B].position.z - 0.6 };
    expect(buildObservation(state, B, { physical: disabled }).others.find((other) => other.actorId === A)?.zone).toBe('near');
    runtime.dispose();
  });
});

describe('strict cognitive parsing', () => {
  it.each(['{"waitSec":20}', '```json\n{"preferences":{"illumination":0.6},"memory":"A new level.","waitSec":40}\n```'])('accepts a bounded revision: %s', (text) => {
    expect(parseRevision(text, false).ok).toBe(true);
  });
  it.each(['not JSON', '{"waitSec":', '{"waitSec":1}', '{"waitSec":20,"unexpected":true}', '{"waitSec":20,"preferences":{"form":2}}', '{"waitSec":20,"preferences":{"form":1e999}}', '{"action":"SET_LIGHT","waitSec":20}'])('rejects malformed or out-of-vocabulary output: %s', (text) => {
    expect(parseRevision(text, false).ok).toBe(false);
  });
  it('reports readable issue paths and rejects full-schema fields in reduced mode', () => {
    expect(parseRevision('{"preferences":{"form":2},"waitSec":20}', false)).toMatchObject({ ok: false, error: expect.stringContaining('preferences.form') });
    expect(parseRevision('{"rules":[],"waitSec":20}', true).ok).toBe(false);
  });
});

describe('applying a revision', () => {
  it('accepts a keep-everything answer with empty memory and note and changes nothing', () => {
    // Seen live: a model asked for the strict schema fills every key, with empty strings.
    const { host, state, events } = rig();
    const before = structuredClone(state.agents[A].profile);
    const result = host.applyRevision(A, { preferences: {}, rules: [], composition: null, invite: false, memory: '', note: '', waitSec: 60 }, {});
    expect(result.status).toBe('accepted');
    expect(state.agents[A].profile).toEqual(before);
    expect(events.some((event) => event.action === 'UPDATE_MEMORY'), 'no memory event for an empty note').toBe(false);
  });
});

describe('seeded procedural cognition', () => {
  it('is byte-identical for the same seed and cycles light, spatial, body, WAIT', () => {
    // RESIDENT//02 keeps its distance, so its cycle is never cut short by asking a guest in.
    const { state, runtime } = rig(), observation = buildObservation(state, B, { physical: disabled });
    const sequence = Array.from({ length: 8 }, (_, step) => proceduralRevision(observation, 57, step));
    expect(JSON.stringify(sequence)).toBe(JSON.stringify(Array.from({ length: 8 }, (_, step) => proceduralRevision(observation, 57, step))));
    expect(sequence[0].composition?.light).toBeDefined();
    expect(sequence[1].composition?.spatial?.anchor).toBeTypeOf('string');
    expect(sequence[2].preferences?.form).toBeGreaterThanOrEqual(0);
    expect(sequence[2].preferences?.form).toBeLessThanOrEqual(1);
    // The fourth step follows what the room shows: at most one preference, moved by that body's own sign.
    expect(sequence[3].waitSec).toBe(36);
    expect(sequence[3].composition ?? null).toBeNull();
    expect(Object.keys(sequence[3].preferences ?? {}).length).toBeLessThanOrEqual(1);
    expect(sequence.every((revision) => parseRevision(JSON.stringify(revision), false).ok)).toBe(true);
    expect(proceduralStartMs(A, 1000)).toBe(3000);
    expect(proceduralStartMs(B, 1000)).toBe(21_000);
    runtime.dispose();
  });
  it('asks a guest in while it wants company, and stops after two guests were shown out', () => {
    const { state, runtime } = rig(), social = buildObservation(state, A, { physical: disabled }), distant = buildObservation(state, B, { physical: disabled });
    const cycle = (observation: typeof social): CognitiveRevision[] => Array.from({ length: 48 }, (_, step) => proceduralRevision(observation, 57, step));
    expect(cycle(social).some((revision) => revision.invite)).toBe(true);
    expect(cycle(social).filter((revision) => revision.invite).length, 'an invitation is occasional, not every turn').toBeLessThan(24);
    // A body that keeps its distance never asks, and nobody asks while a guest is there.
    expect(cycle(distant).some((revision) => revision.invite)).toBe(false);
    const hosting = { ...social, others: social.others.map((other) => other.kind === 'resident' ? { ...other, kind: 'visitor' as const } : other) };
    expect(hosting.others.some((other) => other.kind === 'visitor')).toBe(true);
    expect(cycle(hosting).some((revision) => revision.invite)).toBe(false);
    // Twice shown out by the resident it lives with: remembered, and it stops asking.
    const shownOut = { ...social, profile: { ...social.profile, memory: ['VISITOR//01, my guest, was asked to leave by RESIDENT//02 at 236 s', 'VISITOR//02, my guest, was asked to leave by RESIDENT//02 at 380 s'] } };
    expect(cycle(shownOut).some((revision) => revision.invite)).toBe(false);
    runtime.dispose();
  });
});
