import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyCheckResult, OpenRouterProvider } from '../../../src/inference/remote/openrouter-provider.js';

const SENTINEL = 'test-private-sentinel-not-a-real-key';
const model = (id = 'example/model:free', pricing: unknown = { prompt: '0', completion: '0' }, parameters: string[] = []) => ({
  id, name: id, pricing, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: parameters,
});
const json = (body: unknown, status = 200, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });
const answer = (overrides = {}) => ({
  model: 'canonical/routed-model', choices: [{ message: { content: '{"waitSec":30}' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 }, ...overrides,
});
const request = { messages: [{ role: 'user' as const, content: 'Revise the current profile.' }], maxNewTokens: 384 };
let provider: OpenRouterProvider | undefined;
let used: number;
let cap: number;
let quota: unknown;
let catalog: unknown[];
let completion: () => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Reimport intentionally resets the page-global dispatch clock between isolated tests.
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.stubGlobal('navigator', {});
  used = 0;
  cap = 30;
  quota = { data: { free_model_daily_requests: { remaining: 40 } } };
  catalog = [model()];
  completion = async () => json(answer());
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/models')) return json({ data: catalog });
    if (url.endsWith('/key')) return json(quota);
    if (url.endsWith('/chat/completions')) return completion();
    throw new Error(`Unexpected mocked URL: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await provider?.dispose();
  provider = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function create(modelId = 'example/model:free') {
  const { OpenRouterProvider } = await import('../../../src/inference/remote/openrouter-provider.js');
  provider = new OpenRouterProvider({ sessionId: 'session-one', modelId, apiKey: SENTINEL,
    getAttemptsUsed: () => used, setAttemptsUsed: (value) => { used = value; }, getSessionCap: () => cap });
  return provider;
}

const posts = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/chat/completions'));

async function nextTurn() {
  await vi.advanceTimersByTimeAsync(6000);
}

describe('free catalog', () => {
  it('accepts only exact decimal zero, without underflow/coercion/negative zero', async () => {
    const { isZeroPrice } = await import('../../../src/inference/remote/catalog.js');
    for (const value of [0, '0', '00', '0.00']) expect(isZeroPrice(value)).toBe(true);
    for (const value of [null, undefined, true, '', ' ', ' 0', '+0', '-0', -0, -1, 0.1, '1e-9999', '0x0', 'NaN', NaN, Infinity, {}, 'free']) {
      expect(isZeroPrice(value), String(value)).toBe(false);
    }
  });

  it('filters every present price and required modalities; allows the dedicated free router', async () => {
    const { filterFreeModels } = await import('../../../src/inference/remote/catalog.js');
    const candidates = [
      model('yes/model:free', { prompt: '0.0', completion: 0, request: '0', image: '0', input_cache_read: '0' }, ['structured_outputs']),
      model('paid/model', { prompt: 0, completion: 0 }),
      model('paid/model:free', { prompt: 0, completion: '0.001' }),
      model('missing/model:free', { prompt: 0 }),
      model('unknown/model:free', { prompt: 0, completion: 0, extra: null }),
      model('negative/model:free', { prompt: -1, completion: 0 }),
      model('floor/model:free:floor'), model('nitro/model:free:nitro'),
      { ...model('image/model:free'), architecture: { input_modalities: ['image'], output_modalities: ['text'] } },
      { ...model('output/model:free'), architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
      // A route that must reason first never returns a revision within its budget (measured live).
      { ...model('thinker/model:free'), reasoning: { mandatory: true } },
      { ...model('thinker/optional:free'), reasoning: { mandatory: false, default_enabled: true } },
    ];
    expect(filterFreeModels({ data: candidates }).map((entry) => entry.id)).toEqual(['openrouter/free', 'yes/model:free', 'thinker/optional:free']);
    expect(filterFreeModels({ data: candidates })[1].structuredOutputs).toBe(true);
    expect(filterFreeModels({ data: candidates })[2].structuredOutputs).toBe(false);
    expect(filterFreeModels({ data: [model('openrouter/free', { prompt: '1', completion: '0' })] })).toEqual([]);
    expect(() => filterFreeModels({ nope: [] })).toThrow();
  });

  it('does not request anything from construction or cached inspection', async () => {
    const { RemoteCatalog } = await import('../../../src/inference/remote/catalog.js');
    const remoteCatalog = new RemoteCatalog();
    const p = await create();
    expect(remoteCatalog.getModels()).toEqual([]);
    expect(p.getStatus().state).toBe('idle');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exposes entries and snapshot age without refreshing an expired catalog', async () => {
    const { RemoteCatalog } = await import('../../../src/inference/remote/catalog.js');
    const remoteCatalog = new RemoteCatalog();
    expect(remoteCatalog.getSnapshot()).toEqual({ models: [], ageMs: null });
    expect(fetchMock).not.toHaveBeenCalled();
    await remoteCatalog.refresh();
    expect(remoteCatalog.getSnapshot().ageMs).toBe(0);
    await vi.advanceTimersByTimeAsync(60_001);
    const snapshot = remoteCatalog.getSnapshot();
    expect(snapshot.ageMs).toBe(60_001);
    expect(snapshot.models.map((entry) => entry.id)).toEqual(['openrouter/free', 'example/model:free']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(json({ error: 'unavailable' }, 503));
    await expect(remoteCatalog.refresh()).rejects.toMatchObject({ code: 'catalog-unavailable' });
    expect(remoteCatalog.getSnapshot().ageMs).toBeNull();
  });
});

describe('generation routing and validation', () => {
  it.each([{ parameters: [] }, { parameters: ['response_format'] }, { parameters: ['structured_outputs', 'response_format'] }])('always sends every guard, with capabilities $parameters', async ({ parameters }) => {
    catalog = [model('example/model:free', undefined, parameters)];
    const p = await create();
    await p.initialize();
    const result = await p.generate(request);
    const [, init] = posts()[0];
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: 'example/model:free', stream: false, max_tokens: 384,
      provider: { allow_fallbacks: false, max_price: { prompt: 0, completion: 0, request: 0, image: 0 } } });
    // The live API refuses a scalar top-level `max_price` with HTTP 400: the guards live in `provider` only.
    for (const field of ['models', 'plugins', 'tools', 'tool_choice', 'search', 'max_price']) expect(body).not.toHaveProperty(field);
    if (parameters.includes('structured_outputs')) {
      expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true, name: 'cognitive_revision' } });
      expect(body.provider.require_parameters).toBe(true);
    } else if (parameters.includes('response_format')) {
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect(body.provider).not.toHaveProperty('require_parameters');
    } else expect(body).not.toHaveProperty('response_format');
    expect(result.modelId).toBe('canonical/routed-model');
    expect(p.getStatus()).toMatchObject({ actualModelId: 'canonical/routed-model', usage: { promptTokens: 10, completionTokens: 5, cost: 0 } });
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
  });

  it('free router accepts a canonical actual model name without a :free suffix', async () => {
    const p = await create('openrouter/free');
    await p.initialize();
    expect((await p.generate(request)).modelId).toBe('canonical/routed-model');
  });

  it('refreshes an expired snapshot before dispatch and refuses price drift', async () => {
    const p = await create();
    await p.initialize();
    await p.generate(request);
    await vi.advanceTimersByTimeAsync(60_001);
    catalog = [model('example/model:free', { prompt: '0.2', completion: '0' })];
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'model-not-free' });
    expect(posts()).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/models'))).toHaveLength(2);
    expect(used).toBe(1);
    expect(p.getStatus().state).toBe('unavailable');
  });

  it('refreshes a stale still-free snapshot and retains request guards', async () => {
    const p = await create();
    await p.initialize();
    await vi.advanceTimersByTimeAsync(60_001);
    await p.generate(request);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/models'))).toHaveLength(2);
    expect(JSON.parse(posts()[0][1].body).provider.max_price.prompt).toBe(0);
  });

  it('catalog failure makes remote unavailable, never dispatching', async () => {
    const p = await create();
    fetchMock.mockResolvedValueOnce(json({ error: 'unavailable' }, 503));
    await expect(p.initialize()).rejects.toMatchObject({ code: 'catalog-unavailable' });
    expect(p.getStatus().state).toBe('unavailable');
    expect(posts()).toHaveLength(0);
  });

  it.each([
    { choices: [] }, { choices: [{ message: { content: '' } }] },
    { choices: [{ message: { content: '{"waitSec":30}' }, error: { code: 502 } }] },
    { usage: { cost: 'unknown' } }, { model: '' },
  ])('does not accept malformed/unsafe response %j', async (overrides) => {
    completion = async () => json(answer(overrides));
    const p = await create();
    await p.initialize();
    await expect(p.generate(request)).rejects.toHaveProperty('name', 'RemoteProviderError');
    expect(used).toBe(1);
  });

  it('hands non-revision text to the host, which parses it and may repair once', async () => {
    const p = await create();
    await p.initialize();
    for (const content of ['text', '{"waitSec":30,"tool":"run"}']) {
      completion = async () => json(answer({ choices: [{ message: { content } }] }));
      if (used > 0) await nextTurn();
      await expect(p.generate(request)).resolves.toMatchObject({ text: content });
    }
    expect(used).toBe(2);
    completion = async () => json(answer({ choices: [{ message: { content: '  ' } }] }));
    await nextTurn();
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'invalid-revision' });
  });

  it('stops and discards a charged response', async () => {
    completion = async () => json(answer({ usage: { cost: 0.01 } }));
    const p = await create();
    await p.initialize();
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'cost-violation' });
    expect(p.getStatus()).toMatchObject({ state: 'stopped', usage: { cost: 0.01 } });
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'not-ready' });
    expect(posts()).toHaveLength(1);
  });
});

describe('bounded attempts, timing and stopping', () => {
  it('reserves repair and failed attempts in host metadata, not on catalog requests', async () => {
    const p = await create();
    await p.initialize();
    expect(used).toBe(0);
    completion = async () => json(answer({ choices: [{ message: { content: 'bad revision' } }] }));
    await expect(p.generate(request)).resolves.toMatchObject({ text: 'bad revision' });
    expect(used).toBe(1);
    completion = async () => json(answer());
    await nextTurn();
    await p.generate({ ...request, messages: [...request.messages, { role: 'user', content: 'Repair the invalid JSON revision.' }] });
    expect(used).toBe(2);
    await nextTurn();
    completion = async () => { throw new Error(`offline ${SENTINEL}`); };
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'network-error' });
    expect(used).toBe(3);
  });

  it('honors restored usage, session cap and account remaining, without resetting on initialize', async () => {
    used = 28;
    cap = 30;
    quota = { data: { free_model_daily_requests: { remaining: 1 } } };
    const p = await create();
    await p.initialize();
    expect(p.getStatus().attemptsRemaining).toBe(1);
    await p.generate(request);
    expect(p.getStatus()).toMatchObject({ state: 'budget-exhausted', attemptsRemaining: 0, attemptsUsed: 29 });
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'not-ready' });
    expect(posts()).toHaveLength(1);
    expect(used).toBe(29);
  });

  it('clamps a negative account remainder to zero', async () => {
    quota = { data: { free_model_daily_requests: { remaining: -3 } } };
    const p = await create();
    await expect(p.initialize()).rejects.toMatchObject({ code: 'budget-exhausted' });
    expect(p.getStatus().attemptsRemaining).toBe(0);
    expect(posts()).toHaveLength(0);
  });

  it('allows unknown account quota but rejects invalid host caps over 50', async () => {
    quota = { data: {} };
    const p = await create();
    await p.initialize();
    expect(p.getStatus()).toMatchObject({ accountFreeRemaining: null, attemptsRemaining: 30 });
    cap = 51;
    await expect(p.generate(request)).rejects.toHaveProperty('name', 'RemoteProviderError');
    expect(posts()).toHaveLength(0);
    cap = 30;
  });

  it('waits 6 seconds globally and reserves only when dispatching', async () => {
    const p = await create();
    await p.initialize();
    await p.generate(request);
    const next = p.generate(request);
    await vi.advanceTimersByTimeAsync(5999);
    expect(posts()).toHaveLength(1);
    expect(used).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(posts()).toHaveLength(2);
    expect(used).toBe(2);
  });

  it('shares the six-second interval across provider instances', async () => {
    const first = await create();
    const { OpenRouterProvider } = await import('../../../src/inference/remote/openrouter-provider.js');
    let otherUsed = 0;
    const second = new OpenRouterProvider({ sessionId: 'session-two', modelId: 'example/model:free', apiKey: SENTINEL,
      getAttemptsUsed: () => otherUsed, setAttemptsUsed: (value) => { otherUsed = value; }, getSessionCap: () => 30 });
    try {
      await first.initialize();
      await second.initialize();
      await first.generate(request);
      const next = second.generate(request);
      await vi.advanceTimersByTimeAsync(5999);
      expect(posts()).toHaveLength(1);
      expect(otherUsed).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      await next;
      expect(otherUsed).toBe(1);
      expect(posts()).toHaveLength(2);
    } finally {
      await second.dispose();
    }
  });

  it('blocks overlapping operations rather than double-reserving', async () => {
    completion = () => new Promise(() => {});
    const p = await create();
    await p.initialize();
    const first = p.generate(request);
    const rejected = expect(first).rejects.toMatchObject({ code: 'disposed' });
    await vi.advanceTimersByTimeAsync(0);
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'busy' });
    expect(used).toBe(1);
    await p.dispose();
    await rejected;
  });

  it.each([401, 402, 403, 408, 500, 502, 503])('HTTP %i stops, with no retry loop', async (status) => {
    completion = async () => json({ error: { message: SENTINEL } }, status);
    const p = await create();
    await p.initialize();
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'http-error', httpStatus: status });
    expect(p.getStatus().state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(100_000);
    expect(posts()).toHaveLength(1);
    expect(used).toBe(1);
  });

  it('guard rejection becomes unavailable; guards are not retried away', async () => {
    completion = async () => json({ error: { message: 'max_price unsupported' } }, 400);
    const p = await create();
    await p.initialize();
    await expect(p.generate(request)).rejects.toMatchObject({ httpStatus: 400 });
    expect(p.getStatus()).toMatchObject({ state: 'unavailable' });
    expect(p.getStatus().detail).toContain('guards will not be removed');
    expect(posts()).toHaveLength(1);
  });

  it.each(['12', new Date(1_000_000 + 12_000).toUTCString()])('429 honors Retry-After %s and explicit resume', async (header) => {
    completion = async () => json({ error: { message: 'rate limited' } }, 429, { 'Retry-After': header });
    const p = await create();
    await p.initialize();
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'rate-limited' });
    expect(p.getStatus()).toMatchObject({ state: 'paused', retryAtMs: 1_012_000 });
    expect(() => p.resume()).toThrow();
    await expect(p.initialize()).rejects.toMatchObject({ code: 'rate-limited' });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(p.getStatus().state).toBe('paused');
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'not-ready' });
    p.resume();
    completion = async () => json(answer());
    await p.generate(request);
    expect(used).toBe(2);
  });

  it('times out a hung fetch; late completion cannot publish a decision', async () => {
    let finish!: (response: Response) => void;
    completion = () => new Promise((resolve) => { finish = resolve; });
    const p = await create();
    await p.initialize();
    const pending = p.generate(request);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(45_000);
    await rejected;
    expect(p.getStatus().state).toBe('stopped');
    expect(used).toBe(1);
    finish(json(answer()));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.getStatus().actualModelId).toBeUndefined();
  });

  it('aborts before dispatch without consuming an attempt', async () => {
    const p = await create();
    await p.initialize();
    const controller = new AbortController();
    controller.abort();
    await expect(p.generate(request, controller.signal)).rejects.toMatchObject({ code: 'aborted' });
    expect(used).toBe(0);
    expect(posts()).toHaveLength(0);
  });

  it('cancels a waiting dispatch without reserving another attempt', async () => {
    const p = await create();
    await p.initialize();
    await p.generate(request);
    const controller = new AbortController();
    const pending = p.generate(request, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'aborted' });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await rejected;
    expect(used).toBe(1);
    expect(posts()).toHaveLength(1);
  });

  it('never promotes an aborted initialization to ready', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const p = await create();
    const controller = new AbortController();
    const pending = p.initialize(controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'aborted' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejected;
    expect(p.getStatus().state).toBe('interrupted');
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'not-ready' });
    expect(used).toBe(0);
  });
});

describe('credential lifetime and exclusive session lock', () => {
  it('never exposes a key in status, errors, instance serialization or console', async () => {
    const output: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation((...args) => { output.push(args); });
    completion = async () => { throw new Error(`fetch failure Bearer ${SENTINEL}`); };
    const p = await create();
    const statuses: unknown[] = [];
    p.subscribe((status) => { statuses.push(status); });
    await p.initialize();
    const error = await p.generate(request).catch((failure) => failure);
    expect(JSON.stringify({ statuses, provider: p, error, message: error.message, output })).not.toContain(SENTINEL);
    expect(output).toEqual([]);
    expect(posts()[0][1].headers.Authorization).toBe(`Bearer ${SENTINEL}`);
    await p.dispose();
    await expect(p.initialize()).rejects.toMatchObject({ code: 'disposed' });
    await expect(p.generate(request)).rejects.toMatchObject({ code: 'disposed' });
    expect(() => p.connectKey(SENTINEL)).toThrow();
  });

  it('clears the DOM input synchronously', async () => {
    const p = await create();
    const input = { value: SENTINEL } as HTMLInputElement;
    p.connectKeyFromInput(input);
    expect(input.value).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('discards a response echoing the credential', async () => {
    completion = async () => json(answer({ model: SENTINEL }));
    const p = await create();
    await p.initialize();
    const error = await p.generate(request).catch((failure) => failure);
    expect(error.code).toBe('credential-echo');
    expect(JSON.stringify({ error, status: p.getStatus() })).not.toContain(SENTINEL);
  });

  it('holds an exclusive Web Lock until dispose then releases it', async () => {
    let held = false;
    let released = false;
    const lockRequest = vi.fn(async (name, options, callback) => {
      expect(name).toBe('quiet-hours-remote-session:session-one');
      // The Web Locks spec: "The 'signal' and 'ifAvailable' options cannot be used together."
      if (options.signal !== undefined && options.ifAvailable === true) {
        throw new DOMException("The 'signal' and 'ifAvailable' options cannot be used together.", 'NotSupportedError');
      }
      expect(options).toMatchObject({ mode: 'exclusive', ifAvailable: true });
      expect(options.signal).toBeUndefined();
      held = true;
      await callback({ name, mode: 'exclusive' });
      held = false;
      released = true;
    });
    vi.stubGlobal('navigator', { locks: { request: lockRequest } });
    const p = await create();
    await p.initialize();
    expect(held).toBe(true);
    expect(p.getStatus().lockHeld).toBe(true);
    await p.dispose();
    expect(released).toBe(true);
    expect(held).toBe(false);
    expect(p.getStatus().lockHeld).toBe(false);
  });

  it('refuses a connection when another tab owns the session lock', async () => {
    vi.stubGlobal('navigator', { locks: { request: async (_name, _options, callback) => callback(null) } });
    const p = await create();
    await expect(p.initialize()).rejects.toMatchObject({ code: 'lock-unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exposes uncoordinated quota when Web Locks are unavailable', async () => {
    const p = await create();
    await p.initialize();
    expect(p.getStatus().lockHeld).toBeNull();
    expect(p.getStatus().detail).toContain('not coordinated across tabs');
  });
});

describe('the key check', () => {
  const check = (key: string, timeoutMs?: number) => import('../../../src/inference/remote/openrouter-provider.js')
    .then((module) => module.checkOpenRouterKey(key, timeoutMs));

  it('is one read of the key at OpenRouter, with the key as its only credential and nothing else of the visitor', async () => {
    expect(await check(SENTINEL)).toEqual({ result: 'accepted', freeRemaining: 40 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/key');
    expect(init).toMatchObject({ method: 'GET', headers: { Authorization: `Bearer ${SENTINEL}` }, credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(init.body).toBeUndefined();
  });

  it('takes the quota as unknown when the service reports none', async () => {
    quota = { data: {} };
    expect(await check(SENTINEL)).toEqual({ result: 'accepted', freeRemaining: null });
  });

  it.each([[401, 'invalid-key'], [402, 'declined'], [403, 'declined'], [408, 'declined'], [500, 'declined'], [503, 'declined']] as const)('reads HTTP %i as the service refusing the key (%s)', async (status, reason) => {
    fetchMock.mockResolvedValueOnce(json({ error: { message: SENTINEL } }, status));
    expect(await check(SENTINEL)).toEqual({ result: 'refused', reason });
  });

  it('reads 429 as a rate limit, not as a wrong key', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { message: SENTINEL } }, 429));
    expect(await check(SENTINEL)).toEqual({ result: 'refused', reason: 'rate-limit' });
  });

  it('reads a service that cannot be reached as exactly that: the key is neither accepted nor refused', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError(`Failed to fetch ${SENTINEL}`)));
    expect(await check(SENTINEL)).toEqual({ result: 'unreachable' });
  });

  it('reads an answer it cannot make sense of as unreadable', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: [SENTINEL] }));
    expect(await check(SENTINEL)).toEqual({ result: 'unreadable' });
  });

  it('stops waiting on its own and calls the service unreachable', async () => {
    vi.useRealTimers();
    const held = Promise.withResolvers<Response>();
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      init.signal!.addEventListener('abort', () => held.reject(new DOMException('Aborted', 'AbortError')), { once: true });
      return held.promise;
    });
    expect(await check(SENTINEL, 20)).toEqual({ result: 'unreachable' });
    expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true);
  });

  it('never lets the key into what it returns or throws', async () => {
    const outcomes: KeyCheckResult[] = [];
    for (const [answer, status] of [[quota, 200], [{ error: { message: SENTINEL } }, 401], [{ data: [SENTINEL] }, 200], [{ data: { free_model_daily_requests: { remaining: SENTINEL } } }, 200]] as const) {
      fetchMock.mockResolvedValueOnce(json(answer, status));
      outcomes.push(await check(SENTINEL));
    }
    expect(outcomes.map((outcome) => outcome.result)).toEqual(['accepted', 'refused', 'unreadable', 'unreadable']);
    expect(JSON.stringify(outcomes)).not.toContain(SENTINEL);
  });
});
