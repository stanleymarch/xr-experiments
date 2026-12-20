/**
 * Adapters the app controller depends on. Each interface is implemented once
 * in the integration wiring (src/app) on top of the owned modules, so the
 * controller never imports a concrete provider, store or scene directly.
 */
import type {
  Checkpoint,
  DecisionProvider,
  PhysicalFeatures,
  PhysicalSummary,
  SessionEnvelope,
  SessionMetadata,
  Survey,
  WorldEvent,
  WorldState,
} from '../simulation/types.js';
import type { RecordingDescriptor } from '../replay/index.js';
import type { ModelCacheView, RemoteView, StoredSession } from './contracts.js';
import type { SessionSummary as StoredSessionSummary } from '../simulation/types.js';

export type ViewpointId = 'floor_standing' | 'floor_seated' | 'door' | 'ladder' | 'nightstands' | 'lower_bed' | 'window_bed' | 'upper_bed';

export interface SessionStoreSource {
  open(): Promise<SessionStoreHandle>;
  importText(text: string): Promise<ImportOutcome>;
  loadUiPreferences(): Promise<UiPreferences | null>;
  saveUiPreferences(preferences: UiPreferences): Promise<void>;
}

export interface SessionStoreHandle {
  isPersistent(): boolean;
  list(): Promise<StoredSessionSummary[]>;
  create(metadata: SessionMetadata, initialState: WorldState): Promise<void>;
  appendEvents(sessionId: string, events: WorldEvent[]): Promise<void>;
  addCheckpoint(sessionId: string, checkpoint: Checkpoint): Promise<void>;
  updateMetadata(sessionId: string, patch: Partial<SessionMetadata>): Promise<void>;
  setSurvey(sessionId: string, survey: Survey): Promise<void>;
  setPhysicalSummary(sessionId: string, summary: PhysicalSummary): Promise<void>;
  load(sessionId: string): Promise<StoredSession | null>;
  delete(sessionId: string): Promise<void>;
  close(): void;
}

export interface ImportOutcome {
  ok: boolean;
  failure?: string;
  detail?: string;
}

export interface UiPreferences {
  language: 'ru' | 'en';
  volume: number;
}

/** Local model intelligence: one provider instance shared by all sessions. */
export interface LocalIntel {
  /** null when the device cannot run the model at all. */
  provider(): DecisionProvider | null;
  view(): ModelCacheView | null;
  checkCache(): Promise<void>;
  download(): Promise<void>;
  cancel(): Promise<void>;
  clearCache(): Promise<void>;
  /** Explicit action after a worker terminate (`reinit-required`): initialize again. */
  reinitialize(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export interface RemoteProviderOptions {
  sessionId: string;
  getAttemptsUsed: () => number;
  setAttemptsUsed: (used: number) => void;
  getSessionCap: () => number;
}

/** Remote (OpenRouter, free models only) intelligence. */
export interface RemoteIntel {
  view(): RemoteView;
  refreshCatalog(): Promise<void>;
  /**
   * Checks a key with OpenRouter. One it accepts is kept for this page and
   * saved in this browser; the verdict is `view().key`, and nothing is thrown.
   */
  connect(key: string): Promise<void>;
  /**
   * Connects the key this browser saved, if there is one and none is in use.
   * True when a check was run; false when there was nothing to reconnect.
   */
  restore(): Promise<boolean>;
  /** Forgets the key: this page's copy and the one saved in this browser. */
  disconnect(): void;
  setCap(cap: number): void;
  /** null until a key is in use. */
  createProvider(options: RemoteProviderOptions): DecisionProvider | null;
  subscribe(listener: () => void): () => void;
}

export interface RecordingSource {
  /** Bundled recording from `public/replays` by id (`scripted-demo` always exists). */
  loadBundled(id: string): Promise<SessionEnvelope>;
  /** The published catalogue of bundled recordings. */
  list(): Promise<RecordingDescriptor[]>;
  createReplayProvider(envelope: SessionEnvelope, fromSeq: number): DecisionProvider;
}

/** Scene and XR operations the controller can request. */
export interface SceneGateway {
  enterXr(): void;
  exitXr(): Promise<void>;
  isXrActive(): boolean;
  setViewpoint(id: ViewpointId): void;
  enterUpperBerth(): void;
  returnToFloor(): void;
}

/** Aggregate physical inputs; implemented by src/sensors. */
export interface SensorSource {
  setConsent(kind: 'microphone' | 'tracking' | 'remoteSignals', granted: boolean): void;
  startMicrophone(): Promise<'ok' | 'denied' | 'notfound' | 'unavailable'>;
  stopMicrophone(): void;
  startSyntheticMicrophone(): void;
  getFeatures(actorId?: string): PhysicalFeatures;
  summary(): PhysicalSummary | null;
  stopAll(): void;
}

/** Synthesized spatial audio; implemented by src/audio. */
export interface AudioSource {
  start(): Promise<void>;
  setMuted(muted: boolean): void;
  pause(): void;
  resume(): void;
  setVolume(volume: number): void;
  stopAll(): void;
}
