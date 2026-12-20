import { afterEach, describe, expect, it, vi } from 'vitest';
import { HUMAN_ACTOR_ID, LIMITS } from '../../src/simulation/types.js';
import { lampOn } from '../../src/environment/room/lighting.js';
import { findFreeSpot, isValidPropPosition, planPath } from '../../src/simulation/spatial.js';
import { ZONES } from '../../src/environment/room-layout.js';
import { A, B, MockProvider, rig } from '../unit/agents/fixtures.js';
import type { AgentRig } from '../unit/agents/fixtures.js';
import type { AgentRuntimeOptions } from '../../src/runtime/contracts.js';

const live: AgentRig[] = [];
function setup(provider: MockProvider | null = new MockProvider(), options: Partial<AgentRuntimeOptions> = {}): AgentRig {
  const instance = rig(provider, options);
  live.push(instance);
  return instance;
}
afterEach(() => { for (const instance of live.splice(0)) instance.runtime.dispose(); vi.useRealTimers(); });

describe('hybrid scheduling and cancellation', () => {
  it('persists WAIT and does not request another cognitive turn before it expires', async () => {
    const provider = new MockProvider('local', () => '{"waitSec":60}'), test = setup(provider);
    test.state.agents[B].nextDueMs = 100_000;
    await test.tick(1500);
    expect(provider.calls).toHaveLength(1);
    expect(test.state.agents[A].nextDueMs).toBe(61_500);
    await test.tick(61_499);
    expect(provider.calls).toHaveLength(1);
    await test.tick(61_500);
    expect(provider.calls).toHaveLength(2);
    expect(test.runtime.getLab().decisions[0].status).toBe('accepted');
  });
  it('has one generation in flight globally when both inhabitants are due', async () => {
    let release!: (text: string) => void;
    const provider = new MockProvider('local', () => new Promise<string>((resolve) => { release = resolve; })), test = setup(provider);
    test.state.agents[A].nextDueMs = test.state.agents[B].nextDueMs = 0;
    await test.tick(0);
    await test.tick(1000);
    expect(provider.calls).toHaveLength(1);
    expect(provider.maximum).toBe(1);
    expect(test.runtime.getLab().scheduler.activeActor).toBe(A);
    release('{"waitSec":60}');
    await test.settle();
    await test.tick(1500);
    expect(provider.calls).toHaveLength(2);
    expect(test.runtime.getLab().scheduler.activeActor).toBe(B);
    release('{"waitSec":60}');
    await test.settle();
  });
  it('repairs malformed output exactly once and only commits accepted memory', async () => {
    const provider = new MockProvider('local', (_request, _signal, index) => index === 0 ? '{"preferences":{"illumination":5},"memory":"Do not commit.","waitSec":20}' : '{"memory":"Accepted note.","waitSec":30}');
    const test = setup(provider);
    await test.tick(1500);
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1].request.messages[1].content).toContain('Validation error');
    expect(test.state.agents[A].profile.memory.map((note) => note.text)).toEqual(['Accepted note.']);
    const cognitive = test.events.filter((event) => event.actorId === A && event.layer === 'cognitive');
    expect(new Set(cognitive.map((event) => event.decisionId)).size).toBe(1);
    expect(test.runtime.getLab().decisions.some((entry) => entry.status === 'rejected' && entry.raw?.includes('Do not commit.'))).toBe(true);
    expect(test.runtime.getLab().decisions[0]).toMatchObject({ status: 'accepted', repairUsed: true });
  });
  it('stops after the single failed repair and persists a ten-second pause', async () => {
    const provider = new MockProvider('local', () => '{"rules":["invalid"],"memory":"Never committed.","waitSec":20}'), test = setup(provider);
    test.state.agents[B].nextDueMs = 100_000;
    await test.tick(1500);
    expect(provider.calls).toHaveLength(2);
    expect(test.state.agents[A].profile.memory).toEqual([]);
    expect(test.state.agents[A].nextDueMs).toBe(11_500);
    const failedWait = test.events.find((event) => event.actorId === A && event.action === 'WAIT');
    expect(failedWait?.observation?.physical.status).toBe('disabled');
    expect(failedWait?.raw).toContain('Never committed.');
    expect(failedWait?.note).toBeTypeOf('string');
    expect(test.runtime.getLab().decisions[0]).toMatchObject({ status: 'error', repairUsed: true });
    await test.tick(11_500);
    const schema = provider.calls[2].request.messages[1].content.split('Output schema')[1];
    expect(schema).toContain('reduced');
    expect(schema).not.toContain('Rule=');
  });
  it('aborts on timeout and ignores a provider that resolves after abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release!: (text: string) => void;
    const provider = new MockProvider('local', () => new Promise<string>((resolve) => { release = resolve; }));
    const test = setup(provider, { inferenceTimeoutMs: 100 });
    await test.tick(1500);
    await vi.advanceTimersByTimeAsync(100);
    expect(provider.calls[0].signal?.aborted).toBe(true);
    expect(test.runtime.getLab().decisions[0]).toMatchObject({ reasonCode: 'TIMEOUT' });
    const count = test.events.length;
    release('{"memory":"Late note.","waitSec":20}');
    await test.settle();
    expect(test.events).toHaveLength(count);
    expect(test.state.agents[A].profile.memory).toEqual([]);
  });
  it('stop prevents late resolves from changing events, memory or due times', async () => {
    let release!: (text: string) => void;
    const provider = new MockProvider('local', () => new Promise<string>((resolve) => { release = resolve; })), test = setup(provider);
    await test.tick(1500);
    const before = structuredClone(test.state), count = test.events.length;
    test.runtime.stop();
    expect(provider.calls[0].signal?.aborted).toBe(true);
    release('{"memory":"Late note.","waitSec":20}');
    await test.settle();
    await test.tick(2000);
    expect(test.events).toHaveLength(count);
    expect(test.state.agents[A].profile.memory).toEqual(before.agents[A].profile.memory);
    expect(test.state.agents[A].nextDueMs).toBe(before.agents[A].nextDueMs);
  });
  it('keeps behaviour live while cognition waits for a ready provider', async () => {
    const provider = new MockProvider();
    provider.status = { state: 'compiling' };
    const test = setup(provider);
    test.state.agents[A].profile.preferences.acousticActivity = 0.9;
    await test.tick(0);
    await test.tick(5000);
    expect(provider.calls).toHaveLength(0);
    expect(test.events.some((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.status === 'accepted')).toBe(true);
    provider.status = { state: 'ready' };
    await test.tick(5250);
    expect(provider.calls).toHaveLength(1);
  });
  it('enforces six simulation seconds between remote attempts, including repair', async () => {
    const provider = new MockProvider('remote', (_request, _signal, index) => index === 0 ? 'invalid' : '{"waitSec":60}'), test = setup(provider);
    test.state.agents[A].nextDueMs = test.state.agents[B].nextDueMs = 0;
    await test.tick(0);
    expect(provider.calls).toHaveLength(1);
    await test.tick(5999);
    expect(provider.calls).toHaveLength(1);
    await test.tick(6000);
    expect(provider.calls).toHaveLength(2);
    await test.tick(11_999);
    expect(provider.calls).toHaveLength(2);
    await test.tick(12_000);
    expect(provider.calls).toHaveLength(3);
  });
  it('pauses both layers, cancels inference and resumes from a fresh observation', async () => {
    let release!: (text: string) => void;
    const provider = new MockProvider('local', (_request, _signal, index) => index === 0 ? new Promise<string>((resolve) => { release = resolve; }) : '{"waitSec":60}'), test = setup(provider);
    await test.tick(1500);
    test.runtime.pause();
    test.state.agents[A].profile.preferences.illumination = 0.1;
    await test.tick(3000);
    const count = test.events.length;
    release('{"memory":"Stale.","waitSec":20}');
    await test.settle();
    expect(test.events).toHaveLength(count);
    test.state.controls.ceiling_light = 0.25;
    test.runtime.resume();
    await test.tick(3250);
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1].request.messages[1].content).toContain('"ceilingLight":0.25');
    expect(test.state.agents[A].profile.memory).toEqual([]);
  });
  it('throttles salient wakes by the minimal cognitive interval', async () => {
    const provider = new MockProvider('local', () => '{"waitSec":120}'), test = setup(provider);
    test.state.agents[B].nextDueMs = 100_000;
    await test.tick(1500);
    test.runtime.wake(A, 'human-intervention');
    await test.tick(20_000);
    expect(provider.calls).toHaveLength(1);
    test.runtime.wake(A, 'human-intervention');
    await test.tick(21_500);
    expect(provider.calls).toHaveLength(1);
    test.runtime.wake(A, 'human-intervention');
    await test.tick(21_750);
    expect(provider.calls).toHaveLength(2);
  });
  it('uses procedural cognition without touching a supplied provider in mode A', async () => {
    const provider = new MockProvider(), test = setup(provider, { mode: 'A', seed: 80 });
    await test.tick(1999);
    expect(test.runtime.getLab().decisions).toEqual([]);
    await test.tick(2000);
    expect(test.runtime.getLab().decisions[0]).toMatchObject({ actorId: A, provider: 'procedural-baseline', revision: { composition: { light: { principle: 'steady' } } } });
    await test.tick(2250);
    expect(test.runtime.getLab().decisions).toHaveLength(1);
    await test.tick(20_000);
    expect(test.runtime.getLab().decisions[0].actorId).toBe(B);
    await test.tick(38_000);
    expect(test.runtime.getLab().decisions[0]).toMatchObject({ actorId: A, revision: { composition: { spatial: { count: expect.any(Number) } } } });
    expect(provider.calls).toHaveLength(0);
    expect(test.runtime.getLab().scheduler.cognition).toBe('procedural');
  });
  it('resumes after stop with a fresh actor observation and ignores duplicate notifications', async () => {
    const provider = new MockProvider(), test = setup(provider);
    test.state.agents[B].nextDueMs = 100_000;
    test.state.human.position = { x: 0.44, y: 0, z: 0.1 };
    const result = test.host.submit(HUMAN_ACTOR_ID, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0.1 });
    expect(result.status).toBe('accepted');
    test.runtime.notify(result.event);
    test.runtime.stop();
    await test.tick(1500);
    expect(provider.calls).toHaveLength(0);
    test.runtime.resume();
    await test.tick(1750);
    expect(provider.calls).toHaveLength(1);
    const input = JSON.parse(provider.calls[0].request.messages[1].content.split('\n')[0]);
    expect(input.actorId).toBe(A);
    expect(input.world.ceilingLight).toBe(0);
    expect(input.changes).toHaveLength(1);
  });
  it('repairs a world-invalid composition atomically without committing its memory', async () => {
    const provider = new MockProvider('local', (_request, _signal, index) => index === 0 ? '{"composition":{"audience":"RESIDENT//00","light":{"principle":"steady","target":"own_emitter","level":0.5,"periodSec":20}},"memory":"Rejected batch.","waitSec":20}' : '{"memory":"Valid batch.","waitSec":20}');
    const test = setup(provider);
    await test.tick(1500);
    expect(provider.calls).toHaveLength(2);
    expect(test.state.agents[A].profile.memory.map((note) => note.text)).toEqual(['Valid batch.']);
    expect(test.state.agents[A].profile.composition).toBeNull();
    expect(test.runtime.getLab().decisions[0]).toMatchObject({ status: 'accepted', repairUsed: true });
  });
});

describe('embodied realization through the shared executor', () => {
  it('moves to the switch approach before switching the shared light on, never OUT_OF_REACH', async () => {
    const test = setup();
    // A dark room; RESIDENT//01 wants the light and RESIDENT//02 keeps out of its way.
    test.state.controls.ceiling_light = 0;
    test.state.agents[A].profile.preferences.illumination = 0.95;
    test.state.agents[B].profile.preferences.illumination = 0.5;
    await test.tick(0);
    expect(test.events.filter((event) => event.layer === 'behaviour' && event.actorId === A).map((event) => event.action)).toEqual(['MOVE']);
    expect(test.state.agents[A].motion?.reservedZone).toBe('entrance_zone');
    await test.tick(test.state.agents[A].motion!.durationMs);
    expect(test.state.controls.ceiling_light).toBe(1);
    expect(test.events.some((event) => event.reasonCode === 'OUT_OF_REACH')).toBe(false);
    expect(test.runtime.getLab().behaviour[0]).toMatchObject({ action: 'SET_LIGHT', status: 'accepted', motive: 'drive:illumination' });
  });
  it('works the shared lamp as a rocker through a whole session: every press a body makes carries 0 or 1 and flips the lamp, whatever the bodies come to want', async () => {
    const wants: Record<string, readonly string[]> = {
      [A]: ['{"preferences":{"illumination":0.2},"memory":"The dark.","waitSec":20}', '{"rules":[{"when":{"kind":"always"},"then":{"preferences":{"illumination":0.3}}}],"waitSec":20}', '{"preferences":{"illumination":0.9},"waitSec":20}'],
      [B]: ['{"preferences":{"illumination":0.85},"waitSec":20}', '{"preferences":{"illumination":0.45},"memory":"Half is still lit.","waitSec":20}', '{"preferences":{"illumination":0.1},"waitSec":20}'],
    };
    const turns: Record<string, number> = {};
    const provider = new MockProvider('local', (request) => {
      const input: unknown = JSON.parse(request.messages[1].content.split('\n')[0]);
      const actorId = typeof input === 'object' && input !== null && 'actorId' in input && typeof input.actorId === 'string' ? input.actorId : '';
      return wants[actorId][turns[actorId] = (turns[actorId] ?? 0) % wants[actorId].length];
    });
    const test = setup(provider);
    for (let time = 0; time <= 240_000; time += 250) await test.tick(time);
    const presses = test.events.filter((event) => event.layer === 'behaviour' && event.action === 'SET_LIGHT' && event.motive === 'drive:illumination');
    expect(presses.filter((event) => event.status === 'accepted').length, 'the bodies work the switch').toBeGreaterThan(2);
    for (const event of presses) expect([0, 1], `${event.actorId} at ${event.simulationTimeMs} ms pressed ${event.value}`).toContain(event.value);
    for (const event of presses.filter((item) => item.status === 'accepted')) {
      // An accepted press is a whole throw of the rocker, from whatever level the lamp was at.
      const change = event.changes.find((item) => item.kind === 'control')!;
      if (change.kind === 'control') expect([change.after === event.value, lampOn(change.before) !== lampOn(change.after)], `${event.actorId} at ${event.simulationTimeMs} ms`).toEqual([true, true]);
    }
    expect(presses.filter((event) => event.status === 'rejected').map((event) => event.reasonCode).every((code) => code === 'RATE_LIMITED')).toBe(true);
  });
  it('realizes acoustic modulation and stops its source when the composition is removed', async () => {
    const test = setup();
    test.host.applyRevision(A, { composition: { audience: 'self', acoustic: { principle: 'drone-stack', gain: 0.06, frequencyHz: 180, periodSec: 2 } }, waitSec: 60 });
    await test.tick(0);
    await test.tick(2000);
    expect(test.state.agents[A].sound?.frequencyHz).toBeGreaterThan(180);
    test.host.applyRevision(A, { composition: null, waitSec: 60 });
    await test.tick(4000);
    expect(test.state.agents[A].sound).toBeNull();
    expect(test.events.filter((event) => event.layer === 'behaviour' && event.actorId === A).map((event) => event.action)).toEqual(['PLAY_SOUND', 'MODULATE_SOUND', 'STOP_SOUND']);
  });
  it('spaces shared composition light commands by at least the safety interval', async () => {
    const test = setup();
    test.host.submit(A, { action: 'MOVE', target: 'entrance_zone' });
    const arrival = test.state.agents[A].motion!.durationMs;
    await test.tick(arrival);
    test.host.applyRevision(A, { composition: { audience: 'self', light: { principle: 'alternating', level: 0.9, periodSec: 16, target: 'ceiling_light' } }, waitSec: 60 });
    await test.tick(arrival + 250);
    await test.tick(arrival + 8250);
    await test.tick(arrival + 16_250);
    const lights = test.events.filter((event) => event.layer === 'behaviour' && event.action === 'SET_LIGHT' && event.status === 'accepted');
    expect(lights.length).toBeGreaterThanOrEqual(2);
    for (let index = 1; index < lights.length; index += 1) expect(lights[index].simulationTimeMs - lights[index - 1].simulationTimeMs).toBeGreaterThanOrEqual(LIMITS.lightMinIntervalMs);
    expect(test.events.some((event) => event.reasonCode === 'RATE_LIMITED')).toBe(false);
  });
  it('places and arranges at most three bounded props on valid supporting positions', async () => {
    const test = setup();
    test.host.applyRevision(A, { composition: { audience: 'self', spatial: { principle: 'axis', anchor: 'lower_bed', count: 3 } }, waitSec: 60 });
    for (let time = 0; time <= 12_000; time += 1500) await test.tick(time);
    const props = Object.values(test.state.props).filter((prop) => prop.ownerId === A);
    expect(props).toHaveLength(3);
    for (const prop of props) {
      expect(prop.size).toBeLessThanOrEqual(LIMITS.propFootprint);
      expect(isValidPropPosition(test.state, prop.position, prop.size, prop.id)).toBe(true);
    }
    expect(test.events.some((event) => event.action === 'MOVE_OBJECT' && event.status === 'accepted')).toBe(true);
    expect(test.events.some((event) => event.reasonCode === 'OUT_OF_REACH')).toBe(false);
  });
  it('lays an edge composition along the one border of the place the composer can reach', async () => {
    const test = setup();
    // The composer stands at the bunk's far end: the opposite border is beyond its arm.
    test.state.agents[A].position.x = 1.86;
    // Only the arrangement matters here: every inclination is held indifferent, so nothing moves the composer or grows its body.
    Object.assign(test.state.agents[A].profile.preferences, { illumination: 0.5, acousticActivity: 0.5, novelty: 0.5, space: 0.5, density: 0.5, contact: 0.5, stability: 0.5, form: 0.5 });
    test.host.applyRevision(A, { composition: { audience: 'self', spatial: { principle: 'edge', anchor: 'lower_bed', count: 2 } }, waitSec: 60 });
    for (let time = 0; time <= 12_000; time += 1500) await test.tick(time);
    const zone = ZONES.find((entry) => entry.id === 'lower_bed')!;
    const props = Object.values(test.state.props).filter((prop) => prop.ownerId === A);
    expect(props).toHaveLength(2);
    const toBorders = props.map((prop) => ({ west: prop.position.x - zone.rect.x[0], east: zone.rect.x[1] - prop.position.x, south: prop.position.z - zone.rect.z[0], north: zone.rect.z[1] - prop.position.z }));
    // Both objects take the same, the composer's own, side of the place (the free spots keep clear of where it stands).
    const nearest = (entry: typeof toBorders[number]) => (['west', 'east', 'south', 'north'] as const).reduce((best, side) => (entry[side] < entry[best] ? side : best));
    const sides = new Set(toBorders.map(nearest));
    expect([...sides]).toEqual(['east']);
    for (const entry of toBorders) expect(entry.east).toBeLessThanOrEqual(0.35);
  });
  it('drops an intention after three real spatial rejections and logs recovery', async () => {
    const test = setup();
    test.state.agents[A].position.x = 2.12;
    // Only the body matters here: every other inclination is held indifferent, so no drive comes before it.
    // A porous body at scale 1.16 is what the form asks for; at the far edge of the berth it does not fit.
    Object.assign(test.state.agents[A].profile.preferences, { illumination: 0.5, acousticActivity: 0.5, novelty: 0.5, space: 0.5, density: 0.5, contact: 0.5, stability: 0.5, form: 0.7 });
    await test.tick(0);
    await test.tick(1500);
    await test.tick(3000);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'RESIZE_BODY' && event.status === 'rejected')).toHaveLength(3);
    expect(test.runtime.getLab().behaviour.some((entry) => entry.action === 'DROP_INTENTION' && entry.motive === 'recovery:form')).toBe(true);
    await test.tick(4500);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'RESIZE_BODY')).toHaveLength(3);
  });
  it('never grows past the ladder while it rests on the upper berth', async () => {
    const test = setup();
    const otherStart = { position: test.state.agents[B].position, zoneId: test.state.agents[B].zoneId };
    const spot = findFreeSpot(test.state, 'upper_bed', test.state.agents[A].body.extents, A);
    expect(spot).not.toBeNull();
    Object.assign(test.state.agents[A], { zoneId: 'upper_bed', position: spot });
    Object.assign(test.state.agents[A].profile.preferences, { illumination: 0.5, acousticActivity: 0.5, novelty: 0.5, space: 0.5, density: 0.5, contact: 0.5, stability: 0.5, form: 0.7 });
    await test.tick(0);
    await test.tick(1500);
    await test.tick(1500);
    // The other body is set back where it started, at rest: only the ladder is in question here.
    Object.assign(test.state.agents[B], { motion: null, position: { ...otherStart.position }, zoneId: otherStart.zoneId, reservation: null });
    // A porous body 1.16 times its size is what the form asks for, and gathered for the ladder it is 0.24 m across where the ladder takes 0.26.
    expect(test.state.agents[A].body.scale).toBe(1.16);
    expect(test.state.agents[A].body.form).toBe('porous');
    expect(test.events.some((event) => event.actorId === A && event.action === 'RESIZE_BODY' && event.status === 'accepted')).toBe(true);
    expect(test.state.agents[A].zoneId).toBe('upper_bed');
    expect(planPath(test.state, A, 'floor_zone_02'), 'the way down the ladder stays open').toMatchObject({ ok: true });
  });
  it('lights itself when it has been shut out of the switch for thirty seconds, and then leaves the light alone', async () => {
    const test = setup(new MockProvider('local', () => '{"waitSec":600}'));
    // RESIDENT//02 wants the room bright and is content with its body as it is; nobody here revises anything.
    Object.assign(test.state.agents[B].profile.preferences, { illumination: 0.8, form: 0.5 });
    // A dark room, and the visitor standing a step inside the doorway: every place from which the switch is in reach is taken. RESIDENT//01 is kept indifferent on its bunk.
    test.state.controls.ceiling_light = 0;
    test.state.human.position = { x: 0.93, y: 0, z: 0.64 };
    Object.assign(test.state.agents[A].profile.preferences, { illumination: 0.5, acousticActivity: 0.5, novelty: 0.5, space: 0.5, density: 0.5, contact: 0.5, stability: 0.5, form: 0.5 });
    expect(planPath(test.state, B, 'entrance_zone').ok, 'the bright-loving body cannot get to the switch').toBe(false);
    const ownLight = (): number => test.events.filter((event) => event.actorId === B && event.action === 'SET_LOCAL_LIGHT').length;
    await test.tick(0);
    await test.tick(20_000);
    expect(ownLight(), 'not at once: the corner may clear').toBe(0);
    await test.tick(35_000);
    expect(test.events.find((event) => event.actorId === B && event.action === 'SET_LOCAL_LIGHT')).toMatchObject({ status: 'accepted', motive: 'drive:strategy:own-light' });
    expect(test.state.agents[B].emitter).toBeGreaterThan(0.05);
    // Its own light is not adjusted to and fro: the light is left alone for a while, and the body is free to do other things.
    await test.tick(75_000);
    expect(ownLight()).toBe(1);
    expect(test.events.filter((event) => event.actorId === B && event.action === 'SET_LIGHT')).toHaveLength(0);
  });
  it('answers a short sound from notified history after the source has already expired', async () => {
    const test = setup();
    // RESIDENT//02 is silent by inclination: only the short sound under test reaches RESIDENT//01.
    test.state.agents[B].profile.preferences.acousticActivity = 0.5;
    test.host.applyRevision(A, { composition: { audience: 'self', acoustic: { principle: 'call-response', gain: 0.06, frequencyHz: 180, periodSec: 8 } }, waitSec: 60 });
    test.host.submit(B, { action: 'PLAY_SOUND', target: B, value: { preset: 'pulse', gain: 0.08, frequencyHz: 400, durationSec: 0.2 } });
    await test.tick(2500);
    expect(test.state.agents[B].sound).toBeNull();
    expect(test.events.some((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.layer === 'behaviour' && event.simulationTimeMs === 2500)).toBe(true);
    await test.tick(4000);
    expect(test.state.agents[A].sound).toBeNull();
    await test.tick(6000);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.layer === 'behaviour')).toHaveLength(1);
  });
  it('renews a long-period hum before its thirty-second source expires', async () => {
    const test = setup();
    // The light is nobody's business here: nothing pre-empts the hum to go and change it.
    test.state.agents[B].profile.preferences.illumination = 0.5;
    test.host.applyRevision(A, { composition: { audience: 'self', acoustic: { principle: 'hum', gain: 0.06, frequencyHz: 180, periodSec: 60 } }, waitSec: 60 });
    await test.tick(0);
    await test.tick(10_000);
    await test.tick(20_000);
    await test.tick(31_000);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.layer === 'behaviour')).toHaveLength(1);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'MODULATE_SOUND')).toHaveLength(3);
    expect(test.state.agents[A].sound?.endsAtMs).toBeGreaterThan(31_000);
  });
  it('turns a sound that is already running into the timbre a composition asks for', async () => {
    const test = setup();
    test.host.submit(A, { action: 'PLAY_SOUND', target: A, value: { preset: 'hum', gain: 0.05, frequencyHz: 220, durationSec: 30 } });
    expect(test.state.agents[A].sound?.preset).toBe('hum');
    test.host.applyRevision(A, { composition: { audience: 'self', acoustic: { principle: 'rustle-drift', gain: 0.04, frequencyHz: 180, periodSec: 24 } }, waitSec: 60 });
    await test.tick(0);
    expect(test.state.agents[A].sound).toMatchObject({ preset: 'rustle', gain: 0.04 });
    await test.tick(10_000);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'MODULATE_SOUND')).toHaveLength(2);
    expect(test.state.agents[A].sound?.preset).toBe('rustle');
    // The drift stays around the composed pitch.
    const pitches = test.events.filter((event) => event.actorId === A && event.action === 'MODULATE_SOUND')
      .map((event) => (event.changes.find((change) => change.kind === 'actorSound') as { sound: { frequencyHz: number } }).sound.frequencyHz / 180);
    for (const pitch of pitches) expect(Math.abs(pitch - 1)).toBeLessThanOrEqual(0.13);
  });
  it('keeps pulse onsets on their declared period without extending it by release time', async () => {
    const test = setup();
    test.host.applyRevision(A, { composition: { audience: 'self', acoustic: { principle: 'pulse', gain: 0.06, frequencyHz: 180, periodSec: 2 } }, waitSec: 60 });
    for (let time = 0; time <= 4000; time += 1000) await test.tick(time);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'PLAY_SOUND' && event.layer === 'behaviour').map((event) => event.simulationTimeMs)).toEqual([0, 2000, 4000]);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'STOP_SOUND' && event.derived).map((event) => event.simulationTimeMs)).toEqual([1000, 3000]);
  });
  it('realizes an invitation by moving to the entrance and opening the door first', async () => {
    const test = setup();
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    await test.tick(0);
    expect(test.state.agents[A].motion?.reservedZone).toBe('entrance_zone');
    const arrival = test.state.agents[A].motion!.durationMs;
    await test.tick(arrival);
    expect(test.state.controls.door).toBe(1);
    await test.tick(arrival + 1500);
    const invitation = test.events.find((event) => event.actorId === A && event.action === 'INVITE_VISITOR');
    expect(invitation?.status).toBe('accepted');
    expect(test.state.agents['VISITOR//01'].invitedBy).toBe(A);
    expect(test.state.agents[A].profile.inviteIntent).toBe(false);
    await test.tick(arrival + 3000);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'INVITE_VISITOR')).toHaveLength(1);
  });
  it('refuses on record an invitation that cannot start', async () => {
    const test = setup();
    // Seen live: the visitor stands in the doorway, where a guest would come in: the inviter has nowhere to stand to open the door.
    test.state.human.position = { x: 0.93, y: 0, z: 0.64 };
    test.host.applyRevision(A, { invite: true, waitSec: 60 });
    await test.tick(0);
    const refused = test.events.filter((event) => event.actorId === A && event.action === 'MOVE');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ status: 'rejected', reasonCode: 'PATH_BLOCKED' });
    expect(test.runtime.getLab().behaviour).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: A, action: 'MOVE', status: 'rejected', reason: 'PATH_BLOCKED', motive: 'invite:invite:profile' }),
    ]));
    // The refusal is a recent outcome of the inviter, visible to its next revision.
    expect(test.state.agents[A].recentOutcomes.some((outcome) => outcome.action === 'MOVE' && outcome.status === 'rejected' && outcome.reasonCode === 'PATH_BLOCKED')).toBe(true);
    // One refusal ends this invitation; nothing keeps trying in the background.
    await test.tick(20_000);
    expect(test.events.filter((event) => event.actorId === A && event.action === 'MOVE')).toHaveLength(1);
  });
});
