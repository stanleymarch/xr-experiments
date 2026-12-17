/**
 * QUIET//HOURS — framework-neutral domain types.
 *
 * No Three, IWSDK or DOM imports: this module is shared by the simulation
 * core, the hybrid agent runtime (behaviour + cognition), storage, tests and
 * the renderer bridges. Layout space is X left→right seen from the door,
 * Y up, Z door→window (metres). The native scene basis differs by Z sign;
 * `environment/room-layout.ts` owns that single boundary.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AABB {
  min: Vec3;
  max: Vec3;
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export const HUMAN_ACTOR_ID = 'RESIDENT//00';
export const RESIDENT_IDS = ['RESIDENT//01', 'RESIDENT//02'] as const;
export const OUTSIDE_ZONE_ID = 'outside';

export type ActorId = string;
export type ZoneId = string;
export type PropId = string;
export type ActorKind = 'human' | 'resident' | 'visitor';

/** A = PROCEDURAL//BASELINE, B = AUTONOMOUS//OBSERVATION, C = AUTONOMOUS//INTERVENTION. */
export type ExperienceMode = 'A' | 'B' | 'C';
export type Provenance =
  | 'procedural-baseline'
  | 'scripted-demo'
  | 'recorded-model'
  | 'live-local'
  | 'live-remote';
export type Phase = 'alone' | 'cohabitation';

/**
 * Perception profiles encode how an agent senses the room, never a
 * personality: `spatial-fine` resolves zones and distances but quantizes
 * light; `spectral-fine` resolves light and spectral bands but sees coarse
 * zones; visitors sense neutrally.
 */
export type PerceptionProfile = 'spatial-fine' | 'spectral-fine' | 'neutral';

// ---------------------------------------------------------------------------
// Limits (single source for validation, UI copy and tests)
// ---------------------------------------------------------------------------

export const LIMITS = {
  residents: 2,
  visitors: 2,
  looseProps: 12,
  continuousSounds: 4,
  memoryNotes: 8,
  memoryChars: 240,
  rules: 8,
  rulesPerRevision: 3,
  noteChars: 120,
  propFootprint: 0.18,
  /** An inhabitant's reach, from the middle of its body. */
  reach: 0.75,
  /** The visitor's reach from their eyes: a human arm is longer than an inhabitant's. In XR the held controller stands in for the hand, and its pose is the origin. */
  humanReach: 0.85,
  headSafetyRadius: 0.25,
  lightTransitionSec: 1,
  lightMinIntervalMs: 2000,
  doorOpenThreshold: 0.85,
  windowVentThreshold: 0.1,
  conflictWindowMs: 30_000,
  conflictMagnitude: 0.2,
  checkpointEveryAccepted: 20,
  maxEvents: 10_000,
  maxEnvelopeBytes: 10 * 1024 * 1024,
  recentOutcomes: 6,
  /** Changes still fading that an observation lists; the newest are kept. */
  sensations: 8,
  /** Seconds a short sound stays audible to an agent's observation, and how many it lists. */
  hearingSec: 6,
  heard: 8,
  waitSecMin: 2,
  waitSecMax: 120,
  minCognitiveIntervalSec: 20,
  inferenceTimeoutMs: 45_000,
  remoteMinIntervalMs: 6_000,
  remoteSessionCapDefault: 30,
  remoteSessionCapMax: 50,
  contextTokens: 2048,
  revisionTokens: 384,
  bodyScaleMin: 0.6,
  bodyScaleMax: 1.4,
  /** A hand's width kept between two bodies, at rest and on the way. */
  bodyGap: 0.06,
  soundGainMax: 0.15,
  soundFreqMin: 80,
  soundFreqMax: 1200,
  soundDurationSecMin: 0.2,
  soundDurationSecMax: 30,
  driveDeadband: 0.15,
  behaviourTickMs: 250,
  behaviourCooldownMs: 1500,
} as const;

// ---------------------------------------------------------------------------
// Bodies, preferences, rules, compositions
// ---------------------------------------------------------------------------

export type BodyForm = 'compact' | 'extended' | 'porous';
/**
 * The bodies a session runs with. `legacy` is the published model: small
 * bodies that never change posture and pass through one another. `posture`
 * is bodies about a person's size that fold onto a bed and are solid to each
 * other. It is recorded with the state and never read off the numbers: a
 * recording or a stored session made before the change keeps the bodies it had.
 */
export type BodyModel = 'legacy' | 'posture';
/** How a body holds itself: on its feet, or folded onto a bed along that bed's long side. */
export type BodyPosture = { kind: 'upright' } | { kind: 'settled'; along: 'x' | 'z' };
export type PreferenceKey =
  | 'illumination'
  | 'acousticActivity'
  | 'density'
  | 'space'
  | 'stability'
  | 'contact'
  | 'novelty'
  | 'form';
export const PREFERENCE_KEYS = [
  'illumination',
  'acousticActivity',
  'density',
  'space',
  'stability',
  'contact',
  'novelty',
  'form',
] as const satisfies readonly PreferenceKey[];
export type Preferences = Record<PreferenceKey, number>;

export interface BodyState {
  scale: number;
  form: BodyForm;
  /** Full extents in metres (X, Y, Z) after scale and form. */
  extents: Vec3;
}

export type RuleActor = 'human' | 'other' | 'visitor' | 'any';
export type RuleTarget =
  | 'ceiling_light'
  | 'curtain'
  | 'window'
  | 'door'
  | 'laptop_screen'
  | 'wardrobe'
  | 'drawer_a'
  | 'drawer_b'
  | 'any';

export type RuleCondition =
  | { kind: 'always' }
  | { kind: 'ceilingLightBelow'; value: number }
  | { kind: 'ceilingLightAbove'; value: number }
  | { kind: 'changedBy'; actor: RuleActor; target: RuleTarget; withinSec: number }
  | { kind: 'actorPresent'; actor: RuleActor }
  | { kind: 'actorNear'; actor: RuleActor; distanceM: number }
  | { kind: 'soundActive'; actor: 'self' | 'other' | 'any' }
  | { kind: 'soundHeard'; actor: RuleActor; withinSec: number }
  | { kind: 'compositionDedicated'; from: 'other' | 'any'; withinSec: number };

export interface RuleEffect {
  preferences?: Partial<Preferences>;
  invite?: boolean;
}

/** Declarative rule: while `when` holds, the preference overrides in `then` apply. */
export interface Rule {
  id: string;
  when: RuleCondition;
  then: RuleEffect;
  origin: 'initial' | 'cognitive' | 'procedural';
  /** Event seq that introduced the rule. */
  seq: number;
}

export type CompositionAudience = 'self' | ActorId;
export type SpatialPrinciple = 'axis' | 'cluster' | 'ring' | 'scatter' | 'edge';
export type LightPrinciple =
  | 'steady'
  | 'pooled'
  | 'breathing'
  | 'alternating'
  | 'dim-fringe'
  | 'bright-core';
export type AcousticPrinciple = 'hum' | 'pulse' | 'rustle-drift' | 'call-response' | 'drone-stack';
export type LightTarget = 'ceiling_light' | 'own_emitter' | 'laptop_screen';

export interface SpatialComposition {
  principle: SpatialPrinciple;
  /** Zone id, or `actor` to anchor on the audience's current position. */
  anchor: ZoneId | 'actor';
  count: number;
}

export interface LightComposition {
  principle: LightPrinciple;
  level: number;
  periodSec: number;
  target: LightTarget;
}

export interface AcousticComposition {
  principle: AcousticPrinciple;
  gain: number;
  frequencyHz: number;
  periodSec: number;
}

/**
 * A spatial, light and acoustic composition an agent holds for itself or
 * dedicates to another agent. The behaviour layer realizes it through the
 * ordinary action vocabulary.
 */
export interface Composition {
  id: string;
  audience: CompositionAudience;
  spatial: SpatialComposition | null;
  light: LightComposition | null;
  acoustic: AcousticComposition | null;
  origin: 'cognitive' | 'procedural' | 'initial';
  seq: number;
}

export type RuleInput = Pick<Rule, 'when' | 'then'>;
export type CompositionInput = Pick<Composition, 'audience'> &
  Partial<Pick<Composition, 'spatial' | 'light' | 'acoustic'>>;

export interface MemoryNote {
  seq: number;
  simulationTimeMs: number;
  text: string;
}

/** What an actor is trying to do right now (behaviour layer state). */
export type IntentionKind =
  | 'drive'
  | 'composition'
  | 'rule'
  | 'invite'
  | 'recovery';

export interface Intention {
  id: string;
  kind: IntentionKind;
  /** Human-readable motive shown in LAB, e.g. `drive:illumination>0.62`. */
  motive: string;
  ruleId?: string;
  compositionId?: string;
  attempts: number;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export type ActionType =
  | 'WAIT'
  | 'MOVE'
  | 'OCCUPY'
  | 'LEAVE'
  | 'RESIZE_BODY'
  | 'RECONFIGURE_BODY'
  | 'SET_LIGHT'
  | 'SET_LOCAL_LIGHT'
  | 'SET_CURTAIN'
  | 'SET_WINDOW'
  | 'SET_DOOR'
  | 'SET_LAPTOP'
  | 'PLAY_SOUND'
  | 'STOP_SOUND'
  | 'MODULATE_SOUND'
  | 'PLACE_OBJECT'
  | 'MOVE_OBJECT'
  | 'REMOVE_OWN_OBJECT'
  | 'INVITE_VISITOR'
  | 'INVITE_INTENT'
  | 'REQUEST_VISITOR_LEAVE'
  | 'UPDATE_PREFERENCE'
  | 'UPDATE_MEMORY'
  | 'SET_RULES'
  | 'SET_COMPOSITION'
  | 'BEGIN_COHABITATION'
  | 'SET_STORAGE';

/**
 * What the room does with an accepted command: the frame it shakes and the
 * sound it makes. Clock- and physics-derived, never a command itself.
 */
export type ConsequenceAction = 'BUNK_CONTACT' | 'BED_VIBRATION' | 'ACOUSTIC_EVENT';

export type SoundPreset = 'pulse' | 'hum' | 'rustle';
export type PropKind = 'token' | 'cloth' | 'container';
export type SharedControl =
  | 'ceiling_light'
  | 'curtain'
  | 'window'
  | 'door'
  | 'laptop_lid'
  | 'laptop_screen'
  | 'wardrobe'
  | 'drawer_a'
  | 'drawer_b';

export interface SoundCommandValue {
  preset: SoundPreset;
  gain: number;
  frequencyHz: number;
  durationSec: number;
}

/**
 * One command on the shared bus. The runtime — never a model or the DOM —
 * assigns actorId, sequence and time. `baseRevision` is the revision the
 * actor observed when deciding; it is recorded, not used to reject.
 */
export type ActionCommand =
  | { action: 'WAIT'; waitSec: number }
  | { action: 'MOVE'; target: ZoneId }
  | { action: 'OCCUPY'; target: ZoneId }
  | { action: 'LEAVE' }
  | { action: 'RESIZE_BODY'; value: number }
  | { action: 'RECONFIGURE_BODY'; value: BodyForm }
  | { action: 'SET_LIGHT'; target: 'ceiling_light'; value: number }
  | { action: 'SET_LOCAL_LIGHT'; target: 'own_emitter' | 'laptop_screen'; value: number }
  | { action: 'SET_CURTAIN'; target: 'curtain'; value: number }
  | { action: 'SET_WINDOW'; target: 'window'; value: number }
  | { action: 'SET_DOOR'; target: 'door'; value: number }
  | { action: 'SET_LAPTOP'; target: 'laptop'; value: number }
  | { action: 'SET_STORAGE'; target: 'wardrobe' | 'drawer_a' | 'drawer_b'; value: number }
  | { action: 'PLAY_SOUND'; target: ActorId; value: SoundCommandValue }
  | { action: 'STOP_SOUND'; target: ActorId }
  | { action: 'MODULATE_SOUND'; target: ActorId; value: { preset?: SoundPreset; gain: number; frequencyHz: number } }
  | { action: 'PLACE_OBJECT'; target: ZoneId; value: { kind: PropKind } }
  | { action: 'MOVE_OBJECT'; target: PropId; value: { position: Vec3 } }
  | { action: 'REMOVE_OWN_OBJECT'; target: PropId }
  | { action: 'INVITE_VISITOR' }
  | { action: 'INVITE_INTENT' }
  | { action: 'REQUEST_VISITOR_LEAVE'; target: ActorId }
  | { action: 'UPDATE_PREFERENCE'; target: PreferenceKey; value: number }
  | { action: 'UPDATE_MEMORY'; value: string }
  | { action: 'SET_RULES'; value: { rules: RuleInput[]; clear: boolean } }
  | { action: 'SET_COMPOSITION'; value: CompositionInput | null }
  | { action: 'BEGIN_COHABITATION' };

/**
 * The slow cognitive layer's only output format: a bounded declarative
 * revision of the agent's own profile. It never picks atomic household
 * actions; the behaviour layer realizes whatever it states.
 */
export interface CognitiveRevision {
  preferences?: Partial<Preferences>;
  rules?: RuleInput[];
  clearRules?: boolean;
  composition?: CompositionInput | null;
  invite?: boolean;
  memory?: string;
  note?: string;
  waitSec: number;
}

// ---------------------------------------------------------------------------
// World state
// ---------------------------------------------------------------------------

export type SharedControls = Record<SharedControl, number>;

export interface SoundState {
  preset: SoundPreset;
  gain: number;
  frequencyHz: number;
  startedAtMs: number;
  endsAtMs: number;
  durationSec: number;
}

export interface MotionState {
  /** Layout-space waypoints of the body origin, already validated. */
  path: Vec3[];
  startTimeMs: number;
  durationMs: number;
  from: Vec3;
  to: Vec3;
  reservedZone: ZoneId;
  /** Cumulative arc length per waypoint, for time-exact sampling. */
  cumulative: number[];
  /** Event seq of the MOVE/OCCUPY/LEAVE that started it. */
  eventSeq: number;
  /** Command that started the motion, for derived arrival events. */
  kind: 'MOVE' | 'OCCUPY' | 'LEAVE' | 'INVITE_VISITOR';
}

export interface Outcome {
  seq: number;
  simulationTimeMs: number;
  action: string;
  status: 'accepted' | 'rejected';
  reasonCode?: ReasonCode;
  layer: EventLayer;
}

export interface AgentProfile {
  preferences: Preferences;
  rules: Rule[];
  composition: Composition | null;
  memory: MemoryNote[];
  /** Cognitive layer set an invitation intention not yet realized. */
  inviteIntent: boolean;
}

export interface AgentState {
  actorId: ActorId;
  kind: 'resident' | 'visitor';
  present: boolean;
  zoneId: ZoneId;
  /** Body origin: footprint centre at the supporting surface height. */
  position: Vec3;
  body: BodyState;
  motion: MotionState | null;
  /** Destination zone held until arrival or cancellation. */
  reservation: ZoneId | null;
  emitter: number;
  sound: SoundState | null;
  profile: AgentProfile;
  perception: PerceptionProfile;
  visualSeed: number;
  recentOutcomes: Outcome[];
  nextDueMs: number;
  intention: Intention | null;
  invitedBy?: ActorId;
  leaveRequestedBy: ActorId | null;
  /** Visitor is on its way out through the door. */
  exiting: boolean;
}

export interface PropState {
  id: PropId;
  kind: PropKind;
  ownerId: ActorId;
  position: Vec3;
  /** Size of the footprint square (<= LIMITS.propFootprint). */
  size: number;
  visualSeed: number;
  createdSeq: number;
}

/**
 * The human is not a simulated body: tracking-derived, transient, never an
 * event source for position and never persisted. Agents avoid the head
 * safety radius when planning new paths.
 */
export interface HumanState {
  actorId: typeof HUMAN_ACTOR_ID;
  position: Vec3;
  zoneId: ZoneId | null;
  stance: 'floor' | 'lower_bed' | 'upper_bed';
  eyesY: number;
  yaw: number;
}

export interface WorldState {
  layoutVersion: number;
  bodyModel: BodyModel;
  revision: number;
  simulationTimeMs: number;
  nextSeq: number;
  phase: Phase;
  controls: SharedControls;
  /** Simulation time of the last accepted ceiling-light change (safety rate limit). */
  lastLightChangeMs: number;
  agents: Record<ActorId, AgentState>;
  props: Record<PropId, PropState>;
  human: HumanState;
  counters: { prop: number; visitor: number; composition: number; rule: number };
  acceptedOperations: number;
  /** Shared-control history: the source of conflict metrics, `changedBy` rules and the derived bunk vibration. */
  controlHistory: { seq: number; simulationTimeMs: number; actorId: ActorId; target: SharedControl; delta: number; after?: number }[];
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type EventLayer = 'human' | 'behaviour' | 'cognitive' | 'system' | 'scripted' | 'replay';
export type EventStatus = 'accepted' | 'rejected';

export type ReasonCode =
  | 'UNKNOWN_ACTION'
  | 'UNKNOWN_TARGET'
  | 'UNKNOWN_ACTOR'
  | 'NOT_PRESENT'
  | 'NOT_SELF'
  | 'MALFORMED_VALUE'
  | 'OUT_OF_BOUNDS'
  | 'OUT_OF_REACH'
  | 'WALL_BLOCKED'
  | 'PATH_BLOCKED'
  | 'OCCUPIED'
  | 'CAPACITY'
  | 'LIMIT_PROPS'
  | 'LIMIT_VISITORS'
  | 'LIMIT_RULES'
  | 'NOT_OWNER'
  | 'DOOR_CLOSED'
  | 'BLOCKED'
  | 'RATE_LIMITED'
  | 'NO_CHANGE'
  | 'HUMAN_INTERVENTION_DISABLED'
  | 'BUSY'
  | 'INVALID_POSITION'
  | 'INVALID_DECISION'
  | 'PROVIDER_STOPPED'
  | 'BUDGET_EXHAUSTED'
  | 'TIMEOUT'
  | 'ABORTED';

export type Change =
  | { kind: 'control'; target: SharedControl; before: number; after: number }
  | { kind: 'phase'; before: Phase; after: Phase }
  | { kind: 'actorSpawn'; actor: AgentState }
  | { kind: 'actorRemove'; actorId: ActorId }
  | { kind: 'actorBody'; actorId: ActorId; before: BodyState; after: BodyState }
  | { kind: 'actorMotion'; actorId: ActorId; motion: MotionState | null }
  | { kind: 'actorZone'; actorId: ActorId; before: ZoneId; after: ZoneId; position: Vec3 }
  | { kind: 'actorEmitter'; actorId: ActorId; before: number; after: number }
  | { kind: 'actorSound'; actorId: ActorId; sound: SoundState | null }
  | { kind: 'preference'; actorId: ActorId; key: PreferenceKey; before: number; after: number }
  | { kind: 'rules'; actorId: ActorId; before: Rule[]; after: Rule[] }
  | { kind: 'composition'; actorId: ActorId; before: Composition | null; after: Composition | null }
  | { kind: 'memory'; actorId: ActorId; added: MemoryNote; evicted: MemoryNote | null }
  | { kind: 'intent'; actorId: ActorId; invite: boolean }
  | { kind: 'intention'; actorId: ActorId; before: Intention | null; after: Intention | null }
  | { kind: 'propAdd'; prop: PropState }
  | { kind: 'propMove'; propId: PropId; before: Vec3; after: Vec3 }
  | { kind: 'propRemove'; propId: PropId }
  | { kind: 'leaveRequest'; visitorId: ActorId; by: ActorId | null }
  | { kind: 'nextDue'; actorId: ActorId; before: number; after: number }
  | { kind: 'outcome'; actorId: ActorId; outcome: Outcome };

export interface ProvenanceInfo {
  provider?: string;
  modelId?: string;
  modelRevision?: string;
  inferenceMs?: number;
  repairUsed?: boolean;
  attemptsUsed?: number;
}

export interface WorldEvent {
  seq: number;
  simulationTimeMs: number;
  actorId: ActorId;
  layer: EventLayer;
  action: string;
  target?: string;
  value?: unknown;
  status: EventStatus;
  reasonCode?: ReasonCode;
  reasonDetail?: string;
  waitSec?: number;
  nextDueMs?: number;
  baseRevision?: number;
  /** Groups the events of one atomic cognitive revision or behaviour intention. */
  decisionId?: string;
  /** Sequence number of the event this one follows from: a derived consequence carries its cause. */
  causeSeq?: number;
  /** The body this act is aimed at: whom a waiting body has raised its voice at. */
  addressee?: ActorId;
  motive?: string;
  /** True for events the clock derives (arrival, exit cascade, sound expiry), not a command. */
  derived?: boolean;
  provenance?: ProvenanceInfo;
  /** Typed patches; replay applies these without re-validating geometry. */
  changes: Change[];
  /** Raw model output of a cognitive decision (LAB), never executed. */
  raw?: string;
  note?: string;
  /** Persisted observation for cognitive decisions, without forbidden sensor fields. */
  observation?: AgentObservation;
}

// ---------------------------------------------------------------------------
// Observation (what one actor senses; also the persisted cognitive input)
// ---------------------------------------------------------------------------

export type FreqBand = 'low' | 'mid' | 'high';

export interface ObservationOther {
  actorId: ActorId;
  kind: ActorKind;
  zone: string;
  /** Exact only for `spatial-fine`; otherwise omitted. */
  distanceM?: number;
  bodyScale: number;
  bodyForm: BodyForm;
  sound: SoundPreset | null;
  /** Exact only for `spectral-fine`; otherwise a coarse band or omitted. */
  soundBand: FreqBand | null;
  emitter: number | boolean;
  moving: boolean;
}

export interface ObservationChange {
  seq: number;
  by: ActorId;
  target: string;
  before: number;
  after: number;
  agoSec: number;
}

export type AffordanceStatus = 'available' | 'unavailable';

export interface Affordance {
  action: ActionType;
  targets?: string[];
  values?: string[];
  status: AffordanceStatus;
  reason?: ReasonCode;
}

/** Aggregate physical features, included only with consent; `disabled` otherwise. */
export type PhysicalFeatures =
  | { status: 'disabled'; reason: string }
  | {
      status: 'enabled';
      source: 'xr-tracking' | 'desktop-simulated' | 'synthetic-demo';
      movementBand: 'still' | 'small' | 'large';
      stillnessSec: number;
      mic:
        | { status: 'unavailable'; reason: string }
        | {
            status: 'enabled';
            source: 'microphone' | 'synthetic-demo';
            rms: number;
            bands: { low: number; mid: number; high: number };
            silenceSec: number;
          };
    };

/**
 * A transient stimulus reaching a body where it rests. It is derived from
 * the control history and the event log at the observer's time, never stored
 * in world state.
 */
export interface Sensation {
  kind: 'vibration';
  /** `door`: the leaf meeting the bunk frame; `body`: someone settling on or pushing off a berth of the same bunk. */
  source: 'door' | 'body';
  /** 0..1 on the lower berth; the upper berth takes a door change 1.5 times harder. */
  level: number;
  /** Seconds since the change that caused it. */
  ageSec: number;
  /** The event that caused it and who acted. */
  seq: number;
  by: ActorId;
}

/** A short sound that reached this body: where it came from, how loud, how long ago, which event caused it. */
export interface HeardSound {
  /** Sound kind: click, creak, rustle, knock, step, drawer. */
  kind: string;
  by: ActorId;
  /** Loudness at this body, 0..1, after distance. */
  level: number;
  /** Straight distance from the sound; exact only for a spatially fine sense. */
  distanceM?: number;
  ageSec: number;
  seq: number;
  causeSeq: number;
}

export interface AgentObservation {
  actorId: ActorId;
  revision: number;
  simTimeSec: number;
  mode: ExperienceMode;
  self: {
    zone: ZoneId;
    scale: number;
    form: BodyForm;
    emitter: number;
    sound: { preset: SoundPreset; gain: number; frequencyHz: number } | null;
    moving: boolean;
    reservedZone: ZoneId | null;
  };
  profile: {
    preferences: Preferences;
    rules: Rule[];
    composition: Composition | null;
    memory: string[];
  };
  world: {
    /** Quantized to five levels for `spatial-fine`; continuous otherwise. */
    ceilingLight: number;
    curtain: number;
    window: number;
    door: number;
    laptop: { lid: number; screen: number } | null;
    localEmitters: number;
    looseProps: number;
    /** The wardrobe's leaves and the two nightstand drawers: apertures 0..1, closed to open. */
    storage: { wardrobe: number; drawer_a: number; drawer_b: number };
    /** Every loose prop: who placed it and where it lies, so another body's arrangement can be sensed. */
    props: { id: string; by: ActorId; zone: string }[];
  };
  others: ObservationOther[];
  /** Bodies that have raised their voice at this one and still wait for the way. */
  waiting: ActorId[];
  visitorsPresent: number;
  /** Changes to shared resources made by others since this actor's last cognitive turn. */
  changes: ObservationChange[];
  /** Vibrations still fading through the bunk frame; only a body resting on the bunk receives them. */
  sensations?: Sensation[];
  /** Short sounds still within the hearing window: a body hears what happened in the room, whatever the hearer wanted. */
  heard?: HeardSound[];
  dedications: { from: ActorId; summary: string; agoSec: number }[];
  leaveRequestedBy: ActorId | null;
  affordances: Affordance[];
  recentOutcomes: {
    action: string;
    status: EventStatus;
    reason?: ReasonCode;
    layer: EventLayer;
    agoSec: number;
  }[];
  physical: PhysicalFeatures;
}

// ---------------------------------------------------------------------------
// Execution results and provider contract
// ---------------------------------------------------------------------------

export type ActionResult =
  | { status: 'accepted'; event: WorldEvent; derived?: WorldEvent[] }
  | { status: 'rejected'; event: WorldEvent; derived?: WorldEvent[] };

export interface RevisionResult {
  status: EventStatus;
  events: WorldEvent[];
  reasonCode?: ReasonCode;
  reasonDetail?: string;
}

export interface ActionContext {
  mode: ExperienceMode;
  layer: EventLayer;
  /** Layout-space interaction origin of the human (eye or hand). */
  humanOrigin?: Vec3;
  motive?: string;
  decisionId?: string;
  baseRevision?: number;
  provenance?: ProvenanceInfo;
  raw?: string;
  note?: string;
  /** The body a waiting voice or flare is raised at. */
  addressee?: ActorId;
  observation?: AgentObservation;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerationRequest {
  messages: ChatMessage[];
  maxNewTokens: number;
}

export interface GenerationResult {
  text: string;
  provider: string;
  modelId: string;
  usage?: { promptTokens?: number; completionTokens?: number; cost?: number };
  finishReason?: string;
}

export type ProviderState =
  | 'idle'
  | 'initializing'
  | 'unavailable'
  | 'download-required'
  | 'downloading'
  | 'cached'
  | 'compiling'
  | 'ready'
  | 'interrupted'
  | 'reinit-required'
  | 'cache-unavailable'
  | 'stopped'
  | 'paused'
  | 'budget-exhausted'
  | 'error';

export interface ProviderStatus {
  state: ProviderState;
  detail?: string;
  modelId?: string;
  modelRevision?: string;
  /** Download progress 0..1 when known. */
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  attemptsUsed?: number;
  attemptsCap?: number;
}

/** A decision provider turns chat messages into text. It never touches world state. */
export interface DecisionProvider {
  readonly id: 'local' | 'remote' | 'replay';
  initialize(signal?: AbortSignal): Promise<void>;
  generate(input: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult>;
  getStatus(): ProviderStatus;
  subscribe(listener: (status: ProviderStatus) => void): () => void;
  dispose(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Session records
// ---------------------------------------------------------------------------

export interface Consents {
  remoteSignals: boolean;
  persistPhysical: boolean;
}

export interface SessionMetadata {
  id: string;
  createdAt: string;
  updatedAt: string;
  mode: ExperienceMode;
  provenance: Provenance;
  provider?: string;
  modelId?: string;
  modelRevision?: string;
  params?: Record<string, string | number | boolean>;
  seed: number;
  layoutVersion: number;
  remoteAttemptsUsed: number;
  remoteSessionCap: number;
  consents: Consents;
  language: 'ru' | 'en';
  paused: boolean;
  label?: string;
}

export interface Checkpoint {
  seq: number;
  simulationTimeMs: number;
  state: WorldState;
}

export interface Survey {
  comfort: number;
  privacy: number;
  predictability: number;
  control: number;
  crampedness: number;
  presence: number;
  note?: string;
  submittedAt: string;
}

/** Aggregated physical-input statistics; no raw samples ever leave the page. */
export interface PhysicalSummary {
  movementSec: { still: number; small: number; large: number };
  mic: { meanRms: number; maxRms: number; samples: number } | null;
  source: 'xr-tracking' | 'desktop-simulated' | 'synthetic-demo';
}

export interface SessionEnvelope {
  format: 'quiet-hours/session';
  version: 1;
  session: SessionMetadata;
  initialState: WorldState;
  events: WorldEvent[];
  checkpoints: Checkpoint[];
  survey?: Survey;
  /** Included only when the user opted into persisting physical statistics. */
  physicalSummary?: PhysicalSummary;
}

export interface SessionSummary {
  id: string;
  createdAt: string;
  updatedAt: string;
  mode: ExperienceMode;
  provenance: Provenance;
  provider?: string;
  modelId?: string;
  label?: string;
  eventCount: number;
  acceptedOperations: number;
  durationSec: number;
}

// ---------------------------------------------------------------------------
// Metrics derived from the event log (operational definitions only)
// ---------------------------------------------------------------------------

export interface SessionMetrics {
  byLayer: Record<EventLayer, { accepted: number; rejected: number }>;
  /** Accepted non-WAIT actions by the human and by agents. */
  humanOperations: number;
  agentOperations: number;
  rejections: number;
  visitorsInvited: number;
  lightEvents: number;
  soundEvents: number;
  /** Shared-control changes another actor returned to the prior value within 30 s. */
  cancelledChanges: number;
  /**
   * Successful opposite change of one shared scalar by another actor within
   * 30 simulation seconds (|delta| >= 0.2 with opposite sign, or binary flip).
   */
  conflicts: number;
  cognitiveRevisions: number;
  preferenceChanges: number;
  ruleChanges: number;
  compositionsCreated: number;
  compositionsByAudience: { self: number; other: number };
  behaviourByMotive: Record<string, number>;
}
