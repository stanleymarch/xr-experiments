import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalWebGPUProvider } from '../../../src/inference/local/local-webgpu-provider.js';
import { LocalProviderError } from '../../../src/inference/local/local-provider-errors.js';
import { parseModelManifest } from '../../../src/inference/local/model-manifest.js';
import type { ModelManifest } from '../../../src/inference/local/model-manifest.js';
import type { WorkerPort } from '../../../src/inference/local/worker-client.js';
import { downloadManifestFiles, sha256Hex } from '../../../src/inference/worker/model-downloader.js';
import { ModelCache } from '../../../src/inference/worker/model-cache.js';
import type { ModelCache as ModelCacheType } from '../../../src/inference/worker/model-cache.js';
import { ModelWorkerCore } from '../../../src/inference/worker/model-worker-core.js';
import type { TransformersModule } from '../../../src/inference/worker/transformers-runtime.js';
import { MODEL_CACHE_DB_NAME } from '../../../src/inference/worker/protocol.js';

const HUB = 'https://huggingface.co/';
const WASM_URL = 'http://127.0.0.1:4183/ort/ort-wasm-simd-threaded.asyncify.wasm';
const REVISION = '7dd4999565b0342c381ba90a3d8fc467d6df19c4';
const ORT_VERSION = '1.31.0-dev.test';
const MODEL_ID = 'onnx-community/LFM2.5-350M-ONNX';

// ---------------------------------------------------------------------------
// Test manifest: small deterministic files, hashed at setup.
// ---------------------------------------------------------------------------

interface TestFile { path: string; bytes: Uint8Array; sha256: string }

async function buildTestManifest(): Promise<{ raw: Record<string, unknown>; manifest: ModelManifest; files: TestFile[] }> {
  const paths = ['config.json', 'generation_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_q4.onnx'];
  const files: TestFile[] = [];
  for (const [index, path] of paths.entries()) {
    const bytes = new Uint8Array(24 + index * 8);
    for (let position = 0; position < bytes.length; position += 1) bytes[position] = (position * 31 + index * 7) % 251;
    files.push({ path, bytes, sha256: await sha256Hex(new Blob([bytes])) });
  }
  const raw: Record<string, unknown> = {
    format: 'quiet-hours/model-manifest', version: 1, key: 'lfm', label: 'test model',
    modelId: MODEL_ID, revision: REVISION, task: 'text-generation', dtype: 'q4', requiresShaderF16: false,
    chatTemplateKwargs: {},
    license: {
      name: 'LFM Open License v1.0', file: 'licenses/LFM-Open-License-v1.0.txt',
      source: 'https://huggingface.co/LiquidAI/LFM2.5-350M/raw/main/LICENSE', sha256: 'a'.repeat(64),
      licensor: 'Liquid AI, Inc.', attribution: 'test attribution', notice: 'test notice',
    },
    files: files.map((file) => ({ path: file.path, size: file.bytes.byteLength, sha256: file.sha256 })),
    totalBytes: files.reduce((sum, file) => sum + file.bytes.byteLength, 0),
  };
  return { raw, manifest: parseModelManifest(raw), files };
}

interface FetchLog { url: string; method: string }

/**
 * Fetch double for the worker: records every call, serves manifest bytes, and can
 * stall one file until its abort signal fires. Nothing outside the test's URLs is
 * ever answered, so an unexpected request fails loudly.
 */
function servingFetch(files: readonly TestFile[], log: FetchLog[], options: { stallOn?: string } = {}): typeof fetch {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    log.push({ url, method: init?.method ?? 'GET' });
    if (url === WASM_URL) return new Response(null, { status: 200, headers: { 'content-type': 'application/wasm', 'content-length': '4' } });
    if (!url.startsWith(HUB)) throw new Error(`unexpected URL in test: ${url}`);
    const path = url.split(`/resolve/${REVISION}/`)[1];
    const file = byPath.get(path);
    if (file === undefined) return new Response(null, { status: 404 });
    if (path === options.stallOn) {
      const signal = init?.signal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(file.bytes.subarray(0, 8));
          const fail = (): void => controller.error(new DOMException('The operation was aborted.', 'AbortError'));
          if (signal?.aborted) fail();
          else signal?.addEventListener('abort', fail, { once: true });
        },
      }), { status: 200, headers: { 'content-length': String(file.bytes.byteLength), 'content-type': 'application/octet-stream' } });
    }
    return new Response(new Blob([file.bytes]), { status: 200, headers: { 'content-length': String(file.bytes.byteLength), 'content-type': 'application/octet-stream' } });
  };
  return fetchImpl;
}

// ---------------------------------------------------------------------------
// Transformers.js double.
// ---------------------------------------------------------------------------

class FakeStoppingCriteria {
  interrupted = false;
  interrupt(): void { this.interrupted = true; }
  reset(): void { this.interrupted = false; }
}

/** Mirrors the real TextStreamer's first-put-is-the-prompt rule. */
class FakeStreamer {
  private promptSeen = false;
  private readonly onToken: (tokens: bigint[]) => void;
  constructor(_tokenizer: unknown, options: { token_callback_function?: (tokens: bigint[]) => void }) {
    this.onToken = options.token_callback_function ?? (() => undefined);
  }
  put(value: bigint[][]): void {
    if (!this.promptSeen) { this.promptSeen = true; return; }
    this.onToken(value[0] ?? []);
  }
  end(): void { /* counts only */ }
}

/** What a test's generate behaviour may observe about the turn in flight. */
interface GenerateHandle {
  stopping: FakeStoppingCriteria;
  emitToken: (id?: number) => void;
}

interface HarnessConfig {
  databaseName: string;
  fetch: typeof fetch;
  webgpu?: { available: boolean; reason?: string; shaderF16?: boolean | null };
  generate: (handle: GenerateHandle) => Promise<string>;
}

function createHarness(config: HarnessConfig): { port: TestWorkerPort; env: Record<string, unknown> } {
  const env: Record<string, unknown> = {
    version: '4.3.2-test',
    allowLocalModels: true, allowRemoteModels: true, useBrowserCache: true, useFSCache: true,
    useWasmCache: true, useCustomCache: false, customCache: null,
    backends: { onnx: { wasm: { numThreads: 4, proxy: true, wasmPaths: undefined }, versions: { web: ORT_VERSION } } },
    fetch: (input: unknown, init?: unknown) => config.fetch(input as RequestInfo, init as RequestInit | undefined),
  };
  const callable = Object.assign(
    async (messages: { role: string; content: string }[], options: Record<string, unknown>): Promise<unknown> => {
      const stopping = options.stopping_criteria as FakeStoppingCriteria;
      const streamer = options.streamer as FakeStreamer;
      streamer.put([[1n, 2n, 3n]]);
      const text = await config.generate({ stopping, emitToken: (id = 7) => streamer.put([[BigInt(id)]]) });
      return [{ generated_text: [...messages, { role: 'assistant', content: text }] }];
    },
    {
      model: { generation_config: { eos_token_id: 7 }, config: {} },
      tokenizer: { apply_chat_template: () => ({ input_ids: { dims: [1, 12] } }) },
      dispose: async (): Promise<void> => undefined,
    },
  );
  const module = {
    env,
    InterruptableStoppingCriteria: FakeStoppingCriteria,
    TextStreamer: FakeStreamer,
    pipeline: async () => callable,
  } as unknown as TransformersModule;

  let port: TestWorkerPort;
  const core = new ModelWorkerCore(
    {
      ortWasmUrl: WASM_URL,
      fetch: config.fetch,
      loadTransformers: async () => module,
      probeWebGpu: async () => ({
        available: config.webgpu?.available ?? true,
        ...(config.webgpu?.reason ? { reason: config.webgpu.reason } : {}),
        adapter: (config.webgpu?.available ?? true) === false ? null : { vendor: 'test', architecture: 'x', device: 'y', description: 'z', software: false },
        shaderF16: config.webgpu?.shaderF16 ?? true,
      }),
      databaseName: config.databaseName,
    },
    (message) => port.dispatch(message),
  );
  port = new TestWorkerPort((data) => core.handle(data));
  return { port, env };
}

/** In-memory worker port wired to the production core. */
class TestWorkerPort implements WorkerPort {
  terminated = false;
  #listeners = new Set<(event: { data?: unknown }) => void>();

  constructor(private readonly handleRequest: (data: unknown) => Promise<void>) {}

  postMessage(data: unknown): void {
    void this.handleRequest(data);
  }
  terminate(): void {
    this.terminated = true;
    this.#listeners.clear();
  }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    if (type === 'message') this.#listeners.add(listener);
  }
  dispatch(message: WorkerMessage): void {
    if (this.terminated) return;
    for (const listener of [...this.#listeners]) listener({ data: message });
  }
}

// ---------------------------------------------------------------------------
// Provider rig
// ---------------------------------------------------------------------------

interface Rig {
  fetchLog: FetchLog[];
  ports: TestWorkerPort[];
  envs: Record<string, unknown>[];
  factory(generate: (handle: GenerateHandle) => Promise<string>, options?: { stallOn?: string; webgpu?: HarnessConfig['webgpu'] }): () => WorkerPort;
}

function createRig(raw: Record<string, unknown>, files: readonly TestFile[], databaseName: string): Rig {
  const fetchLog: FetchLog[] = [];
  const ports: TestWorkerPort[] = [];
  const envs: Record<string, unknown>[] = [];
  return {
    fetchLog, ports, envs,
    factory(generate, options = {}) {
      return () => {
        const harness = createHarness({
          databaseName, fetch: servingFetch(files, fetchLog, { stallOn: options.stallOn }),
          generate, webgpu: options.webgpu,
        });
        ports.push(harness.port);
        envs.push(harness.env);
        return harness.port;
      };
    },
  };
}

function okGenerate(): (handle: GenerateHandle) => Promise<string> {
  return (handle) => {
    handle.emitToken();
    return Promise.resolve('{"waitSec":42}');
  };
}

// ---------------------------------------------------------------------------

/**
 * Drives fake time until a condition holds: the awaited condition is the test's,
 * never a guessed sleep. Use only after `vi.useFakeTimers()`.
 */
async function pumpUntil(predicate: () => boolean, steps = 20000): Promise<void> {
  for (let step = 0; step < steps && !predicate(); step += 1) {
    await vi.advanceTimersByTimeAsync(5);
  }
  expect(predicate(), 'pumped condition never became true').toBe(true);
}

afterEach(() => { vi.useRealTimers(); });

describe('LocalWebGPUProvider status machine', () => {
  it('checkCache is purely local: no Hub request, exact sizes, ORT forced to one thread', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-check');
    const provider = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
    try {
      const status = await provider.checkCache();
      expect(status.state).toBe('download-required');
      expect(status.webgpu).toBe('available');
      expect(status.totalBytes).toBe(files.reduce((sum, file) => sum + file.bytes.byteLength, 0));
      expect(status.downloadedBytes).toBe(0);
      expect(status.files.every((file) => file.state === 'missing')).toBe(true);
      expect(rig.fetchLog.filter((call) => call.url.startsWith(HUB))).toEqual([]);
      expect(rig.fetchLog.filter((call) => call.url === WASM_URL).length).toBeGreaterThan(0);
      const wasm = rig.envs[0]?.backends as { onnx: { wasm: Record<string, unknown> } };
      expect(wasm.onnx.wasm.numThreads).toBe(1);
      expect(wasm.onnx.wasm.proxy).toBe(false);
      expect((wasm.onnx.wasm.wasmPaths as { wasm: string }).wasm).toBe(WASM_URL);
    } finally {
      await provider.dispose();
    }
  });

  it('download verifies and caches every file; a cached manifest downloads nothing on recheck', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-download');
    const provider = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
    try {
      const done = await provider.download();
      expect(done.state).toBe('cached');
      expect(done.files.every((file) => file.state === 'complete')).toBe(true);
      expect(rig.fetchLog.filter((call) => call.url.startsWith(HUB))).toHaveLength(files.length);

      rig.fetchLog.length = 0;
      const second = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
      try {
        const status = await second.checkCache();
        expect(status.state).toBe('cached');
        expect(rig.fetchLog.some((call) => call.url.startsWith(HUB))).toBe(false);
      } finally {
        await second.dispose();
      }
    } finally {
      await provider.dispose();
    }
  });

  it('refuses to download without WebGPU, reports why, and still fetches nothing', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-nowebgpu');
    const provider = new LocalWebGPUProvider({
      manifest: raw,
      createWorker: rig.factory(okGenerate(), { webgpu: { available: false, reason: 'no adapter' } }),
    });
    try {
      await expect(provider.download()).rejects.toMatchObject({ code: 'webgpu-unavailable' });
      expect(provider.getStatus().state).toBe('unavailable');
      expect(rig.fetchLog.some((call) => call.url.startsWith(HUB))).toBe(false);
    } finally {
      await provider.dispose();
    }
  });

  it('refuses an f16 dtype on an adapter without shader-f16', async () => {
    const { raw, files } = await buildTestManifest();
    const f16 = { ...(JSON.parse(JSON.stringify(raw)) as Record<string, unknown>), dtype: 'q4f16', requiresShaderF16: true,
      files: files.map((file) => ({ path: file.path.replace('model_q4.onnx', 'model_q4f16.onnx'), size: file.bytes.byteLength, sha256: file.sha256 })) };
    const rig = createRig(f16, files, 'qh-provider-f16');
    const provider = new LocalWebGPUProvider({ manifest: f16, createWorker: rig.factory(okGenerate(), { webgpu: { available: true, shaderF16: false } }) });
    try {
      await expect(provider.download()).rejects.toMatchObject({ code: 'webgpu-unavailable' });
      expect(provider.getStatus().state).toBe('unavailable');
    } finally {
      await provider.dispose();
    }
  });

  it('cancel during a download terminates the worker, keeps completed files, parks at reinit-required', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-cancel-download');
    const provider = new LocalWebGPUProvider({ manifest: raw, graceMs: 1000, createWorker: rig.factory(okGenerate(), { stallOn: 'tokenizer.json' }) });
    try {
      const downloading = provider.download();
      await vi.waitFor(() => expect(rig.fetchLog.some((call) => call.url.endsWith('/tokenizer.json'))).toBe(true), { timeout: 5000 });
      await provider.cancel();
      await expect(downloading).rejects.toBeInstanceOf(LocalProviderError);
      expect(provider.getStatus().state).toBe('reinit-required');
      expect(rig.ports.at(-1)?.terminated).toBe(true);

      // Files that completed before the stall survive the terminate; the stalled one does not.
      const fresh = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
      try {
        const after = await fresh.checkCache();
        expect(after.files.find((file) => file.path === 'config.json')?.state).toBe('complete');
        expect(after.files.find((file) => file.path === 'tokenizer.json')?.state).toBe('missing');
      } finally {
        await fresh.dispose();
      }
    } finally {
      await provider.dispose();
    }
  });

  it('initialize reaches ready and reports compile time; generate returns the model text and token counts', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-ready');
    const provider = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
    try {
      await expect(provider.initialize()).rejects.toMatchObject({ code: 'download-required' });
      await provider.download();
      await provider.initialize();
      expect(provider.getStatus().state).toBe('ready');
      expect(provider.getStatus().compileMs).not.toBeNull();
      // A second initialize is a no-op, not an error or a second compile.
      await provider.initialize();
      expect(rig.fetchLog.filter((call) => call.url.startsWith(HUB))).toHaveLength(files.length);

      const result = await provider.generate({ messages: [{ role: 'system', content: 'x' }, { role: 'user', content: 'y' }], maxNewTokens: 64 });
      expect(result.text).toBe('{"waitSec":42}');
      expect(result.provider).toBe('local');
      expect(result.modelId).toBe(MODEL_ID);
      expect(result.finishReason).toBe('stop');
      expect(result.usage).toMatchObject({ promptTokens: 12, completionTokens: 1, cost: 0 });
      expect(provider.getStatus().lastGeneration).toMatchObject({ promptTokens: 12, completionTokens: 1, finishReason: 'stop' });
      await expect(provider.generate({ messages: [{ role: 'user', content: 'y' }], maxNewTokens: 0 })).rejects.toMatchObject({ code: 'invalid-request' });
    } finally {
      await provider.dispose();
    }
  });

  it('a second initialize while one is running waits for it instead of failing as busy', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-join');
    const provider = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
    try {
      await provider.download();
      const first = provider.initialize();
      const second = provider.initialize();
      await Promise.all([first, second]);
      expect(provider.getStatus().state).toBe('ready');
    } finally {
      await provider.dispose();
    }
  });

  it('cancel during prefill terminates the worker (reinit-required); initialize recovers it', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-prefill');
    let started = false;
    const stalled = async (handle: GenerateHandle): Promise<string> => {
      started = true;
      // No token is emitted, so the provider cannot interrupt at token granularity: prefill-like.
      for (let step = 0; step < 5000 && !handle.stopping.interrupted; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return 'never';
    };
    const provider = new LocalWebGPUProvider({ manifest: raw, graceMs: 1000, createWorker: rig.factory(stalled) });
    try {
      // IndexedDB work first: fake-indexeddb schedules with timers and deadlocks under fake timers.
      await seedCache(files, 'qh-provider-prefill');
      await provider.initialize();
      vi.useFakeTimers();

      const generating = provider.generate({ messages: [{ role: 'user', content: 'x' }], maxNewTokens: 32 });
      await pumpUntil(() => started);
      const cancelled = provider.cancel();
      // The worker only leaves its loop when time advances; the stop happens in the provider at once.
      await pumpUntil(() => provider.getStatus().state === 'reinit-required');
      await cancelled;
      await expect(generating).rejects.toMatchObject({ code: 'aborted' });
      expect(rig.ports.at(-1)?.terminated).toBe(true);

      vi.useRealTimers();
      await provider.initialize();
      expect(provider.getStatus().state).toBe('ready');
    } finally {
      await provider.dispose();
    }
  });

  it('cancel during decoding interrupts at token level, keeps the worker and returns to ready', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-decode');
    let firstTokenEmitted = false;
    const stalled = async (handle: GenerateHandle): Promise<string> => {
      handle.emitToken();
      firstTokenEmitted = true;
      for (let step = 0; step < 5000 && !handle.stopping.interrupted; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return 'cut';
    };
    const provider = new LocalWebGPUProvider({ manifest: raw, graceMs: 5000, createWorker: rig.factory(stalled) });
    try {
      await seedCache(files, 'qh-provider-decode');
      await provider.initialize();
      vi.useFakeTimers();

      const generating = provider.generate({ messages: [{ role: 'user', content: 'x' }], maxNewTokens: 32 });
      await pumpUntil(() => firstTokenEmitted);
      const cancelled = provider.cancel();
      await cancelled;
      await expect(generating).rejects.toMatchObject({ code: 'aborted' });
      // The stop published at once; the worker's interrupted turn still has to come home.
      await pumpUntil(() => provider.getStatus().lastGeneration?.firstTokenMs !== null && provider.getStatus().lastGeneration !== null);
      expect(provider.getStatus().state).toBe('ready');
      expect(rig.ports.at(-1)?.terminated).toBe(false);
      expect(provider.getStatus().lastGeneration?.finishReason).toBe('interrupted');
      // dispose() waits on a real grace timer: leave fake time before the finally block.
      vi.useRealTimers();
    } finally {
      await provider.dispose();
    }
  });

  it('a failed generation stops the worker: reinit-required, then a fresh initialize', async () => {
    const { raw, files } = await buildTestManifest();
    const rig = createRig(raw, files, 'qh-provider-failure');
    const provider = new LocalWebGPUProvider({
      manifest: raw,
      createWorker: rig.factory(async () => { throw new Error('device lost'); }),
    });
    try {
      await seedCache(files, 'qh-provider-failure');
      await provider.initialize();
      await expect(provider.generate({ messages: [{ role: 'user', content: 'x' }], maxNewTokens: 8 }))
        .rejects.toMatchObject({ code: 'worker-error', workerCode: 'generation-failed' });
      expect(provider.getStatus().state).toBe('reinit-required');
      expect(rig.ports.at(-1)?.terminated).toBe(true);
      await provider.initialize();
      expect(provider.getStatus().state).toBe('ready');
    } finally {
      await provider.dispose();
    }
  });

  it('clearCache cancels, stops the worker and leaves every file missing afterwards', async () => {
    const { raw, files } = await buildTestManifest();
    // clearCache deletes exactly the canonical model cache database, so this test must write there.
    const rig = createRig(raw, files, MODEL_CACHE_DB_NAME);
    const provider = new LocalWebGPUProvider({ manifest: raw, createWorker: rig.factory(okGenerate()) });
    try {
      await provider.download();
      await provider.clearCache();
      const status = await provider.checkCache();
      expect(status.files.every((file) => file.state === 'missing')).toBe(true);
      expect(status.downloadedBytes).toBe(0);
      expect(provider.getStatus().cache).toBe('available');
    } finally {
      await provider.dispose();
    }
  });
});

/** Fills the model cache through the production downloader, bypassing the provider's adapter gate. */
async function seedCache(files: readonly TestFile[], databaseName: string): Promise<void> {
  const { raw } = await buildTestManifest();
  const cache: ModelCacheType = await ModelCache.open(databaseName);
  try {
    await downloadManifestFiles({
      cache,
      manifest: parseModelManifest(raw),
      ortVersion: ORT_VERSION,
      fetch: servingFetch(files, []),
      signal: new AbortController().signal,
      flushBytes: 16,
    });
  } finally {
    cache.close();
  }
}
