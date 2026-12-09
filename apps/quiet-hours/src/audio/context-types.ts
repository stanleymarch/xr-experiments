/**
 * QUIET//HOURS — the structural slice of WebAudio the audio engine uses.
 *
 * The engine never talks to the full DOM `AudioContext` type: it talks to
 * these minimal interfaces, so unit tests can drive a deterministic fake
 * context and the offline verification can reuse the exact same recipes
 * through an `OfflineAudioContext`. Real WebAudio nodes satisfy these
 * interfaces structurally (method bivariance covers the `AudioNode`
 * overloads); no runtime wrapper or `any` is involved.
 */

/** The automation surface the engine relies on (no ramps needed). */
export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): void;
  cancelScheduledValues(cancelTime: number): void;
  cancelAndHoldAtTime(cancelTime: number): void;
}

export interface AudioBufferLike {
  sampleRate: number;
  length: number;
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike;
  /** Audio-rate modulation: connect a node's output into a param. */
  connect(destination: AudioParamLike): void;
  disconnect(destination?: AudioNodeLike): void;
}

export interface SourceNodeLike extends AudioNodeLike {
  onended: ((event: Event) => void) | null;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface OscillatorLike extends SourceNodeLike {
  type: string;
  frequency: AudioParamLike;
  detune: AudioParamLike;
}

export interface BufferSourceLike extends SourceNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
}

export interface BiquadLike extends AudioNodeLike {
  type: string;
  frequency: AudioParamLike;
  Q: AudioParamLike;
  detune: AudioParamLike;
}

export interface GainLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface PannerLike extends AudioNodeLike {
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  positionX: AudioParamLike;
  positionY: AudioParamLike;
  positionZ: AudioParamLike;
}

export interface CompressorLike extends AudioNodeLike {
  threshold: AudioParamLike;
  knee: AudioParamLike;
  ratio: AudioParamLike;
  attack: AudioParamLike;
  release: AudioParamLike;
}

export interface ShaperLike extends AudioNodeLike {
  curve: Float32Array | null;
  oversample: string;
}

export interface ListenerLike {
  positionX: AudioParamLike;
  positionY: AudioParamLike;
  positionZ: AudioParamLike;
  forwardX: AudioParamLike;
  forwardY: AudioParamLike;
  forwardZ: AudioParamLike;
  upX: AudioParamLike;
  upY: AudioParamLike;
  upZ: AudioParamLike;
}

export interface AudioContextLike {
  sampleRate: number;
  currentTime: number;
  state: string;
  readonly destination: AudioNodeLike;
  readonly listener: ListenerLike;
  resume(): Promise<void>;
  close(): Promise<void>;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
  createGain(): GainLike;
  createOscillator(): OscillatorLike;
  createBufferSource(): BufferSourceLike;
  createBiquadFilter(): BiquadLike;
  createPanner(): PannerLike;
  createDynamicsCompressor(): CompressorLike;
  createWaveShaper(): ShaperLike;
}

/** An `OfflineAudioContext` as used by the offline verification harness. */
export type OfflineRenderContext = AudioContextLike & {
  startRendering(): Promise<AudioBufferLike>;
};
