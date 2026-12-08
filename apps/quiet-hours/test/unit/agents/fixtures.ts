import { applyAction, applyRevision } from '../../../src/simulation/apply-action.js';
import { advanceWorld } from '../../../src/simulation/advance.js';
import { createInitialState } from '../../../src/simulation/state.js';
import { HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';
import type { AgentRuntime, AgentRuntimeOptions, AgentHost } from '../../../src/runtime/contracts.js';
import type { DecisionProvider, GenerationRequest, GenerationResult, ProviderStatus, WorldEvent, WorldState } from '../../../src/simulation/types.js';
import { createAgentRuntime } from '../../../src/agents/index.js';

export const A = 'RESIDENT//01', B = 'RESIDENT//02';
export const disabled = { status: 'disabled', reason: 'No consent.' } as const;
export type ResponseScript = (request: GenerationRequest, signal: AbortSignal | undefined, index: number) => string | Promise<string>;

export class MockProvider implements DecisionProvider {
  readonly calls: { request: GenerationRequest; signal?: AbortSignal }[] = [];
  active = 0;
  maximum = 0;
  status: ProviderStatus = { state: 'ready', modelId: 'test-model' };
  constructor(readonly id: 'local' | 'remote' = 'local', private readonly script: ResponseScript = () => '{"waitSec":60}') {}
  async initialize(): Promise<void> { this.status = { state: 'ready' }; }
  async generate(request: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult> {
    const index = this.calls.length;
    this.calls.push({ request, signal });
    this.active += 1;
    this.maximum = Math.max(this.maximum, this.active);
    try { return { text: await this.script(request, signal, index), provider: this.id, modelId: 'test-model' }; }
    finally { this.active -= 1; }
  }
  getStatus(): ProviderStatus { return this.status; }
  subscribe(_listener: (status: ProviderStatus) => void): () => void { return () => { this.status = { ...this.status }; }; }
  async dispose(): Promise<void> { this.status = { state: 'stopped' }; }
}

export interface AgentRig {
  state: WorldState;
  host: AgentHost;
  runtime: AgentRuntime;
  events: WorldEvent[];
  tick(ms: number): Promise<void>;
  settle(): Promise<void>;
}

export function rig(provider: DecisionProvider | null = new MockProvider(), options: Partial<AgentRuntimeOptions> = {}): AgentRig {
  const state = createInitialState(), events: WorldEvent[] = [];
  // Behaviour cases start from a dim, drawn room (the shipped room starts lit, curtain open).
  state.controls.ceiling_light = 0.6;
  state.controls.curtain = 0;
  state.human.position = { x: 0.15, y: 0, z: 0.12 };
  let runtime: AgentRuntime;
  const record = (event: WorldEvent): void => { events.push(event); runtime?.notify(event); };
  const host: AgentHost = {
    getState: () => state,
    getPhysical: () => disabled,
    submit(actorId, command, context) {
      const result = applyAction(state, actorId, command, { ...context, mode: 'C', humanOrigin: { ...state.human.position, y: state.human.eyesY }, layer: context?.decisionId ? 'cognitive' : actorId === HUMAN_ACTOR_ID ? 'human' : 'behaviour' });
      record(result.event);
      for (const derived of result.derived ?? []) record(derived);
      return result;
    },
    applyRevision(actorId, revision, context) {
      const result = applyRevision(state, actorId, revision, { ...context, mode: 'C', layer: 'cognitive' });
      for (const event of result.events) record(event);
      return result;
    },
  };
  runtime = createAgentRuntime({ host, mode: 'C', seed: 178, provider, ...options });
  host.submit(HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' });
  runtime.start();
  const settle = async (): Promise<void> => { for (let count = 0; count < 12; count += 1) await Promise.resolve(); };
  return { state, host, runtime, events, settle, async tick(ms) { advanceWorld(state, ms, { onDerived: record }); runtime.tick(ms); await settle(); } };
}
