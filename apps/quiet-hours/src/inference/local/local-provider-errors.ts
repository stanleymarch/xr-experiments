/**
 * The only error type thrown by the local provider. It carries a stable code,
 * never a request body, a credential or a DOM object.
 */
import type { WorkerErrorCode } from '../worker/protocol.js';

export type LocalErrorCode =
  | 'disposed'
  | 'not-ready'
  | 'busy'
  | 'aborted'
  | 'timeout'
  | 'webgpu-unavailable'
  | 'download-required'
  | 'cache-unavailable'
  | 'cache-busy'
  | 'manifest-invalid'
  | 'invalid-request'
  | 'worker-closed'
  | 'worker-error';

export class LocalProviderError extends Error {
  readonly code: LocalErrorCode;
  /** The worker's own failure code when the failure originated there. */
  readonly workerCode: WorkerErrorCode | undefined;

  constructor(code: LocalErrorCode, message: string, workerCode?: WorkerErrorCode) {
    super(message);
    this.name = 'LocalProviderError';
    this.code = code;
    this.workerCode = workerCode;
  }
}
