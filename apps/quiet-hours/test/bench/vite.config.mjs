/**
 * Production-style build for the model benchmark page only: no IWSDK plugin,
 * no app entry. The model worker is bundled exactly as the app bundles it
 * (ES module worker, lazy Transformers.js chunk, ORT WebAssembly from the same
 * `onnxruntime-web` package), so the benchmark exercises the production worker.
 *
 *   node test/bench/run-model-bench.mjs      (builds through this config)
 */
import { defineConfig } from 'vite';

export default defineConfig({
  root: new URL('./', import.meta.url).pathname,
  publicDir: false,
  base: './',
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'esnext',
    rollupOptions: { input: new URL('./bench.html', import.meta.url).pathname },
  },
  esbuild: { target: 'esnext' },
});
