/// <reference lib="es2024.promise" />
/**
 * Deletion of the model cache database from the main thread, after the worker
 * that held it has been stopped. Only this one database is ever targeted; the
 * session database is a different name and is never opened here.
 */
import { MODEL_CACHE_DB_NAME } from '../worker/protocol.js';
import { LocalProviderError } from './local-provider-errors.js';

export interface DeleteModelCacheOptions {
  name?: string;
  /** How long to wait for connections in other tabs to close before giving up. */
  timeoutMs?: number;
  factory?: IDBFactory;
}

export function deleteModelCacheDatabase(options: DeleteModelCacheOptions = {}): Promise<void> {
  const factory = options.factory ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB);
  const name = options.name ?? MODEL_CACHE_DB_NAME;
  if (factory === undefined) {
    return Promise.reject(new LocalProviderError('cache-unavailable', 'IndexedDB is not available, so there is no model cache to clear.'));
  }
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    reject(new LocalProviderError('cache-busy', `The model cache "${name}" is still open in another tab and was not deleted.`));
  }, options.timeoutMs ?? 5000);
  const settle = (outcome: () => void) => {
    clearTimeout(timer);
    outcome();
  };
  const request = factory.deleteDatabase(name);
  // Another context still holds the database: keep waiting, the timeout decides.
  request.addEventListener('blocked', () => undefined);
  request.addEventListener('success', () => settle(resolve));
  request.addEventListener('error', () => settle(() => reject(new LocalProviderError(
    'cache-unavailable',
    `The model cache "${name}" could not be deleted${request.error ? `: ${request.error.name}` : '.'}`,
  ))));
  return promise;
}
