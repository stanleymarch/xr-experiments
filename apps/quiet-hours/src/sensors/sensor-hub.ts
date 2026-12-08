/**
 * QUIET//HOURS — the physical-input sensor hub.
 *
 * Opt-in aggregates only: microphone activity and (XR or simulated)
 * movement features. Nothing here records audio, stores raw positions or
 * touches a device without its explicit consent:
 *
 * - `microphone` consent gates every real-device access. Without it the mic
 *   part of the features is `unavailable` and `startMicrophone` never calls
 *   `getUserMedia`.
 * - `tracking` consent gates the whole feature object: without it
 *   `getFeatures` returns `disabled` and `updateTracking` discards samples.
 * - Pass `{ remote: true }` as the second `getFeatures` argument for external
 *   observations: without `remoteSignals` consent they receive `disabled`,
 *   not a fabricated zero measurement. Local observations stay local.
 * - Persisting physical statistics is a third, independent opt-in owned by
 *   the integration; the hub only exposes aggregates.
 *
 * The microphone may hear the artwork's own sounds; that feedback is
 * expected and is stated in the UI copy, not filtered here.
 */
import type { PhysicalFeatures } from '../simulation/types.js';
import { MicAggregator, analyzeFrame } from './mic-analysis.js';
import { MicrophoneSource } from './mic-source.js';
import type { MicBrowserEnv, MicrophoneResult } from './mic-source.js';
import { SyntheticMicrophone } from './synthetic-mic.js';
import type { SyntheticScript } from './synthetic-mic.js';
import { MovementTracker } from './movement-analysis.js';
import type { AgentPosition, MovementDetail, TrackingSample } from './movement-analysis.js';

export type ConsentKind = 'microphone' | 'tracking' | 'remoteSignals';

export interface SensorHubOptions {
  /** Notified when aggregates change (mic frames, band/zone/interaction changes). */
  onFeatures?: () => void;
  /**
   * DI seam for the browser media surface; tests inject a fake analyser and
   * stream. Defaults to the real `navigator.mediaDevices`/`AudioContext`.
   */
  micEnv?: MicBrowserEnv;
}

export interface MicStatusView {
  source: 'microphone' | 'synthetic-demo';
  rms: number;
  bands: { low: number; mid: number; high: number };
  silenceSec: number;
  /** Adaptive activity flag of the latest frame (a change detector, not loudness). */
  active: boolean;
}

export interface SensorHub {
  setConsent(kind: ConsentKind, granted: boolean): void;
  getConsent(kind: ConsentKind): boolean;
  /** Must be called from a user gesture; never prompts without microphone consent. */
  startMicrophone(): Promise<MicrophoneResult>;
  stopMicrophone(): void;
  /** Explicit DEMO source; requires microphone-feature consent but no device permission. */
  startSyntheticMicrophone(script?: SyntheticScript): void;
  /** One call per frame; layout metres; samples are discarded after aggregation. */
  updateTracking(sample: TrackingSample): void;
  /** Current agent positions for the nearest-object distances. */
  setAgentPositions(agents: readonly AgentPosition[]): void;
  /** Consent-gated aggregates for observations. */
  getFeatures(actorId?: string, destination?: { remote?: boolean }): PhysicalFeatures;
  /** Full movement aggregate for the LAB (zone, nearest objects, interactions). */
  getMovementDetail(actorId?: string): MovementDetail | null;
  /** Live mic aggregate for the LAB, or null when no source runs. */
  getMicStatus(): MicStatusView | null;
  /** Pause/resume frame reading (hidden tab) without dropping consent or sources. */
  setTicking(enabled: boolean): void;
  /** Stop all sources and listeners, clear every buffer; consents are kept. */
  stopAll(): void;
  /** Terminal teardown after `stopAll`; the hub no longer emits or senses. */
  dispose(): void;
}

const defaultEnv = (): MicBrowserEnv => ({
  getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: true }),
  createAudioContext: () => new AudioContext(),
});

function micFailureReason(result: Exclude<MicrophoneResult, 'ok'>): string {
  switch (result) {
    case 'denied':
      return 'microphone denied';
    case 'notfound':
      return 'microphone not found';
    default:
      return 'microphone unavailable';
  }
}

class Hub implements SensorHub {
  private readonly disabledRemote = { status: 'disabled', reason: 'remote signals consent not granted' } as const;
  private readonly consents: Record<ConsentKind, boolean> = {
    microphone: false,
    tracking: false,
    remoteSignals: false,
  };
  private readonly micAggregator = new MicAggregator();
  private readonly analysisBuffers = {
    real: new Float64Array(2048),
    imaginary: new Float64Array(2048),
    magnitudes: new Float64Array(1025),
  };
  private readonly movement = new MovementTracker();
  private readonly micEnv: MicBrowserEnv;
  private readonly emit: () => void;

  private micSource: MicrophoneSource | null = null;
  private syntheticSource: SyntheticMicrophone | null = null;
  private micSourceKind: 'microphone' | 'synthetic-demo' | null = null;
  private micUnavailableReason = 'microphone source not started';
  private ticking = true;
  private stopped = false;
  private disposed = false;
  private lastMovementEmit: { band: string; zone: string; interactions: number } | null = null;

  constructor(options: SensorHubOptions = {}) {
    this.micEnv = options.micEnv ?? defaultEnv();
    this.emit = () => {
      if (!this.disposed) options.onFeatures?.();
    };
  }

  setConsent(kind: ConsentKind, granted: boolean): void {
    if (this.disposed) return;
    this.consents[kind] = granted;
    if (kind === 'tracking' && granted) this.stopped = false;
    if (kind === 'tracking' && !granted) {
      this.movement.reset();
      this.lastMovementEmit = null;
    }
    if (kind === 'microphone' && !granted) {
      this.stopSyntheticMicrophone();
      this.stopRealMicrophone('microphone consent revoked');
      this.micAggregator.reset();
    }
    this.emit();
  }

  getConsent(kind: ConsentKind): boolean {
    return this.consents[kind];
  }

  async startMicrophone(): Promise<MicrophoneResult> {
    if (this.disposed) return 'unavailable';
    // Without consent the device is never touched; there is no prompt and no
    // synthetic substitute at this point.
    if (!this.consents.microphone) return 'unavailable';
    if (this.micSource !== null) return this.micSource.started;
    this.stopped = false;
    this.stopSyntheticMicrophone();
    this.stopRealMicrophone('microphone source not started');

    const source = new MicrophoneSource(this.micEnv, this.handleMicFrame, undefined, () => {
      // Revoked or disconnected mid-session (never fired by an explicit stop).
      if (this.micSource !== source) return;
      this.micSource = null;
      this.micSourceKind = null;
      this.micUnavailableReason = 'microphone device revoked';
      this.emit();
    });
    this.micSource = source;
    const result = await source.started;
    if (this.micSource !== source) {
      source.stop();
      return 'unavailable';
    }
    if (result === 'ok') {
      this.micSource = source;
      this.micSourceKind = 'microphone';
      this.micUnavailableReason = '';
      // New time base for the rolling window.
      this.micAggregator.reset();
      if (!this.ticking) source.setTicking(false);
      this.emit();
    } else {
      source.stop();
      this.micSource = null;
      this.micUnavailableReason = micFailureReason(result);
      this.emit();
    }
    return result;
  }

  stopMicrophone(): void {
    if (this.disposed) return;
    this.stopSyntheticMicrophone();
    this.stopRealMicrophone('microphone source stopped');
    this.micAggregator.reset();
    this.emit();
  }

  startSyntheticMicrophone(script: SyntheticScript = 'sound-then-silence'): void {
    if (this.disposed || !this.consents.microphone) return;
    this.stopped = false;
    this.stopRealMicrophone('microphone source not started');
    this.stopSyntheticMicrophone();
    this.syntheticSource = new SyntheticMicrophone(script, this.handleMicFrame);
    this.micSourceKind = 'synthetic-demo';
    this.micUnavailableReason = '';
    // Script clock differs from the wall clock; restart the window cleanly.
    this.micAggregator.reset();
    if (!this.ticking) this.syntheticSource.setTicking(false);
    this.emit();
  }

  updateTracking(sample: TrackingSample): void {
    if (this.disposed || this.stopped || !this.ticking) return;
    // Without tracking consent samples are not even aggregated.
    if (!this.consents.tracking) return;
    this.movement.update(sample);
    const detail = this.movement.detail();
    if (detail === null) return;
    const last = this.lastMovementEmit;
    if (
      last === null ||
      last.band !== detail.band ||
      last.zone !== detail.zone ||
      last.interactions !== detail.interactionsWindow
    ) {
      this.lastMovementEmit = {
        band: detail.band,
        zone: detail.zone,
        interactions: detail.interactionsWindow,
      };
      this.emit();
    }
  }

  setAgentPositions(agents: readonly AgentPosition[]): void {
    this.movement.setAgents(agents);
  }

  getFeatures(actorId?: string, destination?: { remote?: boolean }): PhysicalFeatures {
    if (this.disposed || this.stopped) {
      return { status: 'disabled', reason: 'sensing stopped' };
    }
    if (!this.consents.tracking) {
      return { status: 'disabled', reason: 'tracking consent not granted' };
    }
    if (destination?.remote && !this.consents.remoteSignals) return this.disabledRemote;
    const detail = this.movement.detail(actorId);
    if (detail === null) {
      // Consent granted but nothing measured yet: no invented values.
      return { status: 'disabled', reason: 'no tracking samples received' };
    }
    const mic = this.micFeatures();
    return {
      status: 'enabled',
      source: detail.simulated ? 'desktop-simulated' : 'xr-tracking',
      movementBand: detail.band,
      stillnessSec: detail.stillnessSec,
      mic,
    };
  }

  getMovementDetail(actorId?: string): MovementDetail | null {
    if (this.disposed || this.stopped || !this.consents.tracking) return null;
    return this.movement.detail(actorId);
  }

  getMicStatus(): MicStatusView | null {
    const aggregate = this.micAggregator.features();
    if (this.micSourceKind === null || aggregate === null) return null;
    return {
      source: this.micSourceKind,
      rms: aggregate.rms,
      bands: aggregate.bands,
      silenceSec: aggregate.silenceSec,
      active: aggregate.active,
    };
  }

  setTicking(enabled: boolean): void {
    this.ticking = enabled;
    this.micSource?.setTicking(enabled);
    this.syntheticSource?.setTicking(enabled);
  }

  stopAll(): void {
    this.stopSyntheticMicrophone();
    this.stopRealMicrophone('sensing stopped');
    this.micAggregator.reset();
    this.analysisBuffers.real.fill(0);
    this.analysisBuffers.imaginary.fill(0);
    this.analysisBuffers.magnitudes.fill(0);
    this.movement.reset();
    this.lastMovementEmit = null;
    this.stopped = true;
    this.emit();
  }

  dispose(): void {
    this.disposed = true;
    this.stopAll();
  }

  private micFeatures(): Extract<PhysicalFeatures, { status: 'enabled' }>['mic'] {
    if (!this.consents.microphone) {
      return { status: 'unavailable', reason: 'microphone consent not granted' };
    }
    const aggregate = this.micAggregator.features();
    if (this.micSourceKind === null || aggregate === null) {
      return { status: 'unavailable', reason: this.micUnavailableReason };
    }
    return {
      status: 'enabled',
      source: this.micSourceKind,
      rms: aggregate.rms,
      bands: aggregate.bands,
      silenceSec: aggregate.silenceSec,
    };
  }


  private readonly handleMicFrame = (
    samples: Float32Array,
    sampleRate: number,
    tMs: number,
  ): void => {
    this.micAggregator.push(analyzeFrame(samples, sampleRate, this.analysisBuffers), tMs);
    this.emit();
  };

  private stopRealMicrophone(reason: string): void {
    if (this.micSource === null) {
      if (this.micSourceKind === 'microphone') this.micUnavailableReason = reason;
      return;
    }
    this.micSource.stop();
    this.micSource = null;
    this.micSourceKind = null;
    this.micUnavailableReason = reason;
  }

  private stopSyntheticMicrophone(): void {
    if (this.syntheticSource === null) return;
    this.syntheticSource.stop();
    this.syntheticSource = null;
    if (this.micSourceKind === 'synthetic-demo') {
      this.micSourceKind = null;
      this.micUnavailableReason = 'microphone source stopped';
    }
  }
}

export function createSensorHub(options: SensorHubOptions = {}): SensorHub {
  return new Hub(options);
}
