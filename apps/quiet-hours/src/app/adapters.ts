/**
 * Integration adapters: the single implementation of each port declared in
 * `src/runtime/intelligence.ts`, each built on exactly one owned module. The
 * app controller sees the ports only. Nothing here keeps a second copy of the
 * room, and no view ever names the remote key: the storage layer keeps the
 * browser's copy, the adapter keeps this page's, and nothing else does.
 */
import { LAYOUT_VERSION } from '../environment/room-layout.js';
import { LocalWebGPUProvider } from '../inference/local/local-webgpu-provider.js';
import type { LocalProviderStatus } from '../inference/local/local-webgpu-provider.js';
import { FREE_ROUTER_ID, RemoteCatalog } from '../inference/remote/catalog.js';
import { RemoteProviderError } from '../inference/remote/errors.js';
import { checkOpenRouterKey, OpenRouterProvider } from '../inference/remote/openrouter-provider.js';
import type { KeyCheckResult } from '../inference/remote/openrouter-provider.js';
import type { RecordingDescriptor } from '../replay/index.js';
import { createReplayProvider, listRecordings, loadRecording } from '../replay/index.js';
import type { ModelCacheView, RemoteKeyView, RemoteView } from '../runtime/contracts.js';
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
  SessionEnvelope,
  Vec3,
} from '../simulation/types.js';
import { LIMITS } from '../simulation/types.js';
import { forgetRemoteKey, importSession, openSessionStore, readPreferences, readRemoteKey, writePreferences, writeRemoteKey } from '../storage/index.js';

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
 * One catalog for the page. A key is checked with OpenRouter as it is
 * connected; one the service accepted is kept in a private field for this
 * page and saved in this browser, where the next load finds it again. A
 * provider (and therefore any authenticated generation) exists from the
 * moment a session starts until that session ends.
 */
export class RemoteIntelAdapter implements RemoteIntel {
  private readonly catalog = new RemoteCatalog();
  private readonly listeners = new Set<() => void>();
  private readonly live = new Set<OpenRouterProvider>();
  /** The key in use this page; the copy this browser keeps lives in the storage layer alone. */
  #key = '';
  #keyView: RemoteKeyView = { state: 'none', saved: false };
  /** Each connect or forget makes the check still in flight moot. */
  #check = 0;
  #catalogError: string | undefined;
  #attemptsCap: number = LIMITS.remoteSessionCapDefault;
  #lastResponseModel: string | undefined;
  #view: RemoteView | null = null;

  view(): RemoteView {
    if (this.#view === null) {
      this.#view = {
        key: { ...this.#keyView },
        catalog: this.catalog.getModels().map((model) => ({
          id: model.id, name: model.name, structuredOutputs: model.structuredOutputs,
        })),
        ...(this.#catalogError === undefined ? {} : { catalogError: this.#catalogError }),
        attemptsCap: this.#attemptsCap,
        ...(this.#lastResponseModel === undefined ? {} : { lastResponseModel: this.#lastResponseModel }),
      };
    }
    return this.#view;
  }

  async refreshCatalog(): Promise<void> {
    try {
      await this.catalog.refresh();
      this.#catalogError = undefined;
      // The free router is the only route: OpenRouter picks an available free
      // model with the structured output the revision needs, and the model that
      // answered is shown. No specific model is ever pinned or chosen here.
    } catch (error) {
      this.#catalogError = error instanceof RemoteProviderError ? error.message : 'OpenRouter catalog could not be fetched.';
    }
    this.changed();
  }

  async connect(key: string): Promise<void> {
    const candidate = key.trim();
    const check = ++this.#check;
    this.#key = '';
    let verdict: KeyCheckResult = { result: 'refused', reason: 'invalid-key' };
    if (KEY_PATTERN.test(candidate)) {
      this.#keyView = { state: 'checking', saved: this.#keyView.saved };
      this.changed();
      verdict = await checkOpenRouterKey(candidate);
      if (check !== this.#check) return;
    }
    // Only a key OpenRouter accepted is saved, and only because it was just typed;
    // a saved key the service now refuses stops being saved.
    const stored = await readRemoteKey();
    if (check !== this.#check) return;
    let saved = stored !== null;
    if (verdict.result === 'accepted' && candidate !== stored) saved = await writeRemoteKey(candidate);
    else if (verdict.result === 'refused' && candidate === stored) {
      await forgetRemoteKey();
      saved = false;
    }
    if (check !== this.#check) return;
    const view: RemoteKeyView = { state: 'error', saved };
    switch (verdict.result) {
      // Accepted, or nothing known against it for want of a network: the page may use it.
      case 'accepted':
        this.#key = candidate;
        view.state = 'connected';
        if (verdict.freeRemaining !== null) view.freeRemaining = verdict.freeRemaining;
        break;
      case 'unreachable':
        this.#key = candidate;
        view.state = 'unverified';
        view.reason = 'no-network';
        break;
      case 'refused':
        view.state = 'refused';
        view.reason = verdict.reason;
        break;
    }
    this.#keyView = view;
    this.changed();
  }

  async restore(): Promise<boolean> {
    const stored = await readRemoteKey();
    if (stored === null || this.#key !== '' || this.#keyView.state === 'checking') return false;
    await this.connect(stored);
    return true;
  }

  disconnect(): void {
    // Queued behind any save still in flight, the deletion lands after it.
    this.#check += 1;
    this.#key = '';
    this.#keyView = { state: 'none', saved: false };
    void forgetRemoteKey();
    this.changed();
  }

  setCap(cap: number): void {
    const next = Math.min(LIMITS.remoteSessionCapMax, Math.max(1, Math.round(cap) || LIMITS.remoteSessionCapDefault));
    if (next === this.#attemptsCap) return;
    this.#attemptsCap = next;
    this.changed();
  }

  createProvider(options: RemoteProviderOptions): DecisionProvider | null {
    if (this.#key === '') return null;
    const provider = new OpenRouterProvider({
      modelId: FREE_ROUTER_ID,
      sessionId: options.sessionId,
      apiKey: this.#key,
      catalog: this.catalog,
      ...REMOTE_REQUEST,
      getAttemptsUsed: options.getAttemptsUsed,
      setAttemptsUsed: options.setAttemptsUsed,
      getSessionCap: options.getSessionCap,
    });
    this.live.add(provider);
    provider.subscribe(() => this.reflect(provider));
    return provider;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Terminal teardown: ends every live provider and drops this page's copy of the key; the browser's copy stays for the next load. */
  async dispose(): Promise<void> {
    const providers = [...this.live];
    this.live.clear();
    this.#check += 1;
    this.#key = '';
    this.listeners.clear();
    await Promise.all(providers.map((provider) => provider.dispose()));
  }

  private reflect(provider: OpenRouterProvider): void {
    const model = provider.getStatus().actualModelId;
    if (model === undefined) return;
    this.#lastResponseModel = model;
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
