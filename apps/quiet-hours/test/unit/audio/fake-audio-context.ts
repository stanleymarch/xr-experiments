import type {
  AudioBufferLike,
  AudioContextLike,
  AudioNodeLike,
  AudioParamLike,
} from '../../../src/audio/context-types.js';

export interface ParamEvent {
  kind: 'set' | 'target' | 'cancel' | 'hold';
  value?: number;
  time: number;
  timeConstant?: number;
}

/** Records control messages; it deliberately does not pretend to render audio. */
export class FakeAudioParam implements AudioParamLike {
  readonly events: ParamEvent[] = [];
  readonly inputs = new Set<FakeAudioNode>();
  constructor(public value = 0) {}
  setValueAtTime(value: number, time: number): void {
    this.events.push({ kind: 'set', value, time });
  }
  setTargetAtTime(value: number, time: number, timeConstant: number): void {
    this.events.push({ kind: 'target', value, time, timeConstant });
  }
  cancelScheduledValues(time: number): void {
    this.events.push({ kind: 'cancel', time });
  }
  cancelAndHoldAtTime(time: number): void {
    this.events.push({ kind: 'hold', time });
  }
  get target(): number {
    const event = [...this.events].reverse().find((event) => event.value !== undefined);
    return event?.value ?? this.value;
  }
}

export class FakeAudioNode implements AudioNodeLike {
  readonly outputs = new Set<FakeAudioNode | FakeAudioParam>();
  readonly inputs = new Set<FakeAudioNode>();
  disconnectCount = 0;
  constructor(readonly context: FakeAudioContext, readonly kind: string) {
    context.nodes.push(this);
  }
  connect(destination: AudioNodeLike): AudioNodeLike;
  connect(destination: AudioParamLike): void;
  connect(destination: AudioNodeLike | AudioParamLike): AudioNodeLike | void {
    const target = destination as FakeAudioNode | FakeAudioParam;
    this.outputs.add(target);
    target.inputs.add(this);
    this.context.connections.push([this, target]);
    if (target instanceof FakeAudioNode) return target;
  }
  disconnect(destination?: AudioNodeLike): void {
    this.disconnectCount++;
    for (const target of this.outputs) {
      if (!destination || target === destination) {
        target.inputs.delete(this);
        this.outputs.delete(target);
      }
    }
  }
}

export class FakeGain extends FakeAudioNode {
  readonly gain = new FakeAudioParam(1);
  constructor(context: FakeAudioContext) { super(context, 'gain'); }
}

export class FakeSource extends FakeAudioNode {
  onended: ((event: Event) => void) | null = null;
  readonly starts: number[] = [];
  readonly stops: number[] = [];
  ended = false;
  start(time = 0): void { this.starts.push(time); }
  stop(time = 0): void { this.stops.push(time); }
}

export class FakeOscillator extends FakeSource {
  type = 'sine';
  readonly frequency = new FakeAudioParam(440);
  readonly detune = new FakeAudioParam(0);
  constructor(context: FakeAudioContext) { super(context, 'oscillator'); }
}

export class FakeBufferSource extends FakeSource {
  buffer: AudioBufferLike | null = null;
  loop = false;
  constructor(context: FakeAudioContext) { super(context, 'bufferSource'); }
}

export class FakeFilter extends FakeAudioNode {
  type = 'lowpass';
  readonly frequency = new FakeAudioParam(350);
  readonly Q = new FakeAudioParam(1);
  readonly detune = new FakeAudioParam(0);
  constructor(context: FakeAudioContext) { super(context, 'filter'); }
}

export class FakePanner extends FakeAudioNode {
  panningModel = 'equalpower';
  distanceModel = 'inverse';
  refDistance = 1;
  maxDistance = 10_000;
  rolloffFactor = 1;
  readonly positionX = new FakeAudioParam(0);
  readonly positionY = new FakeAudioParam(0);
  readonly positionZ = new FakeAudioParam(0);
  constructor(context: FakeAudioContext) { super(context, 'panner'); }
}

export class FakeCompressor extends FakeAudioNode {
  readonly threshold = new FakeAudioParam(-24);
  readonly knee = new FakeAudioParam(30);
  readonly ratio = new FakeAudioParam(12);
  readonly attack = new FakeAudioParam(0.003);
  readonly release = new FakeAudioParam(0.25);
  constructor(context: FakeAudioContext) { super(context, 'compressor'); }
}

export class FakeShaper extends FakeAudioNode {
  curve: Float32Array | null = null;
  oversample = 'none';
  constructor(context: FakeAudioContext) { super(context, 'shaper'); }
}

export class FakeAudioContext implements AudioContextLike {
  static instances: FakeAudioContext[] = [];
  readonly nodes: FakeAudioNode[] = [];
  readonly connections: Array<[FakeAudioNode, FakeAudioNode | FakeAudioParam]> = [];
  readonly destination = new FakeAudioNode(this, 'destination');
  readonly listener = {
    positionX: new FakeAudioParam(0), positionY: new FakeAudioParam(0), positionZ: new FakeAudioParam(0),
    forwardX: new FakeAudioParam(0), forwardY: new FakeAudioParam(0), forwardZ: new FakeAudioParam(-1),
    upX: new FakeAudioParam(0), upY: new FakeAudioParam(1), upZ: new FakeAudioParam(0),
  };
  currentTime = 0;
  sampleRate = 48_000;
  state = 'suspended';
  resumeCount = 0;
  closeCount = 0;
  constructor() { FakeAudioContext.instances.push(this); }
  async resume(): Promise<void> { this.resumeCount++; this.state = 'running'; }
  async close(): Promise<void> { this.closeCount++; this.state = 'closed'; }
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike {
    const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, sampleRate, getChannelData: (channel) => channels[channel] };
  }
  createGain(): FakeGain { return new FakeGain(this); }
  createOscillator(): FakeOscillator { return new FakeOscillator(this); }
  createBufferSource(): FakeBufferSource { return new FakeBufferSource(this); }
  createBiquadFilter(): FakeFilter { return new FakeFilter(this); }
  createPanner(): FakePanner { return new FakePanner(this); }
  createDynamicsCompressor(): FakeCompressor { return new FakeCompressor(this); }
  createWaveShaper(): FakeShaper { return new FakeShaper(this); }

  /** Deliver only actual stopped-source ends, like the audio thread's ended event. */
  advanceTo(time: number): void {
    this.currentTime = time;
    for (const source of this.nodes) {
      if (!(source instanceof FakeSource) || source.ended || source.stops.length === 0) continue;
      if (source.stops[source.stops.length - 1] > time) continue;
      source.ended = true;
      source.onended?.(new Event('ended'));
    }
  }
}
