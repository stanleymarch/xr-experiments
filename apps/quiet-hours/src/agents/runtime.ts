import { LIMITS, HUMAN_ACTOR_ID } from '../simulation/types.js';
import type { ActorId, AgentObservation, CognitiveRevision, GenerationResult, Sensation, WorldEvent } from '../simulation/types.js';
import type { AgentRuntime, AgentRuntimeOptions, BehaviourLogEntry, DecisionLogEntry, SalientReason } from '../runtime/contracts.js';
import { BehaviourController, TurnTaking } from './behaviour/controller.js';
import { parseRevision } from './cognition/parse.js';
import { proceduralRevision, proceduralStartMs, PROCEDURAL_INTERVAL_MS } from './cognition/procedural.js';
import { buildObservation, stripPhysical } from './observation.js';
import { buildMessages } from './prompt.js';

interface Flight { actorId: ActorId; epoch: number; controller: AbortController; startedMs: number; cancel?: () => void }

export function createAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  const { host, provider } = options;
  const procedural = options.mode === 'A' || provider === null;
  const intervalMs = Math.max(LIMITS.minCognitiveIntervalSec, options.minCognitiveIntervalSec ?? LIMITS.minCognitiveIntervalSec) * 1000;
  const remoteInterval = Math.max(LIMITS.remoteMinIntervalMs, options.remoteMinIntervalMs ?? LIMITS.remoteMinIntervalMs);
  const timeoutMs = options.inferenceTimeoutMs ?? LIMITS.inferenceTimeoutMs;
  let running = false, paused = false, disposed = false, epoch = 0, flight: Flight | null = null;
  let lastBehaviourMs = -Infinity, lastRemoteMs = -Infinity, cohabitationMs = host.getState().simulationTimeMs;
  /** The visitor's movement band as last seen; a change of it is something a mind looks at again. */
  let physicalBand: string | null = null;
  let providerReady = provider?.getStatus().state === 'ready';
  const due = new Map<string, number>(), lastTurn = new Map<string, number>(), lastWake = new Map<string, number>(), lastObserved = new Map<string, number>();
  const controllers = new Map<string, BehaviourController>(), malformedRich = new Map<string, number>(), reducedActors = new Set<string>();
  const turns = new TurnTaking();
  const events: WorldEvent[] = [], decisions: DecisionLogEntry[] = [], behaviour: BehaviourLogEntry[] = [];
  let decisionCounter = 0;

  function logDecision(entry: DecisionLogEntry): void {
    decisions.unshift(entry);
    if (decisions.length > 200) decisions.length = 200;
    options.log?.(entry);
  }
  function logBehaviour(entry: BehaviourLogEntry): void {
    behaviour.unshift(entry);
    if (behaviour.length > 300) behaviour.length = 300;
    options.log?.(entry);
  }
  /** What the actor felt where it rested when it decided; carried only while a door change still fades. */
  const felt = (input: AgentObservation): { sensations?: Sensation[] } => (input.sensations ? { sensations: input.sensations } : {});
  function wake(actorId: ActorId, _reason: SalientReason): void {
    if (procedural) return;
    const state = host.getState(), now = state.simulationTimeMs;
    if (!state.agents[actorId]?.present || now - (lastWake.get(actorId) ?? -Infinity) < intervalMs || now - (lastTurn.get(actorId) ?? -Infinity) < intervalMs) return;
    lastWake.set(actorId, now);
    due.set(actorId, now);
  }
  function wakeAll(reason: SalientReason): void {
    for (const actor of Object.values(host.getState().agents)) if (actor.present) wake(actor.actorId, reason);
  }
  function cancel(): void {
    epoch += 1;
    const active = flight;
    flight = null;
    if (active) { active.controller.abort(); active.cancel?.(); }
  }
  function isCurrent(active: Flight): boolean {
    return flight === active && active.epoch === epoch && running && !paused && !disposed && host.getState().agents[active.actorId]?.present === true;
  }
  function observation(actorId: ActorId): AgentObservation {
    return buildObservation(host.getState(), actorId, { physical: host.getPhysical(actorId), mode: options.mode, events, sinceSeq: lastObserved.get(actorId) ?? -1 });
  }
  function finishRevision(actorId: ActorId, revision: CognitiveRevision, observationInput: AgentObservation, details: { raw?: string; modelId?: string; provider: string; inferenceMs: number; repairUsed: boolean; reduced: boolean }): string | null {
    const id = `cognition-${++decisionCounter}`, provenance = { provider: details.provider, modelId: details.modelId, inferenceMs: details.inferenceMs, repairUsed: details.repairUsed };
    const result = host.applyRevision(actorId, revision, { decisionId: id, provenance, raw: details.raw, note: revision.note, observation: stripPhysical(observationInput), baseRevision: observationInput.revision });
    if (result.status !== 'accepted') return result.reasonDetail ?? result.reasonCode ?? 'Revision rejected by the current world.';
    const decisionId = result.events[0]?.decisionId ?? id;
    const now = host.getState().simulationTimeMs;
    const waitSec = procedural ? PROCEDURAL_INTERVAL_MS / 1000 : Math.max(revision.waitSec, intervalMs / 1000);
    const wait = host.submit(actorId, { action: 'WAIT', waitSec }, { decisionId, provenance, raw: details.raw, note: revision.note, observation: stripPhysical(observationInput), baseRevision: observationInput.revision });
    due.set(actorId, now + waitSec * 1000);
    lastTurn.set(actorId, now);
    lastObserved.set(actorId, observationSeq.get(observationInput) ?? -1);
    reducedActors.delete(actorId);
    malformedRich.set(actorId, 0);
    logDecision({ id: decisionId, seq: result.events[0]?.seq ?? wait.event.seq, simulationTimeMs: now, actorId, status: 'accepted', revision, raw: details.raw, inferenceMs: details.inferenceMs, repairUsed: details.repairUsed, reducedSchema: details.reduced, modelId: details.modelId, provider: details.provider, ...felt(observationInput), note: revision.note });
    return null;
  }
  const observationSeq = new WeakMap<AgentObservation, number>();

  function failTurn(active: Flight, input: AgentObservation, error: string, raw: string | undefined, repairUsed: boolean, reduced: boolean, modelId?: string): void {
    if (!isCurrent(active)) return;
    const now = host.getState().simulationTimeMs, id = `cognition-${++decisionCounter}`;
    const wait = host.submit(active.actorId, { action: 'WAIT', waitSec: 10 }, { decisionId: id, provenance: { provider: provider?.id, modelId, repairUsed }, observation: stripPhysical(input), raw, note: error.slice(0, LIMITS.noteChars), baseRevision: input.revision });
    due.set(active.actorId, now + 10_000);
    lastTurn.set(active.actorId, now);
    lastObserved.set(active.actorId, observationSeq.get(input) ?? -1);
    logDecision({ id, seq: wait.event.seq, simulationTimeMs: now, actorId: active.actorId, status: 'error', reason: error, reasonCode: error === 'Inference timed out.' ? 'TIMEOUT' : 'INVALID_DECISION', ...felt(input), raw, repairUsed, reducedSchema: reduced, modelId, provider: provider?.id });
  }

  async function generate(active: Flight, input: AgentObservation, reduced: boolean, repair?: { raw: string; error: string }): Promise<GenerationResult> {
    if (!provider || provider.getStatus().state !== 'ready') throw new Error('Provider is not ready.');
    if (provider.id === 'remote') {
      const remaining = lastRemoteMs + remoteInterval - host.getState().simulationTimeMs;
      if (remaining > 0) {
        await new Promise<void>((resolve, reject) => {
          const waiter = { active, at: lastRemoteMs + remoteInterval, resolve, reject };
          remoteWaiters.add(waiter);
          const onAbort = (): void => { remoteWaiters.delete(waiter); reject(new Error('Generation aborted.')); };
          active.controller.signal.addEventListener('abort', onAbort, { once: true });
          waiterCleanup.set(waiter, () => active.controller.signal.removeEventListener('abort', onAbort));
        });
      }
      if (!isCurrent(active) || provider.getStatus().state !== 'ready') throw new Error('Provider stopped before dispatch.');
      lastRemoteMs = host.getState().simulationTimeMs;
    }
    if (!isCurrent(active)) throw new Error('Generation aborted.');
    return provider.generate({ messages: buildMessages(input, { reduced, repair }), maxNewTokens: LIMITS.revisionTokens }, active.controller.signal);
  }
  interface RemoteWaiter { active: Flight; at: number; resolve: () => void; reject: (error: Error) => void }
  const remoteWaiters = new Set<RemoteWaiter>(), waiterCleanup = new WeakMap<RemoteWaiter, () => void>();

  async function turn(active: Flight): Promise<void> {
    const input = observation(active.actorId);
    observationSeq.set(input, host.getState().nextSeq - 1);
    const started = performance.now();
    let raw: string | undefined, repairUsed = false, reduced = reducedActors.has(active.actorId), modelId: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timeoutReject: ((error: Error) => void) | undefined;
    const expired = new Promise<never>((_resolve, reject) => { timeoutReject = reject; });
    const timeout = (): void => { active.controller.abort(); timeoutReject?.(new Error('Inference timed out.')); };
    timer = setTimeout(timeout, timeoutMs);
    timeoutByFlight.set(active, timeout);
    active.cancel = () => { timeoutReject?.(new Error('Generation aborted.')); };
    try {
      let repair: { raw: string; error: string } | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        repairUsed = attempt === 1;
        const result = await Promise.race([generate(active, input, reduced, repair), expired]);
        if (!isCurrent(active) || active.controller.signal.aborted) return;
        raw = result.text;
        modelId = result.modelId;
        const parsed = parseRevision(raw, reduced);
        let error: string | null;
        if (parsed.ok) {
          error = finishRevision(active.actorId, parsed.revision, input, { raw, modelId, provider: result.provider, inferenceMs: performance.now() - started, repairUsed, reduced });
          if (error === null) return;
        } else error = parsed.error;
        if (/"(?:rules|composition)"\s*:/.test(raw)) {
          const count = (malformedRich.get(active.actorId) ?? 0) + 1;
          malformedRich.set(active.actorId, count);
          if (count >= 2) reducedActors.add(active.actorId);
        }
        if (attempt === 1) { failTurn(active, input, error, raw, repairUsed, reduced, modelId); return; }
        logDecision({ id: `cognition-${++decisionCounter}`, seq: host.getState().nextSeq - 1, simulationTimeMs: host.getState().simulationTimeMs, actorId: active.actorId, status: 'rejected', reason: error, reasonCode: 'INVALID_DECISION', ...felt(input), raw, repairUsed: false, reducedSchema: reduced, modelId, provider: result.provider, inferenceMs: performance.now() - started });
        repair = { raw, error };
      }
    } catch (error) {
      if (isCurrent(active)) failTurn(active, input, error instanceof Error ? error.message : 'Generation failed.', raw, repairUsed, reduced, modelId);
    } finally {
      clearTimeout(timer);
      timeoutByFlight.delete(active);
      if (flight === active) flight = null;
    }
  }
  const timeoutByFlight = new WeakMap<Flight, () => void>();

  const runtime: AgentRuntime = {
    start(): void { if (!disposed) { running = true; paused = false; } },
    stop(): void { running = false; paused = false; cancel(); },
    pause(): void { if (!running || paused) return; paused = true; cancel(); },
    resume(): void { if (!disposed) { running = true; paused = false; } },
    tick(now): void {
      if (!running || paused || disposed) return;
      const physical = host.getPhysical(HUMAN_ACTOR_ID);
      const band = physical.status === 'enabled' ? physical.movementBand : 'still';
      if (band !== physicalBand) {
        const first = physicalBand === null;
        physicalBand = band;
        if (!first) wakeAll('human-physical');
      }
      const state = host.getState(), actors = Object.values(state.agents).filter((actor) => actor.present).sort((a, b) => a.actorId.localeCompare(b.actorId));
      for (const [id] of controllers) if (!state.agents[id]?.present) { controllers.delete(id); due.delete(id); if (flight?.actorId === id) cancel(); }
      for (const actor of actors) {
        if (!controllers.has(actor.actorId)) controllers.set(actor.actorId, new BehaviourController(actor.actorId, host, logBehaviour, wake, turns));
        if (!due.has(actor.actorId)) due.set(actor.actorId, procedural ? Math.max(actor.nextDueMs, proceduralStartMs(actor.actorId, cohabitationMs)) : actor.nextDueMs);
      }
      if (now - lastBehaviourMs >= LIMITS.behaviourTickMs) {
        lastBehaviourMs = now;
        for (const actor of actors) controllers.get(actor.actorId)!.tick(now, events);
      }
      // A body's own act may have taken a guest away this very tick (asked to go before it came in): what thinks next is what is still here.
      const current = host.getState();
      const thinking = Object.values(current.agents).filter((actor) => actor.present).sort((a, b) => a.actorId.localeCompare(b.actorId));
      for (const waiter of remoteWaiters) if (now >= waiter.at) { remoteWaiters.delete(waiter); waiterCleanup.get(waiter)?.(); waiter.resolve(); }
      if (flight) {
        if (now - flight.startedMs >= timeoutMs) timeoutByFlight.get(flight)?.();
        return;
      }
      if (!procedural) {
        const ready = provider!.getStatus().state === 'ready';
        if (ready && !providerReady) wakeAll('provider-ready');
        providerReady = ready;
        if (!ready || (provider!.id === 'remote' && now - lastRemoteMs < remoteInterval)) return;
      }
      const actor = thinking.filter((item) => (due.get(item.actorId) ?? Infinity) <= now).sort((a, b) => due.get(a.actorId)! - due.get(b.actorId)! || a.actorId.localeCompare(b.actorId))[0];
      if (!actor) return;
      if (procedural) {
        const input = observation(actor.actorId);
        observationSeq.set(input, current.nextSeq - 1);
        const start = proceduralStartMs(actor.actorId, cohabitationMs), step = Math.max(0, Math.floor((now - start) / PROCEDURAL_INTERVAL_MS));
        const revision = proceduralRevision(input, options.seed, step);
        const error = finishRevision(actor.actorId, revision, input, { provider: 'procedural-baseline', modelId: 'seeded-profile-cycle', inferenceMs: 0, repairUsed: false, reduced: false });
        if (error) {
          const wait = host.submit(actor.actorId, { action: 'WAIT', waitSec: 36 }, { decisionId: `cognition-${++decisionCounter}`, provenance: { provider: 'procedural-baseline' } });
          due.set(actor.actorId, now + PROCEDURAL_INTERVAL_MS);
          logDecision({ id: `cognition-${decisionCounter}`, seq: wait.event.seq, simulationTimeMs: now, actorId: actor.actorId, status: 'rejected', reason: error, repairUsed: false, reducedSchema: false, provider: 'procedural-baseline' });
        }
      } else {
        const active: Flight = { actorId: actor.actorId, epoch, controller: new AbortController(), startedMs: now };
        flight = active;
        void turn(active);
      }
    },
    wake, wakeAll,
    notify(event): void {
      if (event.seq <= (events[events.length - 1]?.seq ?? -1)) return;
      events.push(event);
      if (events.length > LIMITS.maxEvents) events.shift();
      if (event.status !== 'accepted') return;
      for (const change of event.changes) {
        if (change.kind === 'phase' && change.after === 'cohabitation') cohabitationMs = event.simulationTimeMs;
        if (change.kind === 'control' && event.actorId === HUMAN_ACTOR_ID && options.mode === 'C') wakeAll('human-intervention');
        if (change.kind === 'composition' && change.after) {
          for (const actor of Object.values(host.getState().agents)) if (actor.actorId !== event.actorId) wake(actor.actorId, 'composition-dedicated');
        }
        if (change.kind === 'actorSpawn' && change.actor.kind === 'visitor') wakeAll('visitor-arrived');
        if (change.kind === 'actorRemove') wakeAll('visitor-left');
        if (change.kind === 'leaveRequest') wake(change.visitorId, 'leave-requested');
      }
    },
    getLab() {
      const now = host.getState().simulationTimeMs, nextDueSec: Record<string, number> = {};
      for (const actor of Object.values(host.getState().agents)) if (actor.present) nextDueSec[actor.actorId] = Math.max(0, (due.get(actor.actorId) ?? actor.nextDueMs) - now) / 1000;
      return { decisions: [...decisions], behaviour: [...behaviour], scheduler: { running, paused, inFlight: flight !== null, activeActor: flight?.actorId ?? null, nextDueSec, mode: options.mode, cognition: procedural ? 'procedural' : provider?.id === 'replay' ? 'replay' : 'model' } };
    },
    dispose(): void { runtime.stop(); disposed = true; controllers.clear(); events.length = 0; remoteWaiters.clear(); },
  };
  return runtime;
}
