/**
 * Wire protocol between the main-thread provider and the model worker.
 * Every message is plain structured-clone data: no functions, no DOM handles.
 * Event payloads are schemas so that both sides validate the same shape; each
 * schema is tied to its named interface, so the compiler keeps them in step.
 */
import { z } from 'zod';
import type { ChatMessage } from '../../simulation/types.js';

/**
 * IndexedDB database holding verified model files. Separate from the session
 * database by name; clearing the model cache never touches any other store.
 */
export const MODEL_CACHE_DB_NAME = 'quiet-hours-model-cache';

export type HostRequest =
  /** Sent once per worker, and again whenever the host wants a fresh report. */
  | { id: number; type: 'start'; manifest: unknown }
  | { id: number; type: 'checkCache' }
  | { id: number; type: 'download' }
  | { id: number; type: 'load' }
  | { id: number; type: 'generate'; generationId: number; messages: ChatMessage[]; maxNewTokens: number }
  | { id: number; type: 'interrupt'; generationId: number }
  | { id: number; type: 'dispose' };

export const WORKER_ERROR_CODES = [
  'manifest-invalid', 'webgpu-unavailable', 'ort-wasm-unreachable', 'cache-unavailable', 'quota-exceeded',
  'download-required', 'download-http', 'download-network', 'size-mismatch', 'checksum-mismatch',
  'aborted', 'busy', 'not-ready', 'load-failed', 'generation-failed', 'bad-request', 'internal',
] as const;
export type WorkerErrorCode = (typeof WORKER_ERROR_CODES)[number];

export interface WorkerFailure { code: WorkerErrorCode; message: string }

export const WorkerFailureSchema: z.ZodType<WorkerFailure> = z.strictObject({
  code: z.enum(WORKER_ERROR_CODES),
  message: z.string().min(1).max(2000),
});

export interface AdapterInfo {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  /** True for a known software renderer, false for hardware, null when the adapter does not say. */
  software: boolean | null;
}

export interface WebGpuReport {
  available: boolean;
  reason?: string;
  adapter: AdapterInfo | null;
  shaderF16: boolean | null;
}

export interface FileCacheState { path: string; size: number; complete: boolean }

export interface CacheReport {
  state: 'available' | 'unavailable';
  reason?: string;
  files: FileCacheState[];
  totalBytes: number;
  cachedBytes: number;
  missingBytes: number;
  complete: boolean;
}

export interface OrtWasmAssetCheck {
  url: string;
  status: number;
  contentType: string | null;
  contentLength: number | null;
}

export interface StartReport {
  webgpu: WebGpuReport;
  cache: CacheReport;
  transformersVersion: string;
  ortVersion: string;
  ortWasm: OrtWasmAssetCheck;
}

export interface LoadReport { compileMs: number }

/** `streaming` reads the body, `verifying` hashes it, `storing` promotes it atomically. */
export type DownloadPhase = 'streaming' | 'verifying' | 'storing';

export interface DownloadProgress {
  path: string;
  /** What the downloader is doing with this file right now. */
  phase: DownloadPhase;
  receivedBytes: number;
  /** Exact manifest size; null only if a manifest ever omits it. */
  size: number | null;
  fileIndex: number;
  fileCount: number;
  /** Sum of all complete files plus the bytes of the current one. */
  cachedBytes: number;
  totalBytes: number;
}

export const DownloadProgressSchema: z.ZodType<DownloadProgress> = z.strictObject({
  path: z.string(),
  phase: z.enum(['streaming', 'verifying', 'storing']),
  receivedBytes: z.number().int().nonnegative(),
  size: z.number().int().nonnegative().nullable(),
  fileIndex: z.number().int().nonnegative(),
  fileCount: z.number().int().positive(),
  cachedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().positive(),
});

/** Shapes emitted by the Transformers.js progress callback while a session is built. */
export interface LoadProgress {
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
}

export const LoadProgressSchema: z.ZodType<LoadProgress> = z.strictObject({
  status: z.string(),
  file: z.string().optional(),
  loaded: z.number().optional(),
  total: z.number().optional(),
  progress: z.number().optional(),
});

export interface GenerationProgress {
  generationId: number;
  completionTokens: number;
  /** Milliseconds until the first generated token; null until then (the prefill phase). */
  firstTokenMs: number | null;
}

export const GenerationProgressSchema: z.ZodType<GenerationProgress> = z.strictObject({
  generationId: z.number().int().positive(),
  completionTokens: z.number().int().nonnegative(),
  firstTokenMs: z.number().nonnegative().nullable(),
});

export type FinishReason = 'stop' | 'length' | 'interrupted';

export interface GenerationOutcome {
  generationId: number;
  text: string;
  promptTokens: number;
  completionTokens: number;
  finishReason: FinishReason;
  firstTokenMs: number | null;
  inferenceMs: number;
}

export type WorkerEvent =
  | { type: 'download-progress'; progress: DownloadProgress }
  | { type: 'load-progress'; progress: LoadProgress }
  | { type: 'generation-progress'; progress: GenerationProgress };

export const WorkerEventSchema: z.ZodType<WorkerEvent> = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('download-progress'), progress: DownloadProgressSchema }),
  z.strictObject({ type: z.literal('load-progress'), progress: LoadProgressSchema }),
  z.strictObject({ type: z.literal('generation-progress'), progress: GenerationProgressSchema }),
]);

/** Payload of a successful response; which member applies follows from the request type. */
export type WorkerResult = StartReport | CacheReport | LoadReport | GenerationOutcome | null;

// The kinds must stay unique: Zod's discriminated union cannot carry two 'response' members.
export type WorkerMessage =
  | { kind: 'response-ok'; id: number; result: WorkerResult }
  | { kind: 'response-error'; id: number; error: WorkerFailure }
  | { kind: 'event'; event: WorkerEvent };

/** Validation shape of an incoming message; `result` is typed by the pending request, not here. */
export const WorkerMessageSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('response-ok'), id: z.number().int().positive(), result: z.unknown() }),
  z.strictObject({ kind: z.literal('response-error'), id: z.number().int().positive(), error: WorkerFailureSchema }),
  z.strictObject({ kind: z.literal('event'), event: WorkerEventSchema }),
]);

/** Validation of request results on the host side; `request()` resolves with these types only after a parse. */
export const CacheReportSchema: z.ZodType<CacheReport> = z.strictObject({
  state: z.enum(['available', 'unavailable']),
  reason: z.string().optional(),
  files: z.array(z.strictObject({ path: z.string(), size: z.number().int().positive(), complete: z.boolean() })),
  totalBytes: z.number().int().nonnegative(),
  cachedBytes: z.number().int().nonnegative(),
  missingBytes: z.number().int().nonnegative(),
  complete: z.boolean(),
});

export const WebGpuReportSchema: z.ZodType<WebGpuReport> = z.strictObject({
  available: z.boolean(),
  reason: z.string().optional(),
  adapter: z.strictObject({
    vendor: z.string(), architecture: z.string(), device: z.string(), description: z.string(),
    software: z.boolean().nullable(),
  }).nullable(),
  shaderF16: z.boolean().nullable(),
});

export const StartReportSchema: z.ZodType<StartReport> = z.strictObject({
  webgpu: WebGpuReportSchema,
  cache: CacheReportSchema,
  transformersVersion: z.string().min(1),
  ortVersion: z.string().min(1),
  ortWasm: z.strictObject({
    url: z.string(), status: z.number().int(), contentType: z.string().nullable(), contentLength: z.number().nullable(),
  }),
});

export const LoadReportSchema: z.ZodType<LoadReport> = z.strictObject({ compileMs: z.number().int().nonnegative() });

export const GenerationOutcomeSchema: z.ZodType<GenerationOutcome> = z.strictObject({
  generationId: z.number().int().positive(),
  text: z.string().max(64_000),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  finishReason: z.enum(['stop', 'length', 'interrupted']),
  firstTokenMs: z.number().nonnegative().nullable(),
  inferenceMs: z.number().nonnegative(),
});
