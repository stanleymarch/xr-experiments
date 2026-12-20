import { describe, expect, it } from 'vitest';
import { LAMP_CUT_IN } from '../../../src/environment/room/lighting.js';
import { computeExtents } from '../../../src/simulation/state.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../../src/simulation/types.js';
import type { Preferences } from '../../../src/simulation/types.js';
import type { AgentRig } from './fixtures.js';
import { A, B, rig } from './fixtures.js';

/** Indifferent on every axis: only the preference a case names moves a body. */
const INDIFFERENT: Preferences = { illumination: 0.5, acousticActivity: 0.5, density: 0.5, space: 0.5, stability: 0.5, contact: 0.5, novelty: 0.5, form: 0.5 };
/** Every press of the shared switch RESIDENT//01 put in, accepted or refused. */
const presses = (test: AgentRig) => test.events.filter((event) => event.actorId === A && event.action === 'SET_LIGHT');
/** The accepted presses of the shared switch, as the level each carried. */
const pressed = (test: AgentRig) => presses(test).filter((event) => event.status === 'accepted').map((event) => event.value);
/** A room where neither body wants anything but what its case says. */
function quiet(): AgentRig {
  const test = rig();
  for (const actor of Object.values(test.state.agents)) Object.assign(actor.profile.preferences, INDIFFERENT);
  return test;
}
/**
 * RESIDENT//01 stands by the switch, where it is within reach of an arm, under
 * a lamp at `lamp`, wanting the light `illumination` says.
 */
function atTheSwitch(lamp: number, illumination: number, more: Partial<Preferences> = {}): AgentRig {
  const test = quiet();
  test.state.controls.ceiling_light = lamp;
  Object.assign(test.state.agents[A], { zoneId: 'entrance_zone', position: { x: 0.93, y: 0, z: 0.32 }, body: { scale: 1, form: 'compact', extents: computeExtents(A, 1, 'compact') } });
  Object.assign(test.state.agents[A].profile.preferences, { illumination }, more);
  return test;
}
/** The first time, a quarter second at a time, at which `done` holds, or -1 if none does by `till`. */
async function until(test: AgentRig, from: number, till: number, done: () => boolean): Promise<number> {
  for (let time = from; time <= till; time += 250) {
    await test.tick(time);
    if (done()) return time;
  }
  return -1;
}
/** The visitor at the switch returns the lamp to `value`, as soon as the two seconds since `changed` have passed. */
async function returned(test: AgentRig, value: number, changed: number): Promise<void> {
  await until(test, changed + LIMITS.lightMinIntervalMs, changed + LIMITS.lightMinIntervalMs + 2000, () => true);
  test.state.human.position = { x: 0.44, y: 0, z: 0.3 };
  expect(test.host.submit(HUMAN_ACTOR_ID, { action: 'SET_LIGHT', target: 'ceiling_light', value }).status, 'the visitor reaches the switch').toBe('accepted');
}

describe('the light drive works the switch as a rocker', () => {
  it('switches a lit lamp off with one press when the body wants little light, and then leaves it off', async () => {
    const test = atTheSwitch(1, 0.25);
    await until(test, 0, 60_000, () => false);
    expect(presses(test)).toEqual([expect.objectContaining({ status: 'accepted', motive: 'drive:illumination', value: 0 })]);
    expect(test.state.controls.ceiling_light).toBe(0);
    test.runtime.dispose();
  });

  it('switches a dark lamp on with one press when the body wants light, and then leaves it on', async () => {
    const test = atTheSwitch(0, 0.75);
    await until(test, 0, 60_000, () => false);
    expect(presses(test)).toEqual([expect.objectContaining({ status: 'accepted', motive: 'drive:illumination', value: 1 })]);
    expect(test.state.controls.ceiling_light).toBe(1);
    test.runtime.dispose();
  });

  it('leaves the lamp alone when the room is already dark or lit as the body wants it', async () => {
    for (const [lamp, illumination] of [[1, 0.7], [1, 0.95], [0, 0.3], [0, 0.05]] as const) {
      const test = atTheSwitch(lamp, illumination);
      await until(test, 0, 30_000, () => false);
      expect(presses(test), `lamp ${lamp}, illumination ${illumination}`).toHaveLength(0);
      expect(test.state.controls.ceiling_light).toBe(lamp);
      test.runtime.dispose();
    }
  });

  it('does not cross the room to brighten a lamp that already burns, shaded as the lower berth is, nor to put out one that is dark', async () => {
    for (const [lamp, illumination] of [[1, 0.9], [0, 0.1]] as const) {
      const test = quiet();
      test.state.controls.ceiling_light = lamp;
      test.state.agents[A].profile.preferences.illumination = illumination;
      expect(test.state.agents[A].zoneId).toBe('lower_bed');
      await until(test, 0, 30_000, () => false);
      expect(test.events.filter((event) => event.actorId === A && (event.action === 'MOVE' || event.action === 'SET_LIGHT')), `lamp ${lamp}, illumination ${illumination}`).toHaveLength(0);
      test.runtime.dispose();
    }
  });

  it('leaves a dark lamp off beside the light another body sheds, instead of reaching for the switch', async () => {
    const test = quiet();
    test.state.controls.ceiling_light = 0;
    const bed = test.state.agents[B].position;
    Object.assign(test.state.agents[A], { zoneId: 'far_bed', position: { x: bed.x, y: bed.y, z: bed.z - 0.3 } });
    test.state.agents[B].emitter = 0.8;
    test.state.agents[A].profile.preferences.illumination = 0.2;
    await until(test, 0, 30_000, () => false);
    expect(test.events.filter((event) => event.actorId === A && (event.action === 'MOVE' || event.action === 'SET_LIGHT'))).toHaveLength(0);
    expect(test.state.controls.ceiling_light).toBe(0);
    test.runtime.dispose();
  });

  it('reads a level the lamp does not burn at as off, and one it burns at as on', async () => {
    const unlit = atTheSwitch(LAMP_CUT_IN, 0.8);
    await until(unlit, 0, 20_000, () => unlit.state.controls.ceiling_light === 1);
    expect(pressed(unlit)).toEqual([1]);
    unlit.runtime.dispose();
    const dim = atTheSwitch(0.4, 0.2);
    await until(dim, 0, 20_000, () => dim.state.controls.ceiling_light === 0);
    expect(pressed(dim)).toEqual([0]);
    dim.runtime.dispose();
  });

  it('never touches the switch while it is indifferent about the light, in a dark room or a lit one', async () => {
    for (const lamp of [0, 1]) {
      for (const illumination of [0.4, 0.5, 0.6]) {
        const test = atTheSwitch(lamp, illumination);
        await until(test, 0, 15_000, () => false);
        expect(presses(test), `lamp ${lamp}, illumination ${illumination}`).toHaveLength(0);
        test.runtime.dispose();
      }
    }
  });

  it('leaves the lamp to a composition of its own that works on it: the composition asks the rocker, and the drive undoes nothing', async () => {
    const test = atTheSwitch(1, 0.2);
    // A dim level asked of the shared lamp is its off state: the lamp hangs on a rocker for everybody.
    test.host.applyRevision(A, { composition: { audience: 'self', light: { principle: 'steady', level: 0.4, periodSec: 16, target: 'ceiling_light' } }, waitSec: 60 });
    await until(test, 0, 45_000, () => false);
    expect(presses(test)).toEqual([expect.objectContaining({ status: 'accepted', motive: 'composition:comp-0001', value: 0 })]);
    expect(test.state.controls.ceiling_light).toBe(0);
    test.runtime.dispose();
  });

  it('lights itself instead of pressing a third time once the visitor has twice switched its lamp back', async () => {
    const test = atTheSwitch(0, 0.8, { novelty: 0.6 });
    const lit = await until(test, 0, 20_000, () => test.state.controls.ceiling_light === 1);
    expect(lit).toBeGreaterThanOrEqual(0);
    await returned(test, 0, lit);
    const again = await until(test, lit + LIMITS.lightMinIntervalMs + 250, 60_000, () => test.state.controls.ceiling_light === 1);
    expect(again).toBeGreaterThan(0);
    await returned(test, 0, again);
    const settled = await until(test, again + LIMITS.lightMinIntervalMs + 250, 90_000, () => test.events.some((event) => event.actorId === A && event.action === 'SET_LOCAL_LIGHT'));
    expect(settled, 'the body finds another way').toBeGreaterThan(0);
    expect(test.events.find((event) => event.actorId === A && event.action === 'SET_LOCAL_LIGHT')).toMatchObject({ status: 'accepted', motive: 'drive:strategy:own-light', value: 0.8 });
    await until(test, settled + 250, settled + 60_000, () => false);
    expect(pressed(test)).toEqual([1, 1]);
    expect(test.state.controls.ceiling_light).toBe(0);
    test.runtime.dispose();
  });

  it('moves its preference toward the room instead, when it is a steady body whose lamp was twice returned', async () => {
    const test = atTheSwitch(1, 0.25, { stability: 0.7 });
    const dark = await until(test, 0, 20_000, () => test.state.controls.ceiling_light === 0);
    expect(dark).toBeGreaterThanOrEqual(0);
    await returned(test, 1, dark);
    const again = await until(test, dark + LIMITS.lightMinIntervalMs + 250, 60_000, () => test.state.controls.ceiling_light === 0);
    expect(again).toBeGreaterThan(0);
    await returned(test, 1, again);
    const settled = await until(test, again + LIMITS.lightMinIntervalMs + 250, 90_000, () => test.events.some((event) => event.actorId === A && event.action === 'UPDATE_PREFERENCE'));
    expect(settled, 'the body gives ground').toBeGreaterThan(0);
    expect(test.events.find((event) => event.actorId === A && event.action === 'UPDATE_PREFERENCE')).toMatchObject({ status: 'accepted', motive: 'drive:strategy:accommodate', target: 'illumination', value: 0.45 });
    await until(test, settled + 250, settled + 60_000, () => false);
    expect(pressed(test)).toEqual([0, 0]);
    test.runtime.dispose();
  });
});
