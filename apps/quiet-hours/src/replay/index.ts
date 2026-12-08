import { z } from 'zod';
import { LAYOUT_VERSION } from '../environment/room-layout.js';
import { validateEnvelope } from '../simulation/replay.js';
import { extractJsonObject } from '../simulation/schemas.js';
import { LIMITS } from '../simulation/types.js';
import type { DecisionProvider, GenerationRequest, GenerationResult, Provenance, ProviderStatus, SessionEnvelope, WorldEvent } from '../simulation/types.js';
export { buildScriptedDemo } from './scripted-demo.js';

export interface RecordingDescriptor {
  id: string;
  title: string;
  provenance: Provenance;
  provider?: string;
  modelId?: string;
  label: string;
  eventCount: number;
  durationSec: number;
  demo: boolean;
}

const DescriptorSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
  title: z.string().min(1).max(160),
  provenance: z.enum(['recorded-model', 'procedural-baseline', 'scripted-demo']),
  provider: z.string().max(64).optional(),
  modelId: z.string().max(200).optional(),
  label: z.string().min(1).max(80),
  eventCount: z.number().int().nonnegative().max(LIMITS.maxEvents),
  durationSec: z.number().nonnegative(),
  demo: z.boolean(),
}).refine((item) => item.demo === (item.provenance === 'scripted-demo'), 'Demo flag must match provenance.');
const IndexSchema = z.array(DescriptorSchema).max(100).refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Duplicate recording id.');

export type RecordingErrorCode = 'fetch-failed' | 'invalid-index' | 'unknown-recording' | 'invalid-recording' | 'invalid-request' | 'disposed';
export class RecordingError extends Error {
  constructor(readonly code: RecordingErrorCode, message: string) { super(message); this.name = 'RecordingError'; }
}

async function readJson(url: string, maximumBytes: number): Promise<unknown> {
  let response: Response;
  try { response = await fetch(url); }
  catch { throw new RecordingError('fetch-failed', 'Recording resource could not be loaded.'); }
  if (!response.ok) throw new RecordingError('fetch-failed', `Recording resource returned HTTP ${response.status}.`);
  let body: string;
  try { body = await response.text(); }
  catch { throw new RecordingError('fetch-failed', 'Recording resource body could not be loaded.'); }
  if (new TextEncoder().encode(body).byteLength > maximumBytes) throw new RecordingError('invalid-recording', 'Recording resource exceeds its size limit.');
  try { return JSON.parse(body); }
  catch { throw new RecordingError('invalid-recording', 'Recording resource is not valid JSON.'); }
}

/** Catalogue ids are basenames, never URLs supplied by a recording. */
export async function listRecordings(baseUrl: string): Promise<RecordingDescriptor[]> {
  const parsed = IndexSchema.safeParse(await readJson(`${baseUrl}replays/index.json`, 100_000));
  if (!parsed.success) throw new RecordingError('invalid-index', 'Invalid recording catalogue.');
  return parsed.data;
}

export async function loadRecording(baseUrl: string, id: string): Promise<SessionEnvelope> {
  const descriptor = (await listRecordings(baseUrl)).find((item) => item.id === id);
  if (!descriptor) throw new RecordingError('unknown-recording', 'Recording id is not in the catalogue.');
  const data = await readJson(`${baseUrl}replays/${descriptor.id}.json`, LIMITS.maxEnvelopeBytes);
  const validation = validateEnvelope(data, LAYOUT_VERSION);
  if (!validation.ok) throw new RecordingError('invalid-recording', validation.detail);
  const envelope = data as SessionEnvelope;
  const durationSec = ((envelope.events[envelope.events.length - 1]?.simulationTimeMs ?? envelope.initialState.simulationTimeMs) - envelope.initialState.simulationTimeMs) / 1000;
  if (envelope.session.id !== descriptor.id || envelope.session.provenance !== descriptor.provenance || envelope.session.label !== descriptor.label || envelope.session.provider !== descriptor.provider || envelope.session.modelId !== descriptor.modelId || envelope.events.length !== descriptor.eventCount || durationSec !== descriptor.durationSec) {
    throw new RecordingError('invalid-recording', 'Recording metadata differs from its catalogue entry.');
  }
  return envelope;
}

/** A user message carries the JSON observation; repair messages may follow it. */
function requestActor(input: GenerationRequest): string {
  const actors = new Set<string>();
  for (const message of input.messages) {
    if (message.role !== 'user') continue;
    const data = extractJsonObject(message.content);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) continue;
    const record = data as Record<string, unknown>;
    const observation = typeof record.observation === 'object' && record.observation !== null ? record.observation as Record<string, unknown> : record;
    if (typeof observation.actorId === 'string') actors.add(observation.actorId);
  }
  if (actors.size !== 1) throw new RecordingError('invalid-request', 'Replay request must identify exactly one observation actor.');
  return actors.values().next().value!;
}

/**
 * Supplies recorded cognitive text for a fork's cognition. Archive playback
 * itself must apply the entire event stream, not call this provider to try
 * to recreate physical commands or derived events.
 */
export function createReplayProvider(envelope: SessionEnvelope, fromSeq: number): DecisionProvider {
  const validation = validateEnvelope(envelope, LAYOUT_VERSION);
  if (!validation.ok) throw new RecordingError('invalid-recording', validation.detail);
  if (!Number.isInteger(fromSeq) || fromSeq < -1) throw new RecordingError('invalid-request', 'Replay sequence must be an integer >= -1.');
  const queues = new Map<string, WorldEvent[]>();
  for (const event of envelope.events) {
    if (event.seq <= fromSeq || event.layer !== 'cognitive' || event.status !== 'accepted' || event.raw === undefined) continue;
    const queue = queues.get(event.actorId) ?? [];
    queue.push(event);
    queues.set(event.actorId, queue);
  }
  const cursors = new Map<string, number>();
  const listeners = new Set<(status: ProviderStatus) => void>();
  let disposed = false;
  let status: ProviderStatus = { state: 'ready', ...(envelope.session.modelId ? { modelId: envelope.session.modelId } : {}), detail: queues.size ? 'Recorded cognitive revisions; event playback remains separate.' : 'No recorded cognitive text; turns keep the current profile with {"waitSec":40}.' };
  const assertActive = (signal?: AbortSignal): void => {
    if (signal?.aborted) throw new DOMException('Replay operation aborted.', 'AbortError');
    if (disposed) throw new RecordingError('disposed', 'Replay provider has been disposed.');
  };
  const publish = (next: ProviderStatus): void => { status = next; for (const listener of listeners) listener({ ...status }); };
  return {
    id: 'replay',
    async initialize(signal?: AbortSignal): Promise<void> { assertActive(signal); },
    async generate(input: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult> {
      assertActive(signal);
      const actorId = requestActor(input), index = cursors.get(actorId) ?? 0;
      const event = queues.get(actorId)?.[index];
      if (event) cursors.set(actorId, index + 1);
      publish({ ...status, detail: event ? `Recorded cognitive text for ${actorId}, seq ${event.seq}.` : `No remaining recorded cognitive text for ${actorId}; keeping the profile with {"waitSec":40}.` });
      return { text: event?.raw ?? '{"waitSec":40}', provider: 'replay', modelId: event?.provenance?.modelId ?? envelope.session.modelId ?? envelope.session.label ?? envelope.session.provenance };
    },
    getStatus(): ProviderStatus { return { ...status }; },
    subscribe(listener: (next: ProviderStatus) => void): () => void { listeners.add(listener); listener({ ...status }); return () => { listeners.delete(listener); }; },
    async dispose(): Promise<void> { disposed = true; queues.clear(); cursors.clear(); publish({ state: 'stopped', detail: 'Replay provider disposed.' }); listeners.clear(); },
  };
}
