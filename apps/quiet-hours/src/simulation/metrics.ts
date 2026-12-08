import type { Change, SessionMetrics, WorldEvent } from './types.js';
import { HUMAN_ACTOR_ID, LIMITS } from './types.js';

/** Counts operational events, not subjective conflict or comfort. */
export function computeMetrics(events: readonly WorldEvent[]): SessionMetrics {
  const metrics: SessionMetrics = {
    byLayer: { human: { accepted: 0, rejected: 0 }, behaviour: { accepted: 0, rejected: 0 }, cognitive: { accepted: 0, rejected: 0 }, system: { accepted: 0, rejected: 0 }, scripted: { accepted: 0, rejected: 0 }, replay: { accepted: 0, rejected: 0 } },
    humanOperations: 0, agentOperations: 0, rejections: 0, visitorsInvited: 0, lightEvents: 0, soundEvents: 0,
    cancelledChanges: 0, conflicts: 0, cognitiveRevisions: 0, preferenceChanges: 0, ruleChanges: 0,
    compositionsCreated: 0, compositionsByAudience: { self: 0, other: 0 }, behaviourByMotive: {},
  };
  const decisions = new Set<string>();
  const previous = new Map<string, { event: WorldEvent; change: Extract<Change, { kind: 'control' }> }>();
  for (const event of events) {
    if (event.derived) continue;
    metrics.byLayer[event.layer][event.status] += 1;
    if (event.layer === 'cognitive' && event.decisionId) decisions.add(event.decisionId);
    if (event.status === 'rejected') { metrics.rejections += 1; continue; }
    if (event.action !== 'WAIT') {
      if (event.layer === 'human') metrics.humanOperations += 1;
      else metrics.agentOperations += 1;
    }
    if (event.action === 'INVITE_VISITOR') metrics.visitorsInvited += 1;
    if (event.changes.some((change) => change.kind === 'actorEmitter' || change.kind === 'control' && (change.target === 'ceiling_light' || change.target === 'laptop_screen'))) metrics.lightEvents += 1;
    if (event.action === 'PLAY_SOUND' || event.action === 'MODULATE_SOUND' || event.action === 'STOP_SOUND') metrics.soundEvents += 1;
    if (event.layer === 'behaviour' && event.motive) {
      const motive = event.motive.split(':', 1)[0];
      metrics.behaviourByMotive[motive] = (metrics.behaviourByMotive[motive] ?? 0) + 1;
    }
    for (const change of event.changes) {
      if (change.kind === 'preference') metrics.preferenceChanges += 1;
      if (change.kind === 'rules') metrics.ruleChanges += 1;
      if (change.kind === 'composition' && change.after) {
        metrics.compositionsCreated += 1;
        metrics.compositionsByAudience[change.after.audience === 'self' ? 'self' : 'other'] += 1;
      }
      if (change.kind !== 'control') continue;
      const prior = previous.get(change.target), delta = change.after - change.before;
      if (prior && prior.event.actorId !== event.actorId && event.simulationTimeMs - prior.event.simulationTimeMs <= LIMITS.conflictWindowMs) {
        const priorDelta = prior.change.after - prior.change.before;
        const binaryFlip = (change.before === 0 || change.before === 1) && (change.after === 0 || change.after === 1) && change.before !== change.after && change.after === prior.change.before;
        if (delta * priorDelta < 0 && (Math.abs(delta) + 1e-8 >= LIMITS.conflictMagnitude || binaryFlip)) metrics.conflicts += 1;
        if (Math.abs(change.after - prior.change.before) <= 0.05 + 1e-8) metrics.cancelledChanges += 1;
      }
      previous.set(change.target, { event, change });
    }
  }
  metrics.cognitiveRevisions = decisions.size;
  return metrics;
}
