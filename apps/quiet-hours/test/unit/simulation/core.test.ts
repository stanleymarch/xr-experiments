import { describe, expect, it } from 'vitest';
import type { ActionCommand, ActionContext, AgentState, CognitiveRevision, WorldEvent, WorldState } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../../src/simulation/types.js';
import { ANCHORS, ZONES, ceilingY } from '../../../src/environment/room-layout.js';
import { createInitialState, computeExtents, defaultPreferences } from '../../../src/simulation/state.js';
import { applyAction, applyRevision, listAffordances } from '../../../src/simulation/apply-action.js';
import { advanceWorld, sampleActorPosition } from '../../../src/simulation/advance.js';
import { actorCanReach, bodyFits, findFreeSpot, humanCanReach, isValidPropPosition, planPath, pointSegmentDistanceXZ, zoneOccupancy } from '../../../src/simulation/spatial.js';
import { commitMemory } from '../../../src/simulation/memory.js';
import { WorldEventSchema, WorldStateSchema } from '../../../src/simulation/schemas.js';

const A = 'RESIDENT//01', B = 'RESIDENT//02';
const ctx: ActionContext = { mode: 'C', layer: 'behaviour' };
function room(): WorldState {
  const state = createInitialState();
  // The shipped room starts lit with the curtain open; these cases begin from a dim, drawn room.
  state.controls.ceiling_light = 0.6;
  state.controls.curtain = 0;
  applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
  state.human.position = { x: 0.15, y: 0, z: 0.12 };
  return state;
}
function act(state: WorldState, command: ActionCommand, actorId = A, context = ctx) {
  return applyAction(state, actorId, command, context);
}
function arrive(state: WorldState, actorId: string): WorldEvent[] {
  const motion = state.agents[actorId].motion!;
  const events: WorldEvent[] = [];
  advanceWorld(state, motion.startTimeMs + motion.durationMs, { onDerived: (event) => events.push(event) });
  return events;
}

/** A guest that waited outside for room comes in by itself: the clock derives its first step. */
function enter(state: WorldState): void {
  advanceWorld(state, state.simulationTimeMs + 1);
}

function atEntrance(state: WorldState, actorId = B): void {
  expect(act(state, { action: 'MOVE', target: 'entrance_zone' }, actorId).status).toBe('accepted');
  arrive(state, actorId);
}
function rejectedWorld(state: WorldState): unknown {
  const copy = structuredClone(state);
  copy.nextSeq = 0;
  for (const actor of Object.values(copy.agents)) actor.recentOutcomes = [];
  return copy;
}

describe('state and memory', () => {
  it('creates independent neutral, schema-valid worlds and scales each embodiment', () => {
    const one = createInitialState(), two = createInitialState();
    one.controls.door = 1;
    expect(two.controls.door).toBe(0);
    expect(WorldStateSchema.safeParse(two).success).toBe(true);
    expect(Object.values(defaultPreferences())).toEqual(Array(8).fill(0.5));
    expect(computeExtents(A, 1, 'compact')).toEqual({ x: 0.46, y: 1.58, z: 0.34 });
    const extended = computeExtents(A, 1.4, 'extended');
    expect(extended.x * extended.y * extended.z).toBeCloseTo(0.46 * 1.58 * 0.34 * 1.4 ** 3);
    expect(computeExtents('VISITOR//01', 1, 'porous')).toEqual({ x: 0.42 * 0.9, y: 1.45 * 1.1, z: 0.3 * 0.9 });
  });
  it('retains the last eight notes, evicting FIFO by sequence', () => {
    const actor = room().agents[A];
    for (let seq = 0; seq < 8; seq += 1) commitMemory(actor, `note ${seq}`, seq, seq * 1000);
    const result = commitMemory(actor, 'next', 8, 8000);
    expect(result.evicted?.text).toBe('note 0');
    expect(actor.profile.memory.map((note) => note.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('command protocol and rejection isolation', () => {
  it.each([
    [{ action: 'UNRECOGNIZED' }, 'UNKNOWN_ACTION'],
    [{ action: 'MOVE', target: 'outside' }, 'UNKNOWN_TARGET'],
    [{ action: 'MOVE', target: 'unknown' }, 'UNKNOWN_TARGET'],
    [{ action: 'OCCUPY', target: 'entrance_zone' }, 'UNKNOWN_TARGET'],
    [{ action: 'SET_LIGHT', target: 'door', value: 0.9 }, 'UNKNOWN_TARGET'],
    [{ action: 'SET_LIGHT', target: 'ceiling_light', value: Number.NaN }, 'MALFORMED_VALUE'],
    [{ action: 'SET_LIGHT', target: 'ceiling_light', value: Infinity }, 'MALFORMED_VALUE'],
    [{ action: 'RESIZE_BODY', value: 1.5 }, 'MALFORMED_VALUE'],
    [{ action: 'RECONFIGURE_BODY', value: 'human' }, 'MALFORMED_VALUE'],
    [{ action: 'WAIT', waitSec: -1 }, 'MALFORMED_VALUE'],
    [{ action: 'WAIT', waitSec: 121 }, 'MALFORMED_VALUE'],
    [{ action: 'UPDATE_PREFERENCE', target: 'personality', value: 0.1 }, 'UNKNOWN_TARGET'],
    [{ action: 'UPDATE_PREFERENCE', target: 'space', value: 2 }, 'MALFORMED_VALUE'],
    [{ action: 'UPDATE_MEMORY', value: '' }, 'MALFORMED_VALUE'],
    [{ action: 'PLAY_SOUND', target: B, value: { preset: 'hum', gain: 0.1, frequencyHz: 220, durationSec: 2 } }, 'NOT_SELF'],
    [{ action: 'PLAY_SOUND', target: A, value: { preset: 'hum', gain: 0.2, frequencyHz: 220, durationSec: 2 } }, 'MALFORMED_VALUE'],
  ])('rejects malformed or unknown command %j without touching resources', (command, reason) => {
    const state = room(), before = rejectedWorld(state), sequence = state.nextSeq;
    const result = act(state, command as ActionCommand);
    expect(result.status).toBe('rejected');
    expect(result.event.reasonCode).toBe(reason);
    expect(result.derived).toBeUndefined();
    expect(result.event.changes.map((change) => change.kind)).toEqual(['outcome']);
    expect(state.nextSeq).toBe(sequence + 1);
    expect(rejectedWorld(state)).toEqual(before);
    expect(WorldEventSchema.safeParse(result.event).success).toBe(true);
  });
  it('isolates mode B human intervention but allows WAIT and beginning', () => {
    const state = createInitialState(), context: ActionContext = { mode: 'B', layer: 'human' };
    expect(act(state, { action: 'BEGIN_COHABITATION' }, HUMAN_ACTOR_ID, context).status).toBe('accepted');
    expect(act(state, { action: 'SET_DOOR', target: 'door', value: 1 }, HUMAN_ACTOR_ID, context).event.reasonCode).toBe('HUMAN_INTERVENTION_DISABLED');
    const due = state.agents[A].nextDueMs;
    expect(act(state, { action: 'WAIT', waitSec: 10 }, HUMAN_ACTOR_ID, context).status).toBe('accepted');
    expect(state.agents[A].nextDueMs).toBe(due);
  });
  it('records context, bounded outcomes and simulation-assigned time/sequence', () => {
    const state = room();
    for (let index = 0; index < 9; index += 1) act(state, { action: 'WAIT', waitSec: index }, A, { ...ctx, motive: 'drive:stability', decisionId: 'decision', baseRevision: 0, provenance: { provider: 'procedural-baseline' } });
    expect(state.agents[A].recentOutcomes).toHaveLength(6);
    expect(state.agents[A].nextDueMs).toBe(8000);
    expect(state.revision).toBe(10);
    expect(state.acceptedOperations).toBe(1);
    const outcome = state.agents[A].recentOutcomes.at(-1)!;
    expect(outcome).toMatchObject({ seq: state.nextSeq - 1, simulationTimeMs: 0, layer: 'behaviour', status: 'accepted' });
    expect(act(state, { action: 'WAIT', waitSec: 2 }, 'VISITOR//99').event.reasonCode).toBe('UNKNOWN_ACTOR');
  });
});

describe('spatial planning and common reach', () => {
  it('enforces slope, solid furniture, walls, body overlap and lower-berth clearance', () => {
    const state = room();
    expect(bodyFits(state, { actorId: A, zoneId: 'cabinet_zone', position: { x: 0.25, y: 0, z: 0.6 } }, state.agents[A].body.extents)).toBe('OUT_OF_BOUNDS');
    expect(bodyFits(state, { actorId: A, zoneId: 'entrance_zone', position: { x: -0.2, y: 0, z: 0.5 } }, state.agents[A].body.extents)).toBe('OUT_OF_BOUNDS');
    expect(bodyFits(state, { actorId: A, zoneId: 'upper_bed', position: { x: 2.0, y: 1.9, z: 1 } }, state.agents[A].body.extents)).toBe('OUT_OF_BOUNDS');
    expect(bodyFits(state, { actorId: A, zoneId: 'lower_bed', position: state.agents[A].position }, { x: 0.36, y: 1, z: 0.5 })).toBe('OUT_OF_BOUNDS');
    expect(bodyFits(state, { actorId: A, zoneId: 'far_bed', position: state.agents[B].position }, state.agents[A].body.extents)).toBe('OCCUPIED');
  });
  it('blocks the ladder at scale 1.4 but accepts base scale and samples on its path', () => {
    const state = room();
    expect(act(state, { action: 'RESIZE_BODY', value: 1.4 }).status).toBe('accepted');
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }).event.reasonCode).toBe('PATH_BLOCKED');
    expect(act(state, { action: 'RESIZE_BODY', value: 1 }).status).toBe('accepted');
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }).status).toBe('accepted');
    const motion = state.agents[A].motion!;
    expect(state.agents[A].zoneId).toBe('lower_bed');
    expect(state.agents[A].reservation).toBe('upper_bed');
    expect(sampleActorPosition(state, A, motion.startTimeMs)).toEqual(motion.from);
    expect(sampleActorPosition(state, A, motion.startTimeMs + motion.durationMs)).toEqual(motion.to);
    const mid = sampleActorPosition(state, A, motion.startTimeMs + motion.durationMs / 2);
    expect(motion.path.some((point, index) => index > 0 && pointSegmentDistanceXZ(mid, motion.path[index - 1], point) < 1e-8)).toBe(true);
    const revision = state.revision, end = motion.startTimeMs + motion.durationMs;
    const derived = arrive(state, A);
    expect(derived[0].simulationTimeMs).toBe(end);
    expect(state.revision).toBe(revision);
    expect(state.agents[A]).toMatchObject({ zoneId: 'upper_bed', reservation: null, motion: null, position: motion.to });
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }, B).event.reasonCode).toBe('CAPACITY');
  });
  it('serializes transit and rejects routes crossing the human safety radius', () => {
    const state = room();
    expect(act(state, { action: 'MOVE', target: 'floor_zone_01' }).status).toBe('accepted');
    expect(act(state, { action: 'MOVE', target: 'floor_zone_02' }, B).event.reasonCode).toBe('BUSY');
    arrive(state, A);
    state.human.position = { x: 0.93, y: 0, z: 0.7 };
    expect(act(state, { action: 'MOVE', target: 'entrance_zone' }).event.reasonCode).toBe('PATH_BLOCKED');
  });
  it('uses head-free spots and reports reservations and reachable anchors', () => {
    const state = room();
    expect(findFreeSpot(state, 'upper_bed', state.agents[A].body.extents, A)).not.toBeNull();
    expect(actorCanReach(state, B, ANCHORS.find((anchor) => anchor.control === 'window')!.position)).toBe(true);
    expect(actorCanReach(state, B, ANCHORS[0].position)).toBe(false);
    expect(humanCanReach(state, { x: 0.95, y: 1.5, z: 0.2 }, ANCHORS[0].position)).toBe(true);
    expect(humanCanReach(state, { x: 0.1, y: 1, z: 0.1 }, { x: 0.1, y: 1, z: 1.2 })).toBe(false);
    const entries = listAffordances(state, B);
    expect(entries.find((item) => item.action === 'SET_LIGHT')).toMatchObject({ status: 'unavailable', reason: 'OUT_OF_REACH' });
    expect(entries.find((item) => item.action === 'SET_WINDOW')).toMatchObject({ status: 'available' });
    expect(act(state, { action: 'MOVE', target: 'entrance_zone' }, B).status).toBe('accepted');
    expect(zoneOccupancy(state, 'entrance_zone').reservations).toContain(B);
  });
});

describe('shared light and controls', () => {
  it('requires agent and human reach, rate-limits all actors, and closes the laptop screen with its lid', () => {
    const state = room();
    expect(act(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0.8 }, B).event.reasonCode).toBe('OUT_OF_REACH');
    atEntrance(state);
    expect(act(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0.8 }, B).status).toBe('accepted');
    expect(act(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0.1 }, B).event.reasonCode).toBe('RATE_LIMITED');
    advanceWorld(state, state.simulationTimeMs + 2000);
    expect(act(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0 }, HUMAN_ACTOR_ID, { mode: 'C', layer: 'human' }).event.reasonCode).toBe('OUT_OF_REACH');
    expect(act(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0 }, HUMAN_ACTOR_ID, { mode: 'C', layer: 'human', humanOrigin: { x: 0.95, y: 1.5, z: 0.2 } }).status).toBe('accepted');
    expect(state.controls.ceiling_light).toBe(0);
    expect(state.controlHistory.filter((item) => item.target === 'ceiling_light')).toHaveLength(2);
    expect(act(state, { action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: 0.4 }).status).toBe('accepted');
    expect(act(state, { action: 'SET_LOCAL_LIGHT', target: 'laptop_screen', value: 0.8 }).status).toBe('accepted');
    const lid = act(state, { action: 'SET_LAPTOP', target: 'laptop', value: 0 });
    expect(lid.status).toBe('accepted');
    expect(state.controls.laptop_screen).toBe(0);
    expect(lid.event.changes.filter((change) => change.kind === 'control')).toHaveLength(2);
    expect(act(state, { action: 'SET_WINDOW', target: 'window', value: 1 }, B).event.reasonCode).toBe('OUT_OF_REACH');
    expect(act(state, { action: 'SET_CURTAIN', target: 'curtain', value: 1 }, B).event.reasonCode).toBe('OUT_OF_REACH');
  });
});

describe('objects, visitors and sound lifecycle', () => {
  it('places each object kind, permits shared moving and only owner removal', () => {
    const state = room();
    for (const kind of ['token', 'cloth', 'container'] as const) {
      expect(act(state, { action: 'PLACE_OBJECT', target: 'lower_bed', value: { kind } }).status).toBe('accepted');
    }
    expect(Object.keys(state.props)).toEqual(['prop-0001', 'prop-0002', 'prop-0003']);
    const prop = state.props['prop-0001'];
    const target = { x: 1.45, y: prop.size / 2 + 0.45, z: 1.9 };
    expect(isValidPropPosition(state, target, prop.size, prop.id)).toBe(true);
    expect(act(state, { action: 'MOVE_OBJECT', target: prop.id, value: { position: target } }).status).toBe('accepted');
    expect(prop.position).toEqual(target);
    expect(act(state, { action: 'REMOVE_OWN_OBJECT', target: prop.id }, B).event.reasonCode).toBe('NOT_OWNER');
    expect(act(state, { action: 'REMOVE_OWN_OBJECT', target: prop.id }).status).toBe('accepted');
    expect(state.props[prop.id]).toBeUndefined();
    expect(isValidPropPosition(state, { x: 0.25, y: 0.03, z: 0.6 }, 0.06)).toBe(false);
    expect(isValidPropPosition(state, { x: -0.1, y: 0.03, z: 0.2 }, 0.06)).toBe(false);
    expect(isValidPropPosition(state, { x: 2.2, y: ceilingY(2.2, 1) + 0.1, z: 1 }, 0.06)).toBe(false);
  });
  it('enforces twelve props without consuming ids on rejection', () => {
    const state = room();
    // Populate through the executor on a large bed, moving the reach origin
    // with each placement as a real human hand would.
    for (let index = 0; index < 12; index += 1) {
      const result = act(state, { action: 'PLACE_OBJECT', target: 'upper_bed', value: { kind: 'token' } }, HUMAN_ACTOR_ID, { mode: 'C', layer: 'human', humanOrigin: { x: 1.7, y: 1.65, z: 1.3 } });
      expect(result.status).toBe('accepted');
    }
    expect(act(state, { action: 'PLACE_OBJECT', target: 'lower_bed', value: { kind: 'token' } }).event.reasonCode).toBe('LIMIT_PROPS');
    expect(state.counters.prop).toBe(12);
  });
  it('opens apertures from their authored approaches', () => {
    const state = room();
    expect(act(state, { action: 'SET_WINDOW', target: 'window', value: 1 }, B).status).toBe('accepted');
    expect(act(state, { action: 'SET_CURTAIN', target: 'curtain', value: 1 }, B).status).toBe('accepted');
    expect(state.controls).toMatchObject({ window: 1, curtain: 1 });
    expect(act(state, { action: 'SET_CURTAIN', target: 'curtain', value: 0.999 }, B).event.reasonCode).toBe('NO_CHANGE');
  });
  it('invites neutral visitors, preserves requests and caps concurrent guests at two', () => {
    const state = room();
    atEntrance(state);
    expect(act(state, { action: 'INVITE_VISITOR' }, B).event.reasonCode).toBe('DOOR_CLOSED');
    expect(act(state, { action: 'SET_DOOR', target: 'door', value: 1 }, B).status).toBe('accepted');
    expect(act(state, { action: 'INVITE_INTENT' }, B).status).toBe('accepted');
    const invitation = act(state, { action: 'INVITE_VISITOR' }, B);
    expect(invitation.status).toBe('accepted');
    // The doorway holds one body: the guest waits outside until the inviter has made room, then comes in by itself.
    expect(state.agents['VISITOR//01']).toMatchObject({ zoneId: 'outside', reservation: null, motion: null, perception: 'neutral', invitedBy: B, body: { scale: 1, form: 'compact', extents: { x: 0.42, y: 1.45, z: 0.3 } } });
    expect(state.agents['VISITOR//01'].profile.preferences).toEqual(defaultPreferences());
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }, B).status).toBe('accepted');
    arrive(state, B);
    enter(state);
    expect(state.agents['VISITOR//01']).toMatchObject({ motion: { kind: 'INVITE_VISITOR' }, reservation: 'entrance_zone' });
    arrive(state, 'VISITOR//01');
    expect(state.agents['VISITOR//01'].zoneId).toBe('entrance_zone');
    const before = structuredClone(state.agents['VISITOR//01']);
    expect(act(state, { action: 'REQUEST_VISITOR_LEAVE', target: 'VISITOR//01' }, HUMAN_ACTOR_ID, { mode: 'C', layer: 'human' }).status).toBe('accepted');
    expect(state.agents['VISITOR//01']).toEqual({ ...before, leaveRequestedBy: HUMAN_ACTOR_ID });
    // The guest goes up the aisle once the inviter has left it; back at the door, the inviter makes room for a second guest the same way.
    expect(act(state, { action: 'MOVE', target: 'window_zone' }, 'VISITOR//01').status).toBe('accepted');
    arrive(state, 'VISITOR//01');
    expect(act(state, { action: 'MOVE', target: 'entrance_zone' }, B).status).toBe('accepted');
    arrive(state, B);
    expect(act(state, { action: 'INVITE_VISITOR' }, B).status).toBe('accepted');
    expect(state.agents['VISITOR//02']).toMatchObject({ zoneId: 'outside', motion: null });
    expect(act(state, { action: 'INVITE_VISITOR' }, B).event.reasonCode).toBe('LIMIT_VISITORS');
  });
  it('completes visitor LEAVE chains at exact times and releases owned props/sound', () => {
    const state = room();
    atEntrance(state);
    act(state, { action: 'SET_DOOR', target: 'door', value: 1 }, B);
    act(state, { action: 'INVITE_VISITOR' }, B);
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }, B).status).toBe('accepted');
    arrive(state, B);
    enter(state);
    arrive(state, 'VISITOR//01');
    // The inviter leaves the aisle to its guest.
    expect(act(state, { action: 'MOVE', target: 'floor_zone_01' }, 'VISITOR//01').status).toBe('accepted');
    arrive(state, 'VISITOR//01');
    expect(act(state, { action: 'PLACE_OBJECT', target: 'floor_zone_01', value: { kind: 'token' } }, 'VISITOR//01').status).toBe('accepted');
    expect(act(state, { action: 'PLAY_SOUND', target: 'VISITOR//01', value: { preset: 'hum', gain: 0.1, frequencyHz: 220, durationSec: 30 } }, 'VISITOR//01').status).toBe('accepted');
    expect(act(state, { action: 'LEAVE' }, 'VISITOR//01').status).toBe('accepted');
    const events: WorldEvent[] = [];
    advanceWorld(state, state.simulationTimeMs + 60000, { onDerived: (event) => events.push(event) });
    const removal = events.find((event) => event.changes.some((change) => change.kind === 'actorRemove'));
    expect(removal?.action).toBe('LEAVE');
    expect(removal?.changes.map((change) => change.kind)).toEqual(['actorZone', 'actorRemove', 'propRemove', 'actorSound']);
    expect(events.find((event) => event.action === 'STOP_SOUND')).toBeUndefined();
  });
  it('replaces, modulates, explicitly stops and expires sound even without a subscriber', () => {
    const state = room();
    for (const preset of ['hum', 'pulse', 'rustle'] as const) expect(act(state, { action: 'PLAY_SOUND', target: A, value: { preset, gain: 0.1, frequencyHz: 300, durationSec: 2 } }).status).toBe('accepted');
    advanceWorld(state, 500);
    expect(act(state, { action: 'MODULATE_SOUND', target: A, value: { gain: 0.08, frequencyHz: 400 } }).status).toBe('accepted');
    expect(state.agents[A].sound?.endsAtMs).toBe(2500);
    advanceWorld(state, 3000);
    expect(state.agents[A].sound).toBeNull();
    expect(act(state, { action: 'STOP_SOUND', target: A }).event.reasonCode).toBe('NO_CHANGE');
    act(state, { action: 'PLAY_SOUND', target: A, value: { preset: 'hum', gain: 0.1, frequencyHz: 300, durationSec: 2 } });
    expect(act(state, { action: 'STOP_SOUND', target: A }).status).toBe('accepted');
    act(state, { action: 'PLAY_SOUND', target: B, value: { preset: 'pulse', gain: 0.1, frequencyHz: 300, durationSec: 1 } }, B);
    const events: WorldEvent[] = [];
    advanceWorld(state, 6000, { onDerived: (event) => events.push(event) });
    expect(events.find((event) => event.action === 'STOP_SOUND')?.simulationTimeMs).toBe(4000);
  });
  it('records a door-closing cancellation separately and releases reservations', () => {
    const state = room();
    atEntrance(state);
    act(state, { action: 'SET_DOOR', target: 'door', value: 1 }, B);
    act(state, { action: 'INVITE_VISITOR' }, B);
    // The inviter steps aside, the guest starts in, and is under way when the door is shut.
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }, B).status).toBe('accepted');
    arrive(state, B);
    enter(state);
    const pending = structuredClone(state.agents['VISITOR//01'].motion), rejectedSeq = state.nextSeq;
    const rejected = act(state, { action: 'SET_DOOR', target: 'door', value: -0.1 }, B);
    expect(rejected.status).toBe('rejected');
    expect(rejected.derived).toBeUndefined();
    expect(state.nextSeq).toBe(rejectedSeq + 1);
    expect(state.agents['VISITOR//01'].motion).toEqual(pending);
    const commandSeq = state.nextSeq;
    const result = act(state, { action: 'SET_DOOR', target: 'door', value: 0 }, HUMAN_ACTOR_ID, { mode: 'C', layer: 'human', humanOrigin: { x: 0.95, y: 1.5, z: 0.2 } });
    // The room answers first (the leaf dragging off the wood), then the visitor's route is cut, then it is released.
    expect(result.derived?.map((event) => [event.action, event.causeSeq])).toEqual([
      ['ACOUSTIC_EVENT', result.event.seq], ['BUNK_CONTACT', result.event.seq], ['BED_VIBRATION', result.event.seq], ['ACOUSTIC_EVENT', result.event.seq], ['MOVE', result.event.seq], ['LEAVE', result.event.seq],
    ]);
    expect(result.derived?.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6].map((offset) => result.event.seq + offset));
    expect(result.derived?.find((event) => event.action === 'MOVE')).toMatchObject({ derived: true, simulationTimeMs: state.simulationTimeMs });
    expect(result.event.seq).toBe(commandSeq);
    expect(state.nextSeq).toBe(commandSeq + 7);
    expect(state.agents['VISITOR//01']).toBeUndefined();
    expect(zoneOccupancy(state, 'entrance_zone').reservations).toEqual([]);
  });
});

describe('atomic cognitive profiles', () => {
  it('rolls back earlier preferences if a composition audience is invalid', () => {
    const state = room(), before = rejectedWorld(state);
    const result = applyRevision(state, A, { preferences: { space: 0.9 }, composition: { audience: 'VISITOR//99', spatial: { principle: 'ring', anchor: 'lower_bed', count: 2 }, light: null, acoustic: null }, memory: 'must not be written', waitSec: 30 }, ctx);
    expect(result.status).toBe('rejected');
    expect(result.reasonCode).toBe('INVALID_DECISION');
    expect(result.reasonDetail).toContain('UNKNOWN_TARGET');
    expect(rejectedWorld(state)).toEqual(before);
    expect(result.events).toHaveLength(1);
  });
  it('commits grouped preferences, rules, composition, memory and invitation in order', () => {
    const state = room(), firstSeq = state.nextSeq;
    const revision: CognitiveRevision = {
      preferences: { illumination: 0.8, space: 0.2 }, rules: [{ when: { kind: 'always' }, then: { preferences: { form: 0.7 } } }],
      composition: { audience: B, spatial: { principle: 'axis', anchor: 'lower_bed', count: 2 }, light: null, acoustic: null },
      memory: 'The other form is near the window.', invite: true, waitSec: 30,
    };
    const result = applyRevision(state, A, revision, { ...ctx, raw: '{}', provenance: { provider: 'local', modelId: 'model', repairUsed: false } });
    expect(result.status).toBe('accepted');
    expect(result.events.map((event) => event.action)).toEqual(['UPDATE_PREFERENCE', 'UPDATE_PREFERENCE', 'SET_RULES', 'SET_COMPOSITION', 'UPDATE_MEMORY', 'INVITE_INTENT']);
    expect(new Set(result.events.map((event) => event.decisionId))).toEqual(new Set([`rev-${firstSeq}`]));
    expect(result.events.map((event) => event.seq)).toEqual(Array.from({ length: 6 }, (_, index) => firstSeq + index));
    expect(state.agents[A].profile.rules[0]).toMatchObject({ id: 'r-0001', origin: 'cognitive' });
    expect(state.agents[A].profile.composition).toMatchObject({ id: 'comp-0001', audience: B });
    expect(state.agents[A].profile.memory[0].text).toBe(revision.memory);
    expect(act(state, { action: 'SET_COMPOSITION', value: null }).status).toBe('accepted');
    expect(state.agents[A].profile.composition).toBeNull();
  });
  it('clears only acquired rules and evicts old cognitive rules without reusing ids', () => {
    const state = room();
    const rule = { when: { kind: 'always' }, then: { invite: true } };
    const add = (count: number, clear = false) => act(state, { action: 'SET_RULES', value: { rules: Array(count).fill(rule), clear } } as ActionCommand, A, { ...ctx, layer: 'cognitive' });
    expect(add(3).status).toBe('accepted');
    expect(add(3).status).toBe('accepted');
    expect(add(3).status).toBe('accepted');
    expect(state.agents[A].profile.rules.map((item) => item.id)).toEqual(['r-0002', 'r-0003', 'r-0004', 'r-0005', 'r-0006', 'r-0007', 'r-0008', 'r-0009']);
    expect(add(1, true).status).toBe('accepted');
    expect(state.agents[A].profile.rules[0].id).toBe('r-0010');
  });
  it('applies OCCUPY, resident LEAVE and each body form through typed changes', () => {
    const state = room();
    expect(act(state, { action: 'RECONFIGURE_BODY', value: 'porous' }).status).toBe('accepted');
    expect(act(state, { action: 'RECONFIGURE_BODY', value: 'extended' }).status).toBe('accepted');
    expect(act(state, { action: 'RECONFIGURE_BODY', value: 'compact' }).status).toBe('accepted');
    expect(act(state, { action: 'LEAVE' }).status).toBe('accepted');
    arrive(state, A);
    expect(state.agents[A].zoneId).toBe('floor_zone_01');
    expect(act(state, { action: 'OCCUPY', target: 'lower_bed' }).status).toBe('accepted');
    arrive(state, A);
    expect(state.agents[A].zoneId).toBe('lower_bed');
  });
});

describe('dynamic path invalidation and replay-only clock', () => {
  it('stops a body under way at the place it last rested when it changes shape mid-route, on record', () => {
    const state = room();
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }).status).toBe('accepted');
    const result = act(state, { action: 'RECONFIGURE_BODY', value: 'porous' });
    expect(result.status).toBe('accepted');
    expect(result.derived?.find((event) => event.actorId === A && event.action === 'MOVE')).toMatchObject({ action: 'MOVE', derived: true, simulationTimeMs: state.simulationTimeMs });
    expect(state.agents[A]).toMatchObject({ zoneId: 'lower_bed', motion: null, reservation: null, body: { form: 'porous' } });
  });
  it('advances replay time without synthesizing arrivals or sound expiry', () => {
    const state = room();
    act(state, { action: 'MOVE', target: 'upper_bed' });
    act(state, { action: 'PLAY_SOUND', target: B, value: { preset: 'pulse', gain: 0.1, frequencyHz: 220, durationSec: 1 } }, B);
    const motion = structuredClone(state.agents[A].motion);
    const sound = structuredClone(state.agents[B].sound);
    advanceWorld(state, 60000, { derive: false });
    expect(state.agents[A].motion).toEqual(motion);
    expect(state.agents[B].sound).toEqual(sound);
    advanceWorld(state, 1, { derive: false });
    expect(state.simulationTimeMs).toBe(60000);
  });
  it('refuses floor props inside the human safety radius and unsupported heights', () => {
    const state = room();
    state.human.position = { x: 0.93, y: 0, z: 1.5 };
    expect(isValidPropPosition(state, { x: 0.93, y: 0.03, z: 1.5 }, 0.06)).toBe(false);
    expect(isValidPropPosition(state, { x: 0.93, y: 0.3, z: 2 }, 0.06)).toBe(false);
  });
});

describe('complete route search and speed limits', () => {
  it('tries another berth approach when the shortest connector crosses the head radius', () => {
    const state = room();
    state.agents[A].position = { x: 1.9, y: 0.45, z: 1.9 };
    state.human.position = { x: 1.7, y: 0, z: 1.65 };
    const plan = planPath(state, A, 'upper_bed');
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.path).toContainEqual({ x: 1.5, y: 0.45, z: 1.95 });
  });
  it('does not exceed either component speed while sampling a mixed climb/walk path', () => {
    const state = room();
    expect(act(state, { action: 'MOVE', target: 'upper_bed' }).status).toBe('accepted');
    const motion = state.agents[A].motion!;
    const length = motion.cumulative[motion.cumulative.length - 1];
    for (let index = 1; index < motion.path.length; index += 1) {
      const time = motion.startTimeMs + (motion.cumulative[index - 1] + motion.cumulative[index]) / 2 / length * motion.durationMs;
      const a = sampleActorPosition(state, A, time), b = sampleActorPosition(state, A, time + 1);
      expect(Math.hypot(b.x - a.x, b.z - a.z) * 1000).toBeLessThanOrEqual(0.220001);
      expect(Math.abs(b.y - a.y) * 1000).toBeLessThanOrEqual(0.150001);
    }
  });
});

describe('partial declarative composition inputs', () => {
  it('accepts light-only and acoustic-only principles and normalizes omitted parts', () => {
    const state = room();
    expect(act(state, { action: 'SET_COMPOSITION', value: { audience: 'self', light: { principle: 'steady', level: 0.4, periodSec: 8, target: 'own_emitter' } } }).status).toBe('accepted');
    expect(state.agents[A].profile.composition).toMatchObject({ audience: 'self', spatial: null, acoustic: null, light: { principle: 'steady' } });
    expect(act(state, { action: 'SET_COMPOSITION', value: { audience: B, acoustic: { principle: 'call-response', gain: 0.08, frequencyHz: 220, periodSec: 4 } } }).status).toBe('accepted');
    expect(state.agents[A].profile.composition).toMatchObject({ audience: B, spatial: null, light: null, acoustic: { principle: 'call-response' } });
    expect(act(state, { action: 'SET_COMPOSITION', value: { audience: 'self' } }).event.reasonCode).toBe('MALFORMED_VALUE');
  });
});
