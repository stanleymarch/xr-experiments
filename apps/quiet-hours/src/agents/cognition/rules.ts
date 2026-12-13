import { sampleActorPosition } from '../../simulation/advance.js';
import { HUMAN_ACTOR_ID } from '../../simulation/types.js';
import type { ActorId, AgentProfile, Preferences, Rule, RuleActor, WorldEvent, WorldState } from '../../simulation/types.js';

export interface RuleContext {
  state: WorldState;
  actorId: ActorId;
  /** Event timestamps supply dedication ages; control history is authoritative. */
  events?: readonly WorldEvent[];
}

export function evaluateRule(rule: Pick<Rule, 'when'>, ctx: RuleContext): boolean {
  const { state, actorId } = ctx, now = state.simulationTimeMs, condition = rule.when;
  const matches = (id: string, selector: RuleActor): boolean => id !== actorId && (selector === 'any' || (selector === 'human' ? id === HUMAN_ACTOR_ID : selector === 'visitor' ? state.agents[id]?.kind === 'visitor' : id !== HUMAN_ACTOR_ID));
  const others = Object.values(state.agents).filter((actor) => actor.present && actor.actorId !== actorId);
  switch (condition.kind) {
    case 'always': return true;
    case 'ceilingLightBelow': return state.controls.ceiling_light < condition.value;
    case 'ceilingLightAbove': return state.controls.ceiling_light > condition.value;
    case 'changedBy': return state.controlHistory.some((change) => matches(change.actorId, condition.actor) && (condition.target === 'any' || change.target === condition.target) && change.simulationTimeMs <= now && now - change.simulationTimeMs <= condition.withinSec * 1000);
    case 'actorPresent': return matches(HUMAN_ACTOR_ID, condition.actor) || others.some((actor) => matches(actor.actorId, condition.actor));
    case 'actorNear': {
      const self = sampleActorPosition(state, actorId, now);
      const points = [...others.filter((actor) => matches(actor.actorId, condition.actor)).map((actor) => sampleActorPosition(state, actor.actorId, now)), ...(matches(HUMAN_ACTOR_ID, condition.actor) ? [state.human.position] : [])];
      return points.some((point) => Math.hypot(point.x - self.x, point.z - self.z) <= condition.distanceM);
    }
    case 'soundActive': return Object.values(state.agents).some((actor) => actor.present && actor.sound && actor.sound.endsAtMs > now && actor.sound.gain > 0 && (condition.actor === 'any' || (condition.actor === 'self' ? actor.actorId === actorId : actor.actorId !== actorId)));
    case 'compositionDedicated': return others.some((actor) => {
      const composition = actor.profile.composition;
      if (composition?.audience !== actorId) return false;
      const at = ctx.events?.find((event) => event.seq === composition.seq)?.simulationTimeMs ?? 0;
      return at <= now && now - at <= condition.withinSec * 1000;
    });
    // A short sound made by someone else within the window: heard from the log, not from intent.
    case 'soundHeard': return (ctx.events ?? []).some((event) => event.action === 'ACOUSTIC_EVENT' && event.status === 'accepted' && matches(event.actorId, condition.actor) && event.simulationTimeMs <= now && now - event.simulationTimeMs <= condition.withinSec * 1000);
  }
}

export function effectivePreferences(profile: AgentProfile, ctx: RuleContext): Preferences {
  const effective = { ...profile.preferences };
  for (const rule of profile.rules) if (evaluateRule(rule, ctx)) Object.assign(effective, rule.then.preferences);
  return effective;
}

/** Each rule can invite once while its condition remains continuously true. */
export class RuleActivationEdges {
  private active = new Set<string>();
  poll(profile: AgentProfile, ctx: RuleContext): string[] {
    const next = new Set<string>(), invitations: string[] = [];
    for (const rule of profile.rules) {
      if (!evaluateRule(rule, ctx)) continue;
      next.add(rule.id);
      if (rule.then.invite && !this.active.has(rule.id)) invitations.push(rule.id);
    }
    this.active = next;
    return invitations;
  }
}
