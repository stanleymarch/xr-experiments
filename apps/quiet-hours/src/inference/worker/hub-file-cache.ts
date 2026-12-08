/**
 * Cache-like adapter that lets Transformers.js read model files from the
 * verified Dexie cache (`env.useCustomCache = true`).
 *
 * Only manifest files are ever answered. Transformers.js probes
 * `/resolve/main/` while discovering files even when a pinned revision was
 * requested, so that alias is served from the pinned revision; nothing else.
 */
import { cacheKey, cacheNamespace, manifestEntryForUrl } from '../local/model-manifest.js';
import type { ModelManifest } from '../local/model-manifest.js';
import type { ModelCache } from './model-cache.js';
import { WorkerFailureError } from './failure.js';
import { isVerified, sha256Hex } from './model-downloader.js';

export class HubFileCache {
  private readonly namespace: string;

  constructor(private readonly cache: ModelCache, private readonly manifest: ModelManifest, ortVersion: string) {
    this.namespace = cacheNamespace(manifest, ortVersion);
  }

  async match(request: string): Promise<Response | undefined> {
    const entry = manifestEntryForUrl(this.manifest, request);
    if (entry === null) return undefined;
    const record = await this.cache.getRecord(cacheKey(this.namespace, entry.path));
    if (record === undefined || record.status !== 'complete' || !isVerified(record, entry)) return undefined;
    return new Response(record.blob, { status: 200, headers: {
      'content-length': String(record.size),
      'content-type': 'application/octet-stream',
      'last-modified': new Date(record.completedAt).toUTCString(),
    } });
  }

  /**
   * Remote models are disabled, so Transformers.js should never hand over a
   * body. If it does, the body is stored only when it is exactly the manifest
   * file: right size, right SHA-256.
   */
  async put(request: string, response: Response): Promise<void> {
    const entry = manifestEntryForUrl(this.manifest, request);
    if (entry === null) return;
    const blob = await response.blob();
    if (blob.size !== entry.size) {
      throw new WorkerFailureError('size-mismatch', `Refusing to cache ${entry.path}: ${blob.size} bytes arrived, the pinned manifest expects ${entry.size}.`);
    }
    const sha256 = await sha256Hex(blob);
    if (sha256 !== entry.sha256) {
      throw new WorkerFailureError('checksum-mismatch', `Refusing to cache ${entry.path}: SHA-256 differs from the pinned manifest.`);
    }
    await this.cache.storeComplete({ key: cacheKey(this.namespace, entry.path), namespace: this.namespace,
      path: entry.path, status: 'complete', size: blob.size, sha256, blob });
  }
}
