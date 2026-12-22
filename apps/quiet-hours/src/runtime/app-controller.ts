/**
 * App controller of QUIET//HOURS: the only implementation of `AppBridge`.
 *
 * It owns the screen state machine, one active session at a time, the
 * intelligence choices (procedural / local / remote / replay / demo), safety
 * controls that work regardless of provider or room state, and honest
 * notices. World truth lives in `SessionRuntime`; the controller never keeps
 * a second copy of the room.
 */
import { FREE_ROUTER_ID } from '../inference/remote/catalog.js';
import { createInitialState } from '../simulation/state.js';
import { completeState, seekToTime } from '../simulation/replay.js';
import { bunkSensations } from '../simulation/sensations.js';
import { sampleActorPosition } from '../simulation/advance.js';
import {
  HUMAN_ACTOR_ID,
  LIMITS,
  type ActionCommand,
  type ActorId,
  type ActionResult,
  type Checkpoint,
  type DecisionProvider,
  type ExperienceMode,
  type PhysicalFeatures,
  type PhysicalSummary,
  type Provenance,
  type ProviderState,
  type ProviderStatus,
  type SessionEnvelope,
  type SessionMetadata,
  type SharedControls,
  type Survey,
  type SessionSummary,
  type Vec3,
  type WorldEvent,
  type WorldState,
} from '../simulation/types.js';
import type { RecordingDescriptor } from '../replay/index.js';
import { interactionNoticeKey } from '../ui/i18n/index.js';
import type { TranslationKey } from '../ui/i18n/index.js';
import { SimulationClock } from './clock.js';
import type {
  AgentRuntime,
  AgentRuntimeOptions,
  AimView,
  AppBridge,
  AppSnapshot,
  BehaviourLogEntry,
  DecisionLogEntry,
  DeviceSupport,
  ImportFailure,
  ImportResult,
  Intelligence,
  LabView,
  Language,
  Notice,
  NoticeLevel,
  SessionView,
  StartOptions,
  StartResult,
  StoredSession,
  WorldView,
} from './contracts.js';
import { sameAim } from './contracts.js';
import type {
  AudioSource,
  LocalIntel,
  RecordingSource,
  RemoteIntel,
  SceneGateway,
  SensorSource,
  SessionStoreHandle,
  SessionStoreSource,
  ViewpointId,
} from './intelligence.js';
import { SessionRuntime } from './session-runtime.js';

export interface AppControllerDeps {
  scene: SceneGateway;
  store: SessionStoreSource;
  recordings: RecordingSource;
  createAgentRuntime: (options: AgentRuntimeOptions) => AgentRuntime;
  local: LocalIntel;
  remote: RemoteIntel;
  sensors: SensorSource;
  audio: AudioSource;
  layoutVersion: number;
  baseUrl: string;
  now?: () => number;
}

type ConsentKind = 'microphone' | 'tracking' | 'remoteSignals' | 'synthetic';

interface ActiveSession {
  runtime: SessionRuntime;
  clock: SimulationClock;
  agents: AgentRuntime | null;
  initialState: WorldState;
  /** The recording being replayed, when the session is a playback. */
  recording: SessionEnvelope | null;
  replay: boolean;
  paused: boolean;
  replaySpeed: number;
  intelligence: Intelligence;
  provider: DecisionProvider | null;
  decisions: DecisionLogEntry[];
  behaviour: BehaviourLogEntry[];
  remoteAttempts: { used: number; cap: number };
  persistent: boolean;
  unsubscribeProvider: () => void;
  lastFlushWall: number;
  startedAt: string;
  survey: Survey | null;
}

const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `qh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const disabledFeatures = (reason: string): PhysicalFeatures => ({ status: 'disabled', reason });

const clampCap = (cap: number): number =>
  Math.min(LIMITS.remoteSessionCapMax, Math.max(1, Math.round(cap || LIMITS.remoteSessionCapDefault)));

/** The toasts that carry a verdict about the key: a new one replaces the old instead of stacking over the start screen's copy. */
const KEY_NOTICES: Record<string, true> = {
  'notice.remoteConnected': true, 'notice.remoteConnectedPageOnly': true, 'notice.remoteKeyUnchecked': true,
  'notice.remoteKeyRefused': true, 'notice.remoteKeyCheckFailed': true, 'notice.remoteDisconnected': true,
};

function storedToEnvelope(stored: StoredSession): SessionEnvelope {
  return {
    format: 'quiet-hours/session',
    version: 1,
    session: stored.metadata,
    initialState: stored.initialState,
    events: stored.events,
    checkpoints: stored.checkpoints,
    ...(stored.survey ? { survey: stored.survey } : {}),
    ...(stored.physicalSummary ? { physicalSummary: stored.physicalSummary } : {}),
  };
}

function envelopeToBlob(envelope: SessionEnvelope): Blob {
  return new Blob([JSON.stringify(envelope)], { type: 'application/json' });
}

function compositionSummary(agent: WorldState['agents'][string]): {
  text: string | null;
  audience: 'self' | ActorId;
} {
  const composition = agent.profile.composition;
  if (!composition) return { text: null, audience: 'self' };
  const parts: string[] = [];
  if (composition.light) parts.push(`light:${composition.light.principle}`);
  if (composition.acoustic) parts.push(`acoustic:${composition.acoustic.principle}`);
  if (composition.spatial) parts.push(`spatial:${composition.spatial.principle}`);
  return {
    text: `${parts.join(', ') || 'empty'}${composition.audience === 'self' ? '' : ` -> ${composition.audience}`}`,
    audience: composition.audience,
  };
}

export class AppController implements AppBridge {
  private snapshot: AppSnapshot;
  private readonly listeners = new Set<(snapshot: AppSnapshot) => void>();
  private readonly eventListeners = new Set<(event: WorldEvent) => void>();
  private readonly resyncListeners = new Set<() => void>();
  private session: ActiveSession | null = null;
  private store: SessionStoreHandle | null = null;
  private storeOpened = false;
  private noticeSeq = 0;
  private lastEmitWall = 0;
  private lastStartOptions: StartOptions | null = null;
  /** A Start pressed while the room was still arriving; run as soon as it is in. */
  private pendingStart: StartOptions | null = null;
  private lastEnded: AppSnapshot['lastEnded'] = null;
  private readonly consent: Record<ConsentKind, boolean> = {
    microphone: false,
    tracking: false,
    remoteSignals: false,
    synthetic: false,
  };
  private readonly now: () => number;
  private readonly deps: AppControllerDeps;

  constructor(deps: AppControllerDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => performance.now());
    this.snapshot = {
      screen: 'start',
      language: 'ru',
      volume: 0.8,
      muted: false,
      device: null,
      room: null,
      model: deps.local.view(),
      remote: deps.remote.view(),
      session: null,
      world: null,
      provider: null,
      notices: [],
      sessions: [],
      labOpen: false,
      xrActive: false,
      veilActive: false,
      aim: null,
      seatedUpper: false,
      lastEnded: null,
    };
    deps.local.subscribe(() => {
      this.snapshot = { ...this.snapshot, model: deps.local.view() };
      this.emit(true);
    });
    deps.remote.subscribe(() => {
      this.snapshot = { ...this.snapshot, remote: deps.remote.view() };
      this.emit(true);
    });
    void deps.store
      .loadUiPreferences()
      .then((preferences) => {
        if (!preferences) return;
        this.snapshot = { ...this.snapshot, language: preferences.language, volume: preferences.volume };
        deps.audio.setVolume(preferences.volume);
        this.emit(true);
      })
      .catch(() => undefined);
  }

  // --- snapshot ---------------------------------------------------------------

  getSnapshot(): AppSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: AppSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Session events for the scene, audio and ECS mirrors, in sequence order. */
  onSessionEvent(listener: (event: WorldEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /** A replay seek replaced the state: listeners rebuild from the state. */
  onStateReplaced(listener: () => void): () => void {
    this.resyncListeners.add(listener);
    return () => {
      this.resyncListeners.delete(listener);
    };
  }

  get activeSession(): SessionRuntime | null {
    return this.session?.runtime ?? null;
  }

  private emit(force = false): void {
    const wall = this.now();
    if (!force && wall - this.lastEmitWall < 100) return;
    this.lastEmitWall = wall;
    this.snapshot = { ...this.snapshot, notices: [...this.snapshot.notices] };
    for (const listener of this.listeners) listener(this.snapshot);
  }

  private notice(
    code: TranslationKey,
    level: NoticeLevel,
    params?: Record<string, string | number>,
    ttlMs?: number,
  ): void {
    const entry: Notice = { id: ++this.noticeSeq, level, code, params, ttlMs };
    this.snapshot = { ...this.snapshot, notices: [...this.snapshot.notices, entry].slice(-5) };
    if (ttlMs) setTimeout(() => this.dismissNotice(entry.id), ttlMs);
    this.emit(true);
  }

  dismissNotice(id: number): void {
    if (!this.snapshot.notices.some((notice) => notice.id === id)) return;
    this.snapshot = { ...this.snapshot, notices: this.snapshot.notices.filter((n) => n.id !== id) };
    this.emit(true);
  }

  /** Room-interaction rejections are shown, not only logged: in XR the DOM notices are hidden. */
  onInteractionNotice(code: string, detail?: string): void {
    // A code without an entry of its own falls back to the generic rejection, whose text names its detail:
    // the code stands in, so no reader meets a bare placeholder.
    this.notice(interactionNoticeKey(code), 'warn', { detail: detail ?? code }, 3500);
  }

  /**
   * The visitor's pose is transient and never an event (`SessionRuntime.setHumanPose`). The
   * interface hears of it when they cross into another zone: the LAB's record then says where
   * they are, and a climb by the ladder shows on its way, between the floor and the berth.
   */
  setHumanPose(pose: Parameters<SessionRuntime['setHumanPose']>[0]): void {
    const session = this.activeSession;
    if (!session) return;
    const zoneBefore = session.state.human.zoneId;
    session.setHumanPose(pose);
    if (zoneBefore !== pose.zoneId) { this.refreshWorldView(); this.emit(true); }
  }

  private refreshWorldView(): void {
    const session = this.session;
    if (!session) {
      if (this.snapshot.world) this.snapshot = { ...this.snapshot, world: null };
      return;
    }
    const state = session.runtime.state;
    const agents = Object.values(state.agents).filter((agent) => agent.present), now = state.simulationTimeMs;
    const humanFelt = bunkSensations(state, state.human.zoneId ?? '', now);
    this.snapshot = {
      ...this.snapshot,
      session: this.sessionView(session, state),
      world: {
        controls: { ...state.controls } as SharedControls,
        agents: agents.map((agent) => {
          const sensations = bunkSensations(state, agent.zoneId, now);
          return {
            actorId: agent.actorId,
            kind: agent.kind,
            present: agent.present,
            zoneId: agent.zoneId,
            // Where the body stands in the scene: an actor under way is partway along its path, not where it set out from.
            position: sampleActorPosition(state, agent.actorId, now),
            scale: agent.body.scale,
            form: agent.body.form,
            emitter: agent.emitter,
            sound: agent.sound?.preset ?? null,
            moving: agent.motion !== null,
            reservedZone: agent.reservation,
            preferences: { ...agent.profile.preferences },
            ruleCount: agent.profile.rules.length,
            composition: compositionSummary(agent).text,
            compositionAudience: compositionSummary(agent).audience,
            memoryCount: agent.profile.memory.length,
            intention: agent.intention?.motive ?? null,
            ...(sensations ? { sensations } : {}),
          };
        }),
        humanStance: state.human.stance,
        human: { position: { ...state.human.position }, zoneId: state.human.zoneId, ...(humanFelt ? { sensations: humanFelt } : {}) },
        looseProps: Object.keys(state.props).length,
        visitors: agents.filter((agent) => agent.kind === 'visitor').length,
      },
    };
  }

  private sessionView(session: ActiveSession, state: WorldState): SessionView {
    const metadata = session.runtime.metadata;
    return {
      id: metadata.id,
      mode: metadata.mode,
      provenance: metadata.provenance,
      provider: metadata.provider,
      modelId: metadata.modelId,
      paused: session.paused,
      simulationTimeMs: state.simulationTimeMs,
      revision: state.revision,
      phase: state.phase,
      replay: session.replay,
      replaySpeed: session.replaySpeed,
      attemptsUsed: session.remoteAttempts.used,
      attemptsCap: session.remoteAttempts.cap,
      consents: { ...metadata.consents },
      persistent: session.persistent,
    };
  }

  // --- device -----------------------------------------------------------------

  async detectDevice(): Promise<DeviceSupport> {
    const xrSystem = (navigator as Navigator & { xr?: XRSystem }).xr;
    const xrAvailable = typeof navigator !== 'undefined' && xrSystem != null;
    let immersiveVr = false;
    if (xrAvailable) {
      try {
        immersiveVr = await xrSystem.isSessionSupported('immersive-vr');
      } catch {
        immersiveVr = false;
      }
    }
    let webgpu = false;
    try {
      webgpu =
        typeof navigator !== 'undefined' &&
        (await (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown> } }).gpu?.requestAdapter?.()) != null;
    } catch {
      webgpu = false;
    }
    const device: DeviceSupport = {
      secureContext: typeof window !== 'undefined' && window.isSecureContext,
      webxr: xrAvailable,
      immersiveVr,
      handTracking: null,
      webgpu,
      microphone: typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia != null,
      indexedDb: typeof indexedDB !== 'undefined',
      pointerLock: typeof Element !== 'undefined' && 'requestPointerLock' in Element.prototype,
      touch: typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0,
    };
    this.snapshot = { ...this.snapshot, device };
    this.emit(true);
    return device;
  }

  // --- language / volume ------------------------------------------------------

  setLanguage(language: Language): void {
    this.snapshot = { ...this.snapshot, language };
    void this.deps.store
      .saveUiPreferences({ language, volume: this.snapshot.volume })
      .catch(() => undefined);
    this.emit(true);
  }

  setVolume(volume: number): void {
    const clamped = Math.min(1, Math.max(0, volume));
    this.snapshot = { ...this.snapshot, volume: clamped };
    this.deps.audio.setVolume(clamped);
    void this.deps.store
      .saveUiPreferences({ language: this.snapshot.language, volume: clamped })
      .catch(() => undefined);
    this.emit(true);
  }

  // --- storage ----------------------------------------------------------------

  private async openStore(): Promise<SessionStoreHandle | null> {
    if (!this.storeOpened) {
      this.storeOpened = true;
      try {
        this.store = await this.deps.store.open();
      } catch {
        this.store = null;
      }
    }
    return this.store;
  }

  /** Bundled recordings of the published catalogue; an unreadable catalogue adds nothing to the picker. */
  async listRecordings(): Promise<RecordingDescriptor[]> {
    try { return await this.deps.recordings.list(); } catch { return []; }
  }

  async listSessions(): Promise<SessionSummary[]> {
    const store = await this.openStore();
    if (!store) return [];
    try {
      const sessions = await store.list();
      this.snapshot = { ...this.snapshot, sessions };
      this.emit(true);
      return sessions;
    } catch {
      return this.snapshot.sessions;
    }
  }

  async deleteSession(id: string): Promise<void> {
    const store = await this.openStore();
    if (!store) return;
    await store.delete(id).catch(() => undefined);
    this.notice('notice.sessionDeleted', 'info', undefined, 4000);
    await this.listSessions();
  }

  async resetRoom(): Promise<void> {
    const options = this.lastStartOptions;
    if (!options) return;
    await this.exit();
    const result = await this.start({ ...options, resumeSessionId: undefined });
    if (!result.ok) this.notice('notice.roomReset', 'warn', undefined, 5000);
  }

  // --- sessions ---------------------------------------------------------------

  async start(options: StartOptions): Promise<StartResult> {
    try {
      if (this.snapshot.room) {
        this.pendingStart = options;
        return { ok: false, failure: 'room-loading', queued: true };
      }
      if (this.session) await this.exit();
      this.lastStartOptions = options;
      this.setLanguage(options.language);
      this.setVolume(options.volume);
      this.setConsent('remoteSignals', options.consents.remoteSignals);
      this.consent.tracking = options.consents.persistPhysical;
      this.deps.sensors.setConsent('tracking', options.consents.persistPhysical);
      this.deps.audio.setMuted(this.snapshot.muted);
      await this.deps.audio.start().catch(() => undefined);

      if (options.resumeSessionId && options.intelligence !== 'replay' && options.intelligence !== 'demo') {
        return this.resumeStored(options);
      }
      if (options.intelligence === 'replay' || options.intelligence === 'demo') {
        const envelope = await this.loadEnvelope(options);
        if (!envelope) return { ok: false, failure: 'recording-missing' };
        await this.mountReplaySession(envelope, options.intelligence);
        return { ok: true };
      }
      if (options.intelligence === 'procedural') {
        await this.mountLiveSession({
          state: createInitialState(),
          metadata: this.makeMetadata('A', 'procedural-baseline'),
          provider: null,
          intelligence: 'procedural',
        });
        return { ok: true };
      }
      // Mode A is the fully procedural baseline; a model needs B or C.
      const mode: ExperienceMode = options.mode === 'A' ? 'B' : options.mode;
      if (options.intelligence === 'local') {
        const provider = this.deps.local.provider();
        const status = provider?.getStatus();
        if (!provider || status?.state !== 'ready') {
          return { ok: false, failure: 'model-not-ready', failureDetail: status?.state ?? 'unsupported' };
        }
        await this.mountLiveSession({
          state: createInitialState(),
          metadata: this.makeMetadata(mode, 'live-local', status.modelId),
          provider,
          intelligence: 'local',
        });
        return { ok: true };
      }
      await this.restoreRemote();
      const view = this.deps.remote.view();
      const remoteAttempts = { used: 0, cap: clampCap(options.remoteSessionCap ?? view.attemptsCap) };
      const metadata = this.makeMetadata(mode, 'live-remote', FREE_ROUTER_ID);
      const provider = this.deps.remote.createProvider({
        sessionId: metadata.id,
        getAttemptsUsed: () => remoteAttempts.used,
        setAttemptsUsed: (used) => {
          remoteAttempts.used = used;
        },
        getSessionCap: () => remoteAttempts.cap,
      });
      if (!provider) return { ok: false, failure: 'remote-unavailable' };
      metadata.remoteSessionCap = remoteAttempts.cap;
      await this.mountLiveSession({
        state: createInitialState(),
        metadata,
        provider,
        intelligence: 'remote',
        remoteAttempts,
      });
      return { ok: true };
    } catch (error) {
      this.notice('notice.unknown', 'error', { code: String(error) }, 8000);
      return { ok: false, failure: 'storage-blocked', failureDetail: String(error) };
    }
  }

  /** Continues a stored session live from its final state and saved private context. */
  private async resumeStored(options: StartOptions): Promise<StartResult> {
    const store = await this.openStore();
    if (!store) return { ok: false, failure: 'storage-blocked' };
    const stored = await store.load(options.resumeSessionId ?? '').catch(() => null);
    if (!stored) return { ok: false, failure: 'recording-missing' };
    const envelope = storedToEnvelope(stored);
    const lastTime = envelope.events[envelope.events.length - 1]?.simulationTimeMs ?? 0;
    const state = seekToTime(envelope.initialState, envelope.checkpoints, envelope.events, lastTime);
    const metadata: SessionMetadata = {
      ...structuredClone(envelope.session),
      paused: false,
      updatedAt: new Date().toISOString(),
    };
    const remoteAttempts = { used: metadata.remoteAttemptsUsed, cap: metadata.remoteSessionCap };
    let provider: DecisionProvider | null = null;
    if (options.intelligence === 'local') {
      provider = this.deps.local.provider();
      if (provider?.getStatus().state !== 'ready') return { ok: false, failure: 'model-not-ready' };
    } else if (options.intelligence === 'remote') {
      await this.restoreRemote();
      provider = this.deps.remote.createProvider({
        sessionId: metadata.id,
        getAttemptsUsed: () => remoteAttempts.used,
        setAttemptsUsed: (used) => {
          remoteAttempts.used = used;
          metadata.remoteAttemptsUsed = used;
        },
        getSessionCap: () => remoteAttempts.cap,
      });
      if (!provider) return { ok: false, failure: 'remote-unavailable' };
    }
    await this.mountLiveSession({
      state,
      metadata,
      provider,
      intelligence: options.intelligence,
      remoteAttempts,
      resume: { events: envelope.events, checkpoints: envelope.checkpoints },
    });
    this.notice('notice.sessionResumed', 'info', undefined, 4000);
    return { ok: true };
  }

  private async loadEnvelope(options: StartOptions): Promise<SessionEnvelope | null> {
    if (options.intelligence === 'demo') {
      return this.deps.recordings
        .loadBundled(options.recordingId || 'scripted-demo')
        .catch(() => null);
    }
    const id = options.resumeSessionId ?? options.recordingId;
    const store = await this.openStore();
    if (!store || !id) return null;
    try {
      const stored = await store.load(id);
      return stored ? storedToEnvelope(stored) : null;
    } catch {
      return null;
    }
  }

  private makeMetadata(mode: ExperienceMode, provenance: Provenance, modelId?: string): SessionMetadata {
    const nowIso = new Date().toISOString();
    return {
      id: newId(),
      createdAt: nowIso,
      updatedAt: nowIso,
      mode,
      provenance,
      modelId,
      seed: Math.floor(Math.random() * 2 ** 31),
      layoutVersion: this.deps.layoutVersion,
      remoteAttemptsUsed: 0,
      remoteSessionCap: LIMITS.remoteSessionCapDefault,
      consents: { remoteSignals: this.consent.remoteSignals, persistPhysical: this.consent.tracking },
      language: this.snapshot.language,
      paused: false,
    };
  }

  private async mountReplaySession(envelope: SessionEnvelope, intelligence: Intelligence): Promise<void> {
    const store = await this.openStore();
    const clock = new SimulationClock(0, this.now);
    clock.setRate(1);
    const runtime = new SessionRuntime({
      state: completeState(structuredClone(envelope.initialState)),
      metadata: structuredClone(envelope.session),
      clock,
      replay: true,
      getPhysical: (actorId) => this.featuresFor(actorId),
      onEvent: (event) => this.handleEvent(event),
      onStateReplaced: () => {
        for (const listener of this.resyncListeners) listener();
      },
    });
    runtime.loadRecording(envelope.events, envelope.checkpoints);
    this.session = {
      runtime,
      clock,
      agents: null,
      initialState: envelope.initialState,
      recording: envelope,
      replay: true,
      paused: false,
      replaySpeed: 1,
      intelligence,
      provider: null,
      decisions: [],
      behaviour: [],
      remoteAttempts: { used: envelope.session.remoteAttemptsUsed, cap: envelope.session.remoteSessionCap },
      persistent: store?.isPersistent() ?? false,
      unsubscribeProvider: () => undefined,
      lastFlushWall: this.now(),
      startedAt: new Date().toISOString(),
      survey: null,
    };
    clock.start();
    this.snapshot = { ...this.snapshot, screen: 'session', labOpen: false };
    this.notice('notice.sessionStarted', 'info', undefined, 4000);
    await this.persistRecordingIfNew(envelope);
    this.refreshWorldView();
    this.emit(true);
  }

  /** Bundled recordings become regular stored sessions once, so Resume/Replay list them. */
  private async persistRecordingIfNew(envelope: SessionEnvelope): Promise<void> {
    const store = await this.openStore();
    if (!store) return;
    const known = this.snapshot.sessions.some((summary) => summary.id === envelope.session.id) ||
      (await store.list().catch(() => [])).some((summary) => summary.id === envelope.session.id);
    if (known) return;
    try {
      await store.create(structuredClone(envelope.session), completeState(structuredClone(envelope.initialState)));
      await store.appendEvents(envelope.session.id, envelope.events);
      for (const checkpoint of envelope.checkpoints) {
        await store.addCheckpoint(envelope.session.id, checkpoint);
      }
    } catch {
      // Browsing a bundled recording without storage: nothing is persisted.
    }
  }

  private async mountLiveSession(options: {
    state: WorldState;
    metadata: SessionMetadata;
    provider: DecisionProvider | null;
    intelligence: Intelligence;
    remoteAttempts?: { used: number; cap: number };
    /** Earlier history of a stored session that continues live. */
    resume?: { events: WorldEvent[]; checkpoints: Checkpoint[] };
  }): Promise<void> {
    const { state, metadata } = options;
    const store = await this.openStore();
    let persistent = false;
    if (store) {
      try {
        if (options.resume) {
          persistent = store.isPersistent();
        } else {
          await store.create(structuredClone(metadata), structuredClone(state));
          persistent = store.isPersistent();
        }
      } catch {
        persistent = false;
      }
    }
    const clock = new SimulationClock(0, this.now);
    const runtime = new SessionRuntime({
      state,
      metadata,
      clock,
      replay: false,
      getPhysical: (actorId) => this.featuresFor(actorId),
      onEvent: (event) => this.handleEvent(event),
      onHumanIntervention: () => this.session?.agents?.wakeAll('human-intervention'),
      onStateReplaced: () => {
        for (const listener of this.resyncListeners) listener();
      },
    });
    if (options.resume) runtime.seedHistory(options.resume.events, options.resume.checkpoints);
    if (store && persistent) runtime.attachStore(store);
    // A remote provider only reaches `ready` through initialize() (catalog
    // snapshot, /key check, session lock); it runs after the key was connected
    // and before the scheduler starts. Failures stay in the provider status.
    if (options.provider?.id === 'remote') {
      try {
        await options.provider.initialize();
      } catch {
        // The cognitive layer waits for `ready`; the LAB shows the status.
      }
    }
    const agents = this.deps.createAgentRuntime({
      host: runtime,
      mode: metadata.mode,
      seed: metadata.seed,
      provider: options.provider,
      log: (entry) => this.logAgent(entry),
    });
    this.session = {
      runtime,
      clock,
      agents,
      initialState: structuredClone(state),
      recording: null,
      replay: false,
      paused: false,
      replaySpeed: 1,
      intelligence: options.intelligence,
      provider: options.provider,
      decisions: [],
      behaviour: [],
      remoteAttempts: options.remoteAttempts ?? { used: 0, cap: LIMITS.remoteSessionCapDefault },
      persistent,
      unsubscribeProvider: options.provider ? this.watchProvider(options.provider) : () => undefined,
      lastFlushWall: this.now(),
      startedAt: new Date().toISOString(),
      survey: null,
    };
    agents.start();
    clock.restore(state.simulationTimeMs);
    clock.start();
    this.snapshot = { ...this.snapshot, screen: 'session', labOpen: false };
    this.notice('notice.sessionStarted', 'info', undefined, 4000);
    // The room starts alone and silent; say what it is waiting for instead of leaving a quiet, empty place.
    this.notice('notice.roomAlone', 'info', undefined, 12000);
    if (!persistent) this.notice('notice.memoryOnly', 'warn', undefined, 8000);
    this.refreshWorldView();
    this.emit(true);
  }

  private logAgent(entry: DecisionLogEntry | BehaviourLogEntry): void {
    const session = this.session;
    if (!session) return;
    if ('intention' in entry) {
      session.behaviour.push(entry);
      if (session.behaviour.length > 300) session.behaviour.shift();
    } else {
      session.decisions.push(entry);
      if (session.decisions.length > 200) session.decisions.shift();
    }
  }

  private handleEvent(event: WorldEvent): void {
    for (const listener of this.eventListeners) listener(event);
    const session = this.session;
    if (!session) return;
    session.agents?.notify(event);
    if (session.replay && session.runtime.replayFinished) this.finishReplay();
  }

  /** Called every frame by the simulation system. */
  frame(): void {
    const session = this.session;
    if (!session || session.paused) return;
    const time = session.runtime.tick();
    session.agents?.tick(time);
    const wall = this.now();
    if (wall - session.lastFlushWall > 2000) {
      session.lastFlushWall = wall;
      session.runtime.metadata.remoteAttemptsUsed = session.remoteAttempts.used;
      void session.runtime.flush().catch(() => undefined);
    }
    this.refreshWorldView();
    this.emit();
  }

  /** Human commands from the interaction layer, with the interaction origin in layout space. */
  submitHuman(command: ActionCommand, origin: Vec3 | null): ActionResult | null {
    const session = this.session;
    if (!session) return null;
    if (session.replay) {
      // Playback is read-only: a command would fork the state away from the recording.
      this.notice('notice.replayReadOnly', 'warn', undefined, 4000);
      return null;
    }
    return session.runtime.submit(HUMAN_ACTOR_ID, command, { humanOrigin: origin ?? undefined });
  }

  async exit(): Promise<void> {
    const session = this.session;
    if (!session) return;
    session.agents?.stop();
    session.clock.pause();
    session.paused = true;
    this.deps.audio.stopAll();
    this.deps.sensors.stopAll();
    session.runtime.metadata.paused = true;
    session.runtime.metadata.remoteAttemptsUsed = session.remoteAttempts.used;
    session.runtime.metadata.updatedAt = new Date().toISOString();
    const store = this.store;
    const summary = this.consent.tracking ? this.deps.sensors.summary() : null;
    // Leaving comes before keeping: the way out of XR never waits on storage.
    if (this.deps.scene.isXrActive()) {
      try {
        await this.deps.scene.exitXr();
      } catch {
        this.notice('notice.exitXrFailed', 'error', undefined, 10000);
      }
    }
    if (store && session.persistent) {
      try {
        await session.runtime.flush();
        await store.updateMetadata(session.runtime.metadata.id, {
          paused: true,
          remoteAttemptsUsed: session.remoteAttempts.used,
          updatedAt: session.runtime.metadata.updatedAt,
        });
        if (summary) await store.setPhysicalSummary(session.runtime.metadata.id, summary);
      } catch {
        // The session stays in memory; the memory-only notice already said so.
      }
    }
    session.agents?.dispose();
    session.unsubscribeProvider();
    // Explicit exit ends non-local providers, which releases the remote session
    // lock; the key stays connected for the next session, here and in this browser.
    if (session.provider && session.provider.id !== 'local') {
      void session.provider.dispose().catch(() => undefined);
    }
    this.lastEnded = {
      id: session.runtime.metadata.id,
      at: new Date().toISOString(),
      surveySubmitted: session.survey !== null,
    };
    this.session = null;
    this.snapshot = {
      ...this.snapshot,
      screen: 'start',
      session: null,
      world: null,
      provider: null,
      labOpen: false,
      veilActive: false,
      aim: null,
      seatedUpper: false,
      lastEnded: this.lastEnded,
    };
    await this.listSessions();
    this.emit(true);
  }

  pause(): void {
    const session = this.session;
    if (!session || session.paused) return;
    session.paused = true;
    session.clock.pause();
    session.agents?.pause();
    this.deps.audio.pause();
    session.runtime.metadata.paused = true;
    this.refreshWorldView();
    this.emit(true);
  }

  resume(): void {
    const session = this.session;
    if (!session || !session.paused) return;
    session.paused = false;
    session.clock.start();
    session.agents?.resume();
    this.deps.audio.resume();
    session.runtime.metadata.paused = false;
    // A terminated local worker needs an explicit reinitialize; Resume is that action.
    if (this.snapshot.provider?.state === 'reinit-required') {
      void this.deps.local.reinitialize().catch(() => undefined);
    }
    this.refreshWorldView();
    this.emit(true);
  }

  setMuted(muted: boolean): void {
    // Synchronous on the master gain, before any bookkeeping.
    this.deps.audio.setMuted(muted);
    this.snapshot = { ...this.snapshot, muted };
    this.emit(true);
  }

  enterXr(): void {
    if (!this.session) {
      this.notice('notice.sessionRequired', 'warn', undefined, 4000);
      return;
    }
    this.deps.scene.enterXr();
  }

  beginCohabitation(): void {
    const session = this.session;
    if (!session) return;
    const result = session.runtime.submitAs('system', HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' });
    if (result.status === 'accepted') this.notice('notice.cohabitationStarted', 'info', undefined, 4000);
  }

  // --- XR / pose callbacks from the scene layer ---------------------------------

  /**
   * Startup reports the room's files. Nothing can start until it reports null; a Start pressed
   * meanwhile is held and run at that moment, so a fast visitor never loses a press.
   */
  setRoomLoading(progress: { done: number; total: number } | null): void {
    this.snapshot = { ...this.snapshot, room: progress };
    this.emit(true);
    if (progress === null && this.pendingStart) {
      const pending = this.pendingStart;
      this.pendingStart = null;
      void this.start(pending);
    }
  }

  setXrActive(active: boolean): void {
    const was = this.snapshot.xrActive;
    this.snapshot = { ...this.snapshot, xrActive: active };
    // A system-initiated session end leaves the same paused, cleaned-up state.
    if (was && !active && this.session && !this.session.paused) {
      this.session.agents?.stop();
      this.pause();
      this.deps.sensors.stopAll();
    }
    this.emit(true);
  }

  setVeil(active: boolean): void {
    if (this.snapshot.veilActive === active) return;
    this.snapshot = { ...this.snapshot, veilActive: active };
    this.notice(active ? 'notice.veilActive' : 'notice.veilCleared', active ? 'warn' : 'info', undefined, 4000);
  }

  /** What the visitor's aim rests on; the interface captions it, nothing in the room depends on it. */
  setAim(aim: AimView | null): void {
    const same = sameAim(this.snapshot.aim, aim);
    if (same) return;
    this.snapshot = { ...this.snapshot, aim };
    this.emit(true);
  }

  setSeatedUpper(active: boolean): void {
    this.snapshot = { ...this.snapshot, seatedUpper: active };
    this.emit(true);
  }

  /** The tab was hidden: stop inference and time; returning needs an explicit resume. */
  onHidden(): void {
    if (!this.session || this.session.paused) return;
    this.session.agents?.stop();
    this.pause();
    this.notice('notice.inferencePausedHidden', 'warn', undefined, 6000);
  }

  setViewpoint(id: ViewpointId): void {
    this.deps.scene.setViewpoint(id);
    if (id !== 'upper_bed' && this.snapshot.seatedUpper) this.setSeatedUpper(false);
  }

  returnToFloor(): void {
    this.deps.scene.returnToFloor();
    this.setSeatedUpper(false);
    this.notice('notice.floorRestored', 'info', undefined, 3000);
  }

  enterUpperBerth(): void {
    this.deps.scene.enterUpperBerth();
    this.setSeatedUpper(true);
    this.notice('notice.upperBerthEntered', 'info', undefined, 4000);
  }

  // --- LAB ----------------------------------------------------------------------

  setLabOpen(open: boolean): void {
    this.snapshot = { ...this.snapshot, labOpen: open };
    this.emit(true);
  }

  getLab(): LabView | null {
    const session = this.session;
    if (!session) return null;
    const lab = session.agents?.getLab();
    return {
      decisions: [...session.decisions].reverse(),
      behaviour: [...session.behaviour].reverse(),
      scheduler: lab?.scheduler ?? {
        running: false,
        paused: session.paused,
        inFlight: false,
        activeActor: null,
        nextDueSec: {},
        mode: session.runtime.metadata.mode,
        cognition: 'replay',
      },
      events: session.runtime.events,
      metrics: session.runtime.getMetrics(),
    };
  }

  // --- physical inputs ------------------------------------------------------------

  setPhysicalConsent(kind: 'microphone' | 'tracking' | 'synthetic', granted: boolean): void {
    this.setConsent(kind, granted);
    if (kind === 'microphone') {
      if (granted) void this.startMicrophone();
      else this.deps.sensors.stopMicrophone();
    }
    if (kind === 'synthetic') {
      if (granted) {
        this.deps.sensors.startSyntheticMicrophone();
        this.notice('notice.syntheticMic', 'info', undefined, 6000);
      } else {
        this.deps.sensors.stopMicrophone();
      }
    }
    if (kind === 'tracking') this.deps.sensors.setConsent('tracking', granted);
    // The hub gates both sources behind microphone-feature consent.
    if (kind === 'microphone' || kind === 'synthetic') {
      this.deps.sensors.setConsent('microphone', this.consent.microphone || this.consent.synthetic);
    }
  }

  private setConsent(kind: ConsentKind, granted: boolean): void {
    this.consent[kind] = granted;
    if (kind === 'remoteSignals') this.deps.sensors.setConsent('remoteSignals', granted);
    const session = this.session;
    if (session) {
      session.runtime.metadata.consents = {
        remoteSignals: this.consent.remoteSignals,
        persistPhysical: this.consent.tracking,
      };
    }
  }

  private async startMicrophone(): Promise<void> {
    const result = await this.deps.sensors.startMicrophone().catch(() => 'unavailable' as const);
    if (result === 'denied') this.notice('notice.micDenied', 'warn', undefined, 6000);
    else if (result !== 'ok') this.notice('notice.micUnavailable', 'warn', undefined, 6000);
  }

  private featuresFor(actorId: ActorId): PhysicalFeatures {
    const session = this.session;
    if (!session) return disabledFeatures('no-session');
    if (!this.consent.tracking) return disabledFeatures('no-tracking-consent');
    if (session.intelligence === 'remote' && !session.runtime.metadata.consents.remoteSignals) {
      return disabledFeatures('no-remote-signals-consent');
    }
    return this.deps.sensors.getFeatures(actorId);
  }

  // --- local model ------------------------------------------------------------------

  async refreshModelStatus(): Promise<void> {
    await this.deps.local.checkCache().catch(() => undefined);
  }

  async downloadModel(): Promise<void> {
    this.notice('notice.localDownloadStarted', 'info', undefined, 4000);
    // Refused — a browser without a usable WebGPU adapter, a cache that cannot be written — is said, not swallowed.
    await this.deps.local.download().catch((error: unknown) => {
      this.notice('notice.localDownloadRefused', 'warn', { detail: error instanceof Error ? error.message : String(error ?? '') }, 10_000);
    });
  }

  async cancelDownload(): Promise<void> {
    await this.deps.local.cancel().catch(() => undefined);
  }

  async clearModelCache(): Promise<void> {
    await this.deps.local.clearCache().catch(() => undefined);
    this.notice('notice.modelCacheCleared', 'info', undefined, 4000);
  }

  // --- remote ------------------------------------------------------------------------

  /** REMOTE was chosen or asked for again: the free catalog is read, and the key this browser saved reconnects by itself. */
  async refreshRemoteCatalog(): Promise<void> {
    const restored = this.restoreRemote();
    try {
      await this.deps.remote.refreshCatalog();
    } catch {
      this.notice('notice.remoteCatalogUnavailable', 'warn', undefined, 6000);
    }
    await restored;
  }

  async connectRemote(key: string): Promise<boolean> {
    await this.deps.remote.connect(key);
    this.announceKey();
    const state = this.deps.remote.view().key.state;
    return state === 'connected' || state === 'unverified';
  }

  disconnectRemote(): void {
    this.deps.remote.disconnect();
    this.keyNotice('notice.remoteDisconnected', 'info', 4000);
  }

  /** The badge under the key field is the sign of a key; one toast repeats its latest verdict. */
  private announceKey(): void {
    const key = this.deps.remote.view().key;
    if (key.state === 'connected') this.keyNotice(key.saved ? 'notice.remoteConnected' : 'notice.remoteConnectedPageOnly', 'info', 6000);
    else if (key.state === 'unverified') this.keyNotice('notice.remoteKeyUnchecked', 'warn', 8000);
    else if (key.state === 'refused') this.keyNotice('notice.remoteKeyRefused', 'error', 6000);
    else if (key.state === 'error') this.keyNotice('notice.remoteKeyCheckFailed', 'error', 6000);
  }

  private keyNotice(code: TranslationKey, level: NoticeLevel, ttlMs: number): void {
    this.snapshot = { ...this.snapshot, notices: this.snapshot.notices.filter((notice) => KEY_NOTICES[notice.code] !== true) };
    this.notice(code, level, undefined, ttlMs);
  }

  /** A key this browser saved connects again before a remote session needs one, and says so once it was checked. */
  private async restoreRemote(): Promise<void> {
    if (await this.deps.remote.restore()) this.announceKey();
  }

  setRemoteCap(cap: number): void {
    this.deps.remote.setCap(clampCap(cap));
    const session = this.session;
    if (session && session.intelligence === 'remote') {
      session.remoteAttempts.cap = clampCap(cap);
      session.runtime.metadata.remoteSessionCap = session.remoteAttempts.cap;
    }
  }

  private watchProvider(provider: DecisionProvider): () => void {
    let previous = provider.getStatus().state;
    this.snapshot = { ...this.snapshot, provider: provider.getStatus() };
    return provider.subscribe((status) => {
      const state = status.state;
      if (state !== previous) {
        if (provider.id === 'remote') this.notifyRemote(state);
        else this.notifyLocal(state, status);
        if (state === 'ready') this.session?.agents?.wakeAll('provider-ready');
        previous = state;
      }
      this.snapshot = { ...this.snapshot, provider: status };
      this.emit(true);
    });
  }

  private notifyRemote(state: ProviderState): void {
    if (state === 'paused') this.notice('notice.remotePaused429', 'warn', undefined, 8000);
    else if (state === 'budget-exhausted') this.notice('notice.remoteBudgetExhausted', 'warn', undefined, 10000);
    else if (state === 'unavailable') this.notice('notice.remoteUnavailable', 'error', undefined, 8000);
    else if (state === 'stopped') this.notice('notice.remoteStopped', 'warn', undefined, 8000);
    else if (state === 'error') this.notice('notice.remoteStopped', 'error', undefined, 8000);
  }

  private notifyLocal(state: ProviderState, status: ProviderStatus): void {
    if (state === 'ready') this.notice('notice.localReady', 'info', undefined, 4000);
    else if (state === 'interrupted') this.notice('notice.localInterrupted', 'warn', undefined, 6000);
    else if (state === 'reinit-required') this.notice('notice.localReinitRequired', 'warn', undefined, 8000);
    else if (state === 'cache-unavailable') this.notice('notice.localCacheUnavailable', 'warn', undefined, 8000);
    else if (state === 'error') this.notice('notice.localError', 'error', { detail: status.detail ?? '' }, 8000);
    else if (state === 'unavailable') this.notice('notice.localUnavailable', 'warn', undefined, 8000);
  }

  // --- replay transport ----------------------------------------------------------------

  replayPlay(): void {
    const session = this.session;
    if (session?.replay && session.paused) this.resume();
  }

  replayPause(): void {
    if (this.session?.replay) this.pause();
  }

  replaySeek(simulationTimeMs: number): void {
    const session = this.session;
    if (!session?.replay) return;
    const time = Math.max(0, simulationTimeMs);
    session.runtime.seekTo(session.initialState, time);
    session.clock.restore(time);
    this.refreshWorldView();
    this.emit(true);
  }

  replaySetSpeed(speed: 0.25 | 0.5 | 1 | 2 | 4): void {
    const session = this.session;
    if (!session?.replay) return;
    session.replaySpeed = speed;
    session.clock.setRate(speed);
    this.refreshWorldView();
    this.emit(true);
  }

  private finishReplay(): void {
    const session = this.session;
    if (!session || session.paused) return;
    this.pause();
    this.notice('notice.replayEnded', 'info', undefined, 6000);
  }

  async forkReplay(mode: ExperienceMode, intelligence: Intelligence): Promise<StartResult> {
    const session = this.session;
    const recording = session?.recording;
    if (!session || !session.replay || !recording) return { ok: false, failure: 'recording-missing' };
    const state = structuredClone(session.runtime.state);
    const fromSeq = state.nextSeq - 1;
    const label = `fork of ${recording.session.id} @ ${Math.round(state.simulationTimeMs / 1000)} s`;
    let provider: DecisionProvider | null = null;
    let provenance: Provenance = recording.session.provenance;
    let remoteAttempts: { used: number; cap: number } = { used: 0, cap: LIMITS.remoteSessionCapDefault };
    if (intelligence === 'replay') {
      provider = this.deps.recordings.createReplayProvider(recording, fromSeq);
    } else if (intelligence === 'local') {
      provider = this.deps.local.provider();
      if (provider?.getStatus().state !== 'ready') return { ok: false, failure: 'model-not-ready' };
      provenance = 'live-local';
    } else if (intelligence === 'remote') {
      await this.restoreRemote();
      const view = this.deps.remote.view();
      remoteAttempts = { used: 0, cap: clampCap(view.attemptsCap) };
      const id = newId();
      provider = this.deps.remote.createProvider({
        sessionId: id,
        getAttemptsUsed: () => remoteAttempts.used,
        setAttemptsUsed: (used) => {
          remoteAttempts.used = used;
        },
        getSessionCap: () => remoteAttempts.cap,
      });
      if (!provider) return { ok: false, failure: 'remote-unavailable' };
      provenance = 'live-remote';
    } else if (intelligence === 'procedural') {
      provider = null;
      provenance = 'procedural-baseline';
    }
    const effectiveMode = intelligence === 'procedural' ? 'A' : mode === 'A' ? 'B' : mode;
    await this.exit();
    const metadata = { ...this.makeMetadata(effectiveMode, provenance), label };
    metadata.remoteSessionCap = remoteAttempts.cap;
    await this.mountLiveSession({ state, metadata, provider, intelligence, remoteAttempts });
    this.notice('notice.forked', 'info', undefined, 4000);
    return { ok: true };
  }

  // --- export / import / survey -----------------------------------------------------------

  async exportSession(): Promise<Blob> {
    const session = this.session;
    if (session?.recording) return envelopeToBlob(session.recording);
    if (session) {
      const envelope: SessionEnvelope = {
        format: 'quiet-hours/session',
        version: 1,
        session: {
          ...session.runtime.metadata,
          remoteAttemptsUsed: session.remoteAttempts.used,
          updatedAt: new Date().toISOString(),
        },
        initialState: session.initialState,
        events: [...session.runtime.events],
        checkpoints: [...session.runtime.getCheckpoints()],
        ...(session.survey ? { survey: session.survey } : {}),
        ...(this.consent.tracking ? { physicalSummary: this.deps.sensors.summary() ?? undefined } : {}),
      };
      return envelopeToBlob(envelope);
    }
    const ended = this.lastEnded;
    const store = await this.openStore();
    if (ended && store) {
      const stored = await store.load(ended.id).catch(() => null);
      if (stored) return envelopeToBlob(storedToEnvelope(stored));
    }
    this.notice('notice.exportEmpty', 'warn', undefined, 4000);
    return new Blob([], { type: 'application/json' });
  }

  async importSession(file: Blob | File): Promise<ImportResult> {
    let text: string;
    try {
      text = await file.text();
    } catch {
      return { ok: false, failure: 'invalid-json', detail: 'unreadable file' };
    }
    const outcome = await this.deps.store.importText(text).catch((error: unknown) => ({
      ok: false as const,
      failure: 'invalid',
      detail: String(error),
    }));
    if (!outcome.ok) {
      const failure = (outcome.failure ?? 'invalid') as ImportFailure;
      const detail = outcome.detail ?? failure;
      this.notice('notice.importFailed', 'error', { detail }, 8000);
      return { ok: false, failure, detail };
    }
    this.notice('notice.importOk', 'info', undefined, 4000);
    await this.listSessions();
    return { ok: true };
  }

  async submitSurvey(survey: Survey): Promise<void> {
    const store = await this.openStore();
    const session = this.session;
    const id = session?.runtime.metadata.id ?? this.lastEnded?.id;
    if (!store || !id) return;
    const stored: Survey = { ...survey, submittedAt: new Date().toISOString() };
    await store.setSurvey(id, stored).catch(() => undefined);
    if (session) session.survey = stored;
    if (this.lastEnded?.id === id) this.lastEnded = { ...this.lastEnded, surveySubmitted: true };
    this.emit(true);
  }
}

export type { Checkpoint, PhysicalSummary };
