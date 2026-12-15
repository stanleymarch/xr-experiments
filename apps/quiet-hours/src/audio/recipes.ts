/**
 * QUIET//HOURS — synthesized sound recipes.
 *
 * Everything is generated from oscillators and a shaped white-noise buffer:
 * no samples, no CDNs, no network. Each recipe builds its graph into a
 * destination gain and returns the nodes that must be stopped and
 * disconnected for a real release; one-shots schedule their own stop and
 * report `endsAt` so the engine can prune them.
 *
 * Scheduling uses `ctx.currentTime`, so the same functions render a live
 * `AudioContext` and an `OfflineAudioContext` identically.
 *
 * Amplitude policy: agent voice envelopes peak at `AGENT_VOICE_PEAK`
 * (0.4 linear, before the command gain ≤ 0.15), one-shots peak at
 * 0.12 .. 0.32; the master waveshaper provides the final hard ceiling.
 */
import { LIMITS } from '../simulation/types.js';
import type {
  AudioBufferLike,
  AudioContextLike,
  AudioNodeLike,
  BiquadLike,
  GainLike,
  SourceNodeLike,
} from './context-types.js';

/** Largest linear envelope peak any agent voice produces (pre bus sum). */
export const AGENT_VOICE_PEAK = 0.4;
export type HouseholdKind = 'click' | 'creak' | 'rustle' | 'step' | 'knock' | 'drawer';
/**
 * Makeup per household sound, applied by the engine before the panner. The envelopes below are
 * written as if their source were full scale, but most of them are a narrow band of filtered
 * noise, so at the listener they landed 25 to 40 dB under the inhabitants' voices: audible on
 * no headset. With this makeup every one-shot peaks near 0.05 to 0.1 a metre from the listener
 * (`test/audio/offline-render.mjs`), well under the ceiling and never a startle.
 */
export const HOUSEHOLD_MAKEUP: Record<HouseholdKind, number> = { click: 45, creak: 30, rustle: 8, step: 5, knock: 1, drawer: 8 };

export type AgentPreset = 'pulse' | 'hum' | 'rustle';
/** Makeup per agent voice, for the same reason: `rustle` is filtered noise and landed under the others. */
export const AGENT_VOICE_MAKEUP: Record<AgentPreset, number> = { pulse: 1, hum: 1, rustle: 3 };

export interface AgentSoundSpec {
  preset: AgentPreset;
  /** 0 .. LIMITS.soundGainMax (clamped here). */
  gain: number;
  /** LIMITS.soundFreqMin .. LIMITS.soundFreqMax (clamped here). */
  frequencyHz: number;
}

export interface AgentSoundControls {
  /** Amplitude node feeding the caller's chain (recipe output). */
  outputGain: GainLike;
  /** The voice's inner sources (oscillators or noise). */
  sources: SourceNodeLike[];
  /** Complete graph, including modulation nodes, for deterministic teardown. */
  nodes: AudioNodeLike[];
  /** Preset-owned voice filter (pulse/hum low-pass, rustle band-pass). */
  filter: BiquadLike;
  /** Retune the voice to a clamped frequency at time `at`. */
  setFrequencyHz(hz: number, at: number): void;
  /** Stop the voice's sources; the engine also disconnects the nodes. */
  stop(when?: number): void;
}

export interface OneShot {
  gain: GainLike;
  sources: SourceNodeLike[];
  nodes: AudioNodeLike[];
  stop: (when?: number) => void;
  /** Context time after which every source has self-stopped. */
  endsAt: number;
}

// ---------------------------------------------------------------------------
// Clamps (LIMITS mirror; simulation/types.ts is the authority)
// ---------------------------------------------------------------------------

export function clampGain(gain: number): number {
  return Math.min(Math.max(Number.isFinite(gain) ? gain : 0, 0), LIMITS.soundGainMax);
}

export function clampFrequency(frequencyHz: number): number {
  return Math.min(
    Math.max(Number.isFinite(frequencyHz) ? frequencyHz : LIMITS.soundFreqMin, LIMITS.soundFreqMin),
    LIMITS.soundFreqMax,
  );
}

/** Parameter time constant used when retuning a live voice. */
const RETUNE_TC = 0.05;

// ---------------------------------------------------------------------------
// Shared white-noise buffer (one per context, cached)
// ---------------------------------------------------------------------------

const noiseBuffers = new WeakMap<AudioContextLike, AudioBufferLike>();

function sharedNoise(ctx: AudioContextLike): AudioBufferLike {
  let buffer = noiseBuffers.get(ctx);
  if (buffer == null) {
    buffer = createNoiseBuffer(ctx, 2);
    noiseBuffers.set(ctx, buffer);
  }
  return buffer;
}

/**
 * Deterministic mono white noise (xorshift32) for point-source spatialization.
 */
export function createNoiseBuffer(ctx: AudioContextLike, seconds: number): AudioBufferLike {
  const length = Math.max(1, Math.round(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  for (let channel = 0; channel < 1; channel++) {
    let state = 0x9e3779b9 | 0;
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      // Signed int32 / 2^31 -> uniform in [-1, 1).
      data[i] = state / 2147483648;
    }
  }
  return buffer;
}

// ---------------------------------------------------------------------------
// Household one-shots
// ---------------------------------------------------------------------------

/** Ceiling-lamp switch `click`: band-passed noise burst, fast attack, short decay. */
export function playClick(ctx: AudioContextLike, out: AudioNodeLike, when: number): OneShot {
  const gain = ctx.createGain();
  gain.connect(out);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 2_500;
  filter.Q.value = 4;
  const source = ctx.createBufferSource();
  source.buffer = sharedNoise(ctx);
  source.loop = true;
  source.connect(filter);
  filter.connect(gain);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.setTargetAtTime(0.18, when, 0.001 / 3);
  gain.gain.setTargetAtTime(0, when + 0.011, 0.0125);
  source.start(when);
  source.stop(when + 0.1);
  return {
    gain,
    sources: [source],
    nodes: [gain, filter, source],
    stop: source.stop.bind(source),
    endsAt: when + 0.12,
  };
}

/**
 * Door-hinge `creak`: a sawtooth tone whose frequency glides upward while the
 * amplitude swells and falls, through a resonant band-pass with stick-slip
 * tremolo. The glide makes it read as a hinge, not a beep.
 */
export function playCreak(ctx: AudioContextLike, out: AudioNodeLike, when: number): OneShot {
  const gain = ctx.createGain();
  gain.connect(out);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 900;
  filter.Q.value = 6;
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(310, when);
  osc.frequency.setTargetAtTime(640, when, 0.055);
  osc.detune.setValueAtTime(6, when);
  osc.detune.setTargetAtTime(-9, when + 0.1, 0.08);
  osc.connect(filter);
  filter.connect(gain);
  const trem = ctx.createOscillator();
  trem.type = 'sine';
  trem.frequency.value = 17;
  const tremDepth = ctx.createGain();
  tremDepth.gain.value = 140;
  trem.connect(tremDepth);
  tremDepth.connect(filter.frequency);
  const total = 0.42;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.setTargetAtTime(0.16, when, 0.02);
  gain.gain.setTargetAtTime(0, when + total - 0.12, 0.03);
  osc.start(when);
  trem.start(when);
  osc.stop(when + total + 0.05);
  trem.stop(when + total + 0.05);
  return {
    gain,
    sources: [osc, trem],
    nodes: [gain, filter, osc, trem, tremDepth],
    stop: (t) => {
      osc.stop(t);
      trem.stop(t);
    },
    endsAt: when + total + 0.08,
  };
}

/**
 * Curtain/linen `rustle`: a band-passed noise swell with slow amplitude
 * modulation and a rising center frequency, like fabric drawn along a rail.
 */
export function playRustleOneShot(ctx: AudioContextLike, out: AudioNodeLike, when: number): OneShot {
  const gain = ctx.createGain();
  gain.connect(out);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1_100, when);
  filter.frequency.setTargetAtTime(2_600, when, 0.12);
  filter.Q.value = 0.9;
  const source = ctx.createBufferSource();
  source.buffer = sharedNoise(ctx);
  source.loop = true;
  const ampMod = ctx.createGain();
  ampMod.gain.value = 0.5;
  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = 6.5;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 0.5;
  lfo.connect(lfoDepth);
  lfoDepth.connect(ampMod.gain);
  source.connect(filter);
  filter.connect(ampMod);
  ampMod.connect(gain);
  const total = 0.5;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.setTargetAtTime(0.2, when, 0.03);
  gain.gain.setTargetAtTime(0, when + total - 0.18, 0.05);
  source.start(when);
  lfo.start(when);
  source.stop(when + total + 0.05);
  lfo.stop(when + total + 0.05);
  return {
    gain,
    sources: [source, lfo],
    nodes: [gain, filter, source, ampMod, lfo, lfoDepth],
    stop: (t) => {
      source.stop(t);
      lfo.stop(t);
    },
    endsAt: when + total + 0.08,
  };
}

/**
 * Soft floor `step`: a low sine thump with a fast pitch drop plus a short
 * band-limited scuff of body weight.
 */
export function playStep(ctx: AudioContextLike, out: AudioNodeLike, when: number): OneShot {
  const gain = ctx.createGain();
  gain.connect(out);
  const thump = ctx.createOscillator();
  thump.type = 'sine';
  thump.frequency.setValueAtTime(95, when);
  thump.frequency.setTargetAtTime(48, when, 0.045);
  thump.connect(gain);
  const scuff = ctx.createBiquadFilter();
  scuff.type = 'lowpass';
  scuff.frequency.value = 700;
  const scuffSource = ctx.createBufferSource();
  scuffSource.buffer = sharedNoise(ctx);
  scuffSource.loop = true;
  const scuffGain = ctx.createGain();
  scuffGain.gain.setValueAtTime(0.0001, when);
  scuffGain.gain.setTargetAtTime(0.12, when, 0.004);
  scuffGain.gain.setTargetAtTime(0, when + 0.03, 0.02);
  scuffSource.connect(scuff);
  scuff.connect(scuffGain);
  scuffGain.connect(gain);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.setTargetAtTime(0.32, when, 0.008);
  gain.gain.setTargetAtTime(0, when + 0.05, 0.045);
  const end = when + 0.3;
  thump.start(when);
  scuffSource.start(when);
  thump.stop(end);
  scuffSource.stop(end);
  return {
    gain,
    sources: [thump, scuffSource],
    nodes: [gain, thump, scuff, scuffSource, scuffGain],
    stop: (t) => {
      thump.stop(t);
      scuffSource.stop(t);
    },
    endsAt: end + 0.02,
  };
}

/**
 * Wooden `knock`: the door leaf taking the bunk frame with it. A tone that
 * drops in pitch over a band-limited crack of contact, then two fainter
 * rebounds as the frame settles.
 */
export function playKnock(ctx: AudioContextLike, out: AudioNodeLike, when: number): OneShot {
  const gain = ctx.createGain();
  gain.connect(out);
  const knock = ctx.createOscillator();
  knock.type = 'triangle';
  knock.frequency.setValueAtTime(190, when);
  knock.frequency.setTargetAtTime(82, when, 0.02);
  knock.connect(gain);
  const crack = ctx.createBiquadFilter();
  crack.type = 'bandpass';
  crack.frequency.value = 1500;
  crack.Q.value = 1.2;
  const crackSource = ctx.createBufferSource();
  crackSource.buffer = sharedNoise(ctx);
  crackSource.loop = true;
  const crackGain = ctx.createGain();
  crackGain.gain.setValueAtTime(0.0001, when);
  crackGain.gain.setTargetAtTime(0.2, when, 0.002);
  crackGain.gain.setTargetAtTime(0, when + 0.012, 0.012);
  crackSource.connect(crack);
  crack.connect(crackGain);
  crackGain.connect(gain);
  // The frame answers twice more, each weaker and later than the last.
  gain.gain.setValueAtTime(0.0001, when);
  for (const [offset, level] of [[0, 1], [0.11, 0.5], [0.2, 0.28]] as const) {
    gain.gain.setValueAtTime(0.0001, when + offset);
    gain.gain.setTargetAtTime(level, when + offset, 0.003);
    gain.gain.setTargetAtTime(0.0001, when + offset + 0.014, 0.022);
  }
  const end = when + 0.34;
  knock.start(when);
  crackSource.start(when);
  knock.stop(end);
  crackSource.stop(end);
  return {
    gain,
    sources: [knock, crackSource],
    nodes: [gain, knock, crack, crackSource, crackGain],
    stop: (t) => {
      knock.stop(t);
      crackSource.stop(t);
    },
    endsAt: end + 0.02,
  };
}

export function playHouseholdOneShot(
  ctx: AudioContextLike,
  kind: HouseholdKind,
  out: AudioNodeLike,
  when: number,
): OneShot {
  switch (kind) {
    case 'click':
      return playClick(ctx, out, when);
    case 'creak':
      return playCreak(ctx, out, when);
    case 'rustle':
      return playRustleOneShot(ctx, out, when);
    case 'step':
      return playStep(ctx, out, when);
    case 'knock':
      return playKnock(ctx, out, when);
    case 'drawer':
      return playRustleOneShot(ctx, out, when);
  }
}

// ---------------------------------------------------------------------------
// Non-human agent sounds (pulse, hum, rustle)
// ---------------------------------------------------------------------------

/**
 * `pulse`: short enveloped sine bursts at `frequencyHz`, produced by a slow
 * audio-rate amplitude modulation of the carrier. The repetition rate stays
 * out of the model's vocabulary; modulation only adjusts level and pitch.
 */
export function startPulseVoice(
  ctx: AudioContextLike,
  out: AudioNodeLike,
  spec: AgentSoundSpec,
  when: number,
): AgentSoundControls {
  const outputGain = ctx.createGain();
  outputGain.gain.setValueAtTime(0, when);
  outputGain.gain.setTargetAtTime(AGENT_VOICE_PEAK * clampGain(spec.gain), when, 0.04);
  outputGain.connect(out);
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 8_000;
  filter.connect(outputGain);
  const carrier = ctx.createOscillator();
  carrier.type = 'sine';
  carrier.frequency.value = clampFrequency(spec.frequencyHz);
  const carrierGain = ctx.createGain();
  carrierGain.gain.value = 0.5;
  carrier.connect(carrierGain);
  carrierGain.connect(filter);
  const modOsc = ctx.createOscillator();
  modOsc.type = 'sine';
  modOsc.frequency.value = 2.2;
  const modGain = ctx.createGain();
  modGain.gain.value = 0.5;
  modOsc.connect(modGain);
  modGain.connect(carrierGain.gain);
  carrier.start(when);
  modOsc.start(when);
  return {
    outputGain,
    sources: [carrier, modOsc],
    nodes: [outputGain, filter, carrier, carrierGain, modOsc, modGain],
    filter,
    setFrequencyHz: (hz, at) => {
      carrier.frequency.setTargetAtTime(clampFrequency(hz), at, RETUNE_TC);
    },
    stop: (t) => {
      carrier.stop(t);
      modOsc.stop(t);
    },
  };
}

/**
 * `hum`: two slightly detuned oscillators (a slow beat) through a band
 * limited low-pass. Continuous; only level and pitch are modulatable, the
 * detune stays fixed.
 */
export function startHumVoice(
  ctx: AudioContextLike,
  out: AudioNodeLike,
  spec: AgentSoundSpec,
  when: number,
): AgentSoundControls {
  const outputGain = ctx.createGain();
  outputGain.gain.setValueAtTime(0, when);
  outputGain.gain.setTargetAtTime(AGENT_VOICE_PEAK * clampGain(spec.gain), when, 0.12);
  outputGain.connect(out);
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 8_000;
  filter.connect(outputGain);
  const base = clampFrequency(spec.frequencyHz);
  const oscA = ctx.createOscillator();
  oscA.type = 'sine';
  oscA.frequency.value = base;
  const oscB = ctx.createOscillator();
  oscB.frequency.value = base <= LIMITS.soundFreqMax - 0.6 ? base + 0.6 : base - 0.6;
  oscB.type = 'sine';
  const sum = ctx.createGain();
  sum.gain.value = 0.5;
  oscA.connect(sum);
  oscB.connect(sum);
  sum.connect(filter);
  oscA.start(when);
  oscB.start(when);
  return {
    outputGain,
    sources: [oscA, oscB],
    nodes: [outputGain, filter, oscA, oscB, sum],
    filter,
    setFrequencyHz: (hz, at) => {
      const base = clampFrequency(hz);
      oscA.frequency.setTargetAtTime(base, at, RETUNE_TC);
      oscB.frequency.setTargetAtTime(
        base <= LIMITS.soundFreqMax - 0.6 ? base + 0.6 : base - 0.6,
        at,
        RETUNE_TC,
      );
    },
    stop: (t) => {
      oscA.stop(t);
      oscB.stop(t);
    },
  };
}

/**
 * `rustle`: amplitude-modulated noise; the command frequency sets its band center.
 */
export function startRustleVoice(
  ctx: AudioContextLike,
  out: AudioNodeLike,
  spec: AgentSoundSpec,
  when: number,
): AgentSoundControls {
  const outputGain = ctx.createGain();
  outputGain.gain.setValueAtTime(0, when);
  outputGain.gain.setTargetAtTime(AGENT_VOICE_PEAK * clampGain(spec.gain) * AGENT_VOICE_MAKEUP.rustle, when, 0.04);
  outputGain.connect(out);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = clampFrequency(spec.frequencyHz);
  filter.Q.value = 0.8;
  filter.connect(outputGain);
  const source = ctx.createBufferSource();
  source.buffer = sharedNoise(ctx);
  source.loop = true;
  const ampMod = ctx.createGain();
  ampMod.gain.value = 0.6;
  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = 4.7;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 0.4;
  lfo.connect(lfoDepth);
  lfoDepth.connect(ampMod.gain);
  source.connect(ampMod);
  ampMod.connect(filter);
  source.start(when);
  lfo.start(when);
  return {
    outputGain,
    sources: [source, lfo],
    nodes: [outputGain, filter, source, ampMod, lfo, lfoDepth],
    filter,
    setFrequencyHz: (hz, at) => {
      filter.frequency.setTargetAtTime(clampFrequency(hz), at, RETUNE_TC);
    },
    stop: (t) => {
      source.stop(t);
      lfo.stop(t);
    },
  };
}

export function startAgentVoice(
  ctx: AudioContextLike,
  preset: AgentPreset,
  out: AudioNodeLike,
  spec: AgentSoundSpec,
  when: number,
): AgentSoundControls {
  switch (preset) {
    case 'pulse':
      return startPulseVoice(ctx, out, spec, when);
    case 'hum':
      return startHumVoice(ctx, out, spec, when);
    case 'rustle':
      return startRustleVoice(ctx, out, spec, when);
  }
}
