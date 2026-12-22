import { findFreeSpot } from '../../../src/simulation/spatial.js';
import { describe, expect, it } from 'vitest';
import { computeExtents, postureForZone, travelExtents } from '../../../src/simulation/state.js';
import { buildObservation } from '../../../src/agents/observation.js';
import { proceduralRevision } from '../../../src/agents/cognition/procedural.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../../src/simulation/types.js';
import type { WorldEvent } from '../../../src/simulation/types.js';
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

  const GUEST = 'VISITOR//01';
  /** A guest invited by RESIDENT//01 and resting in the doorway: the time it came to rest there. */
  async function guestAtTheDoor(test: AgentRig): Promise<number> {
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6 });
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const invited = await until(test, 0, 60_000, () => test.events.some((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted'));
    expect(invited).toBeGreaterThan(0);
    const entered = await until(test, invited + 250, invited + 60_000, () => test.state.agents[GUEST].zoneId === 'entrance_zone' && test.state.agents[GUEST].motion === null);
    expect(entered).toBeGreaterThan(0);
    return entered;
  }
  const gone = (test: AgentRig): boolean => { const body = test.state.agents[GUEST]; return body === undefined || !body.present || body.zoneId === 'outside'; };

  /** Stands `actorId` to rest in `zoneId` where nothing that can open would pass through it: whether it found a place. */
  function restAt(test: AgentRig, actorId: string, zoneId: string): boolean {
    const actor = test.state.agents[actorId];
    const extents = computeExtents(actorId, actor.body.scale, actor.body.form, postureForZone(zoneId), test.state.bodyModel);
    const position = findFreeSpot(test.state, zoneId, extents, actorId);
    if (!position) return false;
    Object.assign(actor, { zoneId, position, body: { ...actor.body, extents }, motion: null, reservation: null });
    return true;
  }
  const refusedDepartures = (test: AgentRig): number => test.events.filter((event) => event.actorId === GUEST && event.action === 'LEAVE' && event.status === 'rejected').length;

  it('keeps the doorway while it rests there: nobody comes to stand in its way to the door, and a body that wanted the switch does without it', async () => {
    const test = rig();
    const entered = await guestAtTheDoor(test);
    // The lamp goes out: both residents want it lit, and the switch stands in the doorway strip.
    test.state.controls.ceiling_light = 0;
    let stoodInTheWay = false;
    const settled = await until(test, entered + 250, entered + 45_000, () => {
      if (test.state.agents[A].zoneId === 'entrance_zone' || test.state.agents[B].zoneId === 'entrance_zone') stoodInTheWay = true;
      return test.runtime.getLab().behaviour.some((entry) => entry.actorId === B && String(entry.motive).startsWith('drive:strategy:'));
    });
    expect(stoodInTheWay, 'nobody comes to stand in the guest’s way').toBe(false);
    expect(settled, 'a body shut out of the switch finds another way').toBeGreaterThan(0);
    expect(test.events.some((event) => event.status === 'rejected' && event.reasonDetail === `${GUEST} stands in the way.`), 'the refusal names the guest').toBe(true);
    // Asked to go, it goes: nothing stood in its way.
    test.host.submit(A, { action: 'REQUEST_VISITOR_LEAVE', target: GUEST }, { motive: 'test' });
    const left = await until(test, settled + 250, settled + 60_000, () => gone(test));
    expect(left).toBeGreaterThan(0);
    expect(refusedDepartures(test)).toBe(0);
    test.runtime.dispose();
  });

  it('asked to go with a body wedged in its way out, steps back to let that body by and goes out once it has, without knocking over and over', async () => {
    const test = rig();
    const entered = await guestAtTheDoor(test);
    // A body wedged a step ahead of the guest, on its line to the door.
    const at = test.state.agents[GUEST].position;
    Object.assign(test.state.agents[A], { zoneId: 'entrance_zone', position: { x: at.x, y: 0, z: at.z - 0.4 }, motion: null, reservation: null });
    Object.assign(test.state.agents[GUEST].profile.preferences, { acousticActivity: 0.7 });
    test.host.submit(B, { action: 'REQUEST_VISITOR_LEAVE', target: GUEST }, { motive: 'test' });
    expect(test.state.agents[GUEST].leaveRequestedBy).toBe(B);
    // Its way out is a departure, planned as any way is. Whether it first puts a refused departure on record or steps back at once depends on whose turn the aisle is; what does not change is that it does not stand knocking.
    // In the doorway neither passes the other: the guest steps back to a place from which that body has a way on.
    const stepped = await until(test, entered + 500, entered + 12_000, () => test.runtime.getLab().behaviour.some((entry) => entry.actorId === GUEST && entry.action === 'MOVE' && entry.status === 'accepted' && entry.motive === 'recovery:step-back'));
    expect(stepped).toBeGreaterThan(0);
    const settled = await until(test, stepped + 250, stepped + 30_000, () => test.state.agents[GUEST]?.zoneId !== 'entrance_zone' && test.state.agents[GUEST]?.motion === null);
    expect(settled).toBeGreaterThan(0);
    expect(['cabinet_zone', 'floor_zone_01', 'floor_zone_02', 'lower_bed', 'upper_bed']).toContain(test.state.agents[GUEST].zoneId);
    // From there the wedged body has a way on and takes it: called, or on its own.
    const yielded = await until(test, settled + 250, settled + 30_000, () => test.state.agents[A].motion !== null);
    expect(yielded).toBeGreaterThan(0);
    const left = await until(test, yielded + 250, yielded + 60_000, () => gone(test));
    expect(left).toBeGreaterThan(0);
    // A refusal on record for each round of it, not a knock over and over.
    expect(refusedDepartures(test)).toBeLessThanOrEqual(3);
    test.runtime.dispose();
  });

  it('asked to go before it came in, a guest goes from where it stands: it is gone at once and never knocks', async () => {
    const test = rig();
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6 });
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const invited = await until(test, 0, 60_000, () => test.events.some((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted'));
    expect(invited).toBeGreaterThan(0);
    expect(test.state.agents[GUEST]?.zoneId).toBe('outside');
    test.host.submit(B, { action: 'REQUEST_VISITOR_LEAVE', target: GUEST }, { motive: 'test' });
    const left = await until(test, invited + 250, invited + 15_000, () => !test.state.agents[GUEST]?.present);
    expect(left).toBeGreaterThan(0);
    expect(test.events.find((event) => event.actorId === GUEST && event.action === 'LEAVE')).toMatchObject({ status: 'accepted' });
    expect(refusedDepartures(test)).toBe(0);
    test.runtime.dispose();
  });

  it('keeps the doorway for the guest it invited until the guest is in: its own want of company does not take it back', async () => {
    const test = rig();
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6, contact: 1, novelty: 1 });
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const invited = await until(test, 0, 60_000, () => test.events.some((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted'));
    expect(invited).toBeGreaterThan(0);
    let aside = false, returned = false;
    const entered = await until(test, invited + 250, invited + 60_000, () => {
      if (test.state.agents[A].zoneId !== 'entrance_zone') aside = true;
      if (aside && test.state.agents[A].zoneId === 'entrance_zone') returned = true;
      return test.state.agents[GUEST]?.zoneId === 'entrance_zone';
    });
    expect(entered).toBeGreaterThan(0);
    expect(aside, 'the inviter steps out of the doorway for its guest').toBe(true);
    expect(returned, 'and does not come back before the guest is in').toBe(false);
    test.runtime.dispose();
  });

  it('keeps the way in for the guest it invited while the guest waits outside: its own business with the cabinet does not take the one place that would shut the guest out', async () => {
    const test = rig();
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    // Out for the new, with both drawers of the nightstands left open across the aisle: a move down it is shut until the inviter has shut them, and a move to the cabinet zone, where it would rest within a hand's width of every place the guest could come to rest in, is no room at all.
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6, contact: 1, novelty: 1, stability: 0 });
    test.state.controls.drawer_a = 1;
    test.state.controls.drawer_b = 1;
    expect(restAt(test, A, 'entrance_zone'), 'the inviter asks from the doorway').toBe(true);
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const invited = await until(test, 0, 30_000, () => test.events.some((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted'));
    expect(invited).toBeGreaterThanOrEqual(0);
    expect(test.state.agents[A].zoneId, 'it asked from where the guest would come in').toBe('entrance_zone');
    const entered = await until(test, invited + 250, invited + 20_000, () => test.state.agents[GUEST]?.zoneId === 'entrance_zone' && test.state.agents[GUEST]?.motion === null);
    expect(entered, 'the guest is in within twenty seconds of the invitation').toBeGreaterThan(0);
    expect(test.state.agents[A].zoneId, 'and the inviter is out of the doorway by then').not.toBe('entrance_zone');
    test.runtime.dispose();
  });

  it('an invitation it cannot keep is taken back: with the door shut on the guest waiting outside and no room that would let it in, the inviter waits a while, then asks its guest to go, and keeps that in mind', async () => {
    const test = rig();
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6, contact: 1, novelty: 1 });
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const invited = await until(test, 0, 30_000, () => test.events.some((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted'));
    expect(invited).toBeGreaterThanOrEqual(0);
    expect(test.state.agents[GUEST]?.zoneId).toBe('outside');
    // The door is shut on the waiting guest: nothing the inviter could do where it stands would let it in.
    test.state.controls.door = 0;
    const withdrawn = await until(test, invited + 250, invited + 40_000, () => test.events.some((event) => event.actorId === A && event.action === 'REQUEST_VISITOR_LEAVE' && event.status === 'accepted'));
    expect(withdrawn, 'the inviter takes its invitation back').toBeGreaterThan(0);
    expect(withdrawn - invited, 'not at once').toBeGreaterThanOrEqual(15_000);
    expect(withdrawn - invited, 'and before the other resident would have asked the guest to go').toBeLessThan(45_000);
    expect(test.state.agents[A].profile.memory.some((note) => note.text.includes('was asked to leave by me')), 'kept in mind as a guest shown out').toBe(true);
    const gone = await until(test, withdrawn + 250, withdrawn + 15_000, () => Object.values(test.state.agents).every((actor) => actor.kind !== 'visitor' || !actor.present));
    expect(gone, 'the guest goes from where it stands').toBeGreaterThan(0);
    expect(test.runtime.getLab().behaviour.filter((entry) => entry.actorId === A && entry.action === 'WAIT' && entry.intention === 'make-room').length, 'a wait is said every few seconds, not at every tick').toBeLessThanOrEqual(12);
    test.runtime.dispose();
  });

  it('twice shown out before they came in, the guests it invited are each kept in mind, and it asks no third one', async () => {
    const test = rig();
    test.state.controls.door = 1;
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { illumination: 0.6, contact: 1, novelty: 1 });
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    const visitor = (): string | undefined => Object.values(test.state.agents).find((actor) => actor.kind === 'visitor' && actor.present)?.actorId;
    // Asked to go before it came in, a guest is gone the same tick, before the inviter's next tick sees the request: the test takes it away the same way.
    const shownOut = (): void => { const guest = visitor(); if (!guest) return; test.host.submit(B, { action: 'REQUEST_VISITOR_LEAVE', target: guest }, { motive: 'test' }); delete test.state.agents[guest]; };
    const invites = (): number => test.events.filter((event) => event.actorId === A && event.action === 'INVITE_VISITOR' && event.status === 'accepted').length;
    const notes = (): number => test.state.agents[A].profile.memory.filter((note) => note.text.includes('was asked to leave')).length;
    expect(await until(test, 0, 120_000, () => invites() === 1)).toBeGreaterThan(0);
    expect(test.state.agents[visitor()!]?.zoneId).toBe('outside');
    shownOut();
    const firstGone = await until(test, 0, 30_000, () => test.events.some((event) => event.actorId === A && event.action === 'UPDATE_MEMORY' && event.simulationTimeMs > 0));
    expect(firstGone).toBeGreaterThan(0);
    expect(visitor()).toBeUndefined();
    expect(notes(), 'the first guest turned away is kept in mind').toBe(1);
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    expect(await until(test, firstGone + 250, firstGone + 240_000, () => invites() === 2), 'a second guest is asked in').toBeGreaterThan(0);
    shownOut();
    const secondGone = await until(test, firstGone + 250, firstGone + 270_000, () => notes() === 2);
    expect(secondGone).toBeGreaterThan(0);
    expect(visitor()).toBeUndefined();
    expect(notes(), 'the second guest turned away is kept in mind').toBe(2);
    // Twice shown out, its own mind asks no third one, whatever step of its cycle comes up.
    const observation = buildObservation(test.state, A, { physical: disabled, events: test.events });
    for (let step = 0; step < 60; step += 1) expect(proceduralRevision(observation, 178, step).invite ?? false, `step ${step}`).toBe(false);
    test.runtime.dispose();
  });

  it('asked to go with a body in the doorway that cannot step past it, steps back to let that body by, calls it, and then goes out', async () => {
    const test = rig();
    const entered = await guestAtTheDoor(test);
    // The guest has walked on into the room, and a body stands in the doorway, ahead of its way back.
    expect(restAt(test, A, 'lower_bed'), 'the body has its bunk to leave').toBe(true);
    expect(restAt(test, GUEST, 'cabinet_zone'), 'the guest has a place in the aisle past the doorway').toBe(true);
    expect(restAt(test, A, 'entrance_zone'), 'a body has a place in the doorway').toBe(true);
    Object.assign(test.state.agents[GUEST].profile.preferences, { acousticActivity: 0.7 });
    test.host.submit(B, { action: 'REQUEST_VISITOR_LEAVE', target: GUEST }, { motive: 'test' });
    // In the aisle neither passes the other: the guest steps back first.
    const stepped = await until(test, entered + 250, entered + 20_000, () => test.runtime.getLab().behaviour.some((entry) => entry.actorId === GUEST && entry.action === 'MOVE' && entry.status === 'accepted' && entry.motive === 'recovery:step-back'));
    expect(stepped).toBeGreaterThan(0);
    const settled = await until(test, stepped + 250, stepped + 30_000, () => test.state.agents[GUEST]?.zoneId !== 'cabinet_zone' && test.state.agents[GUEST]?.motion === null);
    expect(settled).toBeGreaterThan(0);
    // Called from there, the body in the doorway can give way at last.
    const yielded = await until(test, settled + 250, settled + 30_000, () => test.state.agents[A].motion !== null);
    expect(yielded).toBeGreaterThan(0);
    const left = await until(test, yielded + 250, yielded + 60_000, () => gone(test));
    expect(left).toBeGreaterThan(0);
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

describe('the wardrobe and the visitor', () => {
  const wardrobeTries = (test: AgentRig): WorldEvent[] => test.events.filter((event) => event.actorId === A && event.action === 'SET_STORAGE' && event.target === 'wardrobe');

  it('asked for by a body while the visitor stands where its door opens, the door is refused by name, the body says so once by voice, tries another part and leaves it alone; the visitor gone, it is not refused by the visitor again', async () => {
    const test = rig();
    // The visitor in the doorway, where the door-side leaf comes to rest.
    test.state.human.position = { x: 0.95, y: 0, z: 0.18 };
    Object.assign(test.state.agents[B].profile.preferences, bright);
    Object.assign(test.state.agents[A].profile.preferences, dimAndLoud, { novelty: 1, stability: 0, acousticActivity: 0.7 });
    const refused = await until(test, 0, 90_000, () => wardrobeTries(test).some((event) => event.status === 'rejected'));
    expect(refused, 'a body out for the new comes up to the wardrobe').toBeGreaterThan(0);
    expect(wardrobeTries(test)[0]).toMatchObject({ status: 'rejected', reasonCode: 'OCCUPIED', reasonDetail: 'The visitor stands where it would open.' });
    // Said once, by voice, to the visitor.
    const asked = await until(test, refused + 250, refused + 6000, () => test.events.some((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.addressee === HUMAN_ACTOR_ID && event.status === 'accepted'));
    expect(asked).toBeGreaterThan(0);
    expect(test.runtime.getLab().behaviour.find((entry) => entry.actorId === A && entry.intention === 'ask-visitor:wardrobe')).toMatchObject({ action: 'PLAY_SOUND', status: 'accepted', motive: 'recovery:ask-visitor:wardrobe' });
    // Left alone for a while: no second try in the next two minutes, and one pulse, not a row of them.
    await until(test, asked + 250, asked + 120_000, () => false);
    expect(wardrobeTries(test)).toHaveLength(1);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.addressee === HUMAN_ACTOR_ID)).toHaveLength(1);
    // Meanwhile it tries another part, and the wardrobe is not refused by the visitor again once the visitor has stepped aside.
    expect(test.events.some((event) => event.actorId === A && event.action === 'SET_STORAGE' && event.target !== 'wardrobe' && event.status === 'accepted'), 'another part is tried meanwhile').toBe(true);
    test.state.human.position = { x: 0.3, y: 0, z: 3.25 };
    const again = await until(test, asked + 120_250, asked + 360_000, () => wardrobeTries(test).length > 1);
    expect(again).toBeGreaterThan(0);
    expect(wardrobeTries(test).slice(1).every((event) => event.reasonDetail !== 'The visitor stands where it would open.'), 'no later refusal names the visitor').toBe(true);
    test.runtime.dispose();
  });
});
