#!/usr/bin/env node
/**
 * Dependency-free static server for the benchmark build (`test/bench/dist/`),
 * mounted under the GitHub Pages publish prefix so the worker, its lazy chunk
 * and the ORT WebAssembly are fetched from the same nested path they will have
 * in production.
 *
 * Like `test/serve-dist.mjs` (which serves the app `dist/` and is owned by the
 * e2e suite) this is deliberately not a single-page server: a missing file is a
 * 404, never the HTML shell, so a wrong relative URL fails here instead of
 * surfacing later as a script or WebAssembly parse error.
 *
 *   node test/bench/serve.mjs [--port 4183] [--prefix /xr-experiments/iwsdk/quiet-hours/]
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The file types the benchmark build emits, with the MIME types GitHub Pages serves. */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

export const DEFAULT_PORT = 4183;
export const DEFAULT_PREFIX = '/xr-experiments/iwsdk/quiet-hours/';
const ROOT = fileURLToPath(new URL('./dist/', import.meta.url));

function text(response, status, message) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(message), 'cache-control': 'no-store' });
  response.end(message);
}

async function handle(request, response, prefix) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('allow', 'GET, HEAD');
    return text(response, 405, 'Method Not Allowed');
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    return text(response, 400, 'Bad Request');
  }
  // Nothing outside the publish prefix exists for this experience.
  if (pathname !== prefix && !pathname.startsWith(prefix)) return text(response, 404, 'Not Found');
  const relative = pathname === prefix ? 'bench.html' : pathname.slice(prefix.length);
  const target = resolve(ROOT, relative);
  if (!target.startsWith(`${resolve(ROOT)}${sep}`)) return text(response, 404, 'Not Found');
  let info;
  try {
    info = await stat(target);
  } catch {
    return text(response, 404, 'Not Found');
  }
  if (!info.isFile()) return text(response, 404, 'Not Found');
  response.writeHead(200, {
    'content-type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'content-length': info.size,
    'cache-control': 'no-store',
  });
  if (request.method === 'HEAD') return response.end();
  createReadStream(target).pipe(response);
}

/** Starts the server on 127.0.0.1 and resolves with its origin and a `close()` function. */
export function startServer({ port = DEFAULT_PORT, prefix = DEFAULT_PREFIX } = {}) {
  const server = createServer((request, response) => {
    handle(request, response, prefix).catch(() => text(response, 500, 'Internal Server Error'));
  });
  const { promise, resolve, reject } = Promise.withResolvers();
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    resolve({
      origin: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}`,
      url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}${prefix}`,
      close: () => new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
    });
  });
  return promise;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argument = (name, fallback) => {
    const index = process.argv.indexOf(name);
    return index === -1 ? fallback : process.argv[index + 1];
  };
  const served = await startServer({ port: Number(argument('--port', DEFAULT_PORT)), prefix: argument('--prefix', DEFAULT_PREFIX) });
  console.log(`bench-serve: ${ROOT} at ${served.url}`);
}
