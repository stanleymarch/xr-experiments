/**
 * The only place that touches Transformers.js configuration. The module is
 * imported lazily by the worker core; nothing here runs on the main thread.
 *
 * Design points:
 * - remote models are disabled: files reach the cache only through the
 *   verified downloader, and a fetch guard backs that flag up;
 * - the cache is the app's Dexie store, never the Cache API;
 * - ONNX Runtime's WebAssembly comes from this app's own assets, at the version
 *   of the bundled `onnxruntime-web`, single-threaded so that GitHub Pages
 *   (no COOP/COEP) works; no proxy worker.
 */
import type { AllTasks } from '@huggingface/transformers';
import type * as Transformers from '@huggingface/transformers';
import { isHubUrl } from '../local/model-manifest.js';
import type { HubFileCache } from './hub-file-cache.js';

export type TransformersModule = typeof Transformers;
/** Transformers.js' own contract for a `text-generation` pipeline instance. */
export type TextGenerator = AllTasks['text-generation'];

export interface RuntimeEnvironment {
  ortWasmUrl: string;
  fetch: typeof fetch;
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

/** Applies every setting that does not depend on the cache database. Returns the bundled ORT version. */
export function configureTransformers(runtime: TransformersModule, environment: RuntimeEnvironment): string {
  const { env } = runtime;
  env.allowLocalModels = false;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useWasmCache = false;
  env.useCustomCache = false;
  env.customCache = null;

  const onnx = env.backends.onnx;
  const wasm = onnx.wasm;
  if (wasm === undefined) throw new Error('The bundled ONNX Runtime exposes no WebAssembly environment.');
  wasm.numThreads = 1;
  wasm.proxy = false;
  wasm.wasmPaths = { wasm: environment.ortWasmUrl };

  // Even if a future code path ignored `allowRemoteModels`, no Hub request leaves this worker.
  const fetchImpl = environment.fetch;
  env.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (isHubUrl(url)) {
      return Promise.reject(new Error(`Blocked Hub request outside the verified downloader: ${url}`));
    }
    return fetchImpl(input, init);
  };

  const ortVersion = onnx.versions?.web;
  if (!ortVersion) throw new Error('The bundled ONNX Runtime does not report its web version.');
  return ortVersion;
}

/** Routes Transformers.js file reads through the verified cache. */
export function attachCustomCache(runtime: TransformersModule, cache: HubFileCache): void {
  const { env } = runtime;
  env.customCache = cache;
  env.useCustomCache = true;
}

export function loadTransformers(): Promise<TransformersModule> {
  return import('@huggingface/transformers');
}
