/**
 * Transport-agnostic core of the model worker: it owns the verified cache,
 * the lazily imported Transformers.js runtime and at most one loaded pipeline.
 * The module-worker entry wires it to `postMessage`; unit tests drive the same
 * class over an in-memory port.
 *
 * Rules it enforces:
 * - one operation at a time (download, load or generate);
 * - the Hub is contacted only by `download`, never by `load` or `generate`;
 * - `load` runs only on a complete cache and a usable WebGPU adapter;
 * - a generation can be interrupted at token granularity and is always reset
 *   before the next one.
 */
import { z } from 'zod';
import type { InterruptableStoppingCriteria } from '@huggingface/transformers';
import { LIMITS } from '../../simulation/types.js';
import type { ChatMessage } from '../../simulation/types.js';
import { ManifestError, cacheNamespace, parseModelManifest } from '../local/model-manifest.js';
import type { ModelManifest } from '../local/model-manifest.js';
import { describeError, toWorkerFailure, WorkerFailureError } from './failure.js';
import { HubFileCache } from './hub-file-cache.js';
import { ModelCache } from './model-cache.js';
import { downloadManifestFiles, inspectCache } from './model-downloader.js';
import type {
  CacheReport, GenerationOutcome, GenerationProgress, HostRequest, LoadProgress, LoadReport,
  OrtWasmAssetCheck, StartReport, WebGpuReport, WorkerMessage, WorkerResult,
} from './protocol.js';
import { attachCustomCache, configureTransformers, loadTransformers } from './transformers-runtime.js';
import type { TextGenerator, TransformersModule } from './transformers-runtime.js';
import { probeWebGpu } from './webgpu-probe.js';

const RequestId = z.number().int().positive();
const GenerationId = z.number().int().positive();
const ChatMessageSchema = z.strictObject({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().min(1).max(16_000),
});
const HostRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ id: RequestId, type: z.literal('start'), manifest: z.unknown() }),
  z.strictObject({ id: RequestId, type: z.literal('checkCache') }),
  z.strictObject({ id: RequestId, type: z.literal('download') }),
  z.strictObject({ id: RequestId, type: z.literal('load') }),
  z.strictObject({ id: RequestId, type: z.literal('generate'), generationId: GenerationId,
    messages: z.array(ChatMessageSchema).min(1).max(48),
    maxNewTokens: z.number().int().min(1).max(LIMITS.revisionTokens) }),
  z.strictObject({ id: RequestId, type: z.literal('interrupt'), generationId: GenerationId }),
  z.strictObject({ id: RequestId, type: z.literal('dispose') }),
]);

const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export interface WorkerCoreDependencies {
  /** Absolute URL of the ONNX Runtime WebAssembly shipped with this app. */
  ortWasmUrl: string;
  fetch?: typeof fetch;
  /** Test seam; production uses the dynamic import inside `transformers-runtime.ts`. */
  loadTransformers?: () => Promise<TransformersModule>;
  probeWebGpu?: () => Promise<WebGpuReport>;
  flushBytes?: number;
  now?: () => number;
  databaseName?: string;
}

type Phase = 'idle' | 'downloading' | 'loading' | 'generating';

/** Wire shape of one Transformers.js progress event, forwarded to the host. */
function toLoadProgress(status: string, info: object): LoadProgress {
  const progress: LoadProgress = { status };
  if ('file' in info && typeof info.file === 'string') progress.file = info.file;
  if ('loaded' in info && typeof info.loaded === 'number') progress.loaded = info.loaded;
  if ('total' in info && typeof info.total === 'number') progress.total = info.total;
  if ('progress' in info && typeof info.progress === 'number') progress.progress = info.progress;
  return progress;
}

function eosTokenIds(value: unknown): number[] {
  return (Array.isArray(value) ? value : [value]).map(Number);
}

/** `eos_token_id` exists on the model config at run time but is not part of its published type. */
function eosFromConfig(config: object): unknown {
  return 'eos_token_id' in config ? config.eos_token_id : undefined;
}

export class ModelWorkerCore {
  #manifest: ModelManifest | null = null;
  #runtime: TransformersModule | null = null;
  #ortVersion = '';
  #cache: ModelCache | null = null;
  #generator: TextGenerator | null = null;
  #stopping: InterruptableStoppingCriteria | null = null;
  #eosIds = new Set<number>();
  #webgpu: WebGpuReport | null = null;
  #phase: Phase = 'idle';
  #downloadAbort: AbortController | null = null;
  #activeGeneration: number | null = null;
  #inflight: Promise<unknown> | null = null;
  #disposed = false;
  readonly #deps: WorkerCoreDependencies;
  readonly #send: (message: WorkerMessage) => void;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(dependencies: WorkerCoreDependencies, send: (message: WorkerMessage) => void) {
    this.#deps = dependencies;
    this.#send = send;
    this.#fetch = dependencies.fetch ?? ((input, init) => fetch(input, init));
    this.#now = dependencies.now ?? clock;
  }

  /** Entry point for one host message; always answers exactly once for a well-formed request. */
  async handle(raw: unknown): Promise<void> {
    const id = typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'number' ? raw.id : null;
    const parsed = HostRequestSchema.safeParse(raw);
    if (!parsed.success) {
      if (id !== null) this.#send({ kind: 'response-error', id, error: { code: 'bad-request', message: 'Malformed worker request.' } });
      return;
    }
    const request = parsed.data;
    try {
      const result = await this.#dispatch(request);
      this.#send({ kind: 'response-ok', id: request.id, result });
    } catch (error) {
      const failure = error instanceof ManifestError
        ? { code: 'manifest-invalid' as const, message: error.message }
        : toWorkerFailure(error);
      this.#send({ kind: 'response-error', id: request.id, error: failure });
    }
  }

  async #dispatch(request: HostRequest): Promise<WorkerResult> {
    if (request.type === 'dispose') return this.#dispose();
    if (request.type === 'interrupt') return this.#interrupt(request.generationId);
    if (this.#disposed) throw new WorkerFailureError('internal', 'This model worker has been disposed.');
    switch (request.type) {
      case 'start': return this.#start(request.manifest);
      case 'checkCache': {
        const context = this.#requireContext();
        return inspectCache(context.cache, context.manifest, this.#ortVersion);
      }
      case 'download': return this.#runExclusive('downloading', () => this.#download());
      case 'load': return this.#runExclusive('loading', () => this.#load());
      case 'generate': return this.#runExclusive('generating', () => this.#generate(request.generationId, request.messages, request.maxNewTokens));
      default: return null;
    }
  }

  /** Claims the single operation slot and remembers the in-flight promise for `dispose`. */
  async #runExclusive<T>(phase: Phase, work: () => Promise<T>): Promise<T> {
    if (this.#phase !== 'idle') {
      throw new WorkerFailureError('busy', `Cannot start ${phase} while ${this.#phase} is in progress.`);
    }
    this.#phase = phase;
    const task = work();
    this.#inflight = task;
    try {
      return await task;
    } finally {
      this.#inflight = null;
      this.#phase = 'idle';
    }
  }

  #requireContext(): { manifest: ModelManifest; cache: ModelCache; runtime: TransformersModule } {
    if (this.#manifest === null || this.#cache === null || this.#runtime === null) {
      throw new WorkerFailureError('not-ready', 'The worker has not been started.');
    }
    return { manifest: this.#manifest, cache: this.#cache, runtime: this.#runtime };
  }

  async #start(rawManifest: unknown): Promise<StartReport> {
    const manifest = parseModelManifest(rawManifest);
    if (this.#manifest !== null && this.#manifest.key !== manifest.key) {
      throw new WorkerFailureError('bad-request', 'One model worker serves exactly one manifest.');
    }
    this.#manifest = manifest;
    if (this.#runtime === null) {
      try {
        this.#runtime = await (this.#deps.loadTransformers ?? loadTransformers)();
        this.#ortVersion = configureTransformers(this.#runtime, { ortWasmUrl: this.#deps.ortWasmUrl, fetch: this.#fetch });
      } catch (error) {
        this.#runtime = null;
        throw new WorkerFailureError('load-failed', `Transformers.js could not be loaded or configured: ${describeError(error)}`);
      }
    }
    if (this.#cache === null) {
      const cache = await ModelCache.open(this.#deps.databaseName, Date.now);
      await cache.purgeIncomplete();
      await cache.pruneOtherNamespaces(cacheNamespace(manifest, this.#ortVersion));
      this.#cache = cache;
      attachCustomCache(this.#runtime, new HubFileCache(cache, manifest, this.#ortVersion));
    }
    const ortWasm = await this.#checkOrtWasmAsset();
    this.#webgpu = await (this.#deps.probeWebGpu ?? (() => probeWebGpu(typeof navigator === 'undefined' ? undefined : navigator)))();
    const cache = await inspectCache(this.#cache, manifest, this.#ortVersion);
    return { webgpu: this.#webgpu, cache, transformersVersion: this.#runtime.env.version, ortVersion: this.#ortVersion, ortWasm };
  }

  /** Fail before a large download when the app does not actually serve the runtime binary. */
  async #checkOrtWasmAsset(): Promise<OrtWasmAssetCheck> {
    const url = this.#deps.ortWasmUrl;
    let response: Response;
    try {
      response = await this.#fetch(url, { method: 'HEAD', cache: 'no-cache' });
    } catch (error) {
      throw new WorkerFailureError('ort-wasm-unreachable', `ONNX Runtime WebAssembly could not be requested: ${describeError(error)}`);
    }
    const contentType = response.headers.get('content-type');
    const length = Number(response.headers.get('content-length'));
    const check: OrtWasmAssetCheck = { url, status: response.status, contentType, contentLength: Number.isSafeInteger(length) && length > 0 ? length : null };
    if (response.status !== 200 || (contentType !== null && /text\/html|application\/json/i.test(contentType))) {
      throw new WorkerFailureError('ort-wasm-unreachable',
        `ONNX Runtime WebAssembly is not served as WebAssembly (HTTP ${response.status}, ${contentType ?? 'no content-type'}).`);
    }
    return check;
  }

  async #download(): Promise<CacheReport> {
    const { manifest, cache } = this.#requireContext();
    const controller = new AbortController();
    this.#downloadAbort = controller;
    try {
      return await downloadManifestFiles({
        cache, manifest, ortVersion: this.#ortVersion, fetch: this.#fetch, signal: controller.signal,
        flushBytes: this.#deps.flushBytes, now: Date.now,
        onProgress: (progress) => this.#send({ kind: 'event', event: { type: 'download-progress', progress } }),
      });
    } finally {
      this.#downloadAbort = null;
    }
  }

  async #load(): Promise<LoadReport> {
    const { manifest, cache, runtime } = this.#requireContext();
    if (this.#generator !== null) return { compileMs: 0 };
    const webgpu = this.#webgpu;
    if (webgpu === null || !webgpu.available) {
      throw new WorkerFailureError('webgpu-unavailable', webgpu?.reason ?? 'WebGPU was not probed.');
    }
    if (manifest.requiresShaderF16 && webgpu.shaderF16 !== true) {
      throw new WorkerFailureError('webgpu-unavailable', `The ${manifest.dtype} export needs the shader-f16 adapter feature, which this GPU adapter does not offer.`);
    }
    const report = await inspectCache(cache, manifest, this.#ortVersion);
    if (!report.complete) {
      throw new WorkerFailureError('download-required', `${report.files.filter((file) => !file.complete).length} manifest file(s) are not in the model cache.`);
    }
    const startedAt = this.#now();
    let lastPercent = -1;
    try {
      const generator = await runtime.pipeline('text-generation', manifest.modelId, {
        dtype: manifest.dtype,
        device: 'webgpu',
        revision: manifest.revision,
        progress_callback: (info) => {
          const percent = 'progress' in info && typeof info.progress === 'number' ? Math.floor(info.progress) : 0;
          // Reading a 280 MiB blob emits thousands of events; forward only visible changes.
          if (info.status === 'progress' && percent === lastPercent) return;
          lastPercent = percent;
          this.#send({ kind: 'event', event: { type: 'load-progress', progress: toLoadProgress(info.status, info) } });
        },
      });
      this.#generator = generator;
      this.#stopping = new runtime.InterruptableStoppingCriteria();
      this.#eosIds = new Set(eosTokenIds(generator.model.generation_config?.eos_token_id ?? eosFromConfig(generator.model.config)));
      return { compileMs: Math.round(this.#now() - startedAt) };
    } catch (error) {
      throw error instanceof WorkerFailureError ? error
        : new WorkerFailureError('load-failed', `The model session could not be created: ${describeError(error)}`);
    }
  }

  async #generate(generationId: number, messages: ChatMessage[], maxNewTokens: number): Promise<GenerationOutcome> {
    const { manifest, runtime } = this.#requireContext();
    const generator = this.#generator;
    const stopping = this.#stopping;
    if (generator === null || stopping === null) {
      throw new WorkerFailureError('not-ready', 'No model session is loaded; call load first.');
    }
    this.#activeGeneration = generationId;
    const startedAt = this.#now();
    let completionTokens = 0;
    let lastToken: number | null = null;
    let firstTokenMs: number | null = null;
    const streamer = new runtime.TextStreamer(generator.tokenizer, {
      skip_prompt: true,
      // Never print model text; the host receives counts only.
      callback_function: () => undefined,
      token_callback_function: (tokens: bigint[]) => {
        if (tokens.length === 0) return;
        completionTokens += tokens.length;
        lastToken = Number(tokens[tokens.length - 1]);
        if (firstTokenMs === null) firstTokenMs = Math.round(this.#now() - startedAt);
        const progress: GenerationProgress = { generationId, completionTokens, firstTokenMs };
        this.#send({ kind: 'event', event: { type: 'generation-progress', progress } });
      },
    });
    const chatKwargs = Object.keys(manifest.chatTemplateKwargs).length > 0 ? { tokenizer_encode_kwargs: manifest.chatTemplateKwargs } : {};
    stopping.reset();
    try {
      // The pipeline applies the same template with the same keyword arguments.
      const promptIds = generator.tokenizer.apply_chat_template(messages, { add_generation_prompt: true, tokenize: true, ...manifest.chatTemplateKwargs });
      const promptTokens = promptIds.input_ids.dims[promptIds.input_ids.dims.length - 1];
      const output = await generator(messages, {
        max_new_tokens: maxNewTokens,
        do_sample: false,
        stopping_criteria: stopping,
        streamer,
        ...chatKwargs,
      });
      const turns = output[0].generated_text;
      const assistant = turns[turns.length - 1];
      const text = assistant !== undefined && typeof assistant.content === 'string' ? assistant.content : '';
      const finishReason = stopping.interrupted ? 'interrupted'
        : lastToken !== null && this.#eosIds.has(lastToken) ? 'stop' : 'length';
      return { generationId, text, promptTokens, completionTokens, finishReason, firstTokenMs, inferenceMs: Math.round(this.#now() - startedAt) };
    } catch (error) {
      throw new WorkerFailureError('generation-failed', `Generation failed: ${describeError(error)}`);
    } finally {
      this.#activeGeneration = null;
      stopping.reset();
    }
  }

  #interrupt(generationId: number): null {
    if (this.#activeGeneration === generationId) this.#stopping?.interrupt();
    return null;
  }

  async #dispose(): Promise<null> {
    this.#downloadAbort?.abort();
    this.#stopping?.interrupt();
    if (this.#inflight !== null) await this.#inflight.catch(() => undefined);
    const generator = this.#generator;
    this.#generator = null;
    this.#stopping = null;
    await generator?.dispose().catch(() => undefined);
    this.#cache?.close();
    this.#cache = null;
    this.#disposed = true;
    return null;
  }
}
