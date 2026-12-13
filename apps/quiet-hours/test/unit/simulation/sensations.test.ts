import { describe, expect, it } from 'vitest';
import { consequenceSpecs } from '../../../src/simulation/consequences.js';
import { buildObservation } from '../../../src/agents/observation.js';
import { applyAction } from '../../../src/simulation/apply-action.js';
import { advanceWorld } from '../../../src/simulation/advance.js';
import { PersistedObservationSchema, SensationSchema } from '../../../src/simulation/schemas.js';
import {
  BUNK_VIBRATION, bunkFrameContact, bunkSensations, bunkVibrationGain, doorContact, doorContactFrom, doorFrameGap, doorKnockGain,
} from '../../../src/simulation/sensations.js';
import { createInitialState } from '../../../src/simulation/state.js';
import type { ActionContext, WorldEvent, WorldState } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../../src/simulation/types.js';

const A = 'RESIDENT//01', B = 'RESIDENT//02';
const ctx: ActionContext = { mode: 'C', layer: 'behaviour' };
const disabled = { status: 'disabled', reason: 'no sensor' } as const;
const feel = (state: WorldState, actorId = A, events: WorldEvent[] = []) => buildObservation(state, actorId, { physical: disabled, events }).sensations;

/** A room with both inhabitants: RESIDENT//01 resting in `zoneId`, RESIDENT//02 arrived at the door. */
function room(zoneId: 'upper_bed' | 'lower_bed' | 'far_bed'): WorldState {
  const state = createInitialState();
  applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
  state.agents[A].zoneId = zoneId; state.agents[A].motion = null; state.agents[A].reservation = null;
  expect(applyAction(state, B, { action: 'MOVE', target: 'entrance_zone' }, ctx).status).toBe('accepted');
  const motion = state.agents[B].motion!;
  advanceWorld(state, motion.startTimeMs + motion.durationMs);
  return state;
}
function setDoor(state: WorldState, value: number) {
  const result = applyAction(state, B, { action: 'SET_DOOR', target: 'door', value }, ctx);
  expect(result.status, result.event.reasonCode ?? result.event.reasonDetail).toBe('accepted');
  return result;
}

describe('the door meeting the bunk frame', () => {
  it('touches the wood only at the end of the swing, where the geometry puts it', () => {
    const from = doorContactFrom();
    // Hinged beside the bunk, the leaf is clear of the frame for most of its swing and lands on it as the swing ends.
    expect(Number.isFinite(from)).toBe(true);
    expect(from).toBeGreaterThan(0.9);
    expect(from).toBeLessThan(1);
    expect(doorFrameGap(0)).toBeGreaterThan(0.2);
    expect(doorFrameGap(0.5)).toBeGreaterThan(0.05);
    expect(doorFrameGap(from)).toBeLessThanOrEqual(BUNK_VIBRATION.frameGiveM);
    expect(doorFrameGap(1)).toBeLessThanOrEqual(0);
    expect(bunkFrameContact()).toMatchObject({ y: 1.02 });
  });

  it('follows the swing: a full opening strikes, a partial one never reaches the wood, a release drags', () => {
    expect(doorContact(0, 1)).toEqual({ contact: true, level: 1 });
    expect(doorContact(0, 0.9)).toEqual({ contact: false, level: 0 });
    expect(doorContact(0.4, 0.85)).toEqual({ contact: false, level: 0 });
    // Still moving when it arrives: the shorter the remaining swing, the lighter the knock.
    const late = doorContact(0.9, 1);
    expect(late.contact).toBe(true);
    expect(late.level).toBeGreaterThan(0.4);
    expect(late.level).toBeLessThan(1);
    expect(doorContact(1, 0)).toEqual({ contact: true, level: 0.35 });
    expect(doorContact(1, 0.95)).toEqual({ contact: true, level: 0.35 });
    expect(bunkVibrationGain('upper_bed')).toBe(BUNK_VIBRATION.upperBerth);
    expect(bunkVibrationGain('lower_bed')).toBe(1);
    expect(bunkVibrationGain('far_bed')).toBe(0);
    expect(doorKnockGain(0.5, 'upper_bed')).toBe(0.5 * (1 + BUNK_VIBRATION.upperBerth));
    expect(doorKnockGain(0.5, null)).toBe(0.5);
  });

  it('reaches whoever rests on the bunk only when the leaf is on the wood, harder on the upper berth, and nobody else', () => {
    const state = room('upper_bed');
    expect(feel(state)).toBeUndefined();
    // A swing that stops short of the frame is felt by nobody.
    setDoor(state, 0.85);
    expect(feel(state)).toBeUndefined();
    expect(feel(state, A, state.agents[B] ? [] : [])).toBeUndefined();

    const opened = setDoor(state, 1), now = state.simulationTimeMs;
    // The swing was still moving when the leaf arrived: the less of it remained, the lighter the knock.
    const level = doorContact(0.85, 1).level;
    expect(level).toBeGreaterThan(0.4);
    expect(level).toBeLessThan(1);
    expect(bunkSensations(state, 'upper_bed', now)).toEqual([{ kind: 'vibration', source: 'door', level: Math.round(level * 1.5 * 1000) / 1000, ageSec: 0, seq: opened.event.seq, by: B }]);
    expect(bunkSensations(state, 'lower_bed', now)).toEqual([{ kind: 'vibration', source: 'door', level, ageSec: 0, seq: opened.event.seq, by: B }]);
    for (const zone of ['far_bed', 'entrance_zone', 'floor_zone_01', 'window_zone']) expect(bunkSensations(state, zone, now)).toBeUndefined();
    expect(feel(state)).toEqual([{ kind: 'vibration', source: 'door', level: Math.round(level * 1.5 * 1000) / 1000, ageSec: 0, seq: opened.event.seq, by: B }]);
    // The one who moved the door stands at the entrance: the change is in its `changes`, not in its body.
    expect(feel(state, B)).toBeUndefined();
  });

  it('fades to nothing within the decay time', () => {
    const state = room('lower_bed');
    setDoor(state, 1);
    const at = state.simulationTimeMs, decayMs = BUNK_VIBRATION.decaySec * 1000;
    expect(bunkSensations(state, 'lower_bed', at + decayMs / 2)?.[0].level).toBeCloseTo(0.5, 3);
    expect(bunkSensations(state, 'lower_bed', at + decayMs * 0.75)?.[0].level).toBeCloseTo(0.25, 3);
    expect(bunkSensations(state, 'lower_bed', at + decayMs)).toBeUndefined();
  });

  it('lists several contacts oldest first, keeping the newest up to the limit', () => {
    const state = room('lower_bed');
    for (let index = 0; index < LIMITS.sensations + 3; index++) {
      setDoor(state, index % 2 === 0 ? 1 : 0);
      advanceWorld(state, state.simulationTimeMs + 100);
    }
    const list = bunkSensations(state, 'lower_bed', state.simulationTimeMs)!;
    expect(list).toHaveLength(LIMITS.sensations);
    for (let index = 1; index < list.length; index += 1) expect(list[index].ageSec).toBeLessThan(list[index - 1].ageSec);
    for (let index = 1; index < list.length; index += 1) expect(list[index].seq).toBeGreaterThan(list[index - 1].seq);
  });

  it('carries a body settling on a berth through the same frame, from the event that caused it', () => {
    const state = room('upper_bed'), now = state.simulationTimeMs;
    const settle: WorldEvent = {
      seq: 400, causeSeq: 399, simulationTimeMs: now - 1000, actorId: B, layer: 'system', action: 'BED_VIBRATION', target: 'bunk',
      value: { by: B, source: 'body', level: 0.3 }, status: 'accepted', derived: true, changes: [],
    };
    // A third of a unit on the lower berth, half again harder up here, a second into its fade: 0.3 × 1.5 × 0.6.
    expect(feel(state, A, [settle])).toEqual([{ kind: 'vibration', source: 'body', level: 0.27, ageSec: 1, seq: 399, by: B }]);
    expect(feel(state, A, [{ ...settle, value: { by: B, source: 'door', level: 0.3 } }])).toBeUndefined();
    expect(feel(state, A, [{ ...settle, simulationTimeMs: now - BUNK_VIBRATION.decaySec * 1000 }])).toBeUndefined();
  });

  it('records the contact and its sounds as consequences of the door change', () => {
    const state = room('lower_bed');
    const short = setDoor(state, 0.8);
    expect(short.derived?.map((event) => [event.action, event.target])).toEqual([['ACOUSTIC_EVENT', 'creak']]);
    const full = setDoor(state, 1);
    expect(full.derived?.map((event) => [event.action, event.target])).toEqual([
      ['ACOUSTIC_EVENT', 'creak'], ['BUNK_CONTACT', 'bunk'], ['BED_VIBRATION', 'bunk'], ['ACOUSTIC_EVENT', 'knock'],
    ]);
    for (const event of full.derived!) {
      expect(event.causeSeq).toBe(full.event.seq);
      expect(event.derived).toBe(true);
      expect(event.changes).toEqual([]);
    }
    expect(full.derived![1].value).toMatchObject({ by: B, level: expect.any(Number), before: 0.8, after: 1 });
    expect(full.derived![3].value).toMatchObject({ by: B, position: bunkFrameContact() });
    // A body pushing off a berth is felt on both berths; the same body on the floor is not.
    const push = applyAction(state, A, { action: 'LEAVE' }, ctx);
    expect(push.status).toBe('accepted');
    expect(consequenceSpecs(push.event, state).map((spec) => [spec.action, spec.target])).toContainEqual(['BED_VIBRATION', 'bunk']);
    state.agents[A].zoneId = 'floor_zone_01';
    expect(consequenceSpecs({ ...push.event, seq: 900 }, state).some((spec) => spec.action === 'BED_VIBRATION')).toBe(false);
  });

  it('is derived, so the same door changes give the same sensations, and observations recorded without any still validate', () => {
    const run = (): unknown[] => {
      const state = room('upper_bed'), felt: unknown[] = [];
      setDoor(state, 1); felt.push(feel(state));
      advanceWorld(state, state.simulationTimeMs + 1000); felt.push(feel(state));
      setDoor(state, 0.2); felt.push(feel(state));
      return felt;
    };
    const first = run();
    expect(first[1]).toEqual([expect.objectContaining({ source: 'door', level: 0.9, ageSec: 1 })]);
    expect(run()).toEqual(first);
    expect(PersistedObservationSchema.shape.sensations.isOptional()).toBe(true);
    expect(PersistedObservationSchema.shape.heard.isOptional()).toBe(true);
    expect(SensationSchema.safeParse({ kind: 'vibration', source: 'door', level: 1.5, ageSec: 0, seq: 12, by: B }).success).toBe(true);
    expect(SensationSchema.safeParse({ kind: 'vibration', source: 'body', level: 0.3, ageSec: 0, seq: 12, by: B }).success).toBe(true);
    expect(SensationSchema.safeParse({ kind: 'vibration', source: 'window', level: 1, ageSec: 0, seq: 12, by: B }).success).toBe(false);
    expect(SensationSchema.safeParse({ kind: 'vibration', source: 'door', level: 1.501, ageSec: 0, seq: 12, by: B }).success).toBe(false);
    expect(SensationSchema.safeParse({ kind: 'vibration', source: 'door', level: 1, ageSec: 0 }).success).toBe(false);
  });
});
