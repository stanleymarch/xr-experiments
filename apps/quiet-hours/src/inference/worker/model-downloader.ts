/**
 * Explicit, verified download of the manifest's files from the Hub into the
 * model cache. This is the only code that may request model files remotely,
 * and it runs only after the person at the device agreed to the exact size.
 *
 * Per file: stream the body, persisting chunks as a `temp` record while they
 * arrive; then check the byte count and SHA-256 against the manifest; only
 * then promote to a `complete` record. A cancelled or failed transfer leaves
 * no complete record behind.
 */
import { cacheKey, cacheNamespace, hubFileUrl } from '../local/model-manifest.js';
import type { ModelFileEntry, ModelManifest } from '../local/model-manifest.js';
import type { CompleteRecord, ModelCache, TempRecord } from './model-cache.js';
import type { CacheReport, DownloadPhase, DownloadProgress, FileCacheState } from './protocol.js';
import { describeError, WorkerFailureError } from './failure.js';

/** Chunks are persisted once this many bytes have arrived in memory. */
const DEFAULT_FLUSH_BYTES = 8 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 100;

export interface DownloadContext {
  cache: ModelCache;
  manifest: ModelManifest;
  ortVersion: string;
  fetch: typeof fetch;
  signal: AbortSignal;
  flushBytes?: number;
  now?: () => number;
  onProgress?: (progress: DownloadProgress) => void;
}

/** True when the stored bytes are exactly the manifest's file. */
export function isVerified(record: CompleteRecord, entry: ModelFileEntry): boolean {
  return record.size === entry.size && record.sha256 === entry.sha256 && record.blob.size === entry.size;
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new WorkerFailureError('internal', 'Web Crypto is unavailable, so downloads cannot be verified.');
  const digest = await subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Local presence check: reads the cache only and never contacts the Hub. */
export async function inspectCache(cache: ModelCache, manifest: ModelManifest, ortVersion: string): Promise<CacheReport> {
  const complete = new Map((await cache.completeRecords(cacheNamespace(manifest, ortVersion))).map((record) => [record.path, record]));
  let cachedBytes = 0;
  const files: FileCacheState[] = manifest.files.map((entry) => {
    const record = complete.get(entry.path);
    const ok = record !== undefined && isVerified(record, entry);
    if (ok) cachedBytes += entry.size;
    return { path: entry.path, size: entry.size, complete: ok };
  });
  const missingBytes = manifest.totalBytes - cachedBytes;
  return { state: 'available', files, totalBytes: manifest.totalBytes, cachedBytes, missingBytes, complete: missingBytes === 0 };
}

function contentLength(response: Response): number | null {
  const header = response.headers.get('content-length');
  if (header === null) return null;
  const value = Number(header);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function downloadFile(context: DownloadContext, entry: ModelFileEntry, fileIndex: number, cachedBytes: number): Promise<void> {
  const { cache, manifest, ortVersion, fetch, signal } = context;
  const now = context.now ?? Date.now;
  const flushBytes = context.flushBytes ?? DEFAULT_FLUSH_BYTES;
  const namespace = cacheNamespace(manifest, ortVersion);
  const key = cacheKey(namespace, entry.path);
  const fileCount = manifest.files.length;
  const progress = (phase: DownloadPhase, receivedBytes: number) =>
    context.onProgress?.({ path: entry.path, phase, receivedBytes, size: entry.size, fileIndex, fileCount,
      cachedBytes: cachedBytes + receivedBytes, totalBytes: manifest.totalBytes });

  // Bytes left by an earlier, terminated attempt are never resumed: start clean.
  await cache.discardTemp(key);
  signal.throwIfAborted();

  const url = hubFileUrl(manifest.modelId, manifest.revision, entry.path);
  let response: Response;
  try {
    response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit', redirect: 'follow' });
  } catch (error) {
    if (signal.aborted) throw new WorkerFailureError('aborted', `Download of ${entry.path} was cancelled.`);
    throw new WorkerFailureError('download-network', `Could not reach the Hub for ${entry.path}: ${describeError(error)}.`);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new WorkerFailureError('download-http', `The Hub answered HTTP ${response.status} for ${entry.path} at revision ${manifest.revision.slice(0, 12)}.`);
  }
  const declared = contentLength(response);
  if (declared !== null && declared !== entry.size) {
    void response.body?.cancel().catch(() => undefined);
    throw new WorkerFailureError('size-mismatch', `The Hub offers ${declared} bytes for ${entry.path}, the pinned manifest expects ${entry.size}.`);
  }
  if (!response.body) throw new WorkerFailureError('download-network', `The Hub returned no body for ${entry.path}.`);

  let temp: TempRecord = { key, namespace, path: entry.path, status: 'temp', expectedSize: entry.size, expectedSha256: entry.sha256,
    chunkCount: 0, receivedBytes: 0, updatedAt: now() };
  const reader = response.body.getReader();
  let pending: Blob[] = [];
  let pendingBytes = 0;
  let received = 0;
  let lastReport = 0;
  try {
    progress('streaming', 0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > entry.size) {
        throw new WorkerFailureError('size-mismatch', `${entry.path} delivered more than the pinned ${entry.size} bytes.`);
      }
      pending.push(new Blob([value]));
      pendingBytes += value.byteLength;
      if (pendingBytes >= flushBytes) {
        temp = await cache.appendChunks(temp, pending);
        pending = [];
        pendingBytes = 0;
      }
      const stamp = now();
      if (stamp - lastReport >= PROGRESS_INTERVAL_MS || received === entry.size) {
        lastReport = stamp;
        progress('streaming', received);
      }
    }
    if (received !== entry.size) {
      throw new WorkerFailureError('size-mismatch', `${entry.path} ended after ${received} bytes, the pinned manifest expects ${entry.size}.`);
    }
    progress('verifying', received);
    const stored = temp.chunkCount > 0 ? await cache.loadChunks(key) : [];
    const blob = new Blob([...stored, ...pending], { type: 'application/octet-stream' });
    const sha256 = await sha256Hex(blob);
    if (sha256 !== entry.sha256) {
      throw new WorkerFailureError('checksum-mismatch', `${entry.path} does not match its pinned SHA-256 (got ${sha256.slice(0, 16)}..., expected ${entry.sha256.slice(0, 16)}...).`);
    }
    progress('storing', received);
    await cache.storeComplete({ key, namespace, path: entry.path, status: 'complete', size: entry.size, sha256, blob });
  } catch (error) {
    await cache.discardTemp(key).catch(() => undefined);
    if (signal.aborted) throw new WorkerFailureError('aborted', `Download of ${entry.path} was cancelled.`);
    throw error;
  } finally {
    pending = [];
    reader.releaseLock();
  }
}

/** Downloads every missing manifest file in manifest order and returns the resulting cache report. */
export async function downloadManifestFiles(context: DownloadContext): Promise<CacheReport> {
  const namespace = cacheNamespace(context.manifest, context.ortVersion);
  const complete = new Map((await context.cache.completeRecords(namespace)).map((record) => [record.path, record]));
  let cachedBytes = 0;
  for (let index = 0; index < context.manifest.files.length; index += 1) {
    const entry = context.manifest.files[index];
    context.signal.throwIfAborted();
    const existing = complete.get(entry.path);
    if (existing !== undefined && isVerified(existing, entry)) {
      cachedBytes += entry.size;
      continue;
    }
    await downloadFile(context, entry, index, cachedBytes);
    cachedBytes += entry.size;
  }
  return inspectCache(context.cache, context.manifest, context.ortVersion);
}
