#!/usr/bin/env node
/**
 * Dependency-free static server for the production build (`dist/`), mounted
 * under the GitHub Pages publish prefix so the app is tested from the same
 * nested path it is published to.
 *
 *   node test/serve-dist.mjs [--port 4175] [--prefix /xr-experiments/iwsdk/quiet-hours/]
 *
 * Deliberately NOT a single-page application server: a missing file is a 404,
 * never the HTML shell, so a wrong asset URL fails the suite loudly instead of
 * surfacing later as a script, JSON or WASM parse error. There is no directory
 * listing and nothing is served outside the prefix (an absolute-root URL would
 * hit another experience on GitHub Pages; here it must 404 too).
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Explicit asset MIME types; unknown extensions remain byte streams. */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml',
  '.pdf': 'application/pdf',
};

/** Parse `--port` / `--prefix` (both `--flag value` and `--flag=value`). */
function parseArguments(argv) {
  const options = { port: 4175, prefix: '/xr-experiments/iwsdk/quiet-hours/' };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const equals = argument.indexOf('=');
    const name = equals === -1 ? argument : argument.slice(0, equals);
    const inline = equals === -1 ? undefined : argument.slice(equals + 1);
    if (name !== '--port' && name !== '--prefix') {
      throw new Error(`Unknown argument "${argument}". Usage: node test/serve-dist.mjs [--port 4175] [--prefix /path/].`);
    }
    const value = inline ?? argv[index + 1];
    if (value === undefined || (inline === undefined && value.startsWith('--'))) {
      throw new Error(`"${name}" needs a value.`);
    }
    if (inline === undefined) index += 1;
    if (name === '--port') {
      if (!/^\d+$/u.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error(`Invalid port "${value}".`);
      options.port = Number(value);
    } else {
      if (!value.startsWith('/') || value.includes('?') || value.includes('#') || /[%\\\s]/u.test(value)) {
        throw new Error(`Invalid prefix "${value}". It must be an absolute URL path such as /xr-experiments/iwsdk/quiet-hours/.`);
      }
      options.prefix = value.endsWith('/') ? value : `${value}/`;
    }
  }
  return options;
}

const { port, prefix } = parseArguments(process.argv.slice(2));
/** Sibling `dist/` of this script's app root, independent of the caller's cwd. */
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const prefixWithoutSlash = prefix.slice(0, -1);

function text(response, status, message) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(message), 'cache-control': 'no-store' });
  response.end(message);
}

async function handle(request, response) {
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
  if (pathname === prefixWithoutSlash) {
    response.writeHead(301, { location: prefix });
    return response.end();
  }
  // Nothing outside the publish prefix exists for this experience.
  if (pathname !== prefix && !pathname.startsWith(prefix)) return text(response, 404, 'Not Found');
  const target = resolve(root, pathname.slice(prefix.length));
  if (target !== resolve(root) && !target.startsWith(`${resolve(root)}${sep}`)) return text(response, 404, 'Not Found');
  let info;
  try {
    info = await stat(target);
  } catch {
    return text(response, 404, 'Not Found');
  }
  let file = target;
  if (info.isDirectory()) {
    // As on static hosts: a directory serves its index.html if present, never a listing.
    if (!pathname.endsWith('/')) return text(response, 404, 'Not Found');
    file = resolve(target, 'index.html');
    try {
      info = await stat(file);
      if (!info.isFile()) return text(response, 404, 'Not Found');
    } catch {
      return text(response, 404, 'Not Found');
    }
  } else if (!info.isFile()) {
    return text(response, 404, 'Not Found');
  }
  response.writeHead(200, {
    'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': info.size,
    'cache-control': 'no-cache',
    'last-modified': info.mtime.toUTCString(),
  });
  if (request.method === 'HEAD') return response.end();
  createReadStream(file).pipe(response);
}

const server = createServer((request, response) => {
  handle(request, response).catch(() => text(response, 500, 'Internal Server Error'));
});
server.on('error', (error) => {
  console.error(`serve-dist: ${error.message} (port ${port})`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`serve-dist: ${root} at http://127.0.0.1:${port}${prefix}`);
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    console.log(`serve-dist: stopping on ${signal}`);
    server.close();
    server.closeAllConnections();
  });
}
