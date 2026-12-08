import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cacheKey, cacheNamespace, parseModelManifest } from '../../../src/inference/local/model-manifest.js';
import lfm from '../../../public/models/lfm2.5-350m-onnx-q4.json';
import { HubFileCache } from '../../../src/inference/worker/hub-file-cache.js';
import { inspectCache, isVerified, sha256Hex } from '../../../src/inference/worker/model-downloader.js';
import { ModelCache } from '../../../src/inference/worker/model-cache.js';
import type { CompleteRecord } from '../../../src/inference/worker/model-cache.js';
import type { ModelFileEntry } from '../../../src/inference/local/model-manifest.js';

const MANIFEST = parseModelManifest(lfm);
const ORT_VERSION = '1.31.0-dev.test';
const NAMESPACE = cacheNamespace(MANIFEST, ORT_VERSION);

let sequence = 0;
const databaseName = (): string => `qh-test-model-cache-${sequence += 1}`;

const caches: ModelCache[] = [];
async function openCache(): Promise<ModelCache> {
  const cache = await ModelCache.open(databaseName());
  caches.push(cache);
  return cache;
}

beforeEach(() => { sequence = 0; });
afterEach(async () => {
  for (const cache of caches.splice(0)) cache.close();
});

function complete(key: string, path: string, size: number, sha256: string, blob = new Blob([new Uint8Array(size)])): Omit<CompleteRecord, 'completedAt'> {
  return { key, namespace: NAMESPACE, path, status: 'complete', size, sha256, blob };
}

async function fileEntry(path: string, bytes: Uint8Array): Promise<ModelFileEntry> {
  return { path, size: bytes.byteLength, sha256: await sha256Hex(new Blob([bytes])) };
}

describe('verified cache records', () => {
  it('treats a record as complete only when size, digest and blob agree with the manifest', async () => {
    const entry = await fileEntry('config.json', new Uint8Array(64));
    const wrongSize = complete(cacheKey(NAMESPACE, entry.path), entry.path, entry.size + 1, entry.sha256);
    const wrongDigest = complete(cacheKey(NAMESPACE, entry.path), entry.path, entry.size, '0'.repeat(64));
    const right = complete(cacheKey(NAMESPACE, entry.path), entry.path, entry.size, entry.sha256);
    expect(isVerified(wrongSize as CompleteRecord, entry)).toBe(false);
    expect(isVerified(wrongDigest as CompleteRecord, entry)).toBe(false);
    expect(isVerified({ ...right, blob: new Blob([new Uint8Array(3)]) } as CompleteRecord, entry)).toBe(false);
    expect(isVerified({ ...right, completedAt: 0 } as CompleteRecord, entry)).toBe(true);
  });

  it('reports only verified files as cached; a missing digest is not a cache hit', async () => {
    const cache = await openCache();
    const entry = await fileEntry('config.json', new Uint8Array(32));
    await cache.storeComplete(complete(cacheKey(NAMESPACE, entry.path), entry.path, entry.size, entry.sha256));
    // The cache holds a plausible config.json, but the manifest under test is the real pinned
    // one: its digest differs, so the stored file must not count as a hit.
    const manifest = { ...MANIFEST, byPath: new Map(MANIFEST.byPath), files: [...MANIFEST.files] };
    const report = await inspectCache(cache, manifest, ORT_VERSION);
    expect(report.complete).toBe(false);
    expect(report.files.find((file) => file.path === entry.path)?.complete).toBe(false);
    expect(report.cachedBytes).toBe(0);
  });

  it('reports a fully cached manifest as complete', async () => {
    const cache = await openCache();
    const entries: ModelFileEntry[] = [];
    for (const file of MANIFEST.files) {
      const bytes = new Uint8Array(file.size > 128 ? 128 : file.size);
      const testable = await fileEntry(file.path, bytes);
      entries.push(testable);
      await cache.storeComplete(complete(cacheKey(NAMESPACE, file.path), file.path, testable.size, testable.sha256, new Blob([bytes])));
    }
    const manifest = { ...MANIFEST, files: entries, totalBytes: entries.reduce((sum, file) => sum + file.size, 0) };
    const report = await inspectCache(cache, manifest, ORT_VERSION);
    expect(report.complete).toBe(true);
    expect(report.cachedBytes).toBe(report.totalBytes);
    expect(report.missingBytes).toBe(0);
  });
});

describe('incomplete downloads', () => {
  it('keeps temp records out of the cache until they are promoted', async () => {
    const cache = await openCache();
    const key = cacheKey(NAMESPACE, 'tokenizer.json');
    let temp = { key, namespace: NAMESPACE, path: 'tokenizer.json', status: 'temp' as const,
      expectedSize: 100, expectedSha256: 'a'.repeat(64), chunkCount: 0, receivedBytes: 0, updatedAt: 0 };
    temp = await cache.appendChunks(temp, [new Blob([new Uint8Array(40)])]);
    temp = await cache.appendChunks(temp, [new Blob([new Uint8Array(20)])]);

    const record = await cache.getRecord(key);
    expect(record?.status).toBe('temp');
    expect((await cache.loadChunks(key)).reduce((sum, blob) => sum + blob.size, 0)).toBe(60);
    // A temp record is never served to Transformers.js.
    const report = await inspectCache(cache, MANIFEST, ORT_VERSION);
    expect(report.files.find((file) => file.path === 'tokenizer.json')?.complete).toBe(false);

    await cache.storeComplete(complete(key, 'tokenizer.json', 60, await sha256Hex(new Blob([new Uint8Array(60)]))));
    const promoted = await cache.getRecord(key);
    expect(promoted?.status).toBe('complete');
    expect(await cache.loadChunks(key)).toEqual([]);
  });

  it('drops temp records and their chunks at init', async () => {
    const cache = await openCache();
    const tempKey = cacheKey(NAMESPACE, 'onnx/model_q4.onnx');
    const keepKey = cacheKey(NAMESPACE, 'config.json');
    const entry = await fileEntry('config.json', new Uint8Array(16));
    let temp = { key: tempKey, namespace: NAMESPACE, path: 'onnx/model_q4.onnx', status: 'temp' as const,
      expectedSize: 999, expectedSha256: 'b'.repeat(64), chunkCount: 0, receivedBytes: 0, updatedAt: 0 };
    temp = await cache.appendChunks(temp, [new Blob([new Uint8Array(999)])]);
    await cache.storeComplete(complete(keepKey, entry.path, entry.size, entry.sha256, new Blob([new Uint8Array(16)])));

    const purged = await cache.purgeIncomplete();
    expect(purged).toEqual([{ namespace: NAMESPACE, path: 'onnx/model_q4.onnx', receivedBytes: 999 }]);
    expect(await cache.getRecord(tempKey)).toBeUndefined();
    expect(await cache.loadChunks(tempKey)).toEqual([]);
    expect((await cache.getRecord(keepKey))?.status).toBe('complete');
    expect(await cache.purgeIncomplete()).toEqual([]);
  });

  it('removes complete files that belong to another namespace', async () => {
    const cache = await openCache();
    const entry = await fileEntry('config.json', new Uint8Array(16));
    const staleNamespace = `${NAMESPACE}-stale`;
    await cache.storeComplete({ ...complete(cacheKey(staleNamespace, entry.path), entry.path, entry.size, entry.sha256), namespace: staleNamespace });
    await cache.storeComplete(complete(cacheKey(NAMESPACE, entry.path), entry.path, entry.size, entry.sha256));

    const pruned = await cache.pruneOtherNamespaces(NAMESPACE);
    expect(pruned).toEqual([{ namespace: staleNamespace, path: entry.path, size: entry.size }]);
    expect(await cache.getRecord(cacheKey(staleNamespace, entry.path))).toBeUndefined();
    expect((await cache.getRecord(cacheKey(NAMESPACE, entry.path)))?.status).toBe('complete');
  });
});

describe('Transformers.js cache adapter', () => {
  it('serves only manifest files with a matching digest and refuses to store wrong bytes', async () => {
    const cache = await openCache();
    const bytes = new Uint8Array(24);
    const entry = await fileEntry('config.json', bytes);
    const manifest = { ...MANIFEST, byPath: new Map([[entry.path, entry]]), files: [entry] };
    const adapter = new HubFileCache(cache, manifest, ORT_VERSION);

    const missing = await adapter.match(`https://huggingface.co/${manifest.modelId}/resolve/${manifest.revision}/unknown.txt`);
    expect(missing).toBeUndefined();

    const url = `https://huggingface.co/${manifest.modelId}/resolve/${manifest.revision}/${entry.path}`;
    expect(await adapter.match(url)).toBeUndefined();
    await adapter.put(url, new Response(bytes));
    const served = await adapter.match(url);
    expect(served).not.toBeUndefined();
    expect(new Uint8Array(await served!.arrayBuffer())).toEqual(bytes);

    await expect(adapter.put(url, new Response(new Uint8Array(5)))).rejects.toThrow(/bytes arrived/);
    // Same size, different content: the digest must catch it.
    await expect(adapter.put(url, new Response(new Uint8Array(24).fill(7)))).rejects.toThrow(/SHA-256/);
    // The adapter never caches the `main` alias with foreign bytes: the pinned revision is what is answered.
    const mainUrl = `https://huggingface.co/${manifest.modelId}/resolve/main/${entry.path}`;
    await expect(adapter.put(mainUrl, new Response(new Uint8Array(7)))).rejects.toThrow(/bytes arrived/);
  });
});
