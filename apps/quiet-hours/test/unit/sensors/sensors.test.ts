import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeFrame, MIC, MicAggregator } from '../../../src/sensors/mic-analysis.js';
import { MovementTracker, zoneAt } from '../../../src/sensors/movement-analysis.js';
import { fillSyntheticFrame } from '../../../src/sensors/synthetic-mic.js';
import { createSensorHub } from '../../../src/sensors/sensor-hub.js';
import type { MicBrowserEnv } from '../../../src/sensors/mic-source.js';

const position = { x: 0.95, y: 1.6, z: 0.18 };
function sine(bin: number, amplitude = 0.5) {
  return Float32Array.from({ length: MIC.fftSize }, (_, i) => amplitude * Math.sin(2 * Math.PI * bin * i / MIC.fftSize));
}
function mediaFixture(sampleRate = 44100) {
  const track = new EventTarget() as EventTarget & { readyState: string; stop: () => void };
  track.readyState = 'live';
  track.stop = vi.fn(() => { track.readyState = 'ended'; });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  const analyser = {
    fftSize: 2048, smoothingTimeConstant: 0,
    getFloatTimeDomainData: vi.fn((out: Float32Array) => out.set(sine(28))),
    disconnect: vi.fn(),
  };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    state: 'running', sampleRate,
    createAnalyser: () => analyser,
    createMediaStreamSource: () => source,
    close: vi.fn(async () => undefined),
  };
  const getUserMedia = vi.fn(async () => stream);
  const env = { getUserMedia, createAudioContext: () => context } as unknown as MicBrowserEnv;
  return { track, stream, analyser, source, context, getUserMedia, env };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('microphone analysis', () => {
  it.each([44100, 16000])('isolates low/mid/high energy at %i Hz', (sampleRate) => {
    for (const [frequency, band] of [[150, 'low'], [1000, 'mid'], [4000, 'high']] as const) {
      const bin = Math.round(frequency * MIC.fftSize / sampleRate);
      const frame = analyzeFrame(sine(bin), sampleRate);
      expect(frame.rms).toBeCloseTo(Math.SQRT1_2 / 2, 5);
      expect(frame.bands[band]).toBeCloseTo(frame.rms, 5);
      for (const other of ['low', 'mid', 'high'] as const) {
        if (other !== band) expect(frame.bands[other]).toBeLessThan(0.00001);
      }
    }
  });
  it('clamps a partial high band to Nyquist and reports an unreachable band as zero', () => {
    expect(analyzeFrame(sine(768), 8000).bands.high).toBeCloseTo(Math.SQRT1_2 / 2, 5);
    const limited = analyzeFrame(sine(768), 4000);
    expect(limited.bands.mid).toBeCloseTo(Math.SQRT1_2 / 2, 5);
    expect(limited.bands.high).toBe(0);
  });
  it('bounds RMS and does not assign DC to audible bands', () => {
    expect(analyzeFrame(new Float32Array(2048), 44100).rms).toBe(0);
    const dc = analyzeFrame(new Float32Array(2048).fill(2), 44100);
    expect(dc.rms).toBe(1);
    expect(dc.bands).toEqual({ low: 0, mid: 0, high: 0 });
  });
  it('averages only the last two seconds and measures activity/silence separately', () => {
    const aggregate = new MicAggregator();
    const quiet = { rms: 0, bands: { low: 0, mid: 0, high: 0 } };
    aggregate.push(quiet, 0);
    aggregate.push({ rms: 0.2, bands: { low: 0.2, mid: 0, high: 0 } }, 100);
    expect(aggregate.features()?.active).toBe(true);
    expect(aggregate.features()?.rms).toBeCloseTo(0.1);
    aggregate.push(quiet, 200);
    expect(aggregate.features()?.silenceSec).toBeCloseTo(0.1);
    expect(aggregate.features()?.active).toBe(false);
    aggregate.push(quiet, 2200);
    expect(aggregate.features()?.rms).toBe(0);
    expect(aggregate.features()?.silenceSec).toBeCloseTo(2.1);
    aggregate.reset();
    expect(aggregate.features()).toBeNull();
  });
  it('never classifies sustained sound as silence after the adaptive floor catches up', () => {
    const aggregate = new MicAggregator();
    for (let i = 0; i < 250; i++) aggregate.push({ rms: 0.2, bands: { low: 0.2, mid: 0, high: 0 } }, i * 100);
    expect(aggregate.features()?.active).toBe(false);
    expect(aggregate.features()?.silenceSec).toBe(0);
  });
});

describe('movement aggregates', () => {
  it('classifies smoothed speed, then accumulates observed stillness', () => {
    const tracker = new MovementTracker();
    for (let i = 0; i <= 20; i++) tracker.update({ position: { ...position, z: i * 0.02 }, nowMs: i * 100, simulated: true });
    expect(tracker.detail()?.band).toBe('small');
    for (let i = 21; i <= 40; i++) tracker.update({ position: { ...position, z: 0.4 + (i - 20) * 0.1 }, nowMs: i * 100, simulated: true });
    expect(tracker.detail()?.band).toBe('large');
    for (let i = 41; i <= 80; i++) tracker.update({ position: { ...position, z: 2.4 }, nowMs: i * 100, simulated: true });
    expect(tracker.detail()?.band).toBe('still');
    expect(tracker.detail()!.stillnessSec).toBeGreaterThan(2);
  });
  it('resolves bed heights and reports at most five nearest furniture/agents', () => {
    expect(zoneAt({ x: 1.7, y: 2.05, z: 1 })).toBe('upper_bed');
    expect(zoneAt({ x: 1.7, y: 0.82, z: 1 })).toBe('lower_bed');
    const tracker = new MovementTracker();
    tracker.setAgents([{ actorId: 'VISITOR//01', position }]);
    tracker.update({ position, nowMs: 0, simulated: false, interactions: 0 });
    expect(tracker.detail()?.zone).toBe('entrance_zone');
    expect(tracker.detail()?.nearest[0]).toEqual({ id: 'VISITOR//01', distanceM: 0 });
    expect(tracker.detail()?.nearest).toHaveLength(5);
    expect(tracker.detail('VISITOR//01')?.nearest.some((entry) => entry.id === 'VISITOR//01')).toBe(false);
  });
  it('reports cumulative interaction deltas within two seconds, then clears them', () => {
    const tracker = new MovementTracker();
    tracker.update({ position, nowMs: 0, simulated: true, interactions: 4 });
    tracker.update({ position, nowMs: 100, simulated: true, interactions: 7 });
    expect(tracker.detail()?.interactionsWindow).toBe(3);
    tracker.update({ position, nowMs: 3000, simulated: true, interactions: 7 });
    expect(tracker.detail()?.interactionsWindow).toBe(0);
    tracker.reset();
    expect(tracker.detail()).toBeNull();
  });
});

describe('sensor hub lifecycle and consent', () => {
  it('keeps acquisition off until consent and distinguishes disabled/unavailable exactly', async () => {
    const fixture = mediaFixture();
    const hub = createSensorHub({ micEnv: fixture.env });
    expect(hub.getFeatures()).toEqual({ status: 'disabled', reason: 'tracking consent not granted' });
    expect(await hub.startMicrophone()).toBe('unavailable');
    expect(fixture.getUserMedia).not.toHaveBeenCalled();
    hub.setConsent('tracking', true);
    hub.updateTracking({ position, nowMs: 0, simulated: true });
    expect(hub.getFeatures()).toMatchObject({ status: 'enabled', source: 'desktop-simulated', mic: { status: 'unavailable', reason: 'microphone consent not granted' } });
    expect(hub.getFeatures(undefined, { remote: true })).toEqual({ status: 'disabled', reason: 'remote signals consent not granted' });
    hub.setConsent('remoteSignals', true);
    expect(hub.getFeatures(undefined, { remote: true }).status).toBe('enabled');
    hub.dispose();
  });
  it('uses an analyser-only graph, then ends tracks/listeners and clears buffers on stopAll', async () => {
    vi.useFakeTimers();
    const fixture = mediaFixture();
    const hub = createSensorHub({ micEnv: fixture.env });
    hub.setConsent('microphone', true);
    hub.setConsent('tracking', true);
    hub.updateTracking({ position, nowMs: 0, simulated: false });
    expect(await hub.startMicrophone()).toBe('ok');
    vi.advanceTimersByTime(500);
    expect(hub.getMicStatus()?.rms).toBeGreaterThan(0.3);
    expect(fixture.source.connect).toHaveBeenCalledExactlyOnceWith(fixture.analyser);
    hub.stopAll();
    const reads = fixture.analyser.getFloatTimeDomainData.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(fixture.analyser.getFloatTimeDomainData.mock.calls.length).toBe(reads);
    expect(fixture.track.stop).toHaveBeenCalled();
    expect(fixture.context.close).toHaveBeenCalled();
    expect(fixture.source.disconnect).toHaveBeenCalled();
    expect(hub.getMicStatus()).toBeNull();
    expect(hub.getMovementDetail()).toBeNull();
    hub.dispose();
  });
  it.each([['NotAllowedError', 'denied'], ['NotFoundError', 'notfound'], ['NotReadableError', 'unavailable']] as const)('reports %s without a synthetic fallback', async (name, result) => {
    const fixture = mediaFixture();
    fixture.getUserMedia.mockRejectedValue(new DOMException('capture failed', name));
    const hub = createSensorHub({ micEnv: fixture.env });
    hub.setConsent('microphone', true);
    expect(await hub.startMicrophone()).toBe(result);
    expect(hub.getMicStatus()).toBeNull();
    expect(fixture.context.close).toHaveBeenCalled();
    hub.dispose();
  });
  it('cleans a permission request that resolves after stopAll', async () => {
    const fixture = mediaFixture();
    const { promise, resolve } = Promise.withResolvers<MediaStream>();
    fixture.getUserMedia.mockImplementation(() => promise);
    const hub = createSensorHub({ micEnv: fixture.env });
    hub.setConsent('microphone', true);
    const pending = hub.startMicrophone();
    hub.stopAll();
    resolve(fixture.stream);
    expect(await pending).toBe('unavailable');
    expect(fixture.track.stop).toHaveBeenCalled();
    expect(hub.getMicStatus()).toBeNull();
    hub.dispose();
  });
  it('reports revoked input and removes the ended listener', async () => {
    const fixture = mediaFixture();
    const hub = createSensorHub({ micEnv: fixture.env });
    hub.setConsent('microphone', true);
    hub.setConsent('tracking', true);
    hub.updateTracking({ position, nowMs: 0, simulated: false });
    await hub.startMicrophone();
    fixture.track.dispatchEvent(new Event('ended'));
    expect(hub.getFeatures()).toMatchObject({ mic: { status: 'unavailable', reason: 'microphone device revoked' } });
    expect(fixture.context.close).toHaveBeenCalledTimes(1);
    fixture.track.dispatchEvent(new Event('ended'));
    expect(fixture.context.close).toHaveBeenCalledTimes(1);
    hub.dispose();
  });
  it('runs a deterministic explicitly labelled sound-then-silence DEMO through the same analysis', () => {
    vi.useFakeTimers();
    const a = createSensorHub();
    const b = createSensorHub();
    a.setConsent('microphone', true); b.setConsent('microphone', true);
    a.startSyntheticMicrophone(); b.startSyntheticMicrophone();
    vi.advanceTimersByTime(2500);
    expect(a.getMicStatus()).toEqual(b.getMicStatus());
    expect(a.getMicStatus()).toMatchObject({ source: 'synthetic-demo' });
    expect(a.getMicStatus()!.rms).toBeGreaterThan(0.02);
    vi.advanceTimersByTime(4500);
    expect(a.getMicStatus()).toEqual(b.getMicStatus());
    expect(a.getMicStatus()!.rms).toBe(0);
    expect(a.getMicStatus()!.silenceSec).toBeGreaterThan(4);
    a.dispose(); b.dispose();
  });
  it('requires consent for DEMO too, and clears both sources when it is withdrawn', () => {
    vi.useFakeTimers();
    const hub = createSensorHub();
    hub.startSyntheticMicrophone();
    vi.advanceTimersByTime(200);
    expect(hub.getMicStatus()).toBeNull();
    hub.setConsent('microphone', true);
    hub.startSyntheticMicrophone();
    vi.advanceTimersByTime(300);
    expect(hub.getMicStatus()?.source).toBe('synthetic-demo');
    hub.setConsent('microphone', false);
    vi.advanceTimersByTime(300);
    expect(hub.getMicStatus()).toBeNull();
    hub.dispose();
  });
  it('generates identical PCM for an identical script time', () => {
    const first = new Float32Array(2048), second = new Float32Array(2048);
    fillSyntheticFrame('sound-then-silence', 2, first);
    fillSyntheticFrame('sound-then-silence', 2, second);
    expect(first).toEqual(second);
    fillSyntheticFrame('sound-then-silence', 40, second);
    expect(second.every((value) => value === 0)).toBe(true);
  });
});
