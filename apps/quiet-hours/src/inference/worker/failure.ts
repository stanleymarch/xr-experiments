/**
 * Typed failures crossing the worker boundary. A failure is plain data
 * (`code` + message): no stack, no DOM object, no response body.
 */
import type { WorkerErrorCode, WorkerFailure } from './protocol.js';
import { WorkerFailureSchema } from './protocol.js';
import { CacheStorageError } from './model-cache.js';

export class WorkerFailureError extends Error {
  readonly code: WorkerErrorCode;
  constructor(code: WorkerErrorCode, message: string) {
    super(message);
    this.name = 'WorkerFailureError';
    this.code = code;
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return Object.prototype.toString.call(error);
}

/** Runtime check for a failure received over `postMessage`. */
export function isWorkerFailure(value: unknown): value is WorkerFailure {
  return WorkerFailureSchema.safeParse(value).success;
}

/** Collapses any thrown value into wire data; unknown errors keep only their description. */
export function toWorkerFailure(error: unknown): WorkerFailure {
  if (error instanceof WorkerFailureError) return { code: error.code, message: error.message };
  if (error instanceof CacheStorageError) {
    return error.reason === 'quota'
      ? { code: 'quota-exceeded', message: error.message }
      : { code: 'cache-unavailable', message: error.message };
  }
  if (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError') {
    return { code: 'aborted', message: 'The operation was cancelled.' };
  }
  return { code: 'internal', message: describeError(error) };
}
