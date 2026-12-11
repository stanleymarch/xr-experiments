import { ANCHORS, ZONES, zoneById } from '../../environment/room-layout.js';
import { sampleActorPosition } from '../../simulation/advance.js';
import { actorCanReach, isValidPropPosition, listPropSpots, planPath } from '../../simulation/spatial.js';
import { LIMITS } from '../../simulation/types.js';
import type { ActionCommand, ActorId, AgentState, Composition, IntentionKind, Vec3, WorldEvent, WorldState } from '../../simulation/types.js';
import type { AgentHost, BehaviourLogEntry, SalientReason } from '../../runtime/contracts.js';
import { effectivePreferences, RuleActivationEdges } from '../cognition/rules.js';
import { perceivedLight } from '../observation.js';

interface Plan { key: string; kind: IntentionKind; command: ActionCommand; channel?: 'light' | 'sound' | 'spatial'; propId?: string }
interface Active { key: string; kind: IntentionKind; failures: number }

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

  constructor(private readonly actorId: ActorId, private readonly host: AgentHost, private readonly report: (entry: BehaviourLogEntry) => void, private readonly wake: (id: ActorId, reason: SalientReason) => void) {}

  tick(now: number, events: readonly WorldEvent[]): void {
    const state = this.host.getState(), actor = state.agents[this.actorId];
    if (!actor?.present) return;
    for (let index = events.length - 1; index >= 0 && events[index].seq > this.lastEventSeq; index -= 1) {
      const event = events[index];
      if (event.actorId === this.actorId || event.status !== 'accepted') continue;
      for (const change of event.changes) if (change.kind === 'actorSound' && change.sound && change.sound.gain > 0) this.heardAtMs = Math.max(this.heardAtMs, change.sound.startedAtMs);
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
    if (actor.kind === 'visitor' && actor.leaveRequestedBy !== null && !actor.exiting) {
      plan = { key: 'leave-requested', kind: 'recovery', command: state.controls.door < LIMITS.doorOpenThreshold && actor.zoneId === 'entrance_zone' ? { action: 'SET_DOOR', target: 'door', value: 1 } : { action: 'LEAVE' } };
    } else if (actor.profile.inviteIntent && !this.blockedInvite) plan = this.invite(state, actor, 'invite', 'profile');
    else if (this.ruleInvites.length) plan = this.invite(state, actor, 'rule', this.ruleInvites[0]);
    else if (this.compositionSound && actor.sound && !composition?.acoustic) plan = { key: 'sound-release', kind: 'composition', command: { action: 'STOP_SOUND', target: this.actorId }, channel: 'sound' };
    else if (composition) plan = this.compose(state, actor, composition, now);
    if (!plan && !composition) plan = this.drive(state, actor, events);
    if (!plan || (this.blocked.get(plan.key) ?? -Infinity) > now) return;
    if (!this.active || this.active.key !== plan.key) this.active = { key: plan.key, kind: plan.kind, failures: 0 };
    const motive = `${plan.kind}:${plan.key}`;
    this.lastCommandMs = now;
    const result = this.host.submit(this.actorId, plan.command, { motive });
    this.report({ seq: result.event.seq, simulationTimeMs: result.event.simulationTimeMs, actorId: this.actorId, intention: plan.key, action: plan.command.action, status: result.status, ...(result.event.reasonCode ? { reason: result.event.reasonCode } : {}), motive });
    if (result.status === 'rejected') {
      if (result.event.reasonCode === 'RATE_LIMITED') { this.blocked.set(plan.key, now + 8000); return; }
      // Somebody else in transit in the narrow room is a momentary condition,
      // not the answer to an invitation: wait, then ask again.
      if (result.event.reasonCode === 'BUSY' && (plan.kind === 'invite' || plan.kind === 'rule')) { this.blocked.set(plan.key, now + 8000); return; }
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
    if (plan.channel === 'light' && plan.command.action !== 'MOVE') this.lastLightMs = now;
    if (plan.channel === 'sound' && plan.command.action !== 'MOVE') {
      this.lastSoundMs = now;
      this.compositionSound = plan.command.action !== 'STOP_SOUND';
      if (composition?.acoustic?.principle === 'call-response' && plan.command.action === 'PLAY_SOUND') this.callAnswered = this.heardAtMs;
    }
    if (plan.command.action === 'PLACE_OBJECT' && plan.kind === 'composition') for (const change of result.event.changes) if (change.kind === 'propAdd') this.spatialProps.push(change.prop.id);
    if (plan.propId && plan.command.action === 'MOVE_OBJECT') this.arranged.add(plan.propId);
    if (plan.command.action !== 'MOVE') this.active = null;
  }

  private move(state: WorldState, target: string): ActionCommand | null {
    const actor = state.agents[this.actorId];
    if (actor.zoneId === target) return null;
    return planPath(state, this.actorId, target).ok ? { action: 'MOVE', target } : null;
  }

  private control(state: WorldState, command: ActionCommand, target: string): ActionCommand | null {
    const anchor = ANCHORS.find((item) => item.control === target)!;
    if (actorCanReach(state, this.actorId, anchor.position)) return command;
    for (const zone of anchor.approachZones) {
      const move = this.move(state, zone);
      if (move) return move;
    }
    return null;
  }

  private invite(state: WorldState, actor: AgentState, kind: 'invite' | 'rule', id: string): Plan | null {
    const key = `invite:${id}`;
    if (actor.zoneId !== 'entrance_zone') {
      // An invitation that cannot even start is still the inviter's own outcome:
      // the refused move (no room by the door, a blocked way) is logged and
      // reaches its next observation instead of vanishing without a trace.
      return { key, kind, command: this.move(state, 'entrance_zone') ?? { action: 'MOVE', target: 'entrance_zone' } };
    }
    const command: ActionCommand = state.controls.door < LIMITS.doorOpenThreshold ? { action: 'SET_DOOR', target: 'door', value: 1 } : { action: 'INVITE_VISITOR' };
    return { key, kind, command };
  }

  private compose(state: WorldState, actor: AgentState, composition: Composition, now: number): Plan | null {
    const key = composition.id, audience = composition.audience === 'self' ? null : state.agents[composition.audience];
    if (composition.acoustic && audience?.present) {
      const a = sampleActorPosition(state, this.actorId, now), b = sampleActorPosition(state, audience.actorId, now);
      if (Math.hypot(a.x - b.x, a.z - b.z) > 1) {
        const command = this.move(state, audience.zoneId);
        if (command) return { key, kind: 'composition', command };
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
        let command: ActionCommand | null = light.target === 'ceiling_light' ? { action: 'SET_LIGHT', target: 'ceiling_light', value } : { action: 'SET_LOCAL_LIGHT', target: light.target, value };
        if (light.target !== 'own_emitter') command = this.control(state, command, light.target);
        if (command) return { key, kind: 'composition', command, channel: 'light' };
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
      const command = this.move(state, target);
      if (command) return { key, kind: 'composition', command, channel: 'spatial' };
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

  private drive(state: WorldState, actor: AgentState, events: readonly WorldEvent[]): Plan | null {
    const prefs = effectivePreferences(actor.profile, { state, actorId: this.actorId, events }), deadband = LIMITS.driveDeadband;
    const perceived = perceivedLight(state, this.actorId, state.simulationTimeMs), illumination = prefs.illumination;
    if (Math.abs(illumination - 0.5) > deadband && Math.abs(illumination - perceived) > deadband) {
      const command = this.control(state, { action: 'SET_LIGHT', target: 'ceiling_light', value: illumination }, 'ceiling_light');
      if (command) return { key: 'illumination', kind: 'drive', command };
    }
    const others = Object.values(state.agents).filter((other) => other.present && other.actorId !== this.actorId);
    const acoustic = Math.min(1, (actor.sound?.gain ?? 0) / LIMITS.soundGainMax + others.reduce((sum, other) => sum + (other.sound?.gain ?? 0) / LIMITS.soundGainMax, 0));
    if (Math.abs(prefs.acousticActivity - 0.5) > deadband && Math.abs(prefs.acousticActivity - acoustic) > deadband) {
      if (prefs.acousticActivity < acoustic && actor.sound) return { key: 'acousticActivity', kind: 'drive', command: { action: 'STOP_SOUND', target: this.actorId } };
      if (prefs.acousticActivity > acoustic) return { key: 'acousticActivity', kind: 'drive', command: { action: 'PLAY_SOUND', target: this.actorId, value: { preset: 'hum', gain: prefs.acousticActivity * LIMITS.soundGainMax, frequencyHz: 220, durationSec: 30 } } };
    }
    if (Math.abs(prefs.form - 0.5) > deadband) {
      const scale = LIMITS.bodyScaleMin + (LIMITS.bodyScaleMax - LIMITS.bodyScaleMin) * prefs.form;
      if (Math.abs(actor.body.scale - scale) > deadband) return { key: 'form', kind: 'drive', command: { action: 'RESIZE_BODY', value: scale } };
      const form = prefs.form < 0.35 ? 'compact' : prefs.form > 0.65 ? 'extended' : 'porous';
      if (actor.body.form !== form) return { key: 'form', kind: 'drive', command: { action: 'RECONFIGURE_BODY', value: form } };
    }
    if (prefs.stability > 0.75) return null;
    const origin = sampleActorPosition(state, this.actorId, state.simulationTimeMs);
    const points: Vec3[] = [state.human.position, ...others.map((other) => sampleActorPosition(state, other.actorId, state.simulationTimeMs))];
    const nearest = Math.min(...points.map((point) => Math.hypot(origin.x - point.x, origin.z - point.z)));
    const withdraw = prefs.space > 0.5 + deadband || prefs.density < 0.5 - deadband || prefs.contact < 0.5 - deadband;
    const approach = prefs.contact > 0.5 + deadband || prefs.density > 0.5 + deadband || prefs.space < 0.5 - deadband;
    if ((withdraw && nearest < 1) || (approach && nearest > 0.5)) {
      const candidates = ZONES.filter((zone) => zone.id !== actor.zoneId).map((zone) => ({ zone, distance: Math.min(...points.map((point) => Math.hypot((zone.rect.x[0] + zone.rect.x[1]) / 2 - point.x, (zone.rect.z[0] + zone.rect.z[1]) / 2 - point.z))) })).sort((a, b) => withdraw ? b.distance - a.distance : a.distance - b.distance);
      for (const candidate of candidates) {
        if (withdraw ? candidate.distance <= nearest + deadband : candidate.distance >= nearest - deadband) continue;
        const command = this.move(state, candidate.zone.id);
        if (command) return { key: withdraw ? 'seek-space' : 'contact', kind: 'drive', command };
      }
    }
    if (prefs.novelty > 0.5 + deadband && Object.values(state.props).filter((prop) => prop.ownerId === this.actorId).length < 1 && Object.keys(state.props).length < LIMITS.looseProps && listPropSpots(state, actor.zoneId, 0.06).some((point) => actorCanReach(state, this.actorId, point))) return { key: 'novelty', kind: 'drive', command: { action: 'PLACE_OBJECT', target: actor.zoneId, value: { kind: 'token' } } };
    return null;
  }
}
