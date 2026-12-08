/**
 * Module worker entry for local inference. This is the only production file
 * that knows it runs in a worker; Transformers.js itself is imported lazily
 * by the core, so starting the worker costs neither a download nor a parse of
 * the runtime. ONNX Runtime's WebAssembly is resolved by the bundler from the
 * same `onnxruntime-web` package as the JavaScript, at build time.
 */
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import type { HostRequest } from './protocol.js';
import type { WorkerMessage } from './protocol.js';
import { ModelWorkerCore } from './model-worker-core.js';

const core = new ModelWorkerCore({ ortWasmUrl }, (message: WorkerMessage) => {
  self.postMessage(message);
});

self.onmessage = (event: MessageEvent<HostRequest>) => {
  void core.handle(event.data);
};
