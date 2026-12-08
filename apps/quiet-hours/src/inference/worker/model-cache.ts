/**
 * Verified model-file cache over IndexedDB (`quiet-hours-model-cache`), kept
 * strictly apart from the session database.
 *
 * A file is either a `temp` record (partially received chunks, never served)
 * or a `complete` record (a Blob whose size and SHA-256 matched the manifest).
 * Promotion is one transaction: the complete record replaces the temp record
 * and its chunks disappear atomically.
 */
import Dexie from 'dexie';
import type { EntityTable } from 'dexie';
import { MODEL_CACHE_DB_NAME } from './protocol.js';

export interface CompleteRecord {
  key: string;
  namespace: string;
  path: string;
  status: 'complete';
  size: number;
  sha256: string;
  blob: Blob;
  completedAt: number;
}

export interface TempRecord {
  key: string;
  namespace: string;
  path: string;
  status: 'temp';
  expectedSize: number;
  expectedSha256: string;
  chunkCount: number;
  receivedBytes: number;
  updatedAt: number;
}

export type FileRecord = CompleteRecord | TempRecord;

export interface ChunkRecord { id: string; fileKey: string; index: number; blob: Blob }

export interface PurgedTemp { namespace: string; path: string; receivedBytes: number }

export type CacheStorageFailure = 'unavailable' | 'quota' | 'storage';

/** Storage-level failure; `reason` decides between `cache-unavailable` and a retryable error. */
export class CacheStorageError extends Error {
  readonly reason: CacheStorageFailure;
  constructor(reason: CacheStorageFailure, message: string) {
    super(message);
    this.name = 'CacheStorageError';
    this.reason = reason;
  }
}

class ModelCacheDatabase extends Dexie {
  files!: EntityTable<FileRecord, 'key'>;
  chunks!: EntityTable<ChunkRecord, 'id'>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      files: 'key, status, namespace, [namespace+status]',
      chunks: 'id, fileKey',
    });
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return Object.prototype.toString.call(error);
}

function isQuota(error: unknown): boolean {
  const candidates: unknown[] = [error];
  if (typeof error === 'object' && error !== null) {
    if ('inner' in error) candidates.push(error.inner);
    if ('failures' in error && Array.isArray(error.failures)) candidates.push(...error.failures);
  }
  return candidates.some((item) => typeof item === 'object' && item !== null &&
    'name' in item && item.name === 'QuotaExceededError');
}

/** Translates a thrown IndexedDB/Dexie error into the typed storage failure. */
export function cacheStorageError(error: unknown, action: string): CacheStorageError {
  if (error instanceof CacheStorageError) return error;
  if (isQuota(error)) return new CacheStorageError('quota', `Storage quota exceeded while ${action}.`);
  return new CacheStorageError('storage', `Model cache storage failed while ${action}: ${describe(error)}.`);
}

function chunkId(fileKey: string, index: number): string {
  return `${fileKey}#${String(index).padStart(8, '0')}`;
}

export class ModelCache {
  private closed = false;

  private constructor(private readonly db: ModelCacheDatabase, private readonly now: () => number) {}

  static async open(name: string = MODEL_CACHE_DB_NAME, now: () => number = Date.now): Promise<ModelCache> {
    const db = new ModelCacheDatabase(name);
    try {
      await db.open();
    } catch (error) {
      throw cacheStorageError(error, `opening the model cache database "${name}"`);
    }
    return new ModelCache(db, now);
  }

  private async run<T>(action: string, work: () => Promise<T>): Promise<T> {
    if (this.closed) throw new CacheStorageError('unavailable', 'The model cache database is closed.');
    try {
      return await work();
    } catch (error) {
      throw cacheStorageError(error, action);
    }
  }

  /** Drops every temp record and its chunks; returns what was discarded. */
  async purgeIncomplete(): Promise<PurgedTemp[]> {
    return this.run('discarding incomplete downloads', () =>
      this.db.transaction('rw', this.db.files, this.db.chunks, async () => {
        const temps = (await this.db.files.toArray()).filter((record): record is TempRecord => record.status === 'temp');
        const keys = temps.map((record) => record.key);
        if (keys.length > 0) {
          await this.db.chunks.where('fileKey').anyOf(keys).delete();
          await this.db.files.bulkDelete(keys);
        }
        return temps.map((record) => ({ namespace: record.namespace, path: record.path, receivedBytes: record.receivedBytes }));
      }));
  }

  /** Removes complete files that belong to another namespace; their bytes can never be served again. */
  async pruneOtherNamespaces(namespace: string): Promise<{ namespace: string; path: string; size: number }[]> {
    return this.run('pruning obsolete model revisions', () =>
      this.db.transaction('rw', this.db.files, this.db.chunks, async () => {
        const stale = (await this.db.files.where('status').equals('complete').toArray())
          .filter((record): record is CompleteRecord => record.status === 'complete' && record.namespace !== namespace);
        if (stale.length === 0) return [];
        const keys = stale.map((record) => record.key);
        await this.db.files.bulkDelete(keys);
        await this.db.chunks.where('fileKey').anyOf(keys).delete();
        return stale.map((record) => ({ namespace: record.namespace, path: record.path, size: record.size }));
      }));
  }

  async completeRecords(namespace: string): Promise<CompleteRecord[]> {
    return this.run('reading cached files', async () => {
      const records = await this.db.files.where('[namespace+status]').equals([namespace, 'complete']).toArray();
      return records.filter((record): record is CompleteRecord => record.status === 'complete');
    });
  }

  async getRecord(key: string): Promise<FileRecord | undefined> {
    return this.run('reading a cached file', () => this.db.files.get(key));
  }

  /** Persists newly received chunks and the running totals in one transaction. */
  async appendChunks(record: TempRecord, chunks: readonly Blob[]): Promise<TempRecord> {
    const received = chunks.reduce((sum, blob) => sum + blob.size, 0);
    const index = record.chunkCount;
    const rows: ChunkRecord[] = chunks.map((blob, offset) => ({ id: chunkId(record.key, index + offset), fileKey: record.key, index: index + offset, blob }));
    return this.run('storing a partial download', () =>
      this.db.transaction('rw', this.db.files, this.db.chunks, async () => {
        await this.db.chunks.bulkAdd(rows);
        const updated: TempRecord = { ...record, chunkCount: index + rows.length, receivedBytes: record.receivedBytes + received, updatedAt: this.now() };
        await this.db.files.put(updated);
        return updated;
      }));
  }

  /** Stored chunks of a temp record, in arrival order. */
  async loadChunks(fileKey: string): Promise<Blob[]> {
    return this.run('reading a partial download', async () => {
      const rows = await this.db.chunks.where('fileKey').equals(fileKey).sortBy('index');
      return rows.map((row) => row.blob);
    });
  }

  /** Atomic promotion: the verified file replaces its temp record and chunks. */
  async storeComplete(record: Omit<CompleteRecord, 'completedAt'>): Promise<void> {
    const completedAt = this.now();
    return this.run('storing a verified file', () =>
      this.db.transaction('rw', this.db.files, this.db.chunks, async () => {
        const complete: CompleteRecord = { ...record, completedAt };
        await this.db.files.put(complete);
        await this.db.chunks.where('fileKey').equals(record.key).delete();
      }));
  }

  async discardTemp(key: string): Promise<void> {
    return this.run('discarding a partial download', () =>
      this.db.transaction('rw', this.db.files, this.db.chunks, async () => {
        await this.db.files.delete(key);
        await this.db.chunks.where('fileKey').equals(key).delete();
      }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
