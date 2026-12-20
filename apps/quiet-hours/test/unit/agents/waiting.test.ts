import { findFreeSpot } from '../../../src/simulation/spatial.js';
import { describe, expect, it } from 'vitest';
import { computeExtents, travelExtents } from '../../../src/simulation/state.js';
import { buildObservation } from '../../../src/agents/observation.js';
import { LIMITS } from '../../../src/simulation/types.js';
import type { AgentRig } from './fixtures.js';
import { A, B, disabled, rig } from './fixtures.js';

/** What RESIDENT//01 wants: a dim room, spoken for; nothing else moves it. */
const dimAndLoud = { illumination: 0.25, acousticActivity: 0.75, density: 0.5, space: 0.5, stability: 0.5, contact: 0.7, novelty: 0.5, form: 0.5 };
/** RESIDENT//02 at ease with a fully lit room. */
const bright = { illumination: 1, acousticActivity: 0.2, density: 0.5, space: 0.5, stability: 0.5, contact: 0.5, novelty: 0.5, form: 0.5 };
/**
 * RESIDENT//02 stands by the switch under a lamp that is fully lit, content
 * with the light; RESIDENT//01, shaded on the lower bunk, wants it dimmer and
 * has to come to the switch. `second` says what RESIDENT//02 makes of others.
 */
function atTheSwitch(second: Partial<Record<string, number>>): AgentRig {
  const test = rig();
  test.state.controls.ceiling_light = 1;
  Object.assign(test.state.agents[B], { zoneId: 'entrance_zone', position: { x: 0.93, y: 0, z: 0.32 }, body: { scale: 1, form: 'compact', extents: computeExtents(B, 1, 'compact') } });
  Object.assign(test.state.agents[B].profile.preferences, bright, second);
  Object.assign(test.state.agents[A].profile.preferences, dimAndLoud);
  return test;
}
/**
 * RESIDENT//02 rests on its own bed by the window; RESIDENT//01, content with
 * the shade of its bunk, has arranged to lay something out on that bed.
 */
function onItsBed(second: Partial<Record<string, number>>): AgentRig {
  const test = rig();
  test.state.controls.ceiling_light = 1;
  Object.assign(test.state.agents[B].profile.preferences, bright, second);
  Object.assign(test.state.agents[A].profile.preferences, { ...dimAndLoud, illumination: 0.6 });
  test.host.applyRevision(A, { composition: { audience: 'self', spatial: { principle: 'axis', anchor: 'far_bed', count: 1 } }, waitSec: 60 });
  return test;
}
const until = async (test: AgentRig, from: number, till: number, done: () => boolean): Promise<number> => {
  for (let time = from; time <= till; time += 250) {
    await test.tick(time);
    if (done()) return time;
  }
  return -1;
};

describe('a body in another body’s way', () => {
  it('hears the waiting body raise its voice before it gives way: when it keeps its distance, needs room, or stands in the aisle, where there is no place to hold', async () => {
    for (const leaning of [{ contact: 0.5 }, { contact: 0.5, space: 0.6 }, { contact: 0.7, stability: 0.8, acousticActivity: 0.6 }]) {
      const test = atTheSwitch(leaning);
      await test.tick(0);
      // The first refusal is a wait, on record with whose body is in the way.
      expect(test.runtime.getLab().behaviour.find((entry) => entry.actorId === A)).toMatchObject({ intention: 'wait:entrance_zone', action: 'MOVE', status: 'rejected', motive: 'recovery:wait:entrance_zone' });
      expect(test.events.find((event) => event.actorId === A && event.action === 'MOVE')).toMatchObject({ status: 'rejected', reasonDetail: 'RESIDENT//02 stands in the way.' });
      expect(test.state.agents[A].motion).toBeNull();
      // Refused again by the same body, it raises its voice at it, as loud as a body can be.
      await test.tick(1500);
      const voice = test.events.find((event) => event.actorId === A && event.action === 'PLAY_SOUND')!;
      expect(voice).toMatchObject({ status: 'accepted', addressee: B, motive: 'recovery:wait:entrance_zone', value: { preset: 'pulse', gain: LIMITS.soundGainMax } });
      // The body spoken to reads the room its own way and gives way, to its own bed first.
      const log = test.runtime.getLab().behaviour;
      const yielded = log.find((entry) => entry.actorId === B && entry.intention === 'yield')!;
      // The journal is newest first: the voice was raised before the body spoken to gave way.
      expect(log.indexOf(yielded)).toBeLessThan(log.findIndex((entry) => entry.actorId === A && entry.action === 'PLAY_SOUND'));
      expect(yielded).toMatchObject({ action: 'MOVE', status: 'accepted', motive: 'drive:yield', simulationTimeMs: voice.simulationTimeMs });
      expect(log.some((entry) => entry.actorId === B && entry.intention === 'hold')).toBe(false);
      expect(test.state.agents[B]).toMatchObject({ motion: { reservedZone: 'far_bed' }, body: { extents: travelExtents(B, 1, 'compact', 'entrance_zone', 'far_bed', 'posture') } });
      expect(buildObservation(test.state, B, { physical: disabled, events: test.events }).waiting).toEqual([A]);
      // Once it is out of the aisle the way is open and the light is seen to: one press of the rocker, and the lamp is out.
      const through = await until(test, 3000, 60_000, () => test.state.controls.ceiling_light === 0);
      expect(through, 'RESIDENT//01 reaches the switch after RESIDENT//02 has given way').toBeGreaterThan(0);
      expect(test.state.agents[B].zoneId).toBe('far_bed');
      test.runtime.dispose();
    }
  });

  it('holds its bed when it likes others near, and answers with its own voice, and the waiting body then does without', async () => {
    const test = onItsBed({ contact: 0.7, stability: 0.8, acousticActivity: 0.6 });
    await test.tick(0);
    expect(test.events.find((event) => event.actorId === A && event.action === 'MOVE')).toMatchObject({ status: 'rejected', reasonCode: 'OCCUPIED', reasonDetail: 'RESIDENT//02 stands in the way.' });
    await test.tick(1500);
    expect(test.runtime.getLab().behaviour.find((entry) => entry.actorId === B)).toMatchObject({ intention: 'hold', action: 'PLAY_SOUND', status: 'accepted', motive: 'drive:hold' });
    expect(test.events.find((event) => event.actorId === B && event.action === 'PLAY_SOUND')).toMatchObject({ addressee: A });
    expect(buildObservation(test.state, A, { physical: disabled, events: test.events }).waiting).toEqual([B]);
    // The answer ends the wait: the intention is dropped at once, and nothing is asked twice.
    await test.tick(3000);
    expect(test.runtime.getLab().behaviour.find((entry) => entry.actorId === A && entry.action === 'DROP_INTENTION')).toMatchObject({ intention: 'comp-0001', reason: 'RESIDENT//02 holds its place', motive: 'recovery:comp-0001' });
    await until(test, 3250, 20_000, () => false);
    for (const actorId of [A, B]) expect(test.events.filter((event) => event.actorId === actorId && event.addressee !== undefined), 'one call, one answer').toHaveLength(1);
    expect(test.runtime.getLab().behaviour.some((entry) => entry.actorId === B && entry.intention === 'yield')).toBe(false);
    expect(test.state.agents[B].zoneId).toBe('far_bed');
    expect(test.state.agents[A].zoneId).toBe('lower_bed');
    expect(Object.keys(test.state.props)).toEqual([]);
    test.runtime.dispose();
  });

  it('waits a silent holder out for as long as its call can be heard, then does without', async () => {
    const test = onItsBed({ contact: 0.7, space: 0.5, stability: 0.8, acousticActivity: 0.2 });
    await test.tick(0);
    await test.tick(1500);
    await until(test, 3000, 60_000, () => test.runtime.getLab().behaviour.some((entry) => entry.actorId === A && entry.action === 'DROP_INTENTION'));
    const calls = test.events.filter((event) => event.actorId === A && event.action === 'PLAY_SOUND');
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.at(-1)!.simulationTimeMs - calls[0].simulationTimeMs).toBeLessThan(LIMITS.hearingSec * 1000);
    expect(test.runtime.getLab().behaviour.find((entry) => entry.actorId === A && entry.action === 'DROP_INTENTION')).toMatchObject({ reason: 'Waited long enough' });
    expect(test.events.some((event) => event.actorId === B && event.addressee !== undefined), 'a body silent by preference answers nothing').toBe(false);
    expect(test.state.agents[B].zoneId).toBe('far_bed');
    test.runtime.dispose();
  });

  it('speaks with its light when it is silent by preference, and the flare goes out again', async () => {
    const test = atTheSwitch({});
    Object.assign(test.state.agents[A].profile.preferences, { acousticActivity: 0.3 });
    await test.tick(0);
    await test.tick(1500);
    expect(test.state.agents[A].emitter).toBe(1);
    expect(test.events.find((event) => event.actorId === A && event.action === 'SET_LOCAL_LIGHT')).toMatchObject({ addressee: B });
    await test.tick(3000);
    expect(test.state.agents[A].emitter).toBe(0);
    expect(buildObservation(test.state, B, { physical: disabled, events: test.events }).waiting).toEqual([A]);
    test.runtime.dispose();
  });

  it('is never touched in a legacy session, where bodies pass through one another as they were recorded', async () => {
    const test = rig();
    test.state.bodyModel = 'legacy';
    for (const actor of Object.values(test.state.agents)) actor.body.extents = computeExtents(actor.actorId, 1, 'compact', { kind: 'upright' }, 'legacy');
    test.state.controls.ceiling_light = 1;
    Object.assign(test.state.agents[B], { zoneId: 'entrance_zone', position: { x: 0.93, y: 0, z: 0.32 } });
    Object.assign(test.state.agents[B].profile.preferences, { illumination: 1, form: 0.5 });
    Object.assign(test.state.agents[A].profile.preferences, { illumination: 0.25, form: 0.5 });
    for (let time = 0; time <= 40_000; time += 250) await test.tick(time);
    const lab = test.runtime.getLab().behaviour;
    expect(lab.some((entry) => entry.intention.startsWith('wait:') || entry.intention === 'yield' || entry.intention === 'hold')).toBe(false);
    expect(test.events.some((event) => event.addressee !== undefined)).toBe(false);
    // Where RESIDENT//01 ends is not the point: a legacy room has no waiting, so it only gets to the
    // switch when the other body happens to leave the doorway.
    test.runtime.dispose();
  });
});

describe('a guest at the door', () => {
  it('is let in by an inviter that steps out of the doorway first, its next act on record, and comes in by itself once it has', async () => {
    const test = rig();
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6 });
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const invited = await until(test, 0, 60_000, () => test.events.some((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted'));
    expect(invited).toBeGreaterThan(0);
    // The doorway holds one body: the guest waits outside while the inviter makes room for it.
    expect(test.state.agents['VISITOR//01']).toMatchObject({ zoneId: 'outside', motion: null, reservation: null });
    expect(test.state.agents[A].zoneId).toBe('entrance_zone');
    const aside = await until(test, invited + 250, invited + 10_000, () => test.state.agents[A].motion !== null);
    expect(aside).toBeGreaterThan(0);
    const journal = [...test.runtime.getLab().behaviour].reverse().filter((entry) => entry.actorId === A);
    expect(journal.slice(journal.findIndex((entry) => entry.action === 'INVITE_VISITOR') + 1, journal.findIndex((entry) => entry.action === 'INVITE_VISITOR') + 3)).toEqual(expect.arrayContaining([expect.objectContaining({ intention: 'make-room', action: 'MOVE', status: 'accepted', motive: 'invite:make-room' })]));
    // Wherever the guest can come in past it.
    expect(['cabinet_zone', 'floor_zone_01']).toContain(test.state.agents[A].motion?.reservedZone);
    const entered = await until(test, aside + 250, aside + 60_000, () => test.state.agents['VISITOR//01'].zoneId === 'entrance_zone');
    expect(entered).toBeGreaterThan(0);
    expect(test.state.agents['VISITOR//01']).toMatchObject({ zoneId: 'entrance_zone', motion: null });
    expect(['cabinet_zone', 'floor_zone_01']).toContain(test.state.agents[A].zoneId);
    test.runtime.dispose();
  });
});

describe('a drawer left open across the aisle', () => {
  /** RESIDENT//02, 0.50 m across, content with the room and out to lay something on the window zone, past floor_zone_02. */
  function headingPast(): AgentRig {
    const test = rig();
    test.state.controls.ceiling_light = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6 });
    test.host.applyRevision(B, { composition: { audience: 'self', spatial: { principle: 'axis', anchor: 'window_zone', count: 1 } }, waitSec: 60 });
    return test;
  }
  const stand = (test: AgentRig, actorId: string, zoneId: string): void => {
    const upright = computeExtents(actorId, 1, 'compact');
    Object.assign(test.state.agents[actorId], { zoneId, position: findFreeSpot(test.state, zoneId, upright, actorId), body: { scale: 1, form: 'compact', extents: upright }, motion: null, reservation: null });
  };

  it('is shut by the body whose way it cuts before that body passes, and the journal names the drawer and the step', async () => {
    const test = headingPast();
    stand(test, B, 'floor_zone_01');
    test.state.controls.drawer_b = 1;
    await until(test, 0, 60_000, () => test.state.agents[B].zoneId === 'window_zone');
    const journal = [...test.runtime.getLab().behaviour].reverse().filter((entry) => entry.actorId === B && /^(passage|comp-)/.test(entry.intention));
    expect(journal[0]).toMatchObject({ intention: 'passage:drawer_b', action: 'SET_STORAGE', status: 'accepted', motive: 'recovery:passage:drawer_b' });
    expect(journal[1]).toMatchObject({ intention: 'comp-0001', action: 'MOVE', status: 'accepted', motive: 'composition:comp-0001' });
    expect(test.state.controls.drawer_b).toBe(0);
    test.runtime.dispose();
  });

  it('is approached and then shut by a body that cannot reach its handle from where it stands, and the journal names the drawer in both steps', async () => {
    const test = headingPast();
    stand(test, B, 'entrance_zone');
    test.state.controls.drawer_b = 1;
    await until(test, 0, 60_000, () => test.state.agents[B].zoneId === 'window_zone');
    const steps = [...test.runtime.getLab().behaviour].reverse().filter((entry) => entry.actorId === B && entry.intention.startsWith('passage'));
    expect(steps.map((entry) => [entry.intention, entry.action, entry.status, entry.motive])).toEqual([
      ['passage-approach:drawer_b', 'MOVE', 'accepted', 'recovery:passage-approach:drawer_b'],
      ['passage:drawer_b', 'SET_STORAGE', 'accepted', 'recovery:passage:drawer_b'],
    ]);
    expect(test.state.controls.drawer_b).toBe(0);
    test.runtime.dispose();
  });
});
