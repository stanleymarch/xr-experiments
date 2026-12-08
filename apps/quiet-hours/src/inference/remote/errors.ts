export type RemoteErrorCode =
  | 'disposed' | 'missing-key' | 'not-ready' | 'busy' | 'aborted' | 'timeout'
  | 'catalog-unavailable' | 'model-not-free' | 'budget-exhausted' | 'invalid-budget'
  | 'lock-unavailable' | 'rate-limited' | 'http-error' | 'network-error'
  | 'invalid-response' | 'invalid-revision' | 'cost-violation' | 'credential-echo';

/** Never retain a fetch error, response body, request, credential or error cause. */
export class RemoteProviderError extends Error {
  readonly code: RemoteErrorCode;
  readonly httpStatus?: number;

  constructor(code: RemoteErrorCode, message: string, httpStatus?: number) {
    super(message);
    this.name = 'RemoteProviderError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}
