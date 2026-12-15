/**
 * QUIET//HOURS — WebAudio engine.
 *
 * Synthesized household one-shots and non-human agent sounds, spatialized
 * with one PannerNode per source at real layout positions, behind a safe
 * master chain (sum gain -> volume/mute gain -> compressor -> hard-ceiling
 * waveshaper -> destination).
 *
 * Rules encoded here:
 * - Audio starts only from a user gesture: `start()` creates and resumes
 *   the AudioContext; until then every method is a harmless no-op.
 * - `setMuted` acts synchronously on the master gain, independent of the
 *   asynchronous node cleanup used for releases.
 * - `pause()` releases ongoing agent sounds; `resume()` does not restart
 *   them (the simulation decides what sounds again).
 * - Nothing in `src/audio` touches the microphone or the network.
 * - Layout positions arrive in layout space and cross `layoutToWorld` at
 *   this boundary only; the listener faces layout yaw.
 */
import { dirToScene, layoutToWorld, yawDirection } from '../environment/room-layout.js';
import { LIMITS } from '../simulation/types.js';
import type { ActorId, SharedControls, SoundPreset, Vec3 } from '../simulation/types.js';
import type {
  AudioContextLike,
  AudioNodeLike,
  BiquadLike,
  CompressorLike,
  GainLike,
  PannerLike,
  ShaperLike,
  SourceNodeLike,
} from './context-types.js';
import { apertureOpenness, roomFilterFor } from './room-acoustics.js';
import type { RoomFilterState } from './room-acoustics.js';
import {
  AGENT_VOICE_MAKEUP,
  AGENT_VOICE_PEAK,
  HOUSEHOLD_MAKEUP,
  clampFrequency,
  clampGain,
  playHouseholdOneShot,
  startAgentVoice,
} from './recipes.js';
import type { AgentPreset, AgentSoundControls, HouseholdKind, OneShot } from './recipes.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface ListenerPose {
  /** Layout space, metres. */
  position: Vec3;
  /** Layout yaw: 0 looks toward the window (+Z). */
  yaw: number;
}

export interface RoomAudioState {
  /** Shared controls, apertures with the convention 1 = open. */
  controls: SharedControls;
  /** Body extents per actor, used for the room-state filter mapping. */
  bodies: Array<{ actorId: ActorId; extents: Vec3 }>;
}

export interface ModulateSpec {
  gain: number;
  frequencyHz: number;
}

export interface AudioEngine {
  /** Creates the context, resumes it and builds the master chain. */
  start(): Promise<void>;
  /** Synchronous master-gain mute, independent of async cleanup. */
  setMuted(muted: boolean): void;
  /** Releases ongoing agent sounds; the engine keeps running. */
  pause(): void;
  /** Clears the paused flag; never restarts released sounds. */
  resume(): void;
  /** Master volume 0..1 (applied when not muted). */
  setVolume(volume: number): void;
  /** Listener pose in layout space; called every frame while running. */
  updateListener(pose: ListenerPose): void;
  /** Room state for the per-source filter mapping. */
  setRoom(room: RoomAudioState): void;
  /** Short domestic sound at a layout position; `gain` scales it, 1 by default. */
  playHousehold(kind: HouseholdKind, position: Vec3, gain?: number): void;
  /** Continuous agent voice; false when refused (not started/paused/cap). */
  startAgentSound(
    actorId: ActorId,
    spec: { preset: SoundPreset; gain: number; frequencyHz: number },
    position: Vec3,
  ): boolean;
  /** Adjusts a running voice's level and pitch. */
  modulateAgentSound(actorId: ActorId, spec: ModulateSpec): boolean;
  /** Moves a running voice's panner to a layout position. */
  moveAgentSound(actorId: ActorId, position: Vec3): boolean;
  /** Releases a voice: fade, stop, disconnect. False when it was not running. */
  stopAgentSound(actorId: ActorId): boolean;
  /** Releases every ongoing sound (agent voices and one-shots). */
  stopAll(): void;
  /** Immediate hard release plus context close. */
  dispose(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Master chain
// ---------------------------------------------------------------------------

/** Hard digital peak ceiling (linear, <= 0.89 full scale by contract). */
export const MASTER_CEILING = 0.89;

/** Bus sum gain: 4 continuous voices plus one-shots stay far below ceiling. */
const MASTER_BUS_GAIN = 0.6;

/** Compressor that glues the sum before the hard limiter. */
const COMPRESSOR_SETTINGS = {
  thresholdDb: -18,
  kneeDb: 12,
  ratio: 4,
  attackSec: 0.01,
  releaseSec: 0.25,
} as const;

/** |x| below the knee passes transparently; smoothstep knee; hard ceiling. */
const LIMITER_KNEE = 0.6;

export interface MasterChain {
  /** Sum bus every source connects into. */
  input: GainLike;
  /** Volume and synchronous mute. */
  masterGain: GainLike;
  compressor: CompressorLike;
  limiter: ShaperLike;
}

/**
 * Waveshaper curve: identity below `LIMITER_KNEE`, a smoothstep knee above
 * it, and exactly `ceiling` at full scale. No input can map above `ceiling`.
 * Odd samples (2049) put a point exactly at 0 and at +/-1.
 */
export function makeLimiterCurve(ceiling: number, samples = 2049): Float32Array {
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    const a = Math.abs(x);
    if (a <= LIMITER_KNEE) {
      curve[i] = x;
      continue;
    }
    const u = (a - LIMITER_KNEE) / (1 - LIMITER_KNEE);
    const s = u >= 1 ? 1 : u * u * (3 - 2 * u);
    curve[i] = Math.sign(x) * (LIMITER_KNEE + (ceiling - LIMITER_KNEE) * s);
  }
  return curve;
}

export function buildMasterChain(ctx: AudioContextLike, ceiling = MASTER_CEILING): MasterChain {
  const input = ctx.createGain();
  input.gain.value = MASTER_BUS_GAIN;
  const masterGain = ctx.createGain();
  masterGain.gain.value = 1;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = COMPRESSOR_SETTINGS.thresholdDb;
  compressor.knee.value = COMPRESSOR_SETTINGS.kneeDb;
  compressor.ratio.value = COMPRESSOR_SETTINGS.ratio;
  compressor.attack.value = COMPRESSOR_SETTINGS.attackSec;
  compressor.release.value = COMPRESSOR_SETTINGS.releaseSec;
  const limiter = ctx.createWaveShaper();
  limiter.curve = makeLimiterCurve(ceiling);
  // Oversampling filters may overshoot the curve's ceiling after downsampling.
  // A memoryless transfer, last in the chain, preserves the sample-peak bound.
  limiter.oversample = 'none';
  input.connect(masterGain);
  masterGain.connect(compressor);
  compressor.connect(limiter);
  limiter.connect(ctx.destination);
  return { input, masterGain, compressor, limiter };
}

// ---------------------------------------------------------------------------
// Spatialization
// ---------------------------------------------------------------------------

/**
 * equalpower over HRTF: at room scale (2.3 x 3.35 m) localization relies on
 * level and distance cues; HRTF adds a fixed spectral signature that colors
 * the synthesized timbres and costs more per source on XR hardware.
 */
const PANNER_MODEL = 'equalpower';

/**
 * Tuned for this room: refDistance 0.5 m approximates arm's reach, so
 * sources within arm's reach keep their level; maxDistance 6 m covers the
 * corridor beyond the outward-swinging door. Inverse distance model.
 */
const PANNER_REF_DISTANCE_M = 0.5;
const PANNER_MAX_DISTANCE_M = 6;
const PANNER_ROLLOFF = 1;

/** Parameter smoothing; per-frame listener following without zipper noise. */
const LISTENER_TC = 0.03;
/** Smoothing for moving sources and room-state retunes. */
const MOVE_TC = 0.05;
const RETUNE_TC = 0.05;

// Release follows audio time, not wall-clock timers: sources stop after a
// short fade and their ended event disconnects every node, even in offline renders.
const RELEASE_FADE_SEC = 0.012;
const RELEASE_FADE_TC = 0.0015;

interface AgentVoice {
  actorId: ActorId;
  preset: AgentPreset;
  gain: number;
  frequencyHz: number;
  position: Vec3;
  controls: AgentSoundControls;
  roomFilter: BiquadLike;
  roomTrim: GainLike;
  panner: PannerLike;
}

interface TrackedOneShot {
  oneShot: OneShot;
  out: GainLike;
  panner: PannerLike;
}

interface PendingRelease {
  nodes: AudioNodeLike[];
  sources: SourceNodeLike[];
}

const isFiniteVec3 = (p: Vec3): boolean =>
  Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export function createAudioEngine(): AudioEngine {
  return new AudioEngineImpl();
}

class AudioEngineImpl implements AudioEngine {
  private ctx: AudioContextLike | null = null;
  private chain: MasterChain | null = null;
  private volume = 1;
  private muted = false;
  private paused = false;
  private listenerPose: ListenerPose | null = null;
  /** Sealed room until the integration reports the real controls. */
  private roomOpenness = 0;
  private readonly bodyVolumes = new Map<ActorId, number>();
  private readonly voices = new Map<ActorId, AgentVoice>();
  private oneShots: TrackedOneShot[] = [];
  private readonly pendingReleases = new Set<PendingRelease>();

  async start(): Promise<void> {
    if (this.ctx) {
      await this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.chain = buildMasterChain(ctx);
    this.chain.masterGain.gain.value = this.muted ? 0 : this.volume;
    this.applyListenerPose();
    await ctx.resume();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    const chain = this.chain;
    if (!chain) return;
    // Synchronous by contract: cancel any automation, then set the value.
    chain.masterGain.gain.cancelScheduledValues(this.ctx?.currentTime ?? 0);
    chain.masterGain.gain.value = muted ? 0 : this.volume;
  }

  pause(): void {
    this.paused = true;
    for (const [actorId, voice] of this.voices) {
      this.voices.delete(actorId);
      this.releaseVoice(voice);
    }
  }

  resume(): void {
    this.paused = false;
  }

  setVolume(volume: number): void {
    this.volume = Number.isFinite(volume) ? Math.min(Math.max(volume, 0), 1) : this.volume;
    if (!this.muted && this.chain) {
      this.chain.masterGain.gain.value = this.volume;
    }
  }

  updateListener(pose: ListenerPose): void {
    this.listenerPose = pose;
    this.applyListenerPose();
  }

  setRoom(room: RoomAudioState): void {
    this.roomOpenness = apertureOpenness(room.controls);
    this.bodyVolumes.clear();
    for (const body of room.bodies) {
      this.bodyVolumes.set(
        body.actorId,
        body.extents.x * body.extents.y * body.extents.z,
      );
    }
    const now = this.ctx?.currentTime ?? 0;
    for (const voice of this.voices.values()) {
      const state = this.roomFilterStateFor(voice.actorId);
      voice.roomFilter.frequency.setTargetAtTime(state.cutoffHz, now, RETUNE_TC);
      voice.roomTrim.gain.setTargetAtTime(state.gain, now, RETUNE_TC);
    }
  }

  playHousehold(kind: HouseholdKind, position: Vec3, gain = 1): void {
    const ctx = this.ctx;
    const chain = this.chain;
    if (!ctx || !chain || this.paused || !isFiniteVec3(position)) return;
    const out = ctx.createGain();
    out.gain.value = clampGain(gain) * HOUSEHOLD_MAKEUP[kind];
    const panner = this.createPanner(position);
    out.connect(panner);
    panner.connect(chain.input);
    const when = ctx.currentTime + 0.01;
    const oneShot = playHouseholdOneShot(ctx, kind, out, when);
    const entry: TrackedOneShot = { oneShot, out, panner };
    oneShot.sources[0].onended = () => {
      oneShot.sources[0].onended = null;
      this.disconnectAll([...oneShot.nodes, out, panner]);
      const index = this.oneShots.indexOf(entry);
      if (index !== -1) this.oneShots.splice(index, 1);
    };
    this.oneShots.push(entry);
  }

  startAgentSound(
    actorId: ActorId,
    spec: { preset: SoundPreset; gain: number; frequencyHz: number },
    position: Vec3,
  ): boolean {
    const ctx = this.ctx;
    const chain = this.chain;
    if (!ctx || !chain || this.paused || !isFiniteVec3(position)) return false;
    // One voice per actor: a new PLAY_SOUND replaces the previous one.
    const existing = this.voices.get(actorId);
    if (existing) {
      this.voices.delete(actorId);
      this.releaseVoice(existing);
    }
    if (this.voices.size >= LIMITS.continuousSounds) return false;
    const preset: AgentPreset = spec.preset;
    const gain = clampGain(spec.gain);
    const frequencyHz = clampFrequency(spec.frequencyHz);
    const when = ctx.currentTime + 0.01;
    const roomFilter = ctx.createBiquadFilter();
    roomFilter.type = 'lowpass';
    const roomTrim = ctx.createGain();
    const state = this.roomFilterStateFor(actorId);
    roomFilter.frequency.value = state.cutoffHz;
    roomTrim.gain.value = state.gain;
    const panner = this.createPanner(position);
    const controls = startAgentVoice(
      ctx,
      preset,
      roomFilter,
      { preset, gain, frequencyHz },
      when,
    );
    roomFilter.connect(roomTrim);
    roomTrim.connect(panner);
    panner.connect(chain.input);
    this.voices.set(actorId, {
      actorId,
      preset,
      gain,
      frequencyHz,
      position: { ...position },
      controls,
      roomFilter,
      roomTrim,
      panner,
    });
    return true;
  }

  modulateAgentSound(actorId: ActorId, spec: ModulateSpec): boolean {
    const ctx = this.ctx;
    const voice = this.voices.get(actorId);
    if (!ctx || !voice) return false;
    const gain = clampGain(spec.gain);
    const frequencyHz = clampFrequency(spec.frequencyHz);
    const now = ctx.currentTime;
    voice.controls.outputGain.gain.setTargetAtTime(AGENT_VOICE_PEAK * gain * AGENT_VOICE_MAKEUP[voice.preset], now, RETUNE_TC);
    voice.controls.setFrequencyHz(frequencyHz, now);
    voice.gain = gain;
    voice.frequencyHz = frequencyHz;
    return true;
  }

  moveAgentSound(actorId: ActorId, position: Vec3): boolean {
    const ctx = this.ctx;
    const voice = this.voices.get(actorId);
    if (!ctx || !voice || !isFiniteVec3(position)) return false;
    const world = layoutToWorld(position);
    const now = ctx.currentTime;
    voice.panner.positionX.setTargetAtTime(world.x, now, MOVE_TC);
    voice.panner.positionY.setTargetAtTime(world.y, now, MOVE_TC);
    voice.panner.positionZ.setTargetAtTime(world.z, now, MOVE_TC);
    voice.position = { ...position };
    return true;
  }

  stopAgentSound(actorId: ActorId): boolean {
    const voice = this.voices.get(actorId);
    if (!voice) return false;
    this.voices.delete(actorId);
    this.releaseVoice(voice);
    return true;
  }

  stopAll(): void {
    for (const [actorId, voice] of this.voices) {
      this.voices.delete(actorId);
      this.releaseVoice(voice);
    }
    const oneShots = this.oneShots;
    this.oneShots = [];
    for (const entry of oneShots) {
      this.releaseOneShot(entry);
    }
  }

  async dispose(): Promise<void> {
    // Immediate release: the context closes right after, tails are moot.
    for (const pending of this.pendingReleases) {
      pending.sources[0].onended = null;
      for (const source of pending.sources) source.stop(this.ctx?.currentTime ?? 0);
      this.disconnectAll(pending.nodes);
    }
    this.pendingReleases.clear();
    const ctx = this.ctx;
    const now = ctx?.currentTime ?? 0;
    for (const voice of this.voices.values()) {
      voice.controls.stop(now);
      this.disconnectAll(this.voiceNodes(voice));
    }
    this.voices.clear();
    for (const entry of this.oneShots) {
      entry.oneShot.stop(now);
      entry.oneShot.sources[0].onended = null;
      this.disconnectAll([...entry.oneShot.nodes, entry.out, entry.panner]);
    }
    this.oneShots = [];
    if (this.chain) {
      this.disconnectAll([
        this.chain.input, this.chain.masterGain, this.chain.compressor, this.chain.limiter,
      ]);
    }
    this.paused = false;
    this.ctx = null;
    this.chain = null;
    if (ctx) await ctx.close();
  }

  // -- internals -----------------------------------------------------------

  private roomFilterStateFor(actorId: ActorId): RoomFilterState {
    return roomFilterFor(this.roomOpenness, this.bodyVolumes.get(actorId) ?? Number.NaN);
  }

  private createPanner(position: Vec3): PannerLike {
    const ctx = this.ctx!;
    const panner = ctx.createPanner();
    panner.panningModel = PANNER_MODEL;
    panner.distanceModel = 'inverse';
    panner.refDistance = PANNER_REF_DISTANCE_M;
    panner.maxDistance = PANNER_MAX_DISTANCE_M;
    panner.rolloffFactor = PANNER_ROLLOFF;
    const world = layoutToWorld(position);
    const t = ctx.currentTime;
    panner.positionX.setValueAtTime(world.x, t);
    panner.positionY.setValueAtTime(world.y, t);
    panner.positionZ.setValueAtTime(world.z, t);
    return panner;
  }

  private applyListenerPose(): void {
    const ctx = this.ctx;
    const pose = this.listenerPose;
    if (!ctx || !pose) return;
    const world = layoutToWorld(pose.position);
    const forward = dirToScene(yawDirection(pose.yaw));
    const now = ctx.currentTime;
    ctx.listener.positionX.setTargetAtTime(world.x, now, LISTENER_TC);
    ctx.listener.positionY.setTargetAtTime(world.y, now, LISTENER_TC);
    ctx.listener.positionZ.setTargetAtTime(world.z, now, LISTENER_TC);
    ctx.listener.forwardX.setTargetAtTime(forward.x, now, LISTENER_TC);
    ctx.listener.forwardY.setTargetAtTime(0, now, LISTENER_TC);
    ctx.listener.forwardZ.setTargetAtTime(forward.z, now, LISTENER_TC);
    ctx.listener.upX.setTargetAtTime(0, now, LISTENER_TC);
    ctx.listener.upY.setTargetAtTime(1, now, LISTENER_TC);
    ctx.listener.upZ.setTargetAtTime(0, now, LISTENER_TC);
  }

  private voiceNodes(voice: AgentVoice): AudioNodeLike[] {
    return [...voice.controls.nodes, voice.roomFilter, voice.roomTrim, voice.panner];
  }

  /** Fade and stop, then disconnect when the source reaches its stop time. */
  private releaseVoice(voice: AgentVoice): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    voice.roomTrim.gain.cancelAndHoldAtTime(now);
    voice.roomTrim.gain.setTargetAtTime(0, now, RELEASE_FADE_TC);
    for (const source of voice.controls.sources) source.stop(now + RELEASE_FADE_SEC);
    this.scheduleDisconnect(this.voiceNodes(voice), voice.controls.sources);
  }

  private releaseOneShot(entry: TrackedOneShot): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    entry.oneShot.gain.gain.cancelAndHoldAtTime(now);
    entry.oneShot.gain.gain.setTargetAtTime(0, now, RELEASE_FADE_TC);
    for (const source of entry.oneShot.sources) source.stop(now + RELEASE_FADE_SEC);
    this.scheduleDisconnect(
      [...entry.oneShot.nodes, entry.out, entry.panner],
      entry.oneShot.sources,
    );
  }

  private scheduleDisconnect(nodes: AudioNodeLike[], sources: SourceNodeLike[]): void {
    const pending: PendingRelease = { nodes, sources };
    sources[0].onended = () => {
      sources[0].onended = null;
      this.pendingReleases.delete(pending);
      this.disconnectAll(nodes);
    };
    this.pendingReleases.add(pending);
  }

  private disconnectAll(nodes: AudioNodeLike[]): void {
    for (const node of nodes) node.disconnect();
  }

}
