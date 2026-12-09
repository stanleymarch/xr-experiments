/**
 * Integration adapters: the single implementation of each port declared in
 * `src/runtime/intelligence.ts`, each built on exactly one owned module. The
 * app controller sees the ports only. Nothing here keeps a second copy of the
 * room, and the remote credential lives no longer than its documented lifetime.
 */
import { LAYOUT_VERSION } from '../environment/room-layout.js';
import { LocalWebGPUProvider } from '../inference/local/local-webgpu-provider.js';
import type { LocalProviderStatus } from '../inference/local/local-webgpu-provider.js';
import { FREE_ROUTER_ID, RemoteCatalog } from '../inference/remote/catalog.js';
import { RemoteProviderError } from '../inference/remote/errors.js';
import { OpenRouterProvider } from '../inference/remote/openrouter-provider.js';
import type { RecordingDescriptor } from '../replay/index.js';
import { createReplayProvider, listRecordings, loadRecording } from '../replay/index.js';
import type { ModelCacheView, RemoteView } from '../runtime/contracts.js';
import type {
  ImportOutcome,
  LocalIntel,
  RecordingSource,
  RemoteIntel,
  RemoteProviderOptions,
  SensorSource,
  SessionStoreHandle,
  SessionStoreSource,
  UiPreferences,
} from '../runtime/intelligence.js';
import type { SensorHub } from '../sensors/sensor-hub.js';
import { createSensorHub } from '../sensors/sensor-hub.js';
import type { AgentPosition, MovementBand, TrackingSample } from '../sensors/movement-analysis.js';
import type {
  DecisionProvider,
  PhysicalFeatures,
  PhysicalSummary,
  ProviderStatus,
  SessionEnvelope,
  Vec3,
} from '../simulation/types.js';
import { LIMITS } from '../simulation/types.js';
import { importSession, openSessionStore, readPreferences, writePreferences } from '../storage/index.js';

// ---------------------------------------------------------------------------
// Local model
// ---------------------------------------------------------------------------

/** One `LocalWebGPUProvider` for the whole page; the worker starts on the first explicit check. */
export class LocalIntelAdapter implements LocalIntel {
  private readonly instance: LocalWebGPUProvider;
  private readonly listeners = new Set<() => void>();
  private cached: ModelCacheView | null = null;

  constructor() {
    this.instance = new LocalWebGPUProvider();
    this.instance.subscribe(() => {
      this.cached = null;
      for (const listener of this.listeners) listener();
    });
  }

  provider(): DecisionProvider | null {
    const status = this.instance.getStatus();
    return status.state === 'unavailable' || status.webgpu === 'unavailable' ? null : this.instance;
  }

  view(): ModelCacheView | null {
    if (this.cached !== null) return this.cached;
    const status: LocalProviderStatus = this.instance.getStatus();
    const license = this.instance.getManifest().license;
    this.cached = {
      modelId: status.modelId ?? this.instance.getManifest().modelId,
      revision: status.modelRevision ?? this.instance.getManifest().revision,
      dtype: status.dtype,
      status,
      files: status.files.map((file) => ({ path: file.path, bytes: file.size, complete: file.state === 'complete' })),
      totalBytes: status.totalBytes ?? this.instance.getManifest().totalBytes,
      license: { name: license.name, url: license.source, note: license.notice },
    };
    return this.cached;
  }

  /**
   * Local presence check; never contacts the Hub. A complete cache is compiled
   * to `ready` here. A terminated worker (`reinit-required`) is left alone:
   * only the explicit `reinitialize()` starts it again.
   */
  async checkCache(): Promise<void> {
    if (this.instance.getStatus().state === 'reinit-required') return;
    const status = await this.instance.checkCache();
    if (status.state === 'cached') await this.instance.initialize();
  }

  async download(): Promise<void> {
    await this.instance.download();
    await this.instance.initialize();
  }

  cancel(): Promise<void> {
    return this.instance.cancel();
  }

  clearCache(): Promise<void> {
    return this.instance.clearCache();
  }

  reinitialize(): Promise<void> {
    return this.instance.initialize();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): Promise<void> {
    this.listeners.clear();
    return this.instance.dispose();
  }
}

// ---------------------------------------------------------------------------
// Remote (OpenRouter, free models only)
// ---------------------------------------------------------------------------

/** OpenRouter keys are opaque `sk-or-v1-…` tokens: no whitespace, bounded length. */
const KEY_PATTERN = /^[A-Za-z0-9_-]{20,200}$/u;
/**
 * Request shape of every remote revision, measured against the live service
 * (2026-12-08). Most free routes think before answering and, within the
 * revision's completion budget, spend all of it on reasoning and return no
 * content; a revision needs no reasoning, so it is switched off, and
 * `require_parameters` keeps the free router on routes that honour that.
 * Fallbacks let OpenRouter try another endpoint when the top-ranked one is
 * overloaded; `provider.max_price` applies to every endpoint of a request, so
 * a fallback cannot be a paid one, and a charged answer still stops the provider.
 */
const REMOTE_REQUEST = { allowFallbacks: true, reasoning: { effort: 'none' as const } };

/**
 * One catalog for the page. `connect` only keeps the key in a private field;
 * a provider (and therefore any authenticated request) exists from the moment
 * a session starts until that session ends.
 */
export class RemoteIntelAdapter implements RemoteIntel {
  private readonly catalog = new RemoteCatalog();
  private readonly listeners = new Set<() => void>();
  private readonly live = new Set<OpenRouterProvider>();
  #key = '';
  #selectedModelId: string | null = null;
  #status: ProviderStatus = { state: 'idle' };
  #catalogError: string | undefined;
  #attemptsUsed = 0;
  #attemptsCap: number = LIMITS.remoteSessionCapDefault;
  #lockHeld: boolean | null = null;
  #lastResponseModel: string | undefined;
  #view: RemoteView | null = null;

  view(): RemoteView {
    if (this.#view === null) {
      this.#view = {
        status: this.#status,
        catalog: this.catalog.getModels().map((model) => ({
          id: model.id, name: model.name, structuredOutputs: model.structuredOutputs,
        })),
        ...(this.#catalogError === undefined ? {} : { catalogError: this.#catalogError }),
        selectedModelId: this.#selectedModelId,
        attemptsUsed: this.#attemptsUsed,
        attemptsCap: this.#attemptsCap,
        keyConnected: this.#key !== '',
        lockHeld: this.#lockHeld,
        ...(this.#lastResponseModel === undefined ? {} : { lastResponseModel: this.#lastResponseModel }),
      };
    }
    return this.#view;
  }

  async refreshCatalog(): Promise<void> {
    try {
      await this.catalog.refresh();
      this.#catalogError = undefined;
      // The router is the default: OpenRouter picks an available free model with
      // the structured output the revision needs, and the model that answered is
      // shown. No specific model is pinned here; the picker offers the catalog.
      // A chosen model that left the free catalog is not replaced.
      if (this.#selectedModelId === null) {
        const models = this.catalog.getModels();
        this.#selectedModelId = (models.find((model) => model.id === FREE_ROUTER_ID)
          ?? models.find((model) => model.structuredOutputs) ?? models[0])?.id ?? null;
      } else if (!this.catalog.getModels().some((model) => model.id === this.#selectedModelId)) {
        this.#selectedModelId = null;
      }
    } catch (error) {
      this.#catalogError = error instanceof RemoteProviderError ? error.message : 'OpenRouter catalog could not be fetched.';
    }
    this.changed();
  }

  async connect(key: string): Promise<boolean> {
    const candidate = key.trim();
    if (!KEY_PATTERN.test(candidate)) return false;
    // Without a free catalog there is nothing to route to; no request is ever sent.
    if (this.catalog.getModels().length === 0) await this.refreshCatalog();
    if (this.catalog.getModels().length === 0) return false;
    this.#key = candidate;
    this.#status = { state: 'idle' };
    this.#lastResponseModel = undefined;
    this.changed();
    return true;
  }

  disconnect(): void {
    this.#key = '';
    this.#status = { state: 'idle' };
    this.#lockHeld = null;
    this.#lastResponseModel = undefined;
    this.changed();
  }

  selectModel(id: string): void {
    if (id === this.#selectedModelId || !this.catalog.getModels().some((model) => model.id === id)) return;
    this.#selectedModelId = id;
    this.changed();
  }

  setCap(cap: number): void {
    const next = Math.min(LIMITS.remoteSessionCapMax, Math.max(1, Math.round(cap) || LIMITS.remoteSessionCapDefault));
    if (next === this.#attemptsCap) return;
    this.#attemptsCap = next;
    this.changed();
  }

  createProvider(options: RemoteProviderOptions): DecisionProvider | null {
    const modelId = this.#selectedModelId;
    if (this.#key === '' || modelId === null) return null;
    const provider = new OpenRouterProvider({
      modelId,
      sessionId: options.sessionId,
      apiKey: this.#key,
      catalog: this.catalog,
      ...REMOTE_REQUEST,
      getAttemptsUsed: options.getAttemptsUsed,
      setAttemptsUsed: options.setAttemptsUsed,
      getSessionCap: options.getSessionCap,
    });
    this.live.add(provider);
    provider.subscribe((status) => this.reflect(provider, status));
    return provider;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Terminal teardown: ends every live provider and forgets the key. */
  async dispose(): Promise<void> {
    const providers = [...this.live];
    this.live.clear();
    this.disconnect();
    this.listeners.clear();
    await Promise.all(providers.map((provider) => provider.dispose()));
  }

  private reflect(provider: OpenRouterProvider, status: ProviderStatus): void {
    this.#status = status;
    if (status.attemptsUsed !== undefined) this.#attemptsUsed = status.attemptsUsed;
    if (status.attemptsCap !== undefined) this.#attemptsCap = status.attemptsCap;
    const detail = provider.getStatus();
    this.#lockHeld = detail.lockHeld;
    if (detail.actualModelId !== undefined) this.#lastResponseModel = detail.actualModelId;
    this.changed();
  }

  private changed(): void {
    this.#view = null;
    for (const listener of this.listeners) listener();
  }
}

// ---------------------------------------------------------------------------
// Recordings, storage
// ---------------------------------------------------------------------------

export class RecordingAdapter implements RecordingSource {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  loadBundled(id: string): Promise<SessionEnvelope> {
    return loadRecording(this.baseUrl, id);
  }

  list(): Promise<RecordingDescriptor[]> {
    return listRecordings(this.baseUrl);
  }

  createReplayProvider(envelope: SessionEnvelope, fromSeq: number): DecisionProvider {
    return createReplayProvider(envelope, fromSeq);
  }
}

export class SessionStoreAdapter implements SessionStoreSource {
  open(): Promise<SessionStoreHandle> {
    return openSessionStore();
  }

  async importText(text: string): Promise<ImportOutcome> {
    const result = await importSession(text, LAYOUT_VERSION);
    return result.ok ? { ok: true } : { ok: false, failure: result.failure, detail: result.detail };
  }

  /** The app always writes both fields together; anything else is not one of its records. */
  async loadUiPreferences(): Promise<UiPreferences | null> {
    const stored = await readPreferences();
    if (stored.language === undefined || stored.volume === undefined) return null;
    return { language: stored.language, volume: stored.volume };
  }

  saveUiPreferences(preferences: UiPreferences): Promise<void> {
    return writePreferences(preferences);
  }
}

// ---------------------------------------------------------------------------
// Physical inputs
// ---------------------------------------------------------------------------

type TrackingSource = 'xr-tracking' | 'desktop-simulated';

/** Mic aggregates are read into the summary at about 10 Hz, not once per frame. */
const MIC_SAMPLE_INTERVAL_MS = 100;

/**
 * `SensorSource` over one sensor hub, plus the per-frame surface the systems
 * need (`track`, `syncAgents`, `accumulate`) and the session's persisted
 * physical summary. The accumulators live here, not in the hub, so that the
 * controller's `stopAll()` at session end does not erase what it exports.
 */
export class SensorAdapter implements SensorSource {
  private readonly hub: SensorHub = createSensorHub();
  private readonly movementSec: Record<MovementBand, number> = { still: 0, small: 0, large: 0 };
  private readonly trackedSec: Record<TrackingSource, number> = { 'xr-tracking': 0, 'desktop-simulated': 0 };
  private syntheticSec = 0;
  private micSum = 0;
  private micMax = 0;
  private micSamples = 0;
  private lastMicSampleMs = Number.NEGATIVE_INFINITY;
  private interactions = 0;
  private readonly agentPositions: AgentPosition[] = [];
  private readonly sample: TrackingSample = { position: { x: 0, y: 0, z: 0 }, nowMs: 0, simulated: true };

  setConsent(kind: 'microphone' | 'tracking' | 'remoteSignals', granted: boolean): void {
    this.hub.setConsent(kind, granted);
  }

  startMicrophone(): Promise<'ok' | 'denied' | 'notfound' | 'unavailable'> {
    return this.hub.startMicrophone();
  }

  stopMicrophone(): void {
    this.hub.stopMicrophone();
  }

  startSyntheticMicrophone(): void {
    this.hub.setConsent('microphone', true);
    this.hub.startSyntheticMicrophone();
  }

  getFeatures(actorId?: string): PhysicalFeatures {
    return this.hub.getFeatures(actorId);
  }

  stopAll(): void {
    this.hub.stopAll();
  }

  /** One layout-space head sample; the hub keeps aggregates only. */
  track(position: Vec3, nowMs: number, simulated: boolean): void {
    const sample = this.sample;
    sample.position.x = position.x;
    sample.position.y = position.y;
    sample.position.z = position.z;
    sample.nowMs = nowMs;
    sample.simulated = simulated;
    sample.interactions = this.interactions;
    this.hub.updateTracking(sample);
  }

  /** Current layout positions of the present inhabitants, for nearest-object distances. */
  syncAgents(agents: readonly AgentPosition[]): void {
    let count = 0;
    for (const agent of agents) {
      let entry = this.agentPositions[count];
      if (entry === undefined) {
        entry = { actorId: '', position: { x: 0, y: 0, z: 0 } };
        this.agentPositions[count] = entry;
      }
      entry.actorId = agent.actorId;
      entry.position.x = agent.position.x;
      entry.position.y = agent.position.y;
      entry.position.z = agent.position.z;
      count += 1;
    }
    this.agentPositions.length = count;
    this.hub.setAgentPositions(this.agentPositions);
  }

  setTicking(enabled: boolean): void {
    this.hub.setTicking(enabled);
  }

  /** An accepted human world command (control use, grab, placement). */
  countInteraction(): void {
    this.interactions += 1;
  }

  /** Per frame: turns the hub's live aggregates into seconds and mic statistics. */
  accumulate(deltaSec: number, nowMs: number): void {
    const step = Math.max(0, Math.min(deltaSec, 0.25));
    const detail = this.hub.getMovementDetail();
    if (detail !== null) {
      this.movementSec[detail.band] += step;
      this.trackedSec[detail.simulated ? 'desktop-simulated' : 'xr-tracking'] += step;
    }
    const mic = this.hub.getMicStatus();
    if (mic !== null) {
      if (mic.source === 'synthetic-demo') this.syntheticSec += step;
      if (nowMs - this.lastMicSampleMs >= MIC_SAMPLE_INTERVAL_MS) {
        this.lastMicSampleMs = nowMs;
        this.micSum += mic.rms;
        this.micMax = Math.max(this.micMax, mic.rms);
        this.micSamples += 1;
      }
    }
  }

  /** A new session starts with empty statistics. */
  resetSummary(): void {
    this.movementSec.still = this.movementSec.small = this.movementSec.large = 0;
    this.trackedSec['xr-tracking'] = this.trackedSec['desktop-simulated'] = 0;
    this.syntheticSec = 0;
    this.micSum = this.micMax = this.micSamples = 0;
    this.lastMicSampleMs = Number.NEGATIVE_INFINITY;
    this.interactions = 0;
  }

  summary(): PhysicalSummary | null {
    if (this.micSamples === 0 && this.syntheticSec === 0 && this.trackedSec['xr-tracking'] === 0 && this.trackedSec['desktop-simulated'] === 0) {
      return null;
    }
    // Synthetic DEMO input labels the whole record, whatever else was measured.
    const source = this.syntheticSec > 0 ? 'synthetic-demo'
      : this.trackedSec['desktop-simulated'] > this.trackedSec['xr-tracking'] ? 'desktop-simulated' : 'xr-tracking';
    return {
      movementSec: { still: this.movementSec.still, small: this.movementSec.small, large: this.movementSec.large },
      mic: this.micSamples === 0 ? null : { meanRms: this.micSum / this.micSamples, maxRms: this.micMax, samples: this.micSamples },
      source,
    };
  }

  dispose(): void {
    this.hub.dispose();
  }
}
