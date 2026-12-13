/**
 * Session runtime of QUIET//HOURS: the single owner of world state, the
 * event log and the command bus for one session (live or replay).
 *
 * Everything that changes the shared room passes through `submit` /
 * `applyRevision`, which assign sequence numbers and simulation time from the
 * state. The clock only advances time; the agent runtime, the interaction
 * layer and the UI are subscribers, never a second source of truth.
 */
import { advanceWorld, sampleActorPosition } from '../simulation/advance.js';
import { applyAction, applyRevision } from '../simulation/apply-action.js';
import { computeMetrics } from '../simulation/metrics.js';
import { reduceRecordedEvent, seekToTime } from '../simulation/replay.js';
import { arrivalSpecs, consequenceSpecs, echoedConsequence } from '../simulation/consequences.js';
import {
  HUMAN_ACTOR_ID,
  LIMITS,
  type ActionContext,
  type MotionState,
  type ActionCommand,
  type ActorId,
  type ActionResult,
  type Checkpoint,
  type CognitiveRevision,
  type EventLayer,
  type HumanState,
  type PhysicalFeatures,
  type RevisionResult,
  type SessionMetadata,
  type SessionMetrics,
  type Vec3,
  type WorldEvent,
  type WorldState,
} from '../simulation/types.js';
import type { SimulationClock } from './clock.js';
import type { AgentCommandContext, SessionStore } from './contracts.js';

export interface SessionRuntimeOptions {
  state: WorldState;
  metadata: SessionMetadata;
  clock: SimulationClock;
  /** Replay applies recorded events by time instead of deriving them. */
  replay: boolean;
  getPhysical: (actorId: ActorId) => PhysicalFeatures;
  onEvent?: (event: WorldEvent) => void;
  /** Accepted human changes to shared resources (salient for agents). */
  onHumanIntervention?: (event: WorldEvent) => void;
  /** An inhabitant left through the door: release its entity, audio and context. */
  onAgentRemoved?: (actorId: ActorId) => void;
  /** A replay seek replaced the state wholesale; visuals must resync. */
  onStateReplaced?: () => void;
}

const SHARED_CONTROLS: readonly string[] = [
  'ceiling_light',
  'curtain',
  'window',
  'door',
  'laptop_lid',
  'laptop_screen',
  'wardrobe',
  'drawer_a',
  'drawer_b',
];

function isSharedControlChange(event: WorldEvent): boolean {
  return (
    event.target != null &&
    SHARED_CONTROLS.includes(event.target) &&
    event.changes.some((change) => change.kind === 'control')
  );
}

export class SessionRuntime {
  readonly state: WorldState;
  readonly metadata: SessionMetadata;
  private readonly clock: SimulationClock;
  private readonly replay: boolean;
  private readonly physicalSource: (actorId: ActorId) => PhysicalFeatures;
  private readonly onEvent?: (event: WorldEvent) => void;
  private readonly onHumanIntervention?: (event: WorldEvent) => void;
  private readonly onAgentRemoved?: (actorId: ActorId) => void;
  private readonly onStateReplaced?: () => void;

  readonly events: WorldEvent[] = [];
  private checkpoints: Checkpoint[] = [];
  /** Recorded events are the replay source; live recordings start empty. */
  private recorded: WorldEvent[] | null = null;
  /** Index of the next recorded event to apply while replaying. */
  private replayCursor = 0;
  /** A recording made before the room answered out loud has no consequence events: playback answers for it, by the same rule. */
  private echoConsequences = false;
  private pending: WorldEvent[] = [];
  private store: SessionStore | null = null;
  private metricsCache: SessionMetrics | null = null;
  private lastCheckpointOperations: number;

  constructor(options: SessionRuntimeOptions) {
    this.state = options.state;
    this.metadata = options.metadata;
    this.clock = options.clock;
    this.replay = options.replay;
    this.physicalSource = options.getPhysical;
    this.onEvent = options.onEvent;
    this.onHumanIntervention = options.onHumanIntervention;
    this.onAgentRemoved = options.onAgentRemoved;
    this.onStateReplaced = options.onStateReplaced;
    this.lastCheckpointOperations = options.state.acceptedOperations;
    if (options.replay) {
      this.recorded = [];
      this.lastCheckpointOperations = -1;
    }
  }

  // --- storage ---------------------------------------------------------------

  attachStore(store: SessionStore): void {
    this.store = store;
  }

  detachStore(): SessionStore | null {
    const previous = this.store;
    this.store = null;
    return previous;
  }

  /** Writes buffered events; safe to call often. */
  async flush(): Promise<void> {
    if (!this.store || this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    await this.store.appendEvents(this.metadata.id, batch);
  }

  getCheckpoints(): readonly Checkpoint[] {
    return this.checkpoints;
  }

  /** State at the start of the session, for export. */
  get isReplay(): boolean {
    return this.replay;
  }

  // --- time ------------------------------------------------------------------

  /** Current simulation time in milliseconds. */
  get timeMs(): number {
    return this.clock.read();
  }

  /**
   * Advances the world to the clock's time. Live sessions derive arrivals,
   * exits and sound expiries here; replays apply recorded events instead.
   */
  tick(): number {
    const time = this.clock.read();
    if (this.replay) {
      this.applyRecordedUpTo(time);
      advanceWorld(this.state, time, { derive: false });
    } else {
      advanceWorld(this.state, time, {
        derive: true,
        onDerived: (event) => this.record(event),
      });
    }
    return time;
  }

  /** Replays load their recording here before the first tick. */
  loadRecording(events: WorldEvent[], checkpoints: Checkpoint[] = []): void {
    this.recorded = [...events];
    this.echoConsequences = !events.some((event) => event.action === 'ACOUSTIC_EVENT');
    this.checkpoints = [...checkpoints];
    this.replayCursor = 0;
    this.events.length = 0;
    this.metricsCache = null;
  }

  /** Continues a stored session: earlier events and checkpoints belong to the log but are not re-persisted. */
  seedHistory(events: WorldEvent[], checkpoints: Checkpoint[]): void {
    this.events.push(...events);
    this.checkpoints.push(...checkpoints);
    this.metricsCache = null;
    this.lastCheckpointOperations = this.state.acceptedOperations;
  }

  /** True when a replay has applied every recorded event. */
  get replayFinished(): boolean {
    return this.replayCursor >= (this.recorded?.length ?? 0);
  }

  private applyRecordedUpTo(time: number): void {
    const recorded = this.recorded;
    if (!recorded) return;
    while (this.replayCursor < recorded.length) {
      const event = recorded[this.replayCursor];
      if (event.simulationTimeMs > time) break;
      reduceRecordedEvent(this.state, event);
      this.replayCursor += 1;
      this.afterApplied(event);
      if (this.echoConsequences) this.echo(event);
    }
  }

  /** The room's answer to a recorded act: heard by the view, never written to the log. */
  private echo(event: WorldEvent): void {
    if (event.status !== 'accepted') return;
    const arrival = event.derived ? event.changes.find((change) => change.kind === 'actorZone') : undefined;
    const specs = arrival?.kind === 'actorZone'
      ? arrivalSpecs(event.actorId, arrival.position, arrival.after, event.action as MotionState['kind'])
      : consequenceSpecs(event, this.state);
    for (const spec of specs) this.onEvent?.(echoedConsequence(event, spec));
  }

  private afterApplied(event: WorldEvent): void {
    this.events.push(event);
    this.metricsCache = null;
    this.notifyHooks(event);
  }

  /**
   * Seeks a replay to `time`: the state is rebuilt from the initial state,
   * checkpoints and recorded events, then later ticks continue from there.
   */
  seekTo(initialState: WorldState, time: number): void {
    const recorded = this.recorded ?? [];
    const base = seekToTime(initialState, this.checkpoints, recorded, time);
    const target = this.state as unknown as Record<string, unknown>;
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, base);
    this.replayCursor = recorded.findIndex((event) => event.seq >= base.nextSeq);
    if (this.replayCursor < 0) this.replayCursor = recorded.length;
    this.events.length = 0;
    this.metricsCache = null;
    this.onStateReplaced?.();
  }

  // --- AgentHost -------------------------------------------------------------

  getState(): WorldState {
    return this.state;
  }

  getPhysical(actorId: ActorId): PhysicalFeatures {
    return this.physicalSource(actorId);
  }

  submit(actorId: ActorId, command: ActionCommand, ctx: AgentCommandContext = {}): ActionResult {
    const layer: EventLayer =
      actorId === HUMAN_ACTOR_ID ? 'human' : ctx.decisionId ? 'cognitive' : 'behaviour';
    return this.commit(layer, actorId, command, ctx);
  }

  applyRevision(
    actorId: ActorId,
    revision: CognitiveRevision,
    ctx: AgentCommandContext = {},
  ): RevisionResult {
    const result = applyRevision(this.state, actorId, revision, {
      ...ctx,
      layer: 'cognitive',
      mode: this.metadata.mode,
    });
    for (const event of result.events) this.record(event);
    return result;
  }

  /** Explicit layer for scripted demos and system phase changes. */
  submitAs(
    layer: EventLayer,
    actorId: ActorId,
    command: ActionCommand,
    ctx: AgentCommandContext = {},
  ): ActionResult {
    return this.commit(layer, actorId, command, ctx);
  }

  private commit(layer: EventLayer, actorId: ActorId, command: ActionCommand, ctx: AgentCommandContext): ActionResult {
    const result = applyAction(this.state, actorId, command, {
      ...ctx,
      layer,
      mode: this.metadata.mode,
    });
    // Cancellation events were already applied inside applyAction; log them
    // in sequence order right after the command's own event.
    this.record(result.event);
    for (const derived of result.derived ?? []) this.record(derived);
    return result;
  }

  // --- human tracking (transient, never an event) ----------------------------

  setHumanPose(pose: Partial<HumanState>): void {
    Object.assign(this.state.human, pose);
  }

  // --- bookkeeping -----------------------------------------------------------

  private record(event: WorldEvent): void {
    this.events.push(event);
    this.pending.push(event);
    this.metricsCache = null;
    this.notifyHooks(event);
    if (!event.derived && event.status === 'accepted') this.maybeCheckpoint();
  }

  private notifyHooks(event: WorldEvent): void {
    if (
      !event.derived &&
      event.status === 'accepted' &&
      event.actorId === HUMAN_ACTOR_ID &&
      isSharedControlChange(event)
    ) {
      this.onHumanIntervention?.(event);
    }
    for (const change of event.changes) {
      if (change.kind === 'actorRemove') this.onAgentRemoved?.(change.actorId);
    }
    this.onEvent?.(event);
  }

  private maybeCheckpoint(): void {
    const operations = this.state.acceptedOperations;
    if (
      operations > this.lastCheckpointOperations &&
      operations % LIMITS.checkpointEveryAccepted === 0
    ) {
      this.lastCheckpointOperations = operations;
      const checkpoint: Checkpoint = {
        seq: this.state.nextSeq - 1,
        simulationTimeMs: this.state.simulationTimeMs,
        state: structuredClone(this.state),
      };
      this.checkpoints.push(checkpoint);
      void this.store?.addCheckpoint(this.metadata.id, checkpoint);
    }
  }

  getMetrics(): SessionMetrics {
    if (!this.metricsCache) this.metricsCache = computeMetrics(this.events);
    return this.metricsCache;
  }

  /** Events after `afterSeq`, oldest first. */
  eventsAfter(afterSeq: number, limit = 200): WorldEvent[] {
    let index = this.events.length;
    while (index > 0 && this.events[index - 1].seq > afterSeq) index -= 1;
    return this.events.slice(index, index + limit);
  }

  /** Current rendered position of an inhabitant (layout space), interpolated on its path. */
  positionOf(actorId: ActorId): Vec3 | null {
    if (!this.state.agents[actorId]) return null;
    return sampleActorPosition(this.state, actorId, this.clock.read());
  }
}
