import { ZONES, rectContains, zoneById } from '../environment/room-layout.js';
import { listAffordances } from '../simulation/apply-action.js';
import { sampleActorPosition } from '../simulation/advance.js';
import { bunkSensations } from '../simulation/sensations.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../simulation/types.js';
import type { ActorId, AgentObservation, ExperienceMode, FreqBand, HeardSound, ObservationChange, ObservationOther, PhysicalFeatures, Vec3, WorldEvent, WorldState } from '../simulation/types.js';

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * The short sounds a body at `position` still hears: every accepted
 * `ACOUSTIC_EVENT` within the hearing window, quieter with distance, newest
 * last. A spatially fine sense also knows how far each one was.
 */
export function heardSounds(position: Vec3, now: number, events: readonly WorldEvent[] | undefined, fine: boolean): HeardSound[] {
  const heard: HeardSound[] = [];
  for (let index = (events?.length ?? 0) - 1; index >= 0 && heard.length < LIMITS.heard; index -= 1) {
    const event = events![index], ageMs = now - event.simulationTimeMs;
    if (ageMs > LIMITS.hearingSec * 1000) break;
    if (event.action !== 'ACOUSTIC_EVENT' || event.status !== 'accepted' || ageMs < 0) continue;
    const value = event.value as { by?: string; level?: number; position?: Vec3 } | undefined;
    if (!value?.position || typeof value.level !== 'number') continue;
    const distance = Math.hypot(value.position.x - position.x, value.position.y - position.y, value.position.z - position.z);
    heard.unshift({
      kind: event.target ?? 'sound', by: value.by ?? event.actorId, level: round3(value.level / (1 + distance)),
      ...(fine ? { distanceM: round3(distance) } : {}), ageSec: Math.round(ageMs) / 1000, seq: event.seq, causeSeq: event.causeSeq ?? event.seq,
    });
  }
  return heard;
}

/** How far an inhabitant's emitter reaches onto someone else's surface, in metres. */
export const EMITTER_REACH_M = 2;

/**
 * Light on an inhabitant's surface: the shared lamp, its own emitter and the
 * emitters of everyone else present, each fading with distance. A pool of
 * light dedicated to another lands on that surface and is sensed there.
 */
export function perceivedLight(state: WorldState, actorId: ActorId, now: number): number {
  const actor = state.agents[actorId];
  if (!actor) return Math.min(1, Math.max(0, state.controls.ceiling_light));
  const position = sampleActorPosition(state, actorId, now);
  let light = Math.max(state.controls.ceiling_light, actor.emitter);
  for (const other of Object.values(state.agents)) {
    if (!other.present || other.actorId === actorId || other.emitter <= light) continue;
    const point = sampleActorPosition(state, other.actorId, now);
    light = Math.max(light, other.emitter * Math.max(0, 1 - Math.hypot(point.x - position.x, point.z - position.z) / EMITTER_REACH_M));
  }
  // The lower berth lies under the upper one: less of the lamp's light reaches it.
  return actor.zoneId === 'lower_bed' ? Math.round(light * 0.6 * 1000) / 1000 : light;
}

export interface ObservationOptions {
  physical: PhysicalFeatures;
  mode?: ExperienceMode;
  events?: readonly WorldEvent[];
  sinceSeq?: number;
}

export function buildObservation(state: WorldState, actorId: ActorId, options: ObservationOptions): AgentObservation {
  const agent = state.agents[actorId];
  if (!agent?.present) throw new Error(`Cannot observe absent actor: ${actorId}`);
  const now = state.simulationTimeMs, position = sampleActorPosition(state, actorId, now), spatial = agent.perception === 'spatial-fine', spectral = agent.perception === 'spectral-fine';
  const band = (frequency: number): FreqBand => frequency < 250 ? 'low' : frequency < 700 ? 'mid' : 'high';
  const zone = (id: string, distance: number): string => spectral ? id === agent.zoneId && zoneById(id)?.kind === 'surface' ? 'same-surface' : distance <= 0.8 ? 'near' : 'far' : id;
  const others: ObservationOther[] = Object.values(state.agents).filter((other) => other.present && other.actorId !== actorId).map((other) => {
    const point = sampleActorPosition(state, other.actorId, now), distance = Math.hypot(point.x - position.x, point.z - position.z);
    const sound = other.sound && other.sound.endsAtMs > now ? other.sound : null;
    return { actorId: other.actorId, kind: other.kind, zone: zone(other.zoneId, distance), ...(spatial ? { distanceM: distance } : {}), bodyScale: other.body.scale, bodyForm: other.body.form, sound: sound?.preset ?? null, soundBand: !spatial && sound ? band(sound.frequencyHz) : null, emitter: spatial ? other.emitter > 0 : other.emitter, moving: other.motion !== null };
  });
  const distance = Math.hypot(state.human.position.x - position.x, state.human.position.z - position.z);
  others.push({ actorId: HUMAN_ACTOR_ID, kind: 'human', zone: state.human.zoneId === null ? 'unknown' : zone(state.human.zoneId, distance), ...(spatial ? { distanceM: distance } : {}), bodyScale: 1, bodyForm: 'compact', sound: null, soundBand: null, emitter: spatial ? false : 0, moving: options.physical.status === 'enabled' && options.physical.movementBand !== 'still' });
  const changes: ObservationChange[] = [];
  for (const event of options.events ?? []) {
    if (event.status !== 'accepted' || event.actorId === actorId || event.seq <= (options.sinceSeq ?? -1) || event.simulationTimeMs > now) continue;
    for (const change of event.changes) if (change.kind === 'control') changes.push({ seq: event.seq, by: event.actorId, target: change.target, before: change.before, after: change.after, agoSec: (now - event.simulationTimeMs) / 1000 });
  }
  const sensations = bunkSensations(state, agent.zoneId, now, options.events);
  const heard = heardSounds(position, now, options.events, spatial);
  // A body that has raised its voice at this one is sensed for as long as its call can still be heard.
  const waiting = [...new Set((options.events ?? []).filter((event) => event.status === 'accepted' && event.addressee === actorId && event.simulationTimeMs <= now && now - event.simulationTimeMs <= LIMITS.hearingSec * 1000).map((event) => event.actorId))];
  return {
    actorId, revision: state.revision, simTimeSec: now / 1000, mode: options.mode ?? 'C',
    self: { zone: agent.zoneId, scale: agent.body.scale, form: agent.body.form, emitter: agent.emitter, sound: agent.sound ? { preset: agent.sound.preset, gain: agent.sound.gain, frequencyHz: agent.sound.frequencyHz } : null, moving: agent.motion !== null, reservedZone: agent.reservation },
    profile: { preferences: { ...agent.profile.preferences }, rules: structuredClone(agent.profile.rules), composition: structuredClone(agent.profile.composition), memory: agent.profile.memory.map((note) => note.text) },
    world: {
      ceilingLight: spatial ? Math.round(state.controls.ceiling_light * 4) / 4 : state.controls.ceiling_light, curtain: state.controls.curtain, window: state.controls.window, door: state.controls.door,
      laptop: { lid: state.controls.laptop_lid, screen: state.controls.laptop_screen }, localEmitters: Object.values(state.agents).filter((other) => other.present && other.emitter > 0).length, looseProps: Object.keys(state.props).length,
      storage: { wardrobe: state.controls.wardrobe, drawer_a: state.controls.drawer_a, drawer_b: state.controls.drawer_b },
      props: Object.values(state.props).map((prop) => ({
        id: prop.id, by: prop.ownerId,
        zone: ZONES.find((zone) => rectContains(zone.rect, prop.position.x, prop.position.z) && Math.abs(zone.y - prop.position.y) < 0.06)?.id ?? 'floor',
      })),
    },
    others, visitorsPresent: others.filter((other) => other.kind === 'visitor').length, changes: changes.slice(-12),
    ...(sensations ? { sensations } : {}),
    ...(heard.length ? { heard } : {}),
    waiting,
    dedications: Object.values(state.agents).filter((other) => other.present && other.actorId !== actorId && other.profile.composition?.audience === actorId).map((other) => {
      const composition = other.profile.composition!, at = options.events?.find((event) => event.seq === composition.seq)?.simulationTimeMs ?? 0;
      return { from: other.actorId, summary: [composition.spatial?.principle, composition.light?.principle, composition.acoustic?.principle].filter(Boolean).join(', '), agoSec: Math.max(0, now - at) / 1000 };
    }),
    leaveRequestedBy: agent.leaveRequestedBy, affordances: listAffordances(state, actorId),
    recentOutcomes: agent.recentOutcomes.slice(-LIMITS.recentOutcomes).map((outcome) => ({ action: outcome.action, status: outcome.status, ...(outcome.reasonCode ? { reason: outcome.reasonCode } : {}), layer: outcome.layer, agoSec: Math.max(0, now - outcome.simulationTimeMs) / 1000 })), physical: structuredClone(options.physical),
  };
}

export function stripPhysical(observation: AgentObservation): AgentObservation {
  return { ...observation, physical: { status: 'disabled', reason: 'Physical aggregates are excluded from cognitive event records.' } };
}
