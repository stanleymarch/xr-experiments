/// <reference lib="es2024.promise" />
/**
 * LocalWebGPUProvider: LFM2.5-350M (ONNX q4) running on WebGPU inside a module
 * worker through Transformers.js. The provider is a state machine over that
 * worker; all model code, cache and downloads live on the other side.
 *
 * What the person at the device can count on:
 * - nothing is downloaded before an explicit `download()`, and the exact total
 *   is known from the pinned manifest before that call;
 * - files are cached only after their size and SHA-256 matched the manifest;
 * - `cancel()` stops publishing at once. Compiling and prefill cannot be
 *   interrupted at token granularity, so the worker is terminated and the
 *   status becomes `reinit-required`; decoding is interrupted first and the
 *   worker is terminated only if it does not stop within a 1 s grace period;
 * - `clearCache()` deletes one database (`quiet-hours-model-cache`) and never
 *   touches the session database.
 */
import type { ZodType } from 'zod';
import { LIMITS } from '../../simulation/types.js';
import type {
  DecisionProvider, GenerationRequest, GenerationResult, ProviderStatus, ProviderState,
} from '../../simulation/types.js';
import { WorkerFailureError } from '../worker/failure.js';
import {
  CacheReportSchema, GenerationOutcomeSchema, LoadReportSchema, StartReportSchema,
} from '../worker/protocol.js';
import type {
  AdapterInfo, CacheReport, FinishReason, GenerationOutcome, StartReport, WorkerErrorCode, WorkerEvent,
} from '../worker/protocol.js';
import { LocalProviderError } from './local-provider-errors.js';
import type { LocalErrorCode } from './local-provider-errors.js';
import { deleteModelCacheDatabase } from './model-cache-delete.js';
import { MANIFEST_SOURCES, parseModelManifest } from './model-manifest.js';
import type { ModelManifest } from './model-manifest.js';
import { WorkerClient, WorkerClosedError } from './worker-client.js';
import type { WorkerExitReason, WorkerPort } from './worker-client.js';

/** Decoding gets this long to stop after an interrupt before the worker is terminated. */
const DECODE_GRACE_MS = 1000;
/** A `dispose` request gets this long before the worker is terminated regardless. */
const DISPOSE_GRACE_MS = 1500;

type Phase = 'none' | 'checking' | 'downloading' | 'loading' | 'generating';
type AbortReason = 'aborted' | 'timeout';

export interface LocalFileState {
  path: string;
  size: number;
  state: 'complete' | 'missing' | 'downloading';
  receivedBytes: number;
}

export interface LocalGenerationStats {
  promptTokens: number;
  completionTokens: number;
  firstTokenMs: number | null;
  inferenceMs: number;
  finishReason: FinishReason;
}

export interface LocalProviderStatus extends ProviderStatus {
  manifestKey: string;
  manifestLabel: string;
  dtype: string;
  webgpu: 'unchecked' | 'available' | 'unavailable';
  adapter: AdapterInfo | null;
  shaderF16: boolean | null;
  cache: 'unchecked' | 'available' | 'unavailable';
  files: LocalFileState[];
  compileMs: number | null;
  lastGeneration: LocalGenerationStats | null;
  versions: { transformers: string; ort: string } | null;
}

export interface LocalWebGPUProviderOptions {
  /** Raw manifest object; defaults to the pinned LFM manifest. */
  manifest?: unknown;
  /** Test seam; production spawns the module worker built from `model.worker.ts`. */
  createWorker?: () => WorkerPort;
  graceMs?: number;
}

interface GenerationRun {
  id: number;
  firstTokenMs: number | null;
  aborting: boolean;
  reason: AbortReason | null;
  settled: boolean;
  grace: ReturnType<typeof setTimeout> | undefined;
  reject: (error: LocalProviderError) => void;
}

interface BlockedStart { state: ProviderState; code: LocalErrorCode; detail: string }

function generationStats(outcome: GenerationOutcome): LocalGenerationStats {
  return {
    promptTokens: outcome.promptTokens,
    completionTokens: outcome.completionTokens,
    firstTokenMs: outcome.firstTokenMs,
    inferenceMs: outcome.inferenceMs,
    finishReason: outcome.finishReason,
  };
}

function spawnModuleWorker(): WorkerPort {
  return new Worker(new URL('../worker/model.worker.ts', import.meta.url), { type: 'module' });
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}

function fileStates(files: readonly { path: string; size: number; complete?: boolean }[]): LocalFileState[] {
  return files.map((file) => ({
    path: file.path, size: file.size, state: file.complete ? 'complete' : 'missing', receivedBytes: file.complete ? file.size : 0,
  }));
}

export class LocalWebGPUProvider implements DecisionProvider {
  readonly id = 'local' as const;
  readonly #manifest: ModelManifest;
  readonly #manifestRaw: unknown;
  readonly #createWorker: () => WorkerPort;
  readonly #graceMs: number;
  readonly #listeners = new Set<(status: ProviderStatus) => void>();
  #status: LocalProviderStatus;
  #client: WorkerClient | null = null;
  #pipelineReady = false;
  #phase: Phase = 'none';
  #idle: Promise<void> = Promise.resolve();
  #releaseIdle: (() => void) | null = null;
  #generation: GenerationRun | null = null;
  #nextGenerationId = 1;
  #disposed = false;
  #exiting: 'terminate' | 'dispose' | null = null;

  constructor(options: LocalWebGPUProviderOptions = {}) {
    this.#manifestRaw = options.manifest ?? MANIFEST_SOURCES.lfm;
    let manifest: ModelManifest;
    try {
      manifest = parseModelManifest(this.#manifestRaw);
    } catch (error) {
      throw new LocalProviderError('manifest-invalid', error instanceof Error ? error.message : 'The model manifest is invalid.');
    }
    this.#manifest = manifest;
    this.#createWorker = options.createWorker ?? spawnModuleWorker;
    this.#graceMs = options.graceMs ?? DECODE_GRACE_MS;
    this.#status = {
      state: 'idle',
      modelId: manifest.modelId,
      modelRevision: manifest.revision,
      manifestKey: manifest.key,
      manifestLabel: manifest.label,
      dtype: manifest.dtype,
      totalBytes: manifest.totalBytes,
      webgpu: 'unchecked',
      adapter: null,
      shaderF16: null,
      cache: 'unchecked',
      files: fileStates(manifest.files),
      compileMs: null,
      lastGeneration: null,
      versions: null,
    };
  }

  /** The pinned manifest behind this provider: license, attribution, files and exact sizes. */
  getManifest(): ModelManifest {
    return this.#manifest;
  }

  getStatus(): LocalProviderStatus {
    return { ...this.#status, files: this.#status.files.map((file) => ({ ...file })) };
  }

  subscribe(listener: (status: ProviderStatus) => void): () => void {
    this.#listeners.add(listener);
    listener(this.getStatus());
    return () => { this.#listeners.delete(listener); };
  }

  /**
   * Local presence and capability check. Spawns the worker if needed. Reads the
   * model cache and probes WebGPU; never contacts the Hub.
   */
  async checkCache(): Promise<LocalProviderStatus> {
    this.#assertAlive();
    this.#assertIdle();
    this.#begin('checking');
    try {
      await this.#start();
      return this.getStatus();
    } catch (error) {
      throw this.#translate(error);
    } finally {
      this.#end();
    }
  }

  /**
   * The only operation that downloads. Call it only after the person at the
   * device saw the exact total and agreed. Refused on devices without a usable
   * WebGPU adapter, so nobody downloads a model that cannot run there.
   */
  async download(signal?: AbortSignal): Promise<LocalProviderStatus> {
    this.#assertAlive();
    this.#assertIdle();
    signal?.throwIfAborted();
    this.#begin('downloading');
    const abort = () => this.#cancelCurrent();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const report = await this.#start();
      const blocked = this.#blockedStart(report);
      // A missing cache is download()'s precondition, not a failure; only real blockers stop it.
      if (blocked !== null && blocked.state !== 'download-required') throw new LocalProviderError(blocked.code, blocked.detail);
      if (report.cache.complete) {
        this.#publish({ state: 'cached', detail: undefined });
        return this.getStatus();
      }
      const client = this.#client;
      if (client === null) throw new LocalProviderError('worker-closed', 'The model worker is not running.');
      this.#publish({ state: 'downloading', detail: `Downloading ${this.#manifest.label}: ${formatBytes(report.cache.missingBytes)} to go.` });
      const result = await this.#parse(CacheReportSchema, client.request('download'));
      this.#publish({ ...this.#cacheFields(result), state: 'cached', progress: 1, detail: undefined });
      return this.getStatus();
    } catch (error) {
      if (signal?.aborted) throw new LocalProviderError('aborted', 'Download cancelled.');
      const failure = this.#translate(error);
      this.#publishWorkerFailure(failure);
      throw failure;
    } finally {
      signal?.removeEventListener('abort', abort);
      this.#end();
    }
  }

  /**
   * Brings the provider to `ready` from whatever state it is in. Never downloads.
   * Safe from `cached`, `download-required` (fails with that code) and `reinit-required`;
   * a second call while one is running waits for it instead of starting another.
   */
  async initialize(signal?: AbortSignal): Promise<void> {
    this.#assertAlive();
    if (this.#pipelineReady && this.#client !== null) {
      this.#publish({ state: 'ready', detail: undefined });
      return;
    }
    if (this.#phase === 'loading') {
      await this.#joinInitialisation(signal);
      if (this.#pipelineReady) return;
      throw new LocalProviderError('not-ready', `The local provider did not reach ready (state: ${this.#status.state}).`);
    }
    this.#assertIdle();
    this.#begin('loading');
    const abort = () => this.#cancelCurrent();
    signal?.addEventListener('abort', abort, { once: true });
    this.#publish({ state: 'initializing', detail: 'Checking WebGPU and the model cache.' });
    try {
      const report = await this.#start();
      const blocked = this.#blockedStart(report);
      if (blocked !== null) throw new LocalProviderError(blocked.code, blocked.detail);
      const client = this.#client;
      if (client === null) throw new LocalProviderError('worker-closed', 'The model worker is not running.');
      this.#publish({ state: 'compiling', detail: 'Creating the WebGPU session.', compileMs: null });
      const load = await this.#parse(LoadReportSchema, client.request('load'));
      this.#pipelineReady = true;
      this.#publish({ state: 'ready', detail: undefined, compileMs: load.compileMs });
    } catch (error) {
      if (signal?.aborted) throw new LocalProviderError('aborted', 'Initialisation cancelled.');
      const failure = this.#translate(error);
      this.#publishWorkerFailure(failure);
      throw failure;
    } finally {
      signal?.removeEventListener('abort', abort);
      this.#end();
    }
  }

  async generate(input: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult> {
    this.#assertAlive();
    const client = this.#client;
    if (!this.#pipelineReady || client === null) {
      throw new LocalProviderError('not-ready', `The local provider is not ready (state: ${this.#status.state}).`);
    }
    this.#assertIdle();
    if (!Number.isInteger(input.maxNewTokens) || input.maxNewTokens < 1 || input.maxNewTokens > LIMITS.revisionTokens) {
      throw new LocalProviderError('invalid-request', `maxNewTokens must be an integer from 1 to ${LIMITS.revisionTokens}.`);
    }
    signal?.throwIfAborted();
    this.#begin('generating');
    const { promise: cancelled, reject: rejectCancelled } = Promise.withResolvers<never>();
    const run: GenerationRun = {
      id: this.#nextGenerationId++, firstTokenMs: null, aborting: false, reason: null, settled: false, grace: undefined, reject: rejectCancelled,
    };
    this.#generation = run;
    const request = client.request('generate', {
      generationId: run.id,
      messages: input.messages.map(({ role, content }) => ({ role, content })),
      maxNewTokens: input.maxNewTokens,
    });
    request.then(
      (outcome) => this.#onGenerationSettled(run, outcome),
      () => this.#onGenerationSettled(run, null),
    );
    const abort = () => this.#abortGeneration('aborted');
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => this.#abortGeneration('timeout'), LIMITS.inferenceTimeoutMs);
    if (this.#status.state !== 'ready') this.#publish({ state: 'ready', detail: undefined });
    try {
      const outcome = await Promise.race([request, cancelled]);
      if (run.reason !== null) {
        // The reply raced with a stop request: the stop wins and nothing of this turn is published.
        throw new LocalProviderError(run.reason, this.#describeAbort(run.reason));
      }
      this.#publish({ state: 'ready', detail: undefined, lastGeneration: generationStats(outcome) });
      return {
        text: outcome.text,
        provider: this.id,
        modelId: this.#manifest.modelId,
        usage: { promptTokens: outcome.promptTokens, completionTokens: outcome.completionTokens, cost: 0 },
        finishReason: outcome.finishReason,
      };
    } catch (error) {
      const failure = this.#translate(error);
      if (failure.workerCode !== undefined && this.#client === client) {
        // The session failed on its own (device loss, runtime error): it cannot be trusted any further.
        this.#terminate(`${failure.message} The worker was stopped; call initialize() to continue.`);
      }
      throw failure;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (this.#generation === run && run.settled) this.#generation = null;
      this.#end();
    }
  }

  /**
   * Stops the operation in flight and resolves once the provider is idle.
   * Download, compile and prefill terminate the worker (`reinit-required`);
   * decoding is interrupted first and keeps the session when it stops in time.
   */
  async cancel(): Promise<void> {
    this.#cancelCurrent();
    await this.#idle;
  }

  /** Cancels, stops the worker (closing its database handle) and deletes only the model cache database. */
  async clearCache(): Promise<void> {
    this.#assertAlive();
    const before = this.#status;
    await this.#stopWorker();
    try {
      await deleteModelCacheDatabase();
    } catch (error) {
      const failure = error instanceof LocalProviderError ? error
        : new LocalProviderError('cache-unavailable', 'The model cache could not be deleted.');
      this.#publish({ state: 'error', detail: `${failure.message} Call initialize() to continue.` });
      throw failure;
    }
    const released = before.downloadedBytes === undefined ? 'contents released' : `${formatBytes(before.downloadedBytes)} released`;
    this.#publish({
      state: 'idle', detail: `Model cache cleared, ${released}.`, cache: 'unchecked', downloadedBytes: undefined,
      progress: undefined, compileMs: null, files: fileStates(this.#manifest.files),
    });
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    await this.#stopWorker();
    this.#publish({ state: 'stopped', detail: 'Local provider disposed.' });
    this.#listeners.clear();
  }

  // ---------------------------------------------------------------------------

  #assertAlive(): void {
    if (this.#disposed) throw new LocalProviderError('disposed', 'Local provider disposed; create a new one to continue.');
  }

  #assertIdle(): void {
    if (this.#phase !== 'none') throw new LocalProviderError('busy', `Another local operation is in flight (${this.#phase}).`);
  }

  #begin(phase: Phase): void {
    this.#phase = phase;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#idle = promise;
    this.#releaseIdle = resolve;
  }

  #end(): void {
    if (this.#phase === 'none') return;
    this.#phase = 'none';
    const release = this.#releaseIdle;
    this.#releaseIdle = null;
    release?.();
  }

  #publish(patch: Partial<LocalProviderStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const listener of this.#listeners) listener(this.getStatus());
  }

  #ensureClient(): WorkerClient {
    let port: WorkerPort;
    try {
      port = this.#createWorker();
    } catch (error) {
      this.#publish({ state: 'error', detail: `The model worker could not be started: ${error instanceof Error ? error.message : 'unknown error'}` });
      throw new LocalProviderError('worker-closed', 'The model worker could not be started.');
    }
    const client = new WorkerClient(port, {
      onEvent: (event) => this.#onEvent(event),
      onExit: (exit) => this.#onExit(exit),
    });
    this.#client = client;
    return client;
  }

  /** Starts (or re-checks) the worker and applies its report to the status. */
  async #start(): Promise<StartReport> {
    const client = this.#client ?? this.#ensureClient();
    try {
      const report = await this.#parse(StartReportSchema, client.request('start', { manifest: this.#manifestRaw }));
      const blocked = this.#blockedStart(report);
      this.#publish({
        adapter: report.webgpu.adapter,
        webgpu: report.webgpu.available ? 'available' : 'unavailable',
        shaderF16: report.webgpu.shaderF16,
        versions: { transformers: report.transformersVersion, ort: report.ortVersion },
        ...this.#cacheFields(report.cache),
        // A loaded session keeps its own state; everything else follows the report.
        ...(!this.#pipelineReady ? { state: blocked?.state ?? 'cached', detail: blocked?.detail } : {}),
      });
      return report;
    } catch (error) {
      const failure = this.#translate(error);
      this.#publishWorkerFailure(failure);
      throw failure;
    }
  }

  /** Why the model cannot run, or null when cache and adapter are both fine. */
  #blockedStart(report: StartReport): BlockedStart | null {
    const webgpu = report.webgpu;
    if (!webgpu.available) {
      return { state: 'unavailable', code: 'webgpu-unavailable', detail: `WebGPU is not usable here: ${webgpu.reason ?? 'no adapter'}` };
    }
    if (this.#manifest.requiresShaderF16 && webgpu.shaderF16 !== true) {
      return { state: 'unavailable', code: 'webgpu-unavailable', detail: `The ${this.#manifest.dtype} export needs the shader-f16 feature; this GPU adapter does not offer it.` };
    }
    if (report.cache.state === 'unavailable') {
      return { state: 'cache-unavailable', code: 'cache-unavailable', detail: report.cache.reason ?? 'The model cache storage is unavailable.' };
    }
    if (!report.cache.complete) {
      const missing = report.cache.files.filter((file) => !file.complete).length;
      return { state: 'download-required', code: 'download-required', detail: `${missing} of ${report.cache.files.length} files are not cached; ${formatBytes(report.cache.missingBytes)} would be downloaded.` };
    }
    return null;
  }

  #cacheFields(report: CacheReport): Partial<LocalProviderStatus> {
    if (report.state === 'unavailable') {
      return { cache: 'unavailable', downloadedBytes: undefined, progress: undefined };
    }
    return {
      cache: 'available',
      files: fileStates(report.files),
      totalBytes: report.totalBytes,
      downloadedBytes: report.cachedBytes,
      progress: report.totalBytes > 0 ? report.cachedBytes / report.totalBytes : undefined,
    };
  }

  /** Maps a failed request to a status while the worker is still alive; a gone worker has already spoken. */
  #publishWorkerFailure(failure: LocalProviderError): void {
    if (this.#disposed || this.#exiting === 'dispose' || this.#client === null || failure.workerCode === undefined) return;
    this.#publish({
      state: failure.code === 'cache-unavailable' ? 'cache-unavailable' : 'error',
      ...(failure.code === 'cache-unavailable' ? { cache: 'unavailable' } : {}),
      detail: failure.message,
    });
  }

  async #parse<T>(schema: ZodType<T>, request: Promise<unknown>): Promise<T> {
    const parsed = schema.safeParse(await request);
    if (!parsed.success) throw new LocalProviderError('worker-error', 'The model worker sent an unreadable report.');
    return parsed.data;
  }

  #translate(error: unknown): LocalProviderError {
    if (error instanceof LocalProviderError) return error;
    if (error instanceof WorkerFailureError) return new LocalProviderError(this.#localCode(error.code), error.message, error.code);
    if (error instanceof WorkerClosedError) return new LocalProviderError('worker-closed', error.message);
    return new LocalProviderError('worker-error', error instanceof Error ? error.message : 'The model worker reported an unknown failure.');
  }

  #localCode(code: WorkerErrorCode): LocalErrorCode {
    switch (code) {
      case 'webgpu-unavailable':
      case 'download-required':
      case 'manifest-invalid':
      case 'aborted':
        return code;
      case 'cache-unavailable':
      case 'quota-exceeded':
        return 'cache-unavailable';
      default:
        return 'worker-error';
    }
  }

  #onEvent(event: WorkerEvent): void {
    if (event.type === 'download-progress') {
      const progress = event.progress;
      this.#publish({
        files: this.#status.files.map((file) => file.path === progress.path
          ? { ...file, state: 'downloading', receivedBytes: progress.receivedBytes }
          : file),
        downloadedBytes: progress.cachedBytes,
        progress: progress.totalBytes > 0 ? progress.cachedBytes / progress.totalBytes : undefined,
      });
      return;
    }
    if (event.type === 'load-progress') {
      const { file, progress } = event.progress;
      const what = file ?? 'model files';
      this.#publish({ detail: progress === undefined ? `Loading ${what}` : `Loading ${what}: ${Math.floor(progress)}%` });
      return;
    }
    const run = this.#generation;
    if (run !== null && run.id === event.progress.generationId && run.firstTokenMs === null) {
      run.firstTokenMs = event.progress.firstTokenMs;
    }
  }

  #cancelCurrent(): void {
    switch (this.#phase) {
      case 'none':
      case 'checking':
        return;
      case 'generating':
        this.#abortGeneration('aborted');
        return;
      case 'downloading': {
        const kept = this.#status.files.filter((file) => file.state === 'complete').length;
        this.#terminate(`Download cancelled; ${kept} of ${this.#manifest.files.length} files are kept. Call initialize() to continue.`);
        return;
      }
      case 'loading':
        this.#terminate('Initialisation cancelled. Call initialize() to continue.');
        return;
    }
  }

  #describeAbort(reason: AbortReason): string {
    return reason === 'timeout'
      ? `Generation exceeded the ${Math.round(LIMITS.inferenceTimeoutMs / 1000)} s inference limit.`
      : 'Generation was cancelled.';
  }

  /** Waits for the initialisation that is already running; the caller's signal can still give up. */
  async #joinInitialisation(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new LocalProviderError('aborted', 'Initialisation cancelled.');
    if (!signal) {
      await this.#idle;
      return;
    }
    const { promise, reject } = Promise.withResolvers<never>();
    const abort = (): void => reject(new LocalProviderError('aborted', 'Initialisation cancelled.'));
    signal.addEventListener('abort', abort, { once: true });
    try {
      await Promise.race([this.#idle, promise]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  /** Stops publishing for this generation at once; decides between interrupt and terminate. */
  #abortGeneration(reason: AbortReason): void {
    const run = this.#generation;
    if (run === null || run.aborting) return;
    run.aborting = true;
    run.reason = reason;
    const why = this.#describeAbort(reason);
    run.reject(new LocalProviderError(reason, why));
    if (run.firstTokenMs === null) {
      // Prefill cannot be stopped at token granularity: the worker has to go.
      this.#terminate(`${why} The worker was stopped during prefill; call initialize() to continue.`);
      return;
    }
    this.#client?.request('interrupt', { generationId: run.id }).catch(() => undefined);
    run.grace = setTimeout(() => {
      if (this.#generation === run) {
        this.#terminate(`${why} Decoding did not stop within ${this.#graceMs} ms, so the worker was stopped; call initialize() to continue.`);
      }
    }, this.#graceMs);
  }

  #onGenerationSettled(run: GenerationRun, outcome: GenerationOutcome | null): void {
    if (run.settled) return;
    run.settled = true;
    if (this.#generation !== run) return;
    clearTimeout(run.grace);
    this.#generation = null;
    if (run.aborting) {
      // The session survived the interrupt, so the provider is usable again right away.
      // Consumers dispatch only from `ready`; the interruption itself is recorded in the detail.
      this.#publish({
        state: 'ready',
        detail: 'Generation interrupted; the model session stays loaded.',
        ...(outcome ? { lastGeneration: generationStats(outcome) } : {}),
      });
    }
    this.#end();
  }

  #terminate(detail: string, kind: 'terminate' | 'dispose' = 'terminate'): void {
    const client = this.#client;
    if (client === null || client.closed) return;
    this.#exiting = kind;
    client.terminate(detail);
  }

  #onExit(exit: { reason: WorkerExitReason; detail: string }): void {
    this.#client = null;
    this.#pipelineReady = false;
    const run = this.#generation;
    if (run !== null) {
      clearTimeout(run.grace);
      this.#generation = null;
      this.#end();
    }
    const disposing = this.#exiting === 'dispose';
    this.#exiting = null;
    if (disposing || this.#disposed) return;
    this.#publish({ state: 'reinit-required', detail: exit.detail, compileMs: null });
  }

  /** Cancel, ask the worker to release its resources, then stop it whatever it answered. */
  async #stopWorker(): Promise<void> {
    await this.cancel();
    const client = this.#client;
    if (client === null) return;
    this.#exiting = 'dispose';
    const disposed = client.request('dispose').then(() => undefined, () => undefined);
    const timer = setTimeout(() => client.terminate(''), DISPOSE_GRACE_MS);
    await disposed;
    clearTimeout(timer);
    client.terminate('');
    this.#exiting = null;
  }
}
