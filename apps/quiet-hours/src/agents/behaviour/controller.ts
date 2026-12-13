import { ANCHORS, STORAGE, ZONES, exitLimits, storageHandle, zoneById } from '../../environment/room-layout.js';
import type { StorageControl } from '../../environment/room-layout.js';
import { sampleActorPosition } from '../../simulation/advance.js';
import { computeExtents } from '../../simulation/state.js';
import { actorCanReach, findFreeSpot, footprintRadius, isValidPropPosition, listPropSpots, planPath } from '../../simulation/spatial.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../simulation/types.js';
import type { ActionCommand, ActorId, AgentState, Composition, IntentionKind, PreferenceKey, Preferences, SharedControl, Vec3, WorldEvent, WorldState } from '../../simulation/types.js';
import type { AgentHost, BehaviourLogEntry, SalientReason } from '../../runtime/contracts.js';
import { effectivePreferences, RuleActivationEdges } from '../cognition/rules.js';
import { heardSounds, perceivedLight } from '../observation.js';

interface Plan { key: string; kind: IntentionKind; command: ActionCommand; channel?: 'light' | 'sound' | 'spatial' | 'storage'; propId?: string }
interface Active { key: string; kind: IntentionKind; failures: number }
/**
 * What a body remembers of a shared thing it set: when, to what, how often
 * another moved it away since, and until when it leaves the thing alone.
 */
interface Contest { setAt: number; value: number; reversions: number; quietUntil: number; lastReversionAt: number }

/**
 * Who is waiting for the aisle. One body moves at a time in a room this
 * narrow, and a restless one could keep the way busy for good: a body that
 * can move holds still for a turn while another, refused the aisle a moment
 * ago and for longer, goes first.
 */
export class TurnTaking {
  private readonly waiting = new Map<ActorId, { since: number; tried: number }>();

  /** The aisle was refused to `id` just now. */
  refused(id: ActorId, now: number): void {
    this.waiting.set(id, { since: this.waiting.get(id)?.since ?? now, tried: now });
  }
  onTheWay(id: ActorId): void {
    this.waiting.delete(id);
  }
  /** Whether `id` should hold still now so that one of `others`, waiting for longer, can move. */
  shouldYield(id: ActorId, now: number, others: readonly ActorId[]): boolean {
    const mine = this.waiting.get(id)?.since ?? Infinity;
    return others.some((other) => {
      const wait = this.waiting.get(other);
      return wait !== undefined && now - wait.tried < 2000 && wait.since < mine;
    });
  }
}

/** How soon a body touches storage again, and how long a noise keeps it wary. */
const STORAGE_INTERVAL_MS = 45_000, STORAGE_REST_MS = 60_000, NOISE_MEMORY_MS = 4000, NOISE_REST_MS = 20_000;
/** How long a strategy leaves a thing alone: a settled preference or a new way for a long time, waiting for less. */
const SETTLED_REST_MS = 90_000, WAIT_REST_MS = 75_000;
/** How long a body that cannot get to the switch goes without the light it wants before it finds another way. */
const LIGHT_LOCKOUT_MS = 30_000;
/** A noise above this, by somebody else, makes a quiet body move away. */
const NOISE_LEVEL = 0.25;
/** How long a guest may simply be there before a body that keeps its distance asks it to go. */
const GUEST_GRACE_MS = 45_000;

export class BehaviourController {
  private lastCommandMs = -Infinity;
  private active: Active | null = null;
  private readonly edges = new RuleActivationEdges();
  private readonly ruleInvites: string[] = [];
  private blockedInvite = false;
  private inviteSeq = -1;
  private compositionId: string | null = null;
  private compositionStartMs = 0;
  private lastLightMs = -Infinity;
  private lastSoundMs = -Infinity;
  private compositionSound = false;
  private spatialProps: string[] = [];
  private readonly arranged = new Set<string>();
  private readonly blocked = new Map<string, number>();
  private callAnswered = -Infinity;
  private heardAtMs = -Infinity;
  private lastEventSeq = -1;
  private readonly contests = new Map<string, Contest>();
  private lastStorageMs = -Infinity;
  private withdrewAtMs = -Infinity;
  private lightRefusedMs = -1;
  private lightRestUntil = 0;
  private voiceRestUntil = 0;
  private readonly guestSinceMs = new Map<string, number>();
  private readonly notedGuests = new Set<string>();

  constructor(private readonly actorId: ActorId, private readonly host: AgentHost, private readonly report: (entry: BehaviourLogEntry) => void, private readonly wake: (id: ActorId, reason: SalientReason) => void, private readonly turns: TurnTaking) {}

  tick(now: number, events: readonly WorldEvent[]): void {
    const state = this.host.getState(), actor = state.agents[this.actorId];
    if (!actor?.present) return;
    for (let index = events.length - 1; index >= 0 && events[index].seq > this.lastEventSeq; index -= 1) {
      const event = events[index];
      if (event.actorId === this.actorId || event.status !== 'accepted') continue;
      for (const change of event.changes) {
        if (change.kind === 'actorSound' && change.sound && change.sound.gain > 0) this.heardAtMs = Math.max(this.heardAtMs, change.sound.startedAtMs);
        if (change.kind === 'actorSpawn' && change.actor.kind === 'visitor') this.guestSinceMs.set(change.actor.actorId, now);
        // Somebody else moved a shared thing this body had just set: that is one reversion, remembered until it adds up to a strategy.
        if (change.kind === 'control') this.noteMoved(change.target, change.after, now);
        // A guest this body invited, sent away by somebody else: kept in mind for when a guest next comes to mind.
        if (change.kind === 'leaveRequest' && change.by !== this.actorId && state.agents[change.visitorId]?.invitedBy === this.actorId && !this.notedGuests.has(change.visitorId)) {
          this.notedGuests.add(change.visitorId);
          this.host.submit(this.actorId, { action: 'UPDATE_MEMORY', value: `${change.visitorId}, my guest, was asked to leave by ${change.by ?? 'somebody'} at ${Math.round(now / 1000)} s` }, { motive: 'outcome:guest-turned-away' });
        }
      }
    }
    this.lastEventSeq = events[events.length - 1]?.seq ?? this.lastEventSeq;
    for (const id of this.edges.poll(actor.profile, { state, actorId: this.actorId, events })) this.ruleInvites.push(id);
    let inviteSeq = -1;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event.actorId === this.actorId && event.action === 'INVITE_INTENT' && event.status === 'accepted') { inviteSeq = event.seq; break; }
    }
    if (inviteSeq !== this.inviteSeq) { this.inviteSeq = inviteSeq; this.blockedInvite = false; }
    const composition = actor.profile.composition;
    if ((composition?.id ?? null) !== this.compositionId) {
      this.compositionId = composition?.id ?? null;
      this.compositionStartMs = now;
      this.spatialProps = [];
      this.arranged.clear();
      this.lastLightMs = this.lastSoundMs = -Infinity;
      this.active = null;
    }
    if (actor.motion || now - this.lastCommandMs < LIMITS.behaviourCooldownMs) return;
    let plan: Plan | null = null;
    // A strong want of light comes before the composition a body is busy with.
    const urgent = composition !== null && this.urgentLight(state, actor, events);
    if (actor.kind === 'visitor' && actor.leaveRequestedBy !== null && !actor.exiting) {
      plan = { key: 'leave-requested', kind: 'recovery', command: state.controls.door < LIMITS.doorOpenThreshold && actor.zoneId === 'entrance_zone' ? { action: 'SET_DOOR', target: 'door', value: 1 } : { action: 'LEAVE' } };
    } else if (actor.profile.inviteIntent && !this.blockedInvite) plan = this.invite(state, actor, 'invite', 'profile');
    else if (this.ruleInvites.length) plan = this.invite(state, actor, 'rule', this.ruleInvites[0]);
    else if (this.compositionSound && actor.sound && !composition?.acoustic) plan = { key: 'sound-release', kind: 'composition', command: { action: 'STOP_SOUND', target: this.actorId }, channel: 'sound' };
    else if (composition && !urgent) plan = this.compose(state, actor, composition, now);
    if (!plan && urgent) plan = this.lightDrive(state, actor, events);
    if (!plan && !composition) plan = this.drive(state, actor, events);
    if (!plan || (this.blocked.get(plan.key) ?? -Infinity) > now) return;
    if (!this.active || this.active.key !== plan.key) this.active = { key: plan.key, kind: plan.kind, failures: 0 };
    const motive = `${plan.kind}:${plan.key}`;
    this.lastCommandMs = now;
    const result = this.host.submit(this.actorId, plan.command, { motive });
    this.report({ seq: result.event.seq, simulationTimeMs: result.event.simulationTimeMs, actorId: this.actorId, intention: plan.key, action: plan.command.action, status: result.status, ...(result.event.reasonCode ? { reason: result.event.reasonCode } : {}), motive });
    if (result.status === 'rejected') {
      if (result.event.reasonCode === 'RATE_LIMITED') { this.blocked.set(plan.key, now + 8000); return; }
      // A body in the way of what would open is not this body's failure: leave that part alone for a while and try another.
      if (result.event.reasonCode === 'OCCUPIED' && plan.command.action === 'SET_STORAGE') { this.blocked.set(plan.key, now + STORAGE_REST_MS); this.active = null; return; }
      // Somebody else in transit in the narrow room is a momentary condition,
      // not the answer to an invitation or to a guest on the way out: wait, then try again.
      if (result.event.reasonCode === 'BUSY' && (plan.kind === 'invite' || plan.kind === 'rule' || plan.key === 'leave-requested')) { this.blocked.set(plan.key, now + 8000); return; }
      if (plan.kind === 'invite' || plan.kind === 'rule') {
        this.blockedInvite = true;
        if (plan.kind === 'rule') this.ruleInvites.shift();
        this.active = null;
        return;
      }
      this.active.failures += 1;
      if (this.active.failures >= 3) {
        this.report({ seq: result.event.seq, simulationTimeMs: now, actorId: this.actorId, intention: plan.key, action: 'DROP_INTENTION', status: 'rejected', reason: 'Three failed attempts', motive: `recovery:${plan.key}` });
        this.blocked.set(plan.key, now + LIMITS.minCognitiveIntervalSec * 1000);
        this.active = null;
        this.wake(this.actorId, 'intention-failed');
      }
      return;
    }
    this.active.failures = 0;
    if (plan.command.action === 'INVITE_VISITOR') {
      this.blockedInvite = true;
      if (plan.kind === 'rule') this.ruleInvites.shift();
    }
    if (plan.command.action === 'SET_LIGHT') this.claim('ceiling_light', plan.command.value, now);
    if (plan.command.action === 'SET_STORAGE') {
      // A change of storage, made for its own sake or to get past it, is one another may undo.
      if (plan.channel === 'storage') this.lastStorageMs = now;
      this.claim(plan.command.target, plan.command.value, now);
    }
    if (plan.channel === 'light' && plan.command.action !== 'MOVE') this.lastLightMs = now;
    if (plan.channel === 'sound' && plan.command.action !== 'MOVE') {
      this.lastSoundMs = now;
      this.compositionSound = plan.command.action !== 'STOP_SOUND';
      if (composition?.acoustic?.principle === 'call-response' && plan.command.action === 'PLAY_SOUND') this.callAnswered = this.heardAtMs;
    }
    if (plan.key === 'sound-withdraw') this.withdrewAtMs = now;
    if (plan.command.action === 'PLACE_OBJECT' && plan.kind === 'composition') for (const change of result.event.changes) if (change.kind === 'propAdd') this.spatialProps.push(change.prop.id);
    if (plan.propId && plan.command.action === 'MOVE_OBJECT') this.arranged.add(plan.propId);
    if (plan.command.action !== 'MOVE') this.active = null;
  }

  /** Counts that another body moved `target` away from where this one had just set it. */
  private noteMoved(target: string, after: number, now: number): void {
    const contest = this.contests.get(target);
    if (!contest || now - contest.setAt > LIMITS.conflictWindowMs || Math.abs(after - contest.value) <= 0.05) return;
    contest.reversions += 1;
    contest.lastReversionAt = now;
  }

  /**
   * Records that this body set `target`. Setting it back right after another
   * moved it away is the same to-and-fro continued, so the count carries over;
   * a set long after any reversion starts afresh.
   */
  private claim(target: string, value: number, now: number): void {
    const previous = this.contests.get(target);
    const lastReversionAt = previous?.lastReversionAt ?? -Infinity;
    this.contests.set(target, { setAt: now, value, reversions: previous && now - lastReversionAt <= LIMITS.conflictWindowMs ? previous.reversions : 0, quietUntil: 0, lastReversionAt });
  }

  /** A guest this body has hosted long enough, asked to go by a body that keeps its distance. */
  private guestDrive(state: WorldState, others: readonly AgentState[], prefs: Preferences, now: number): Plan | null {
    if (prefs.contact > 0.35 && prefs.space < 0.65) return null;
    const guest = others.find((other) => other.kind === 'visitor' && other.leaveRequestedBy === null && !other.exiting && now - (this.guestSinceMs.get(other.actorId) ?? now) >= GUEST_GRACE_MS);
    return guest ? { key: `guest:${guest.actorId}`, kind: 'drive', command: { action: 'REQUEST_VISITOR_LEAVE', target: guest.actorId } } : null;
  }

  /**
   * A step toward `zone`, or what has to be moved out of the way first. Open
   * storage cuts the aisle: a body whose way it blocks shuts what it can
   * reach, and goes on once the way is clear.
   */
  private go(state: WorldState, key: string, kind: IntentionKind, zone: string): Plan | null {
    const actor = state.agents[this.actorId];
    if (actor.zoneId === zone) return null;
    const plan = planPath(state, this.actorId, zone), now = state.simulationTimeMs;
    if (plan.ok) {
      const others = Object.values(state.agents).filter((other) => other.present && other.actorId !== this.actorId).map((other) => other.actorId);
      if (this.turns.shouldYield(this.actorId, now, others)) return null;
      this.turns.onTheWay(this.actorId);
      return { key, kind, command: { action: 'MOVE', target: zone } };
    }
    if (plan.reason === 'BUSY') this.turns.refused(this.actorId, now);
    if (plan.reason !== 'PATH_BLOCKED') return null;
    for (const target of STORAGE.controls) {
      if (state.controls[target] < STORAGE.openThreshold) continue;
      // Would shutting it open the way? Only then is it what stands in the way.
      const probe = structuredClone(state);
      probe.controls[target] = 0;
      if (!planPath(probe, this.actorId, zone).ok) continue;
      if (!actorCanReach(state, this.actorId, storageHandle(target, state.controls, actor.position))) {
        // Out of reach from here: come to a place on this side of it from which the handle is in reach.
        const approach = this.approachHandle(state, target);
        if (approach) return approach;
        continue;
      }
      return { key: `passage:${target}`, kind: 'recovery', command: { action: 'SET_STORAGE', target, value: 0 } };
    }
    return null;
  }

  /** A step to a place this body can reach, on its own side of what blocks it, from which the handle of `target` is within reach. */
  private approachHandle(state: WorldState, target: StorageControl): Plan | null {
    const actor = state.agents[this.actorId];
    for (const zone of ZONES) {
      if (zone.kind !== 'floor' || zone.id === actor.zoneId || !planPath(state, this.actorId, zone.id).ok) continue;
      const spot = findFreeSpot(state, zone.id, actor.body.extents, this.actorId);
      if (!spot) continue;
      const probe = structuredClone(state);
      Object.assign(probe.agents[this.actorId], { zoneId: zone.id, position: spot });
      if (actorCanReach(probe, this.actorId, storageHandle(target, probe.controls, spot))) return { key: `passage-approach:${target}`, kind: 'recovery', command: { action: 'MOVE', target: zone.id } };
    }
    return null;
  }

  /**
   * The command itself when its control is in reach, otherwise a step toward
   * one of its approach zones. A wardrobe handle travels with its leaf, so
   * reach is judged at the handle the hand would take.
   */
  private reach(state: WorldState, command: ActionCommand, target: string, key: string, kind: IntentionKind): Plan | null {
    const actor = state.agents[this.actorId];
    const anchor = ANCHORS.find((item) => item.control === target);
    if (!anchor) return null;
    const handle = (STORAGE.controls as readonly string[]).includes(target) ? storageHandle(target as StorageControl, state.controls, actor.position) : anchor.position;
    if (actorCanReach(state, this.actorId, handle)) return { key, kind, command };
    for (const zone of anchor.approachZones) {
      const step = this.go(state, key, kind, zone);
      if (step) return step;
    }
    return null;
  }

  private invite(state: WorldState, actor: AgentState, kind: 'invite' | 'rule', id: string): Plan | null {
    const key = `invite:${id}`;
    if (actor.zoneId !== 'entrance_zone') {
      // An invitation that cannot even start is still the inviter's own outcome:
      // the refused move (no room by the door, a blocked way) is logged and
      // reaches its next observation instead of vanishing without a trace.
      return this.go(state, key, kind, 'entrance_zone') ?? { key, kind, command: { action: 'MOVE', target: 'entrance_zone' } };
    }
    const command: ActionCommand = state.controls.door < LIMITS.doorOpenThreshold ? { action: 'SET_DOOR', target: 'door', value: 1 } : { action: 'INVITE_VISITOR' };
    return { key, kind, command };
  }

  private compose(state: WorldState, actor: AgentState, composition: Composition, now: number): Plan | null {
    const key = composition.id, audience = composition.audience === 'self' ? null : state.agents[composition.audience];
    if (composition.acoustic && audience?.present) {
      const a = sampleActorPosition(state, this.actorId, now), b = sampleActorPosition(state, audience.actorId, now);
      if (Math.hypot(a.x - b.x, a.z - b.z) > 1) {
        const step = this.go(state, key, 'composition', audience.zoneId);
        if (step) return step;
      }
    }
    const light = composition.light;
    if (light && now - this.lastLightMs >= Math.max(8000, light.periodSec * 500)) {
      const phase = (now - this.compositionStartMs) / (light.periodSec * 1000), wave = (1 + Math.sin(phase * Math.PI * 2)) / 2;
      let value = light.level;
      switch (light.principle) {
        case 'breathing': value *= 0.35 + 0.65 * wave; break;
        case 'alternating': value *= Math.floor(phase * 2) % 2 ? 0.25 : 1; break;
        case 'dim-fringe': value *= 0.45; break;
        case 'bright-core': value = Math.min(1, value + 0.2); break;
        case 'pooled': value *= 0.75; break;
        case 'steady': break;
      }
      const current = light.target === 'own_emitter' ? actor.emitter : state.controls[light.target];
      if (Math.abs(current - value) >= 0.02) {
        const command: ActionCommand = light.target === 'ceiling_light' ? { action: 'SET_LIGHT', target: 'ceiling_light', value } : { action: 'SET_LOCAL_LIGHT', target: light.target, value };
        const step: Plan | null = light.target === 'own_emitter' ? { key, kind: 'composition', command } : this.reach(state, command, light.target, key, 'composition');
        if (step) return { ...step, channel: 'light' };
      }
    }
    const sound = composition.acoustic;
    if (sound) {
      const pulse = sound.principle === 'pulse' || sound.principle === 'call-response';
      let due = now - this.lastSoundMs >= (pulse ? sound.periodSec * 1000 : Math.min(sound.periodSec * 1000, 10_000));
      if (sound.principle === 'call-response') due = this.heardAtMs > this.callAnswered && now - this.heardAtMs >= 2000 && now - this.heardAtMs <= 4000;
      if ((!pulse && !actor.sound) || due) {
        const phase = (now - this.compositionStartMs) / (sound.periodSec * 1000);
        const frequencyHz = Math.max(LIMITS.soundFreqMin, Math.min(LIMITS.soundFreqMax, sound.frequencyHz * (sound.principle === 'rustle-drift' ? 1 + 0.12 * Math.sin(phase) : sound.principle === 'drone-stack' ? 1 + (Math.floor(phase) % 3) * 0.125 : 1)));
        const command: ActionCommand = actor.sound && !pulse ? { action: 'MODULATE_SOUND', target: this.actorId, value: { preset: sound.principle === 'rustle-drift' ? 'rustle' : 'hum', gain: sound.gain, frequencyHz } } : { action: 'PLAY_SOUND', target: this.actorId, value: { preset: pulse ? 'pulse' : sound.principle === 'rustle-drift' ? 'rustle' : 'hum', gain: sound.gain, frequencyHz, durationSec: pulse ? Math.min(1, sound.periodSec / 2) : 30 } };
        return { key, kind: 'composition', command, channel: 'sound' };
      }
    }
    if (composition.spatial) return this.spatial(state, actor, composition);
    return null;
  }

  private spatial(state: WorldState, actor: AgentState, composition: Composition): Plan | null {
    const spatial = composition.spatial!, audience = composition.audience === 'self' ? actor : state.agents[composition.audience];
    const target = spatial.anchor === 'actor' ? audience?.zoneId ?? actor.zoneId : spatial.anchor;
    const zone = zoneById(target);
    if (!zone) return null;
    const key = composition.id;
    if (actor.zoneId !== target) {
      const step = this.go(state, key, 'composition', target);
      if (step) return { ...step, channel: 'spatial' };
    }
    this.spatialProps = this.spatialProps.filter((id) => state.props[id]);
    const size = spatial.principle === 'edge' ? 0.16 : 0.06;
    if (this.spatialProps.length < spatial.count && Object.keys(state.props).length < LIMITS.looseProps && listPropSpots(state, target, size).some((point) => actorCanReach(state, this.actorId, point))) return { key, kind: 'composition', command: { action: 'PLACE_OBJECT', target, value: { kind: size > 0.1 ? 'cloth' : 'token' } }, channel: 'spatial' };
    for (let index = 0; index < this.spatialProps.length; index += 1) {
      const prop = state.props[this.spatialProps[index]];
      if (this.arranged.has(prop.id) || !actorCanReach(state, this.actorId, prop.position)) continue;
      const cx = (zone.rect.x[0] + zone.rect.x[1]) / 2, cz = (zone.rect.z[0] + zone.rect.z[1]) / 2;
      const angle = index * Math.PI * 2 / spatial.count;
      let x = cx, z = cz;
      if (spatial.principle === 'axis') z += (index - (spatial.count - 1) / 2) * 0.18;
      if (spatial.principle === 'cluster') { x += index % 2 * 0.1; z += Math.floor(index / 2) * 0.1; }
      if (spatial.principle === 'ring') { x += Math.cos(angle) * 0.2; z += Math.sin(angle) * 0.2; }
      if (spatial.principle === 'scatter') { x += Math.sin(index * 2.4 + composition.seq) * 0.25; z += Math.cos(index * 1.7 + composition.seq) * 0.25; }
      if (spatial.principle === 'edge') {
        // Along the border of the audience's place nearest the composer, the one
        // an arm reaches: a fixed side could lie beyond reach and the line would break.
        const inset = prop.size / 2 + 0.02, reach = (coordinate: number, low: number, high: number) => Math.min(high, Math.max(low, coordinate));
        const spread = (index - (spatial.count - 1) / 2) * 0.19;
        const bx = reach(actor.position.x, zone.rect.x[0] + inset, zone.rect.x[1] - inset), bz = reach(actor.position.z, zone.rect.z[0] + inset, zone.rect.z[1] - inset);
        const sides = [
          { x: zone.rect.x[0] + inset, z: reach(bz + spread, zone.rect.z[0] + inset, zone.rect.z[1] - inset) },
          { x: zone.rect.x[1] - inset, z: reach(bz + spread, zone.rect.z[0] + inset, zone.rect.z[1] - inset) },
          { x: reach(bx + spread, zone.rect.x[0] + inset, zone.rect.x[1] - inset), z: zone.rect.z[0] + inset },
          { x: reach(bx + spread, zone.rect.x[0] + inset, zone.rect.x[1] - inset), z: zone.rect.z[1] - inset },
        ];
        const nearest = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - actor.position.x, a.z - actor.position.z) - Math.hypot(b.x - actor.position.x, b.z - actor.position.z);
        ({ x, z } = sides.reduce((best, side) => (nearest(side, best) < 0 ? side : best)));
      }
      const points = listPropSpots(state, target, prop.size).filter((point) => actorCanReach(state, this.actorId, point) && isValidPropPosition(state, point, prop.size, prop.id));
      points.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
      const position = points[0];
      if (position && Math.hypot(position.x - prop.position.x, position.z - prop.position.z) > 0.03) return { key, kind: 'composition', command: { action: 'MOVE_OBJECT', target: prop.id, value: { position } }, channel: 'spatial', propId: prop.id };
      this.arranged.add(prop.id);
    }
    return null;
  }

  /**
   * Storage is shared like everything else. A body that likes change opens
   * what is shut; one that likes things as they are shuts what is open. It
   * comes up to the handle first, as anybody would, and leaves it alone for a
   * while after each change.
   */
  private storagePlan(state: WorldState, prefs: Preferences, now: number): Plan | null {
    const deadband = LIMITS.driveDeadband;
    if (!((prefs.stability < 0.5 - deadband || prefs.novelty > 0.5 + deadband) && prefs.stability < 0.75) || now - this.lastStorageMs < STORAGE_INTERVAL_MS) return null;
    const open = prefs.novelty >= 0.5;
    const target = STORAGE.controls.find((control) => (open ? state.controls[control] < STORAGE.openThreshold : state.controls[control] >= STORAGE.openThreshold)
      && (this.contests.get(control)?.quietUntil ?? 0) <= now && !((this.blocked.get(`storage:${control}`) ?? -Infinity) > now));
    if (!target) return null;
    const step = this.reach(state, { action: 'SET_STORAGE', target, value: open ? 1 : 0 }, target, `storage:${target}`, 'drive');
    return step ? { ...step, channel: 'storage' } : null;
  }

  /** A strong mismatch between the light a body wants and the light on its surface comes before whatever composition it is busy with. */
  private urgentLight(state: WorldState, actor: AgentState, events: readonly WorldEvent[]): boolean {
    const now = state.simulationTimeMs;
    const prefs = effectivePreferences(actor.profile, { state, actorId: this.actorId, events });
    return Math.max(this.contests.get('ceiling_light')?.quietUntil ?? 0, this.lightRestUntil) <= now && Math.abs(prefs.illumination - perceivedLight(state, this.actorId, now)) > LIMITS.driveDeadband + 0.05;
  }

  /**
   * Another body has twice moved a shared thing away from where this one put
   * it. Setting it back again would only bounce it to and fro, so the body
   * answers as its own inclinations say: a steady one gives ground and moves
   * its preference toward the room; a restless one that wants the light
   * brighter lights itself instead; otherwise it finds another place or waits.
   * Every answer is a real act, logged with its name.
   */
  private settle(resource: 'ceiling_light' | StorageControl, contest: Contest, state: WorldState, prefs: Preferences, current: number, now: number): Plan | null {
    contest.reversions = 0;
    const wait = (rest: number): Plan => { contest.quietUntil = now + rest; return { key: 'strategy:wait', kind: 'drive', command: { action: 'WAIT', waitSec: rest / 1000 } }; };
    if (prefs.stability >= 0.6) {
      const axis: PreferenceKey = resource === 'ceiling_light' ? 'illumination' : 'novelty';
      const value = Math.round(Math.min(1, Math.max(0, prefs[axis] + Math.max(-0.2, Math.min(0.2, current - prefs[axis])))) * 1000) / 1000;
      if (Math.abs(value - prefs[axis]) < 0.001) return wait(WAIT_REST_MS);
      contest.quietUntil = now + SETTLED_REST_MS;
      return { key: 'strategy:accommodate', kind: 'drive', command: { action: 'UPDATE_PREFERENCE', target: axis, value } };
    }
    if (resource === 'ceiling_light' && prefs.illumination > current + LIMITS.driveDeadband && prefs.novelty >= 0.5) {
      contest.quietUntil = now + SETTLED_REST_MS;
      return { key: 'strategy:own-light', kind: 'drive', command: { action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: Math.min(1, prefs.illumination - current) } };
    }
    if (resource === 'ceiling_light') {
      // The lower berth lies in the shade of the upper one; the middle of the room is nearest the lamp.
      contest.quietUntil = now + SETTLED_REST_MS;
      return this.go(state, 'strategy:relocate', 'drive', prefs.illumination < current - LIMITS.driveDeadband ? 'lower_bed' : 'floor_zone_01') ?? wait(WAIT_REST_MS);
    }
    return wait(WAIT_REST_MS);
  }

  /** The light a body wants against the light on its surface: the first drive, and the only one that interrupts a composition. */
  private lightDrive(state: WorldState, actor: AgentState, events: readonly WorldEvent[]): Plan | null {
    const prefs = effectivePreferences(actor.profile, { state, actorId: this.actorId, events }), deadband = LIMITS.driveDeadband, now = state.simulationTimeMs;
    const contest = this.contests.get('ceiling_light');
    if (Math.max(contest?.quietUntil ?? 0, this.lightRestUntil) > now || Math.abs(prefs.illumination - 0.5) <= deadband) return null;
    const perceived = perceivedLight(state, this.actorId, now);
    if (contest && contest.reversions >= 2) return this.settle('ceiling_light', contest, state, prefs, perceived, now);
    if (Math.abs(prefs.illumination - perceived) <= deadband) return null;
    // The switch is one place in a crowded corner. Somebody standing where this body would have to stand is not its failure and not its answer: counted, until it has lasted long enough to do without the switch.
    const switchAnchor = ANCHORS.find((item) => item.control === 'ceiling_light')!;
    if (!actorCanReach(state, this.actorId, switchAnchor.position)) {
      const way = planPath(state, this.actorId, switchAnchor.approachZones[0]);
      if (way.ok || way.reason === 'BUSY') this.lightRefusedMs = -1;
      else {
        this.lightRefusedMs = this.lightRefusedMs < 0 ? now : this.lightRefusedMs;
        if (now - this.lightRefusedMs >= LIGHT_LOCKOUT_MS) return this.withoutSwitch(state, actor, prefs, perceived, now);
      }
    } else this.lightRefusedMs = -1;
    return this.reach(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: prefs.illumination }, 'ceiling_light', 'illumination', 'drive');
  }

  /**
   * The light this body wants without the switch it cannot get to: its own
   * light if it wants more, the shade of the lower berth if it wants less,
   * and otherwise a rest. Either way the light is then left alone for a
   * while, as after any strategy, and the body gets on with the rest of its life.
   */
  private withoutSwitch(state: WorldState, actor: AgentState, prefs: Preferences, perceived: number, now: number): Plan | null {
    this.lightRefusedMs = -1;
    this.lightRestUntil = now + SETTLED_REST_MS;
    if (prefs.illumination > perceived + LIMITS.driveDeadband && actor.emitter < 0.05) {
      return { key: 'strategy:own-light', kind: 'drive', command: { action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: Math.min(1, prefs.illumination - perceived) } };
    }
    if (prefs.illumination < perceived - LIMITS.driveDeadband) {
      const shade = this.go(state, 'strategy:relocate', 'drive', 'lower_bed');
      if (shade) return shade;
    }
    this.lightRestUntil = now + LIGHT_LOCKOUT_MS;
    return { key: 'strategy:wait', kind: 'drive', command: { action: 'WAIT', waitSec: LIGHT_LOCKOUT_MS / 1000 } };
  }

  private drive(state: WorldState, actor: AgentState, events: readonly WorldEvent[]): Plan | null {
    const prefs = effectivePreferences(actor.profile, { state, actorId: this.actorId, events }), deadband = LIMITS.driveDeadband;
    const now = state.simulationTimeMs, origin = sampleActorPosition(state, this.actorId, now);
    // The visitor's body is known only through what it consents to share: whether it moves, and how loud the room is where they stand.
    const physical = this.host.getPhysical(HUMAN_ACTOR_ID);
    const visitorMoving = physical.status === 'enabled' && physical.movementBand !== 'still';
    const microphone = physical.status === 'enabled' && physical.mic.status === 'enabled' ? physical.mic.rms : 0;
    const heard = heardSounds(origin, now, events, false);
    const light = this.lightDrive(state, actor, events);
    if (light) return light;
    const others = Object.values(state.agents).filter((other) => other.present && other.actorId !== this.actorId);
    // Loudness where this body is: its own voice, everyone's voices, the short sounds still ringing, and the visitor's room.
    const noise = heard.filter((sound) => sound.by !== this.actorId && sound.ageSec * 1000 <= NOISE_MEMORY_MS).reduce((loudest, sound) => Math.max(loudest, sound.level), 0);
    const acoustic = Math.min(1, (actor.sound?.gain ?? 0) / LIMITS.soundGainMax + others.reduce((sum, other) => sum + (other.sound?.gain ?? 0) / LIMITS.soundGainMax, 0) + noise * 0.6 + microphone * 0.5);
    // A voice close by is noise to a quiet body, as any short sound is.
    const voice = others.filter((other) => (other.sound?.gain ?? 0) >= LIMITS.soundGainMax / 2)
      .map((other) => sampleActorPosition(state, other.actorId, now))
      .sort((a, b) => Math.hypot(a.x - origin.x, a.z - origin.z) - Math.hypot(b.x - origin.x, b.z - origin.z))[0];
    const bothered = noise > NOISE_LEVEL || (voice !== undefined && Math.hypot(voice.x - origin.x, voice.z - origin.z) < 1.2);
    if (prefs.acousticActivity < 0.35 && bothered && now - this.withdrewAtMs >= NOISE_REST_MS) {
      const source = noise > NOISE_LEVEL ? this.noiseSource(state, heard, now) : voice;
      const step = source ? this.withdrawFrom(state, actor, source) : null;
      if (step) return step;
    }
    const guest = this.guestDrive(state, others, prefs, now);
    if (guest) return guest;
    if (Math.abs(prefs.acousticActivity - 0.5) > deadband && now >= this.voiceRestUntil) {
      if (prefs.acousticActivity < acoustic - deadband && actor.sound) {
        // It lowered its voice because the room was loud: that is not undone on the next tick, while the noise it made itself is gone.
        this.voiceRestUntil = now + NOISE_REST_MS;
        return { key: 'acousticActivity', kind: 'drive', command: { action: 'STOP_SOUND', target: this.actorId } };
      }
      if (prefs.acousticActivity > acoustic + deadband) return { key: 'acousticActivity', kind: 'drive', command: { action: 'PLAY_SOUND', target: this.actorId, value: { preset: 'hum', gain: prefs.acousticActivity * LIMITS.soundGainMax, frequencyHz: 220, durationSec: 30 } } };
    }
    if (Math.abs(prefs.form - 0.5) > deadband) {
      const form = prefs.form < 0.35 ? 'compact' : prefs.form > 0.85 ? 'extended' : 'porous';
      // A body grows only as far as it can still get down from where it rests: never wider or taller than the ways out of its berth.
      const wanted = LIMITS.bodyScaleMin + (LIMITS.bodyScaleMax - LIMITS.bodyScaleMin) * prefs.form;
      const limit = exitLimits(actor.zoneId), unit = computeExtents(this.actorId, 1, form);
      const scale = Math.min(wanted, Math.floor(Math.min(limit.radius / footprintRadius(unit), limit.height / unit.y) * 1000) / 1000);
      if (Math.abs(actor.body.scale - scale) > deadband) return { key: 'form', kind: 'drive', command: { action: 'RESIZE_BODY', value: scale } };
      if (actor.body.form !== form) return { key: 'form', kind: 'drive', command: { action: 'RECONFIGURE_BODY', value: form } };
    }
    const storage = this.storagePlan(state, prefs, now);
    if (storage) return storage;
    if (prefs.stability > 0.75) return null;
    const points: Vec3[] = [state.human.position, ...others.map((other) => sampleActorPosition(state, other.actorId, state.simulationTimeMs))];
    const visitor = Math.hypot(origin.x - state.human.position.x, origin.z - state.human.position.z);
    const nearest = Math.min(...points.map((point) => Math.hypot(origin.x - point.x, origin.z - point.z)));
    const withdraw = prefs.space > 0.5 + deadband || prefs.density < 0.5 - deadband || prefs.contact < 0.5 - deadband;
    const approach = prefs.contact > 0.5 + deadband || prefs.density > 0.5 + deadband || prefs.space < 0.5 - deadband;
    // A visitor who moves is more of a presence: felt from further off, kept further off.
    if ((withdraw && (nearest < 1 || (visitorMoving && visitor < 1.2))) || (approach && nearest > (visitorMoving ? 0.8 : 0.5))) {
      const candidates = ZONES.filter((zone) => zone.id !== actor.zoneId).map((zone) => ({ zone, distance: Math.min(...points.map((point) => Math.hypot((zone.rect.x[0] + zone.rect.x[1]) / 2 - point.x, (zone.rect.z[0] + zone.rect.z[1]) / 2 - point.z))) })).sort((a, b) => withdraw ? b.distance - a.distance : a.distance - b.distance);
      for (const candidate of candidates) {
        if (withdraw ? candidate.distance <= nearest + deadband : candidate.distance >= nearest - deadband) continue;
        const step = this.go(state, withdraw ? 'seek-space' : 'contact', 'drive', candidate.zone.id);
        if (step) return step;
      }
    }
    if (prefs.novelty > 0.5 + deadband && Object.values(state.props).filter((prop) => prop.ownerId === this.actorId).length < 1 && Object.keys(state.props).length < LIMITS.looseProps && listPropSpots(state, actor.zoneId, 0.06).some((point) => actorCanReach(state, this.actorId, point))) return { key: 'novelty', kind: 'drive', command: { action: 'PLACE_OBJECT', target: actor.zoneId, value: { kind: 'token' } } };
    return null;
  }

  /** Where the loudest recent sound somebody else made came from, if that body is still here. */
  private noiseSource(state: WorldState, heard: readonly { by: string; level: number; ageSec: number }[], now: number): Vec3 | null {
    const loudest = heard.filter((sound) => sound.by !== this.actorId && sound.ageSec * 1000 <= NOISE_MEMORY_MS).sort((a, b) => b.level - a.level)[0];
    if (!loudest) return null;
    // The visitor's sounds come from where the visitor stands.
    if (loudest.by === HUMAN_ACTOR_ID) return { ...state.human.position };
    const source = state.agents[loudest.by];
    return source?.present ? sampleActorPosition(state, source.actorId, now) : null;
  }

  /** A step to a zone further from `source` than this body is now. */
  private withdrawFrom(state: WorldState, actor: AgentState, source: Vec3): Plan | null {
    const here = Math.hypot(actor.position.x - source.x, actor.position.z - source.z);
    const candidates = ZONES.filter((zone) => zone.id !== actor.zoneId && zone.kind === 'floor').map((zone) => ({ zone, distance: Math.hypot((zone.rect.x[0] + zone.rect.x[1]) / 2 - source.x, (zone.rect.z[0] + zone.rect.z[1]) / 2 - source.z) - here })).filter((candidate) => candidate.distance > LIMITS.driveDeadband).sort((a, b) => b.distance - a.distance);
    for (const candidate of candidates) {
      const step = this.go(state, 'sound-withdraw', 'drive', candidate.zone.id);
      if (step) return step;
    }
    return null;
  }
}
