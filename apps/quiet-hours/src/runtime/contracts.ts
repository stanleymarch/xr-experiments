/**
 * QUIET//HOURS — runtime contracts between the app controller (integration
 * owner), the hybrid agent runtime, the DOM/XR UI and storage. Types only.
 */
import type {
  ActionCommand,
  ActorId,
  ActionResult,
  AgentObservation,
  Checkpoint,
  CognitiveRevision,
  DecisionProvider,
  EventStatus,
  ExperienceMode,
  Phase,
  PhysicalFeatures,
  PhysicalSummary,
  Preferences,
  Provenance,
  ProvenanceInfo,
  ProviderStatus,
  RevisionResult,
  Sensation,
  SessionMetadata,
  SessionMetrics,
  SessionSummary,
  SharedControls,
  SoundPreset,
  Survey,
  Vec3,
  WorldEvent,
  WorldState,
} from '../simulation/types.js';
import type { RecordingDescriptor } from '../replay/index.js';

export type Screen = 'start' | 'session';
export type Intelligence = 'procedural' | 'local' | 'remote' | 'replay' | 'demo';
export type Language = 'ru' | 'en';

// ---------------------------------------------------------------------------
// Agent runtime host (implemented by the app controller)
// ---------------------------------------------------------------------------

export interface AgentCommandContext {
  motive?: string;
  decisionId?: string;
  baseRevision?: number;
  provenance?: ProvenanceInfo;
  raw?: string;
  note?: string;
  observation?: AgentObservation;
  /** Layout-space interaction origin of the human (eye or hand) for reach checks. */
  humanOrigin?: Vec3;
  /** The body a waiting voice or flare is raised at. */
  addressee?: ActorId;
}

export interface AgentHost {
  getState(): WorldState;
  submit(actorId: ActorId, command: ActionCommand, ctx?: AgentCommandContext): ActionResult;
  applyRevision(actorId: ActorId, revision: CognitiveRevision, ctx?: AgentCommandContext): RevisionResult;
  /** Aggregate physical features for an actor; `disabled` without consent. */
  getPhysical(actorId: ActorId): PhysicalFeatures;
}

export interface DecisionLogEntry {
  id: string;
  seq: number;
  simulationTimeMs: number;
  actorId: ActorId;
  status: 'accepted' | 'rejected' | 'error';
  reason?: string;
  reasonCode?: string;
  raw?: string;
  revision?: CognitiveRevision;
  inferenceMs?: number;
  repairUsed: boolean;
  reducedSchema: boolean;
  modelId?: string;
  provider?: string;
  note?: string;
  /** Door vibration still fading where the actor rested when it decided; absent when it felt none. */
  sensations?: Sensation[];
}

export interface BehaviourLogEntry {
  seq: number;
  simulationTimeMs: number;
  actorId: ActorId;
  intention: string;
  action: string;
  status: EventStatus;
  reason?: string;
  motive: string;
}

export interface SchedulerView {
  running: boolean;
  paused: boolean;
  inFlight: boolean;
  activeActor: ActorId | null;
  nextDueSec: Record<ActorId, number>;
  mode: ExperienceMode;
  cognition: 'procedural' | 'model' | 'replay';
}

export interface LabView {
  decisions: DecisionLogEntry[];
  behaviour: BehaviourLogEntry[];
  scheduler: SchedulerView;
  events: WorldEvent[];
  metrics: SessionMetrics;
}

// ---------------------------------------------------------------------------
// Device, model and remote views shown on the start screen
// ---------------------------------------------------------------------------

export interface DeviceSupport {
  secureContext: boolean;
  webxr: boolean;
  immersiveVr: boolean;
  handTracking: boolean | null;
  webgpu: boolean;
  microphone: boolean;
  indexedDb: boolean;
  pointerLock: boolean;
  touch: boolean;
}

export interface ModelCacheView {
  modelId: string;
  revision: string;
  dtype: string;
  status: ProviderStatus;
  files: { path: string; bytes: number | 'unknown'; complete: boolean }[];
  totalBytes: number | 'unknown';
  license: { name: string; url: string; note: string };
}

export interface RemoteCatalogEntry {
  id: string;
  name: string;
  contextLength?: number;
  structuredOutputs: boolean;
}

export type RemoteKeyState = 'none' | 'checking' | 'connected' | 'unverified' | 'refused' | 'error';

/** How the OpenRouter key stands: whether a copy is saved and what OpenRouter said about it. Never the key itself. */
export interface RemoteKeyView {
  state: RemoteKeyState;
  /** A copy of a key is saved in this browser's storage. */
  saved: boolean;
  /** Why the key is unverified or refused, as a word the interface translates. */
  reason?: 'invalid-key' | 'rate-limit' | 'declined' | 'no-network';
  /** Free requests OpenRouter reports for the connected key today; absent when it does not say. */
  freeRemaining?: number;
}

export interface RemoteView {
  /** The standing of the key: what the badge under the key field says. */
  key: RemoteKeyView;
  catalog: RemoteCatalogEntry[];
  /** The free catalog's own failure, when it has one. */
  catalogError?: string;
  attemptsCap: number;
  lastResponseModel?: string;
}

export interface AgentView {
  actorId: ActorId;
  kind: 'resident' | 'visitor';
  present: boolean;
  zoneId: string;
  /** Body origin in layout metres. */
  position: Vec3;
  scale: number;
  form: string;
  emitter: number;
  sound: SoundPreset | null;
  moving: boolean;
  reservedZone: string | null;
  preferences: Preferences;
  ruleCount: number;
  composition: string | null;
  compositionAudience: 'self' | ActorId;
  memoryCount: number;
  intention: string | null;
  /** Door vibration the body takes through the bunk it rests on; absent off the bunk or once faded. */
  sensations?: Sensation[];
}

export interface WorldView {
  controls: SharedControls;
  agents: AgentView[];
  humanStance: 'floor' | 'lower_bed' | 'upper_bed';
  /** Where the visitor's body is in the room, in layout metres, the zone that holds it and, on a berth, the door vibration it takes. */
  human: { position: Vec3; zoneId: string | null; sensations?: Sensation[] };
  looseProps: number;
  visitors: number;
}

export interface SessionView {
  id: string;
  mode: ExperienceMode;
  provenance: Provenance;
  provider?: string;
  modelId?: string;
  paused: boolean;
  simulationTimeMs: number;
  revision: number;
  phase: Phase;
  /** True when playing back a recording instead of a live session. */
  replay: boolean;
  replaySpeed: number;
  attemptsUsed: number;
  attemptsCap: number;
  consents: { remoteSignals: boolean; persistPhysical: boolean };
  /** False while the browser cannot persist (private mode, quota, upgrade). */
  persistent: boolean;
}

export type NoticeLevel = 'info' | 'warn' | 'error';

/** `code` is an i18n key in the UI dictionaries; `params` feed its placeholders. */
export interface Notice {
  id: number;
  level: NoticeLevel;
  code: string;
  params?: Record<string, string | number>;
  /** Auto-dismiss after this many ms; undefined keeps it until dismissed. */
  ttlMs?: number;
}

/** What the visitor's aim rests on in a desktop session: a room control, within reach or not; the bunk ladder, with the way it would take the visitor or none when they are too far from it; or a loose object. */
export type AimView = { kind: 'control'; anchorId: string; reachable: boolean } | { kind: 'ladder'; way: 'up' | 'down' | null } | { kind: 'prop' };

/** Whether two aims caption the same thing: the interface is redrawn only when what the visitor aims at changes. */
export function sameAim(a: AimView | null, b: AimView | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'prop') return true;
  if (a.kind === 'control') return b.kind === 'control' && a.anchorId === b.anchorId && a.reachable === b.reachable;
  return b.kind === 'ladder' && a.way === b.way;
}

export interface AppSnapshot {
  screen: Screen;
  language: Language;
  volume: number;
  muted: boolean;
  device: DeviceSupport | null;
  /** Room files still arriving; Start is refused until this is null. */
  room: { done: number; total: number } | null;
  model: ModelCacheView | null;
  remote: RemoteView | null;
  session: SessionView | null;
  world: WorldView | null;
  provider: ProviderStatus | null;
  notices: Notice[];
  sessions: SessionSummary[];
  labOpen: boolean;
  xrActive: boolean;
  /** Safety veil covers the interior while the head is outside the seated envelope. */
  veilActive: boolean;
  /** The aim caption of a desktop session: what the centre of the view rests on, null when nothing does. */
  aim: AimView | null;
  seatedUpper: boolean;
  /** Most recently ended session of this page load, addressable by survey/export. */
  lastEnded: { id: string; at: string; surveySubmitted: boolean } | null;
}

// ---------------------------------------------------------------------------
// Start options and results
// ---------------------------------------------------------------------------

export interface StartOptions {
  mode: ExperienceMode;
  intelligence: Intelligence;
  language: Language;
  volume: number;
  consents: { remoteSignals: boolean; persistPhysical: boolean };
  /** Remote mode only; never stored anywhere by the controller. */
  remoteKey?: string;
  remoteSessionCap?: number;
  /** Replay/demo only. */
  recordingId?: string;
  /** Resume a stored session instead of creating one. */
  resumeSessionId?: string;
}

export type StartFailure =
  | 'device-unsupported'
  | 'model-not-ready'
  | 'remote-unavailable'
  | 'recording-missing'
  | 'storage-blocked'
  | 'room-loading';

export interface StartResult {
  ok: boolean;
  failure?: StartFailure;
  failureDetail?: string;
  /** The room is still arriving: the session starts by itself once it is in. */
  queued?: boolean;
}

export type ImportFailure =
  | 'too-large'
  | 'invalid-json'
  | 'unsupported-version'
  | 'invalid'
  | 'too-many-events'
  | 'layout-mismatch';

export interface ImportResult {
  ok: boolean;
  failure?: ImportFailure;
  detail?: string;
  sessionId?: string;
}

// ---------------------------------------------------------------------------
// App bridge: the only surface the DOM UI and XR panel use
// ---------------------------------------------------------------------------

export interface AppBridge {
  getSnapshot(): AppSnapshot;
  subscribe(listener: (snapshot: AppSnapshot) => void): () => void;

  /** Startup reports the room's files; nothing can start until it reports null. */
  setRoomLoading(progress: { done: number; total: number } | null): void;

  detectDevice(): Promise<DeviceSupport>;
  start(options: StartOptions): Promise<StartResult>;
  listSessions(): Promise<SessionSummary[]>;
  /** Bundled recordings of the published catalogue; unreadable, it lists nothing. */
  listRecordings(): Promise<RecordingDescriptor[]>;
  deleteSession(id: string): Promise<void>;
  resetRoom(): Promise<void>;

  refreshModelStatus(): Promise<void>;
  downloadModel(): Promise<void>;
  cancelDownload(): Promise<void>;
  clearModelCache(): Promise<void>;

  refreshRemoteCatalog(): Promise<void>;
  connectRemote(key: string): Promise<boolean>;
  disconnectRemote(): void;
  setRemoteCap(cap: number): void;

  setLanguage(language: Language): void;
  setVolume(volume: number): void;

  /** Explicit VR entry (world.xr.offer is "none"): calls world.launchXR(). */
  enterXr(): void;
  pause(): void;
  resume(): void;
  setMuted(muted: boolean): void;
  /** Always available: stops scheduler, media and audio, leaves XR, returns to start. */
  exit(): Promise<void>;
  /**
   * The deliberate action that creates RESIDENT//01 and RESIDENT//02 and starts
   * the scheduler. Only meaningful while `session.phase` is `alone`.
   */
  beginCohabitation(): void;

  setLabOpen(open: boolean): void;
  getLab(): LabView | null;
  dismissNotice(id: number): void;

  setViewpoint(id: 'floor_standing' | 'floor_seated' | 'door' | 'ladder' | 'nightstands' | 'lower_bed' | 'window_bed' | 'upper_bed'): void;
  returnToFloor(): void;
  /** Opt into the upper berth seated viewpoint; deliberate action only. */
  enterUpperBerth(): void;

  setPhysicalConsent(kind: 'microphone' | 'tracking' | 'synthetic', granted: boolean): void;

  replayPlay(): void;
  replayPause(): void;
  replaySeek(simulationTimeMs: number): void;
  replaySetSpeed(speed: 0.25 | 0.5 | 1 | 2 | 4): void;
  /** Fork the current replay into a new live session. */
  forkReplay(mode: ExperienceMode, intelligence: Intelligence): Promise<StartResult>;

  exportSession(): Promise<Blob>;
  importSession(file: Blob | File): Promise<ImportResult>;
  submitSurvey(survey: Survey): Promise<void>;
}

// ---------------------------------------------------------------------------
// Hybrid agent runtime (behaviour layer + cognitive layer; owned by src/agents)
// ---------------------------------------------------------------------------

export interface AgentRuntimeOptions {
  host: AgentHost;
  mode: ExperienceMode;
  seed: number;
  /** null selects the deterministic procedural cognition (mode A, no model). */
  provider: DecisionProvider | null;
  minCognitiveIntervalSec?: number;
  remoteMinIntervalMs?: number;
  inferenceTimeoutMs?: number;
  /** Every decision and behaviour action is reported here for LAB. */
  log?: (entry: DecisionLogEntry | BehaviourLogEntry) => void;
}

export type SalientReason =
  | 'human-intervention'
  | 'composition-dedicated'
  | 'visitor-arrived'
  | 'visitor-left'
  | 'leave-requested'
  | 'intention-failed'
  | 'human-physical'
  | 'provider-ready';

export interface AgentRuntime {
  /** Starts the behaviour layer and the cognitive scheduler. */
  start(): void;
  /** Cancels any in-flight generation (epoch bump); late results are ignored. */
  stop(): void;
  pause(): void;
  /** Observations are rebuilt from the current state at the next due time. */
  resume(): void;
  /** Called every frame with simulation time; drives both layers. */
  tick(simulationTimeMs: number): void;
  /** Wakes one agent early (throttled to one wake-up per minimal interval). */
  wake(actorId: ActorId, reason: SalientReason): void;
  wakeAll(reason: SalientReason): void;
  /** Every event of the session, in sequence order; feeds changes, dedications and sounds. */
  notify(event: WorldEvent): void;
  getLab(): Pick<LabView, 'decisions' | 'behaviour' | 'scheduler'>;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Session storage (owned by src/storage; Dexie over IndexedDB, database "quiet-hours")
// ---------------------------------------------------------------------------

export interface StoredSession {
  metadata: SessionMetadata;
  initialState: WorldState;
  events: WorldEvent[];
  checkpoints: Checkpoint[];
  survey?: Survey;
  /** Present only when the user opted into persisting physical statistics. */
  physicalSummary?: PhysicalSummary;
}

export interface SessionStore {
  /** False in private mode, when quota is blocked or the version cannot upgrade. */
  isPersistent(): boolean;
  list(): Promise<SessionSummary[]>;
  create(metadata: SessionMetadata, initialState: WorldState): Promise<void>;
  appendEvents(sessionId: string, events: WorldEvent[]): Promise<void>;
  addCheckpoint(sessionId: string, checkpoint: Checkpoint): Promise<void>;
  updateMetadata(sessionId: string, patch: Partial<SessionMetadata>): Promise<void>;
  setSurvey(sessionId: string, survey: Survey): Promise<void>;
  load(sessionId: string): Promise<StoredSession | null>;
  setPhysicalSummary(sessionId: string, summary: PhysicalSummary): Promise<void>;
  delete(sessionId: string): Promise<void>;
  close(): void;
}
