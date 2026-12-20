import { z } from 'zod';
import { CognitiveRevisionSchema } from '../../simulation/schemas.js';
import { LIMITS } from '../../simulation/types.js';
import type { DecisionProvider, GenerationRequest, GenerationResult, ProviderStatus } from '../../simulation/types.js';
import { RemoteCatalog } from './catalog.js';
import { RemoteProviderError } from './errors.js';

const COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
const KEY_URL = 'https://openrouter.ai/api/v1/key';
// A visitor waits at the badge for a key's check: one small request, not the 45 s a generation may take.
const KEY_CHECK_TIMEOUT_MS = 15_000;
// Shared across all instances in this page, not one interval per actor/provider.
let lastDispatchMs = -Infinity;
let revisionJsonSchema: Record<string, unknown> | undefined;

const UsageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  cost: z.number().nonnegative().optional(),
});
const ResponseSchema = z.object({
  model: z.string().min(1).max(200),
  choices: z.array(z.object({
    // A route that spends its completion budget on reasoning returns `content: null`.
    message: z.object({ content: z.string().nullable().optional() }),
    finish_reason: z.string().optional().nullable(),
    error: z.unknown().optional(),
  })).min(1),
  usage: UsageSchema.optional(),
  error: z.unknown().optional(),
});
const FreeQuotaSchema = z.object({
  data: z.object({ free_model_daily_requests: z.object({ remaining: z.number().int() }).optional() }),
});

/** What one check of a key found out. Never the key. */
export type KeyCheckResult =
  | { result: 'accepted'; freeRemaining: number | null }
  /** OpenRouter answered and did not honour the key. */
  | { result: 'refused'; reason: 'invalid-key' | 'rate-limit' | 'declined' }
  /** OpenRouter could not be reached in time: nothing is known about the key. */
  | { result: 'unreachable' }
  /** OpenRouter answered something that says nothing about the key. */
  | { result: 'unreadable' };

export interface RemoteProviderStatus extends ProviderStatus {
  lockHeld: boolean | null;
  accountFreeRemaining: number | null;
  attemptsRemaining: number;
  retryAtMs?: number;
  actualModelId?: string;
  usage?: GenerationResult['usage'];
}

export interface OpenRouterOptions {
  sessionId: string;
  modelId: string;
  /** Optional initial credential; the options object itself is never retained. */
  apiKey?: string;
  catalog?: RemoteCatalog;
  /**
   * Let OpenRouter try other endpoints of the zero-price catalog when the
   * top-ranked one is overloaded. `provider.max_price` applies to every
   * endpoint of the request, so a fallback cannot be a paid one.
   */
  allowFallbacks?: boolean;
  /**
   * Reasoning budget for routes that think before answering. A revision needs
   * none: without a cap a thinking model spends the whole completion budget on
   * reasoning and returns no content. The cap is added to the completion
   * budget, so the answer keeps its own tokens.
   */
  reasoning?: { effort?: 'none' | 'minimal' | 'low'; maxTokens?: number };
  getAttemptsUsed: () => number;
  setAttemptsUsed: (used: number) => void;
  getSessionCap: () => number;
}

interface Credentials {
  set(value: string): void;
  clear(): void;
  header(): string;
  contains(value: string): boolean;
}

function credentials(initial: string | undefined): Credentials {
  let key = initial ?? '';
  return {
    set(value: string) { key = value; },
    clear() { key = ''; },
    header() {
      if (!key) throw new RemoteProviderError('missing-key', 'Connect your OpenRouter key first.');
      return `Bearer ${key}`;
    },
    contains(value: string) { return key.length > 0 && value.includes(key); },
  };
}

function httpError(status: number): RemoteProviderError {
  const descriptions: Record<number, string> = {
    400: 'Zero-price guards or request parameters were rejected; guards will not be removed.',
    401: 'OpenRouter rejected the credential.',
    402: 'OpenRouter account or key quota is exhausted.',
    403: 'OpenRouter denied this request.',
    408: 'OpenRouter request timed out.',
    429: 'OpenRouter rate limit reached. Wait, then explicitly resume.',
  };
  return new RemoteProviderError(status === 429 ? 'rate-limited' : 'http-error',
    `OpenRouter HTTP ${status}. ${descriptions[status] ?? 'Remote generation stopped; no automatic retry.'}`, status);
}

function retryAt(response: Response): number {
  const header = response.headers.get('Retry-After');
  const seconds = header !== null && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) : NaN;
  const date = header === null ? NaN : Date.parse(header);
  return Date.now() + (Number.isFinite(seconds) ? seconds * 1000 :
    Number.isFinite(date) ? Math.max(0, date - Date.now()) : LIMITS.remoteMinIntervalMs);
}

/**
 * The one request a key is known by: the free daily quota OpenRouter reports
 * for it. A session's start and a key's check share it, so both send the same
 * request under the same rules; `rateLimited` hears of a 429 before it is thrown.
 */
async function readFreeQuota(authorization: string, signal: AbortSignal, rateLimited: (retryAtMs: number) => void): Promise<number | null> {
  const response = await fetch(KEY_URL, { method: 'GET', headers: { Authorization: authorization }, signal,
    credentials: 'omit', redirect: 'error', cache: 'no-store' });
  signal.throwIfAborted();
  if (response.status === 429) rateLimited(retryAt(response));
  if (!response.ok) throw httpError(response.status);
  const parsed = FreeQuotaSchema.safeParse(await response.json());
  signal.throwIfAborted();
  if (!parsed.success) throw new RemoteProviderError('invalid-response', 'OpenRouter returned invalid key quota metadata.');
  return parsed.data.data.free_model_daily_requests?.remaining ?? null;
}

/**
 * Checks a key with OpenRouter before any session uses it. One request; the
 * key is neither kept here nor named in what comes back.
 */
export async function checkOpenRouterKey(key: string, timeoutMs = KEY_CHECK_TIMEOUT_MS): Promise<KeyCheckResult> {
  try {
    return { result: 'accepted', freeRemaining: await readFreeQuota(`Bearer ${key}`, AbortSignal.timeout(timeoutMs), () => undefined) };
  } catch (error) {
    if (!(error instanceof RemoteProviderError)) return { result: 'unreachable' };
    if (error.code === 'rate-limited') return { result: 'refused', reason: 'rate-limit' };
    if (error.code === 'http-error') return { result: 'refused', reason: error.httpStatus === 401 ? 'invalid-key' : 'declined' };
    return { result: 'unreadable' };
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new RemoteProviderError('aborted', 'Remote request cancelled.'));
    };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** No work or network occurs until the host explicitly initializes REMOTE. */
export class OpenRouterProvider implements DecisionProvider {
  readonly id = 'remote' as const;
  #sessionId: string;
  #modelId: string;
  #catalog: RemoteCatalog;
  #credentials: Credentials;
  #allowFallbacks: boolean;
  #reasoning: OpenRouterOptions['reasoning'];
  #getUsed: () => number;
  #setUsed: (used: number) => void;
  #getCap: () => number;
  #status: RemoteProviderStatus;
  #listeners = new Set<(status: ProviderStatus) => void>();
  #disposed = false;
  #busy = false;
  #controller?: AbortController;
  #releaseLock?: () => void;
  #lockTask?: Promise<void>;

  constructor(options: OpenRouterOptions) {
    this.#sessionId = options.sessionId;
    this.#modelId = options.modelId;
    this.#catalog = options.catalog ?? new RemoteCatalog();
    this.#credentials = credentials(options.apiKey);
    this.#getUsed = options.getAttemptsUsed;
    this.#setUsed = options.setAttemptsUsed;
    this.#allowFallbacks = options.allowFallbacks ?? false;
    this.#reasoning = options.reasoning;
    this.#getCap = options.getSessionCap;
    this.#status = { state: 'idle', modelId: this.#modelId, lockHeld: null,
      accountFreeRemaining: null, attemptsRemaining: 0 };
  }

  /** Use directly in the input handler; clear DOM before any asynchronous work. */
  connectKeyFromInput(input: HTMLInputElement): void {
    const value = input.value;
    input.value = '';
    this.connectKey(value);
  }

  connectKey(value: string): void {
    this.#assertAlive();
    if (this.#busy || this.#status.state === 'ready' || this.#status.state === 'paused') {
      throw new RemoteProviderError('busy', 'Dispose the existing connection before changing credentials.');
    }
    this.#credentials.set(value);
  }

  getStatus(): RemoteProviderStatus {
    const { used, cap, remaining } = this.#budget();
    return { ...this.#status, usage: this.#status.usage ? { ...this.#status.usage } : undefined,
      attemptsUsed: used, attemptsCap: cap, attemptsRemaining: remaining };
  }

  subscribe(listener: (status: ProviderStatus) => void): () => void {
    this.#listeners.add(listener);
    listener(this.getStatus());
    return () => { this.#listeners.delete(listener); };
  }

  #publish(patch: Partial<RemoteProviderStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const listener of this.#listeners) listener(this.getStatus());
  }

  #assertAlive(): void {
    if (this.#disposed) throw new RemoteProviderError('disposed', 'Remote provider has been disposed; reconnect with a new provider.');
  }

  #budget(): { used: number; cap: number; remaining: number } {
    const used = this.#getUsed();
    const cap = this.#getCap() ?? LIMITS.remoteSessionCapDefault;
    if (!Number.isSafeInteger(used) || used < 0 || !Number.isInteger(cap) || cap < 1 || cap > LIMITS.remoteSessionCapMax) {
      throw new RemoteProviderError('invalid-budget', 'Session attempt metadata is invalid.');
    }
    return { used, cap, remaining: Math.max(0, Math.min(cap - used, this.#status.accountFreeRemaining ?? Infinity)) };
  }

  #requireBudget(): void {
    if (this.#budget().remaining === 0) {
      this.#publish({ state: 'budget-exhausted', detail: 'No free attempts remain in the session/account budget.' });
      throw new RemoteProviderError('budget-exhausted', 'No free attempts remain in the session/account budget.');
    }
  }

  async #operation<T>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.#assertAlive();
    if (this.#busy) throw new RemoteProviderError('busy', 'One remote operation is already in flight.');
    if (signal?.aborted) throw new RemoteProviderError('aborted', 'Remote request cancelled.');
    const previousState = this.#status.state;
    this.#busy = true;
    const controller = new AbortController();
    this.#controller = controller;
    let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, LIMITS.inferenceTimeoutMs);
    let removeAbort = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      const stop = () => reject(new RemoteProviderError(this.#disposed ? 'disposed' : timedOut ? 'timeout' : 'aborted',
        this.#disposed ? 'Remote provider disposed.' : timedOut ? 'Remote request timed out.' : 'Remote request cancelled.'));
      controller.signal.addEventListener('abort', stop, { once: true });
      removeAbort = () => controller.signal.removeEventListener('abort', stop);
      if (controller.signal.aborted) stop();
    });
    try {
      return await Promise.race([work(controller.signal), cancelled]);
    } catch (error) {
      const safe = controller.signal.aborted
        ? new RemoteProviderError(this.#disposed ? 'disposed' : timedOut ? 'timeout' : 'aborted',
          this.#disposed ? 'Remote provider disposed.' : timedOut ? 'Remote request timed out.' : 'Remote request cancelled.')
        : error instanceof RemoteProviderError ? error
        : new RemoteProviderError('network-error', 'OpenRouter could not be reached or decoded.');
      if (!this.#disposed) {
        // An unusable answer from a free route (no content, malformed body) is
        // that turn's failure: the host pauses the actor and asks again later,
        // within the same attempt budget. Security and payment refusals stay final.
        const state = safe.code === 'aborted' ? (previousState === 'ready' ? 'ready' : 'interrupted') :
          safe.code === 'invalid-revision' || safe.code === 'invalid-response' ? 'ready' :
          safe.code === 'rate-limited' ? 'paused' : safe.code === 'budget-exhausted' ? 'budget-exhausted' :
          safe.code === 'catalog-unavailable' || safe.code === 'model-not-free' || safe.code === 'lock-unavailable' ||
          safe.httpStatus === 400 ? 'unavailable' : 'stopped';
        this.#publish({ state, detail: safe.message });
      }
      throw safe;
    } finally {
      clearTimeout(timeout);
      removeAbort();
      signal?.removeEventListener('abort', abort);
      if (this.#controller === controller) this.#controller = undefined;
      this.#busy = false;
    }
  }

  async #acquireLock(signal: AbortSignal): Promise<void> {
    if (this.#releaseLock) return;
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (!locks) {
      this.#publish({ lockHeld: null });
      return;
    }
    this.#publish({ lockHeld: false });
    await new Promise<void>((resolve, reject) => {
      // The Web Locks spec rejects `signal` together with `ifAvailable`
      // (NotSupportedError); cancellation is handled by the aborted check below.
      this.#lockTask = locks.request(`quiet-hours-remote-session:${this.#sessionId}`,
        { mode: 'exclusive', ifAvailable: true }, async (lock) => {
          if (!lock || signal.aborted) {
            reject(new RemoteProviderError('lock-unavailable', 'This remote session is already connected in another tab.'));
            return;
          }
          await new Promise<void>((release) => {
            this.#releaseLock = release;
            this.#publish({ lockHeld: true });
            resolve();
          });
        }).then(() => {
          this.#releaseLock = undefined;
          if (!this.#disposed) this.#publish({ lockHeld: false });
        }, () => {
          reject(new RemoteProviderError('lock-unavailable', 'Remote session lock could not be acquired.'));
        });
    });
  }

  async initialize(signal?: AbortSignal): Promise<void> {
    this.#assertAlive();
    if (this.#status.state === 'ready') return;
    if (this.#status.state === 'paused') throw new RemoteProviderError('rate-limited', 'Explicit resume is required.');
    this.#credentials.header();
    await this.#operation(signal, async (operationSignal) => {
      this.#publish({ state: 'initializing', detail: undefined });
      try {
        await this.#acquireLock(operationSignal);
        await this.#catalog.requireFreeModel(this.#modelId, operationSignal);
        let remaining: number | null;
        try {
          remaining = await readFreeQuota(this.#credentials.header(), operationSignal, (retryAtMs) => this.#publish({ retryAtMs }));
        } catch (error) {
          // A proxy without the endpoint answers 404, 405 or 501: the quota is unknown, the key not refused.
          if (!(error instanceof RemoteProviderError && error.httpStatus !== undefined && [404, 405, 501].includes(error.httpStatus))) throw error;
          remaining = null;
        }
        this.#publish({ accountFreeRemaining: remaining === null ? null : Math.max(0, remaining) });
        this.#requireBudget();
        this.#publish({ state: 'ready', detail: this.#status.lockHeld === null ?
          'Web Locks unavailable: quota is not coordinated across tabs.' : undefined });
      } catch (error) {
        if (!(error instanceof RemoteProviderError && error.code === 'rate-limited')) this.#releaseLock?.();
        throw error;
      }
    });
  }

  resume(): void {
    this.#assertAlive();
    if (this.#status.state !== 'paused') throw new RemoteProviderError('not-ready', 'Only a rate-limited provider can resume.');
    if (Date.now() < (this.#status.retryAtMs ?? 0)) throw new RemoteProviderError('rate-limited', 'Retry-After has not elapsed.');
    this.#credentials.header();
    this.#requireBudget();
    this.#publish({ state: 'ready', retryAtMs: undefined, detail: undefined });
  }

  async generate(input: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult> {
    this.#assertAlive();
    if (this.#status.state !== 'ready') throw new RemoteProviderError('not-ready', 'Remote provider is not ready.');
    return this.#operation(signal, async (operationSignal) => {
      this.#requireBudget();
      // Recheck freshness after each wait: another instance can dispatch while the catalog loads.
      let model;
      do {
        while (Date.now() - lastDispatchMs < LIMITS.remoteMinIntervalMs) {
          await delay(LIMITS.remoteMinIntervalMs - (Date.now() - lastDispatchMs), operationSignal);
        }
        model = await this.#catalog.requireFreeModel(this.#modelId, operationSignal);
        operationSignal.throwIfAborted();
      } while (Date.now() - lastDispatchMs < LIMITS.remoteMinIntervalMs);
      // The zero-price guards live in `provider.max_price` (an object, the only
      // documented place): a scalar top-level `max_price` is refused with HTTP 400.
      const reasoning = this.#reasoning;
      const body: Record<string, unknown> = {
        model: this.#modelId, messages: input.messages.map(({ role, content }) => ({ role, content })),
        max_tokens: input.maxNewTokens + (reasoning?.maxTokens ?? 0), stream: false,
        provider: { allow_fallbacks: this.#allowFallbacks, max_price: { prompt: 0, completion: 0, request: 0, image: 0 },
          ...(model.structuredOutputs ? { require_parameters: true } : {}) },
      };
      if (reasoning?.effort !== undefined || reasoning?.maxTokens !== undefined) {
        body.reasoning = { ...(reasoning.effort !== undefined ? { effort: reasoning.effort } : {}),
          ...(reasoning.maxTokens !== undefined ? { max_tokens: reasoning.maxTokens } : {}) };
      }
      if (model.structuredOutputs) {
        revisionJsonSchema ??= z.toJSONSchema(CognitiveRevisionSchema);
        body.response_format = { type: 'json_schema', json_schema: {
          name: 'cognitive_revision', strict: true, schema: revisionJsonSchema,
        } };
      } else if (model.responseFormat) body.response_format = { type: 'json_object' };
      const serialized = JSON.stringify(body);
      if (this.#credentials.contains(serialized)) throw new RemoteProviderError('credential-echo', 'A credential was detected in the generation payload.');
      const authorization = this.#credentials.header();
      // Synchronous host metadata update + interval reservation, immediately before dispatch.
      this.#requireBudget();
      this.#setUsed(this.#getUsed() + 1);
      if (this.#status.accountFreeRemaining !== null) this.#status.accountFreeRemaining = Math.max(0, this.#status.accountFreeRemaining - 1);
      lastDispatchMs = Date.now();
      this.#publish({ detail: undefined });
      const response = await fetch(COMPLETIONS_URL, { method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: serialized,
        signal: operationSignal, credentials: 'omit', redirect: 'error', cache: 'no-store' });
      operationSignal.throwIfAborted();
      if (response.status === 429) this.#publish({ retryAtMs: retryAt(response) });
      if (!response.ok) throw httpError(response.status);
      const payload: unknown = await response.json();
      operationSignal.throwIfAborted();
      // Do not publish untrusted model IDs/content containing the credential either.
      if (this.#credentials.contains(JSON.stringify(payload))) throw new RemoteProviderError('credential-echo', 'OpenRouter response contained a credential; response discarded.');
      const parsed = ResponseSchema.safeParse(payload);
      if (!parsed.success || parsed.data.error !== undefined || parsed.data.choices[0].error !== undefined) {
        throw new RemoteProviderError('invalid-response', 'OpenRouter returned an invalid generation response.');
      }
      const data = parsed.data;
      const usage = data.usage ? { promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens, cost: data.usage.cost } : undefined;
      this.#publish({ actualModelId: data.model, usage });
      if ((usage?.cost ?? 0) > 0) throw new RemoteProviderError('cost-violation', 'OpenRouter reported a non-zero cost despite zero-price guards. Decision discarded; generation stopped.');
      const choice = data.choices[0];
      // Whether the text is an applicable revision is the host's decision: it
      // parses the text and may repair once with the raw answer in hand.
      const content = choice.message.content ?? '';
      if (!content.trim()) throw new RemoteProviderError('invalid-revision', 'The route returned no content: it spent its completion budget on reasoning, or answered nothing.');
      this.#publish({ state: this.#budget().remaining === 0 ? 'budget-exhausted' : 'ready' });
      return { text: content, provider: this.id, modelId: data.model, usage,
        finishReason: choice.finish_reason ?? undefined };
    });
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#credentials.clear();
    this.#controller?.abort();
    this.#releaseLock?.();
    await this.#lockTask;
    this.#publish({ state: 'stopped', detail: 'Remote provider disposed; credential cleared.', lockHeld: this.#status.lockHeld === null ? null : false });
    this.#listeners.clear();
  }
}
