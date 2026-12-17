import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BODY_BASE, ZONES } from '../../../src/environment/room-layout.js';
import type { BodyForm, WorldEvent, WorldState } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID, LIMITS, OUTSIDE_ZONE_ID } from '../../../src/simulation/types.js';
import { BODY_BASE_LEGACY, computeExtents, createInitialState, gatheredExtents, postureForZone, SETTLED, UPRIGHT } from '../../../src/simulation/state.js';
import { completeState, replayEvents, validateEnvelope } from '../../../src/simulation/replay.js';
import { applyAction } from '../../../src/simulation/apply-action.js';
import { advanceWorld, sampleActorPosition } from '../../../src/simulation/advance.js';
import { bodyBox, bodyFits, findFreeSpot, footprintRadius, planPath } from '../../../src/simulation/spatial.js';
import type { AABB } from '../../../src/simulation/types.js';

const A = 'RESIDENT//01', B = 'RESIDENT//02', V = 'VISITOR//01';
const ctx = { mode: 'C', layer: 'behaviour' } as const;
const settledOn = (zoneId: string) => postureForZone(zoneId);
const close = (actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void => {
  for (const axis of ['x', 'y', 'z'] as const) expect(actual[axis], axis).toBeCloseTo(expected[axis], 12);
};
const legacy = (actorId: string, scale: number, form: BodyForm) => computeExtents(actorId, scale, form, UPRIGHT, 'legacy');
/** A session as the published build made it: no body model on record, bodies by the old formula. */
function published(state: WorldState): WorldState {
  // The record is what the published build saved: nothing on record says which bodies it ran with.
  const { bodyModel: _model, ...rest } = state;
  for (const actor of Object.values(rest.agents)) actor.body.extents = legacy(actor.actorId, actor.body.scale, actor.body.form);
  return rest as WorldState;
}
function envelope(initialState: WorldState, events: WorldEvent[]) {
  return { format: 'quiet-hours/session', version: 1, initialState, events, checkpoints: [], session: {
    id: 'bodies', createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z', mode: 'C', provenance: 'scripted-demo', seed: 1, layoutVersion: initialState.layoutVersion,
    remoteAttemptsUsed: 0, remoteSessionCap: 30, consents: { remoteSignals: false, persistPhysical: false }, language: 'en', paused: true,
  } };
}

describe('the bodies a session runs with', () => {
  it('starts a new session with bodies about a person, each scaled from its base', () => {
    expect(createInitialState().bodyModel).toBe('posture');
    expect(BODY_BASE['RESIDENT//01']).toEqual({ x: 0.46, y: 1.58, z: 0.34 });
    expect(BODY_BASE['RESIDENT//02']).toEqual({ x: 0.5, y: 1.7, z: 0.36 });
    expect(BODY_BASE.visitor).toEqual({ x: 0.42, y: 1.45, z: 0.3 });
    for (const [actorId, base] of Object.entries(BODY_BASE)) {
      expect(computeExtents(actorId === 'visitor' ? V : actorId, 1, 'compact')).toEqual({ ...base });
      const grown = computeExtents(actorId === 'visitor' ? V : actorId, 1.4, 'compact');
      expect(grown).toEqual({ x: base.x * 1.4, y: base.y * 1.4, z: base.z * 1.4 });
    }
  });

  it('folds a body on a bed along the bed’s long side, as wide across as its shoulders', () => {
    for (const zone of ZONES) {
      if (zone.kind === 'floor') expect(postureForZone(zone.id)).toEqual({ kind: 'upright' });
      else {
        const [x0, x1] = zone.rect.x, [z0, z1] = zone.rect.z;
        expect(postureForZone(zone.id)).toEqual({ kind: 'settled', along: x1 - x0 > z1 - z0 ? 'x' : 'z' });
      }
    }
    expect(postureForZone(OUTSIDE_ZONE_ID)).toEqual({ kind: 'upright' });
    expect(postureForZone('lower_bed')).toEqual({ kind: 'settled', along: 'z' });
    expect(postureForZone('far_bed')).toEqual({ kind: 'settled', along: 'x' });
    // The bunk runs door to window, the far bed across the room.
    expect(computeExtents(A, 1, 'compact', settledOn('lower_bed'))).toEqual({ x: 0.46, y: SETTLED.thick, z: SETTLED.along });
    expect(computeExtents(B, 1, 'compact', settledOn('far_bed'))).toEqual({ x: SETTLED.along, y: SETTLED.thick, z: 0.5 });
    expect(computeExtents(V, 1.4, 'compact', settledOn('window_zone'))).toEqual({ x: SETTLED.along * 1.4, y: SETTLED.thick * 1.4, z: 0.42 * 1.4 });
  });

  it('lets the forms reshape a body the same way standing and lying', () => {
    const upright = computeExtents(A, 1, 'compact'), lying = computeExtents(A, 1, 'compact', settledOn('lower_bed'));
    const extended = (base: { x: number; y: number; z: number }) => ({ x: base.x / 1.2, y: base.y, z: base.z * 1.2 });
    const porous = (base: { x: number; y: number; z: number }) => ({ x: base.x * 0.9, y: base.y * 1.1, z: base.z * 0.9 });
    for (const scale of [0.6, 1, 1.4]) {
      const at = (base: { x: number; y: number; z: number }) => ({ x: base.x * scale, y: base.y * scale, z: base.z * scale });
      close(computeExtents(A, scale, 'extended'), at(extended(upright)));
      close(computeExtents(A, scale, 'extended', settledOn('lower_bed')), at(extended(lying)));
      close(computeExtents(A, scale, 'porous'), at(porous(upright)));
      close(computeExtents(A, scale, 'porous', settledOn('lower_bed')), at(porous(lying)));
      // Across the far bed the long side is X, so that is what the forms stretch.
      close(computeExtents(A, scale, 'extended', settledOn('far_bed')), { x: lying.z * 1.2 * scale, y: lying.y * scale, z: lying.x / 1.2 * scale });
    }
  });

  it('keeps a body on a bed within the bunk: two lie end to end on the lower berth, and one fits the upper berth under the slope', () => {
    const lower = ZONES.find((zone) => zone.id === 'lower_bed')!;
    expect(2 * SETTLED.along).toBeLessThanOrEqual(lower.rect.z[1] - lower.rect.z[0]);
    expect(SETTLED.thick).toBeLessThan(0.7);
    for (const actorId of [A, B, V]) {
      const across = computeExtents(actorId, 1.4, 'compact', settledOn('upper_bed'));
      expect(across.x).toBeLessThanOrEqual(lower.rect.x[1] - lower.rect.x[0]);
      expect(across.z).toBeLessThanOrEqual(lower.rect.z[1] - lower.rect.z[0]);
      // Its head stays below the lowered ceiling at the berth's far edge and below the upper mattress when it lies underneath.
      expect(1.45 + across.y + 0.03).toBeLessThan(2.145);
      expect(0.45 + across.y).toBeLessThan(1.29);
    }
  });

  it('gives a legacy session the published bodies, standing, whatever posture it is in', () => {
    expect(BODY_BASE_LEGACY).toEqual({ 'RESIDENT//01': { x: 0.36, y: 0.52, z: 0.5 }, 'RESIDENT//02': { x: 0.42, y: 0.55, z: 0.42 }, visitor: { x: 0.28, y: 0.45, z: 0.28 } });
    expect(legacy(A, 1, 'compact')).toEqual({ x: 0.36, y: 0.52, z: 0.5 });
    expect(computeExtents(A, 1, 'compact', settledOn('lower_bed'), 'legacy')).toEqual({ x: 0.36, y: 0.52, z: 0.5 });
    const extended = legacy(A, 1.4, 'extended');
    expect(extended.x * extended.y * extended.z).toBeCloseTo(0.36 * 0.52 * 0.5 * 1.4 ** 3);
    expect(legacy(V, 1, 'porous')).toEqual({ x: 0.28 * 0.9, y: 0.45 * 1.1, z: 0.28 * 0.9 });
  });
});

describe('recordings and stored sessions', () => {
  it('loads a record made before bodies grew as a legacy session, by the schema and by completion, never by reading its numbers', () => {
    const state = createInitialState();
    applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
    const old = JSON.parse(JSON.stringify(published(state))) as WorldState;
    expect(old.bodyModel).toBeUndefined();
    expect(completeState(old).bodyModel).toBe('legacy');
    expect(validateEnvelope(JSON.parse(JSON.stringify(envelope(old, []))), old.layoutVersion)).toEqual({ ok: true });
    // The same record marked as the new model is refused: its bodies are not the new ones.
    expect(validateEnvelope(envelope({ ...old, bodyModel: 'posture' }, []), old.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid', detail: 'Body extents differ from its form, scale and posture.' });
    // A new session with the published bodies on record is refused the other way round.
    const forged = structuredClone(state);
    forged.agents[A].body.extents = { ...BODY_BASE_LEGACY[A] };
    expect(validateEnvelope(envelope(forged, []), state.layoutVersion)).toMatchObject({ ok: false, failure: 'invalid', detail: 'Body extents differ from its form, scale and posture.' });
  });

  it('replays a legacy recording to the state it was recorded in, with the old extents and no body model on record', () => {
    const state = createInitialState();
    state.bodyModel = 'legacy';
    applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
    const initial = JSON.parse(JSON.stringify(published(state))) as WorldState, events: WorldEvent[] = [];
    expect(state.agents[A].body.extents).toEqual({ x: 0.36, y: 0.52, z: 0.5 });
    const moved = applyAction(state, A, { action: 'MOVE', target: 'floor_zone_01' }, ctx);
    expect(moved.status).toBe('accepted');
    events.push(moved.event, ...(moved.derived ?? []));
    advanceWorld(state, state.agents[A].motion!.durationMs, { onDerived: (event) => events.push(event) });
    expect(state.agents[A]).toMatchObject({ zoneId: 'floor_zone_01', body: { extents: { x: 0.36, y: 0.52, z: 0.5 } } });
    expect(replayEvents(initial, events)).toEqual(state);
    expect(validateEnvelope(envelope(initial, events), state.layoutVersion)).toEqual({ ok: true });
    expect(LIMITS.bodyGap).toBe(0.06);
  });

  it('keeps a recording published before bodies grew loadable exactly as the catalogue serves the raw file', () => {
    const raw: Record<string, unknown> = JSON.parse(readFileSync(resolve('public/replays/recorded-free-router-01.json'), 'utf8'));
    const initialState = raw.initialState as WorldState;
    const recorded = (raw.checkpoints as { state: WorldState }[]).at(-1)!.state;
    expect(initialState).not.toHaveProperty('bodyModel');
    expect(recorded).not.toHaveProperty('bodyModel');
    expect(recorded.agents['RESIDENT//01'].body.extents).toEqual({ x: 0.36, y: 0.52, z: 0.5 });
    expect(validateEnvelope(raw, initialState.layoutVersion)).toEqual({ ok: true });
    // Served raw, as the catalogue does, it is completed to the model the schema would have given it.
    expect(completeState(initialState).bodyModel).toBe('legacy');
    expect(completeState(recorded).bodyModel).toBe('legacy');
  });
});

/** Both inhabitants at home; the visitor stands in the far corner by the door, out of everybody's way. */
function room(): WorldState {
  const state = createInitialState();
  state.human.position = { x: 0.15, y: 0, z: 0.12 };
  applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
  return state;
}
const standing = (actorId: string, scale = 1, form: BodyForm = 'compact') => computeExtents(actorId, scale, form);
const lying = (actorId: string, zoneId: string, scale = 1, form: BodyForm = 'compact') => computeExtents(actorId, scale, form, postureForZone(zoneId));

describe('posture on the way', () => {
  it('gathers when it sets off, into the shape its way was swept for, and takes the posture of the place it arrives in', () => {
    const state = room(), initial = structuredClone(state), events: WorldEvent[] = [];
    const lower = lying(A, 'lower_bed'), low = { x: 0.46, y: 0.34, z: 0.34 };
    expect(state.agents[A].body.extents).toEqual(lower);
    const down = applyAction(state, A, { action: 'MOVE', target: 'floor_zone_01' }, ctx);
    expect(down.status).toBe('accepted');
    events.push(down.event, ...(down.derived ?? []));
    // Under way it is the gathered body, low and no longer than its shoulders, until it has arrived.
    expect(state.agents[A]).toMatchObject({ zoneId: 'lower_bed', reservation: 'floor_zone_01', body: { extents: low } });
    const halfway = state.agents[A].motion!;
    advanceWorld(state, halfway.startTimeMs + halfway.durationMs / 2, { onDerived: (event) => events.push(event) });
    expect(state.agents[A].body.extents).toEqual(low);
    advanceWorld(state, halfway.startTimeMs + halfway.durationMs, { onDerived: (event) => events.push(event) });
    expect(state.agents[A]).toMatchObject({ zoneId: 'floor_zone_01', reservation: null, body: { extents: { x: 0.46, y: 1.58, z: 0.34 } } });
    // Back up: low for the climb, folded when it has arrived.
    const up = applyAction(state, A, { action: 'MOVE', target: 'lower_bed' }, ctx);
    expect(up.status).toBe('accepted');
    events.push(up.event, ...(up.derived ?? []));
    expect(state.agents[A].body.extents).toEqual(low);
    advanceWorld(state, state.agents[A].motion!.startTimeMs + state.agents[A].motion!.durationMs, { onDerived: (event) => events.push(event) });
    expect(state.agents[A]).toMatchObject({ zoneId: 'lower_bed', body: { extents: lower } });
    expect(replayEvents(initial, events)).toEqual(state);
    expect(validateEnvelope(envelope(initial, events), state.layoutVersion)).toEqual({ ok: true });
  });

  it('is never wider than the aisle on its way off the far bed, where it lies 0.95 m across', () => {
    const state = room();
    expect(state.agents[B].body.extents).toEqual({ x: 0.95, y: 0.34, z: 0.5 });
    expect(applyAction(state, B, { action: 'MOVE', target: 'entrance_zone' }, ctx).status).toBe('accepted');
    expect(state.agents[B].body.extents).toEqual({ x: 0.5, y: 0.34, z: 0.36 });
    // Sampled along the whole way, its box stays between the nightstands' face and the bunk's.
    const motion = state.agents[B].motion!;
    for (let time = motion.startTimeMs; time <= motion.startTimeMs + motion.durationMs; time += 100) {
      const position = sampleActorPosition(state, B, time);
      if (position.z >= 2.4) continue;
      const box = bodyBox(position, state.agents[B].body.extents);
      expect(box.min.x, `t=${time}`).toBeGreaterThanOrEqual(0.46 - 1e-9);
      expect(box.max.x, `t=${time}`).toBeLessThanOrEqual(1.3 + 1e-9);
    }
  });

  it('sweeps the way with the smaller of the two postures on every axis, and looks for the resting place with the one it lands in', () => {
    expect(gatheredExtents({ x: 0.46, y: 0.34, z: 0.95 }, { x: 0.46, y: 1.58, z: 0.34 })).toEqual({ x: 0.46, y: 0.34, z: 0.34 });
    const state = room();
    // Folded on the lower bunk A is 0.95 m long; the climb off it takes 0.3 m. As it lies it would not pass.
    expect(footprintRadius(state.agents[A].body.extents)).toBeGreaterThan(0.3);
    expect(planPath(state, A, 'floor_zone_01').ok).toBe(true);
    // Standing, B is 1.7 m tall and the ladder lets 0.7 m down: the posture it lands in does not climb either.
    Object.assign(state.agents[B], { zoneId: 'upper_bed', position: findFreeSpot(state, 'upper_bed', lying(B, 'upper_bed'), B), body: { scale: 1, form: 'compact', extents: lying(B, 'upper_bed') } });
    expect(state.agents[B].body.extents).toEqual({ x: 0.5, y: 0.34, z: 0.95 });
    expect(standing(B).y).toBeGreaterThan(0.7);
    expect(planPath(state, B, 'floor_zone_01').ok).toBe(true);
    // Gathered or not, a body wider than the ladder stays up there.
    Object.assign(state.agents[B], { body: { scale: 1.2, form: 'compact', extents: lying(B, 'upper_bed', 1.2) } });
    expect(planPath(state, B, 'floor_zone_01')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    // The resting place is looked for with the body as it will be there: standing, A would fit on the far bed beside B; folded, it would not.
    const far = room();
    Object.assign(far.agents[B], { position: { x: 1.5, y: 0.45, z: 2.86 } });
    Object.assign(far.agents[A], { zoneId: 'floor_zone_01', position: { x: 0.93, y: 0, z: 1.46 }, body: { scale: 1, form: 'compact', extents: standing(A) } });
    expect(findFreeSpot(far, 'far_bed', standing(A), A)).not.toBeNull();
    expect(planPath(far, A, 'far_bed')).toEqual({ ok: false, reason: 'OCCUPIED', blockedBy: B });
  });
});

/** The room kept between two boxes, on the axis where they are closest. */
const clearance = (a: AABB, b: AABB): number => Math.max(...(['x', 'y', 'z'] as const).map((axis) => Math.max(b.min[axis] - a.max[axis], a.min[axis] - b.max[axis], 0)));
/** A stands in floor_zone_01, a step toward the door from where it slept; B stands one zone nearer the door. */
function aisle(): WorldState {
  const state = room();
  Object.assign(state.agents[A], { zoneId: 'floor_zone_01', position: { x: 0.93, y: 0, z: 1.46 }, body: { scale: 1, form: 'compact', extents: standing(A) } });
  Object.assign(state.agents[B], { zoneId: 'cabinet_zone', position: { x: 0.93, y: 0, z: 0.89 }, body: { scale: 1, form: 'compact', extents: standing(B) } });
  return state;
}

describe('bodies solid to each other', () => {
  it('refuses a route that would pass through a resting body, and names that body', () => {
    const state = aisle();
    expect(planPath(state, A, 'entrance_zone')).toEqual({ ok: false, reason: 'PATH_BLOCKED', blockedBy: B });
    expect(applyAction(state, A, { action: 'MOVE', target: 'entrance_zone' }, ctx).event).toMatchObject({ status: 'rejected', reasonCode: 'PATH_BLOCKED', reasonDetail: 'RESIDENT//02 stands in the way.' });
    // Ahead of B the aisle is open, and behind A it is closed to B.
    expect(planPath(state, A, 'floor_zone_02').ok).toBe(true);
    expect(planPath(state, B, 'floor_zone_02')).toEqual({ ok: false, reason: 'PATH_BLOCKED', blockedBy: A });
    expect(planPath(state, B, 'entrance_zone').ok).toBe(true);
    // A body resting where another would rest is named the same way.
    const door = room();
    Object.assign(door.agents[B], { zoneId: 'entrance_zone', position: { x: 0.93, y: 0, z: 0.32 }, body: { scale: 1, form: 'compact', extents: standing(B) } });
    expect(planPath(door, A, 'entrance_zone')).toEqual({ ok: false, reason: 'OCCUPIED', blockedBy: B });
  });

  it('keeps two resting bodies a hand’s width apart', () => {
    const state = aisle();
    Object.assign(state.agents[B], { zoneId: 'floor_zone_01', position: { x: 0.93, y: 0, z: 1.46 } });
    const near = (z: number): string | null => bodyFits(state, { actorId: A, zoneId: 'floor_zone_02', position: { x: 0.93, y: 0, z } }, standing(A));
    expect(near(1.86)).toBe('OCCUPIED');
    expect(near(1.87)).toBeNull();
    const spot = findFreeSpot(state, 'floor_zone_02', standing(A), A)!;
    expect(spot).not.toBeNull();
    expect(clearance(bodyBox(spot, standing(A)), bodyBox(state.agents[B].position, standing(B)))).toBeGreaterThanOrEqual(LIMITS.bodyGap - 1e-8);
  });

  it('lets bodies pass through one another in a legacy session, as they were recorded', () => {
    const state = aisle();
    state.bodyModel = 'legacy';
    for (const actor of Object.values(state.agents)) actor.body.extents = legacy(actor.actorId, 1, 'compact');
    expect(planPath(state, A, 'entrance_zone').ok).toBe(true);
    expect(planPath(state, B, 'floor_zone_02').ok).toBe(true);
  });
});
