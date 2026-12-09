import { MIC } from './mic-analysis.js';

export type MicrophoneResult = 'ok' | 'denied' | 'notfound' | 'unavailable';
export interface MicBrowserEnv {
  getUserMedia(): Promise<MediaStream>;
  createAudioContext(): AudioContext;
}

/** Dedicated capture graph: source -> analyser, never -> destination. */
export class MicrophoneSource {
  private timer: number | null = null;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private readonly timeData = new Float32Array(MIC.fftSize);
  private stopped = false;
  readonly started: Promise<MicrophoneResult>;

  constructor(
    private readonly env: MicBrowserEnv,
    private readonly onFrame: (samples: Float32Array, sampleRate: number, tMs: number) => void,
    private readonly now: () => number = () => performance.now(),
    private readonly onEnded?: () => void,
  ) {
    this.started = this.start();
  }

  private async start(): Promise<MicrophoneResult> {
    try {
      // Construct before awaiting permission, while gesture activation exists.
      this.ctx = this.env.createAudioContext();
      const stream = await this.env.getUserMedia();
      if (this.stopped) {
        for (const track of stream.getTracks()) track.stop();
        return 'unavailable';
      }
      this.stream = stream;
      if (!stream.getAudioTracks().some((track) => track.readyState === 'live')) {
        this.stop();
        return 'notfound';
      }
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      if (this.stopped) return 'unavailable';
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = MIC.fftSize;
      this.analyser.smoothingTimeConstant = 0;
      this.source = this.ctx.createMediaStreamSource(stream);
      this.source.connect(this.analyser);
      for (const track of stream.getTracks()) track.addEventListener('ended', this.ended);
      this.setTicking(true);
      return 'ok';
    } catch (error) {
      this.stop();
      const name = error instanceof Error ? error.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
      if (name === 'NotFoundError') return 'notfound';
      return 'unavailable';
    }
  }

  private readonly ended = (): void => {
    this.stop();
    this.onEnded?.();
  };

  private readonly tick = (): void => {
    if (this.ctx?.state !== 'running' || this.analyser === null) return;
    this.analyser.getFloatTimeDomainData(this.timeData);
    this.onFrame(this.timeData, this.ctx.sampleRate, this.now());
  };

  setTicking(enabled: boolean): void {
    if (enabled && !this.stopped && this.analyser !== null && this.timer === null) {
      this.timer = globalThis.setInterval(this.tick, MIC.tickMs) as unknown as number;
    } else if (!enabled && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  stop(): void {
    this.stopped = true;
    this.setTicking(false);
    if (this.stream !== null) {
      for (const track of this.stream.getTracks()) {
        track.removeEventListener('ended', this.ended);
        track.stop();
      }
    }
    this.source?.disconnect();
    this.analyser?.disconnect();
    if (this.ctx !== null) void this.ctx.close().catch(() => undefined);
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.source = null;
    this.timeData.fill(0);
  }
}
