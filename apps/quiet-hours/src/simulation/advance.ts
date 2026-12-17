import type { ActorId, AgentState, Vec3, WorldEvent, WorldState } from './types.js';
import { LIMITS, OUTSIDE_ZONE_ID } from './types.js';
import { exitCascadeChanges, newDerivedEvent } from './state.js';
import { createMotion, planRoute, sampleMotion } from './spatial.js';
import { arrivalSpecs, consequenceEvents } from './consequences.js';

export function sampleActorPosition(state: WorldState, actorId: ActorId, simulationTimeMs: number): Vec3 {
  const actor = state.agents[actorId];
  if (!actor) throw new Error(`Unknown actor: ${actorId}`);
  return actor.motion ? sampleMotion(actor.motion, simulationTimeMs) : { ...actor.position };
}
interface Due { time: number; actorId: string; kind: 'arrival' | 'sound' | 'exit' | 'entry' }
function continueExit(state: WorldState, actor: AgentState, time: number): WorldEvent | null {
  if (actor.kind !== 'visitor' || !actor.exiting || actor.motion || actor.zoneId !== 'entrance_zone' || state.controls.door < LIMITS.doorOpenThreshold) return null;
  const plan = planRoute(state, actor, OUTSIDE_ZONE_ID, true);
  if (!plan.ok) return null;
  const motion = createMotion(plan, time, state.nextSeq, 'LEAVE', OUTSIDE_ZONE_ID);
  return newDerivedEvent(state, actor.actorId, 'LEAVE', time, [{ kind: 'actorMotion', actorId: actor.actorId, motion }]);
}

/**
 * A guest waiting outside for the inviter to make room comes in by itself
 * once the door stands open, nobody is under way and there is a place to
 * stand: the counterpart of a guest on its way out.
 */
function continueEntry(state: WorldState, actor: AgentState, time: number): WorldEvent | null {
  if (actor.kind !== 'visitor' || actor.exiting || actor.motion || actor.zoneId !== OUTSIDE_ZONE_ID || state.controls.door < LIMITS.doorOpenThreshold) return null;
  const plan = planRoute(state, actor, 'entrance_zone', false);
  if (!plan.ok) return null;
  const motion = createMotion(plan, time, state.nextSeq, 'INVITE_VISITOR', 'entrance_zone');
  return newDerivedEvent(state, actor.actorId, 'MOVE', time, [{ kind: 'actorMotion', actorId: actor.actorId, motion }]);
}

/**
 * Clock-derived arrivals and expiries are stamped at their actual end times,
 * never at the later tick that happens to notice them. Replay only moves the
 * clock: it applies the recorded derived events, not fresh geometry checks.
 */
export function advanceWorld(state: WorldState, simulationTimeMs: number, options: { derive?: boolean; onDerived?: (event: WorldEvent) => void } = {}): void {
  if (!Number.isFinite(simulationTimeMs) || simulationTimeMs < state.simulationTimeMs) return;
  state.simulationTimeMs = simulationTimeMs;
  if (options.derive === false) return;
  const due: Due[] = [];
  for (const actor of Object.values(state.agents)) {
    if (!actor.present) continue;
    if (actor.motion) {
      const time = actor.motion.startTimeMs + actor.motion.durationMs;
      if (time <= simulationTimeMs) due.push({ time, actorId: actor.actorId, kind: 'arrival' });
    }
    if (actor.sound && actor.sound.endsAtMs <= simulationTimeMs) due.push({ time: actor.sound.endsAtMs, actorId: actor.actorId, kind: 'sound' });
    if (actor.exiting && !actor.motion && actor.zoneId === 'entrance_zone') due.push({ time: simulationTimeMs, actorId: actor.actorId, kind: 'exit' });
    if (actor.kind === 'visitor' && !actor.exiting && !actor.motion && actor.zoneId === OUTSIDE_ZONE_ID) due.push({ time: simulationTimeMs, actorId: actor.actorId, kind: 'entry' });
  }
  // New exit legs may also finish within this tick. Insert them into the same
  // chronological queue so a large deterministic time step completes chains.
  while (due.length) {
    due.sort((a, b) => a.time - b.time || a.actorId.localeCompare(b.actorId) || a.kind.localeCompare(b.kind));
    const item = due.shift()!, actor = state.agents[item.actorId];
    if (!actor) continue;
    if (item.kind === 'sound') {
      if (!actor.sound || actor.sound.endsAtMs > item.time) continue;
      const event = newDerivedEvent(state, actor.actorId, 'STOP_SOUND', item.time, [{ kind: 'actorSound', actorId: actor.actorId, sound: null }], actor.actorId);
      options.onDerived?.(event);
    } else if (item.kind === 'arrival') {
      const motion = actor.motion;
      if (!motion || motion.startTimeMs + motion.durationMs > item.time) continue;
      if (motion.reservedZone === OUTSIDE_ZONE_ID && actor.kind === 'visitor') {
        const event = newDerivedEvent(state, actor.actorId, 'LEAVE', item.time, exitCascadeChanges(state, actor.actorId, actor.zoneId, motion.to), undefined, { seq: motion.eventSeq });
        options.onDerived?.(event);
        continue;
      }
      const event = newDerivedEvent(state, actor.actorId, actor.exiting ? 'LEAVE' : motion.kind, item.time, [
        { kind: 'actorZone', actorId: actor.actorId, before: actor.zoneId, after: motion.reservedZone, position: motion.to },
        { kind: 'actorMotion', actorId: actor.actorId, motion: null },
      ], undefined, { seq: motion.eventSeq });
      options.onDerived?.(event);
      // A body arriving is heard in the room, and felt on the frame when it settles on a berth.
      for (const consequence of consequenceEvents(state, event, arrivalSpecs(actor.actorId, motion.to, motion.reservedZone, motion.kind))) options.onDerived?.(consequence);
      if (actor.exiting && actor.kind === 'visitor' && actor.zoneId === 'entrance_zone') due.push({ time: item.time, actorId: actor.actorId, kind: 'exit' });
    } else if (item.kind === 'entry') {
      const entry = continueEntry(state, actor, item.time);
      if (entry) {
        options.onDerived?.(entry);
        const end = actor.motion!.startTimeMs + actor.motion!.durationMs;
        if (end <= simulationTimeMs) due.push({ time: end, actorId: actor.actorId, kind: 'arrival' });
      }
    } else {
      const exit = continueExit(state, actor, item.time);
      if (exit) {
        options.onDerived?.(exit);
        const end = actor.motion!.startTimeMs + actor.motion!.durationMs;
        if (end <= simulationTimeMs) due.push({ time: end, actorId: actor.actorId, kind: 'arrival' });
      }
    }
  }
}
