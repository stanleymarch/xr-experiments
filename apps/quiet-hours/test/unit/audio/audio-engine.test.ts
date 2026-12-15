import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAudioEngine, makeLimiterCurve, MASTER_CEILING } from '../../../src/audio/audio-engine.js';
import type { AudioEngine } from '../../../src/audio/audio-engine.js';
import { layoutToWorld } from '../../../src/environment/room-layout.js';
import { LIMITS } from '../../../src/simulation/types.js';
import type { SharedControls } from '../../../src/simulation/types.js';
import { AGENT_VOICE_MAKEUP, AGENT_VOICE_PEAK, clampFrequency, clampGain, createNoiseBuffer } from '../../../src/audio/recipes.js';
import { apertureOpenness, roomFilterFor, ROOM_FILTER_BOUNDS } from '../../../src/audio/room-acoustics.js';
import {
  FakeAudioContext, FakeAudioNode, FakeBufferSource, FakeFilter, FakeGain,
  FakeOscillator, FakePanner, FakeShaper, FakeSource,
} from './fake-audio-context.js';

const position = { x: 1.68, y: 1.1, z: 1.05 };
const controls: SharedControls = {
  ceiling_light: 0.6, door: 0, window: 0, curtain: 0, laptop_lid: 1, laptop_screen: 0.3,
};
let engine: AudioEngine;
let ctx: FakeAudioContext;

beforeEach(() => {
  FakeAudioContext.instances = [];
  vi.stubGlobal('AudioContext', FakeAudioContext);
  engine = createAudioEngine();
});
afterEach(async () => {
  await engine.dispose();
  vi.unstubAllGlobals();
});

async function start(): Promise<void> {
  await engine.start();
  ctx = FakeAudioContext.instances[0];
}

function voiceGraph(): { panner: FakePanner; trim: FakeGain; filter: FakeFilter; level: FakeGain } {
  const panners = ctx.nodes.filter((node): node is FakePanner => node instanceof FakePanner);
  const panner = panners[panners.length - 1];
  const trim = [...panner.inputs][0] as FakeGain;
  const filter = [...trim.inputs][0] as FakeFilter;
  return { panner, trim, filter, level: [...filter.inputs][0] as FakeGain };
}

describe('master audio safety', () => {
  it('creates no context before the explicit start and builds the ordered safety chain once', async () => {
    engine.playHousehold('click', position);
    engine.startAgentSound('A', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position);
    expect(FakeAudioContext.instances).toHaveLength(0);
    await start();
    const edges = ctx.connections.map(([from, to]) => [from.kind, to instanceof FakeAudioNode ? to.kind : 'param']);
    expect(edges.slice(0, 4)).toEqual([
      ['gain', 'gain'], ['gain', 'compressor'], ['compressor', 'shaper'], ['shaper', 'destination'],
    ]);
    await engine.start();
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(ctx.connections).toHaveLength(4);
    expect(ctx.state).toBe('running');
  });

  it('mutes the master gain in the same call and preserves volume while muted', async () => {
    await start();
    const master = ctx.nodes.filter((node): node is FakeGain => node instanceof FakeGain)[1];
    engine.setVolume(0.37);
    expect(master.gain.value).toBe(0.37);
    engine.setMuted(true);
    expect(master.gain.value).toBe(0);
    engine.setVolume(0.62);
    expect(master.gain.value).toBe(0);
    engine.setMuted(false);
    expect(master.gain.value).toBe(0.62);
    engine.setVolume(9);
    expect(master.gain.value).toBe(1);
    engine.setVolume(-9);
    expect(master.gain.value).toBe(0);
  });

  it('honors mute and volume chosen before context creation', async () => {
    engine.setVolume(0.23);
    engine.setMuted(true);
    await start();
    const master = ctx.nodes.filter((node): node is FakeGain => node instanceof FakeGain)[1];
    expect(master.gain.value).toBe(0);
    engine.setMuted(false);
    expect(master.gain.value).toBe(0.23);
  });

  it('bounds every transfer sample to the ceiling without post-shaping oversampling', async () => {
    expect(MASTER_CEILING).toBe(0.89);
    const curve = makeLimiterCurve(MASTER_CEILING);
    const mid = (curve.length - 1) / 2;
    expect(curve[mid]).toBe(0);
    for (let i = 0; i < curve.length; i++) {
      expect(Math.abs(curve[i])).toBeLessThanOrEqual(MASTER_CEILING);
      expect(curve[i]).toBeCloseTo(-curve[curve.length - i - 1], 6);
      if (i > 0) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
    }
    await start();
    const shaper = ctx.nodes.find((node): node is FakeShaper => node instanceof FakeShaper)!;
    expect(shaper.oversample).toBe('none');
  });
});

describe('agent source lifecycle and placement', () => {
  it.each(['pulse', 'hum', 'rustle'] as const)('disconnects every %s node, including modulation, after a soft stop', async (preset) => {
    await start();
    const first = ctx.nodes.length;
    engine.startAgentSound('A', { preset, gain: 0.15, frequencyHz: 400 }, position);
    const { panner, trim } = voiceGraph();
    const nodes = ctx.nodes.slice(first);
    const sources = nodes.filter((node): node is FakeSource => node instanceof FakeSource);
    expect(engine.stopAgentSound('A')).toBe(true);
    expect(trim.gain.events).toContainEqual({ kind: 'target', value: 0, time: 0, timeConstant: 0.0015 });
    for (const source of sources) expect(source.stops[source.stops.length - 1]).toBeCloseTo(0.012);
    ctx.advanceTo(0.1);
    expect(panner.outputs.size).toBe(0);
    for (const node of nodes) expect(node.outputs.size).toBe(0);
    expect(engine.stopAgentSound('A')).toBe(false);
    expect(engine.modulateAgentSound('A', { gain: 0.1, frequencyHz: 300 })).toBe(false);
  });

  it('moves the actual source panner in world coordinates derived from layout', async () => {
    await start();
    engine.startAgentSound('A', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position);
    const { panner } = voiceGraph();
    expect(panner.distanceModel).toBe('inverse');
    expect(panner.refDistance).toBe(0.5);
    expect(panner.maxDistance).toBe(6);
    expect(panner.positionX.target).toBeCloseTo(layoutToWorld(position).x);
    const moved = { x: 0.95, y: 0.7, z: 2.4 };
    expect(engine.moveAgentSound('A', moved)).toBe(true);
    const world = layoutToWorld(moved);
    expect(panner.positionX.target).toBeCloseTo(world.x);
    expect(panner.positionY.target).toBeCloseTo(world.y);
    expect(panner.positionZ.target).toBeCloseTo(world.z);
  });

  it('faces layout yaw and applies a listener pose supplied before start', async () => {
    engine.updateListener({ position: { x: 0.95, y: 1.6, z: 0.18 }, yaw: 0 });
    await start();
    expect(ctx.listener.positionX.target).toBeCloseTo(0);
    expect(ctx.listener.positionY.target).toBeCloseTo(1.6);
    expect(ctx.listener.positionZ.target).toBeCloseTo(0);
    expect(ctx.listener.forwardZ.target).toBe(-1);
    engine.updateListener({ position, yaw: Math.PI / 2 });
    expect(ctx.listener.forwardX.target).toBeCloseTo(1);
    expect(ctx.listener.forwardZ.target).toBeCloseTo(0);
  });

  it('pause removes ongoing agent sounds and resume never resurrects them', async () => {
    await start();
    engine.startAgentSound('A', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position);
    const { panner } = voiceGraph();
    engine.pause();
    ctx.advanceTo(0.1);
    expect(panner.outputs.size).toBe(0);
    expect(engine.startAgentSound('B', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position)).toBe(false);
    const count = ctx.nodes.length;
    engine.resume();
    expect(ctx.nodes).toHaveLength(count);
    expect(engine.moveAgentSound('A', position)).toBe(false);
    expect(engine.startAgentSound('B', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position)).toBe(true);
  });

  it('caps continuous sources and allows a stopped actor slot to be reused', async () => {
    await start();
    for (let i = 0; i < LIMITS.continuousSounds; i++) {
      expect(engine.startAgentSound(`actor-${i}`, { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position)).toBe(true);
    }
    expect(engine.startAgentSound('overflow', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position)).toBe(false);
    engine.stopAgentSound('actor-0');
    expect(engine.startAgentSound('overflow', { preset: 'hum', gain: 0.1, frequencyHz: 220 }, position)).toBe(true);
  });

  it('dispose disconnects pending release tails as well as running sources and closes the context', async () => {
    await start();
    engine.startAgentSound('A', { preset: 'rustle', gain: 0.1, frequencyHz: 220 }, position);
    engine.stopAgentSound('A');
    engine.startAgentSound('B', { preset: 'pulse', gain: 0.1, frequencyHz: 220 }, position);
    engine.playHousehold('creak', position);
    await engine.dispose();
    for (const node of ctx.nodes) expect(node.outputs.size).toBe(0);
    expect(ctx.state).toBe('closed');
    await engine.dispose();
    expect(ctx.closeCount).toBe(1);
  });
});

describe('synthesis parameter bounds and household lifetime', () => {
  it.each(['pulse', 'hum', 'rustle'] as const)('clamps %s gain and carrier/center frequency at start and modulation', async (preset) => {
    await start();
    engine.startAgentSound('A', { preset, gain: Infinity, frequencyHz: -10 }, position);
    const graph = voiceGraph();
    expect(graph.level.gain.target).toBe(0);
    engine.modulateAgentSound('A', { gain: 99, frequencyHz: 99_999 });
    // The command gain still clamps at its limit; the voice's own makeup (filtered noise is quieter) follows it.
    expect(graph.level.gain.target).toBe(AGENT_VOICE_PEAK * LIMITS.soundGainMax * AGENT_VOICE_MAKEUP[preset]);
    if (preset === 'rustle') {
      const recipeFilter = [...graph.level.inputs][0] as FakeFilter;
      expect(recipeFilter.frequency.target).toBe(LIMITS.soundFreqMax);
    } else {
      const carriers = ctx.nodes.filter((node): node is FakeOscillator =>
        node instanceof FakeOscillator && node.frequency.target >= LIMITS.soundFreqMin);
      for (const carrier of carriers) {
        expect(carrier.frequency.target).toBeGreaterThanOrEqual(LIMITS.soundFreqMin);
        expect(carrier.frequency.target).toBeLessThanOrEqual(LIMITS.soundFreqMax);
      }
    }
    engine.modulateAgentSound('A', { gain: -99, frequencyHz: Number.NaN });
    expect(graph.level.gain.target).toBe(0);
    expect(clampFrequency(Number.NaN)).toBe(LIMITS.soundFreqMin);
    expect(clampGain(Number.NaN)).toBe(0);
  });

  it('synthesizes deterministic mono noise without DC or recorded samples', async () => {
    await start();
    const a = createNoiseBuffer(ctx, 0.1);
    const b = createNoiseBuffer(ctx, 0.1);
    expect(a.numberOfChannels).toBe(1);
    expect(a.getChannelData(0)).toEqual(b.getChannelData(0));
    let sum = 0;
    let squareSum = 0;
    for (const x of a.getChannelData(0)) { sum += x; squareSum += x * x; }
    expect(Math.abs(sum / a.length)).toBeLessThan(0.03);
    expect(squareSum / a.length).toBeGreaterThan(0.25);
    expect(squareSum / a.length).toBeLessThan(0.4);
  });

  it.each(['click', 'creak', 'rustle', 'step', 'knock'] as const)('%s one-shots clean up automatically even without a later sound', async (kind) => {
    await start();
    const first = ctx.nodes.length;
    engine.playHousehold(kind, position);
    const nodes = ctx.nodes.slice(first);
    const sources = nodes.filter((node): node is FakeSource => node instanceof FakeSource);
    for (const source of sources) {
      expect(source.starts[0]).toBeGreaterThanOrEqual(0);
      expect(source.stops[0]).toBeGreaterThan(source.starts[0]);
    }
    ctx.advanceTo(2);
    for (const node of nodes) expect(node.outputs.size).toBe(0);
  });

  it('stopAll stops household loops and continuous modulation sources', async () => {
    await start();
    const first = ctx.nodes.length;
    engine.playHousehold('rustle', position);
    engine.startAgentSound('A', { preset: 'pulse', gain: 0.1, frequencyHz: 220 }, position);
    engine.stopAll();
    ctx.advanceTo(0.1);
    for (const node of ctx.nodes.slice(first)) expect(node.outputs.size).toBe(0);
    for (const source of ctx.nodes.filter((node): node is FakeBufferSource => node instanceof FakeBufferSource)) {
      expect(source.ended).toBe(true);
    }
  });
});

describe('authored room acoustics', () => {
  it('uses the aperture convention: a drawn curtain and closed door/window damp high frequencies', () => {
    expect(apertureOpenness(controls)).toBe(0);
    expect(apertureOpenness({ ...controls, window: 1, door: 1, curtain: 1 })).toBe(1);
    const closed = roomFilterFor(0, 0.095);
    const open = roomFilterFor(1, 0.095);
    expect(closed.cutoffHz).toBeLessThan(open.cutoffHz);
    const larger = roomFilterFor(1, 0.28);
    expect(larger.cutoffHz).toBeLessThan(open.cutoffHz);
    expect(larger.gain).toBeGreaterThan(open.gain);
    expect(roomFilterFor(0, 0.28).cutoffHz).toBeLessThan(closed.cutoffHz);
  });

  it('bounds the mapping and applies body and aperture changes to live sources', async () => {
    for (const openness of [-2, 0, 0.5, 1, 9, NaN]) {
      for (const volume of [-1, 0, 0.01, 0.095, 0.28, 1e5, NaN]) {
        const filter = roomFilterFor(openness, volume);
        expect(filter.cutoffHz).toBeGreaterThanOrEqual(ROOM_FILTER_BOUNDS.minCutoffHz);
        expect(filter.cutoffHz).toBeLessThanOrEqual(ROOM_FILTER_BOUNDS.maxCutoffHz);
        expect(filter.gain).toBeGreaterThanOrEqual(ROOM_FILTER_BOUNDS.minGain);
        expect(filter.gain).toBeLessThanOrEqual(ROOM_FILTER_BOUNDS.maxGain);
      }
    }
    await start();
    engine.setRoom({ controls, bodies: [{ actorId: 'A', extents: { x: 0.36, y: 0.52, z: 0.5 } }] });
    engine.startAgentSound('A', { preset: 'rustle', gain: 0.1, frequencyHz: 700 }, position);
    const { filter, trim } = voiceGraph();
    const nextControls = { ...controls, window: 1, door: 1, curtain: 1 };
    const extents = { x: 0.5, y: 0.7, z: 0.7 };
    engine.setRoom({ controls: nextControls, bodies: [{ actorId: 'A', extents }] });
    const expected = roomFilterFor(1, extents.x * extents.y * extents.z);
    expect(filter.type).toBe('lowpass');
    expect(filter.frequency.target).toBeCloseTo(expected.cutoffHz);
    expect(trim.gain.target).toBeCloseTo(expected.gain);
  });
});
