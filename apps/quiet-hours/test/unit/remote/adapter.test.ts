import 'fake-indexeddb/auto';
import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { RemoteIntelAdapter } from '../../../src/app/adapters.js';
import type { RemoteKeyView } from '../../../src/runtime/contracts.js';
import type { RemoteProviderOptions } from '../../../src/runtime/intelligence.js';

const ROUTER = 'openrouter/free';
const KEY = 'unit-test-key-0123456789abcdef';
const OTHER_KEY = 'unit-test-other-key-fedcba987654321';

const model = (id: string, parameters: string[] = []) => ({
  id, name: id,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { prompt: '0', completion: '0' },
  supported_parameters: parameters,
});

let catalog: unknown[];
let keyAnswer: () => Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;
let adapter: RemoteIntelAdapter | undefined;

/** The storage functions of the module graph the adapter under test belongs to: vi.resetModules gives each test its own, so a static import would be another instance. */
const storageOf = () => import('../../../src/storage/index.js');

beforeEach(async () => {
  await Dexie.delete('quiet-hours');
  vi.resetModules();
  vi.stubGlobal('navigator', {});
  catalog = [model('a/first:free', ['structured_outputs']), model('b/second:free', ['response_format']), model(ROUTER, ['structured_outputs', 'response_format'])];
  keyAnswer = async () => new Response(JSON.stringify({ data: { free_model_daily_requests: { remaining: 900, limit: 1000 } } }), { status: 200, headers: { 'content-type': 'application/json' } });
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: catalog }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/key')) return keyAnswer();
    if (url.endsWith('/chat/completions')) {
      return new Response(JSON.stringify({
        model: 'canonical/routed',
        choices: [{ message: { content: '{"waitSec":30}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected mocked URL: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await adapter?.dispose();
  adapter = undefined;
  // The store the adapter's module graph opened is closed before the database goes, as a leaving page would.
  await (await storageOf()).openSessionStore().then((store) => store.close());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await Dexie.delete('quiet-hours');
});

async function create(): Promise<RemoteIntelAdapter> {
  // A static import cannot work here: the provider keeps a page-global dispatch
  // clock, and only a fresh module graph (vi.resetModules) gives each test its own.
  const { RemoteIntelAdapter: Adapter } = await import('../../../src/app/adapters.js');
  adapter = new Adapter();
  return adapter;
}

const keyChecks = () => fetchMock.mock.calls.filter(([url]) => (url as string).endsWith('/key'));
const keyView = (remote: RemoteIntelAdapter): RemoteKeyView => remote.view().key;
const budget: RemoteProviderOptions = { sessionId: 'session-one', getAttemptsUsed: () => 0, setAttemptsUsed: () => undefined, getSessionCap: () => 30 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('the free router is the only route: nothing is fetched before REMOTE and no model is chosen', async () => {
  const remote = await create();
  expect(remote.view().catalog, 'nothing is fetched before REMOTE').toEqual([]);
  expect(fetchMock, 'no request before REMOTE').not.toHaveBeenCalled();
  await remote.refreshCatalog();
  const view = remote.view();
  expect(view.catalog.map((entry) => entry.id)).toEqual([ROUTER, 'a/first:free', 'b/second:free']);
  expect(view, 'the view exposes no model choice').not.toHaveProperty('selectedModelId');
});

test('every provider uses the free router and the measured request shape, never a pinned model', async () => {
  const remote = await create();
  await remote.refreshCatalog();
  await remote.connect(KEY);
  expect(keyView(remote).state, 'a well-formed key connects').toBe('connected');
  const provider = remote.createProvider(budget);
  expect(provider, 'a connected key yields a provider').not.toBeNull();
  await provider!.initialize();
  await provider!.generate({ messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'observation' }], maxNewTokens: 384 });
  const body = JSON.parse(fetchMock.mock.calls.find(([url]) => (url as string).endsWith('/chat/completions'))![1].body) as Record<string, unknown>;
  expect(body.model).toBe(ROUTER);
  expect(body.provider, 'zero-price guards on every endpoint, fallbacks allowed inside them, routes must honour the request').toEqual({
    allow_fallbacks: true, max_price: { prompt: 0, completion: 0, request: 0, image: 0 }, require_parameters: true,
  });
  expect(body.reasoning, 'a revision needs no reasoning').toEqual({ effort: 'none' });
  expect(body).not.toHaveProperty('max_price');
  expect(JSON.stringify(remote.view())).not.toContain(KEY);
});

describe('the key, from the field to the browser', () => {
  test('a key OpenRouter accepts is checked once, kept for the page and saved in this browser; the view says so without the key', async () => {
    const remote = await create();
    const changed = vi.fn();
    remote.subscribe(changed);
    await remote.connect(KEY);
    expect(keyChecks(), 'one authenticated read of the key').toHaveLength(1);
    expect(keyChecks()[0][1].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(keyView(remote)).toEqual({ state: 'connected', saved: true, freeRemaining: 900 });
    expect(await (await storageOf()).readRemoteKey(), 'saved in this browser').toBe(KEY);
    expect(JSON.stringify(remote.view()), 'the key never enters the view').not.toContain(KEY);
    expect(changed, 'the badge hears of the check and its verdict').toHaveBeenCalled();
    expect(remote.createProvider(budget), 'the accepted key yields a provider').not.toBeNull();
  });

  test('a key that is refused is neither kept nor saved', async () => {
    keyAnswer = async () => json({ error: { message: 'No auth credentials found' } }, 401);
    const remote = await create();
    await remote.connect(KEY);
    expect(keyView(remote)).toEqual({ state: 'refused', reason: 'invalid-key', saved: false });
    expect(await (await storageOf()).readRemoteKey()).toBeNull();
    expect(remote.createProvider(budget), 'a refused key yields no provider').toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).endsWith('/chat/completions'))).toHaveLength(0);
  });

  test.each([
    [429, 'rate-limit'], [402, 'declined'], [403, 'declined'], [500, 'declined'],
  ] as const)('HTTP %i from the check is a refusal whose reason the view names (%s)', async (status, reason) => {
    keyAnswer = async () => json({ error: { message: 'refused' } }, status);
    const remote = await create();
    await remote.connect(KEY);
    expect(keyView(remote)).toEqual({ state: 'refused', reason, saved: false });
    expect(await (await storageOf()).readRemoteKey()).toBeNull();
  });

  test('a malformed key is refused as a wrong key before any request leaves', async () => {
    const remote = await create();
    await remote.connect('too short');
    expect(keyView(remote)).toEqual({ state: 'refused', reason: 'invalid-key', saved: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(remote.createProvider(budget)).toBeNull();
  });

  test('forgetting deletes the saved key: this page and the browser both let it go', async () => {
    const remote = await create();
    await remote.connect(KEY);
    remote.disconnect();
    expect(keyView(remote)).toEqual({ state: 'none', saved: false });
    expect(await (await storageOf()).readRemoteKey()).toBeNull();
    expect(remote.createProvider(budget)).toBeNull();
    expect(await remote.restore(), 'nothing is left to reconnect').toBe(false);
  });

  test('a saved key connects again by itself: the next load checks it and nothing is typed', async () => {
    const storage = await storageOf();
    expect(await storage.writeRemoteKey(KEY), 'saved by an earlier page').toBe(true);
    const remote = await create();
    expect(keyView(remote).state, 'nothing is sent before REMOTE is chosen').toBe('none');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await remote.restore(), 'a check ran').toBe(true);
    expect(keyChecks()[0][1].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(keyView(remote)).toEqual({ state: 'connected', saved: true, freeRemaining: 900 });
    expect(remote.createProvider(budget), 'a session can start with it').not.toBeNull();
    expect(await remote.restore(), 'a key in use is not checked again').toBe(false);
    expect(keyChecks()).toHaveLength(1);
  });

  test('a saved key the service now refuses stops being saved', async () => {
    const storage = await storageOf();
    await storage.writeRemoteKey(KEY);
    keyAnswer = async () => json({ error: { message: 'revoked' } }, 401);
    const remote = await create();
    await remote.restore();
    expect(keyView(remote)).toEqual({ state: 'refused', reason: 'invalid-key', saved: false });
    expect(await storage.readRemoteKey()).toBeNull();
  });

  test('when the check cannot reach OpenRouter the key stays in memory for this page only, is not saved, and still yields a provider', async () => {
    keyAnswer = async () => { throw new TypeError('Failed to fetch'); };
    const remote = await create();
    await remote.connect(KEY);
    expect(keyView(remote)).toEqual({ state: 'unverified', reason: 'no-network', saved: false });
    expect(await (await storageOf()).readRemoteKey(), 'nothing is saved on a check that did not run').toBeNull();
    expect(remote.createProvider(budget), 'the page keeps the key it was given').not.toBeNull();
  });

  test('a saved key that cannot be checked because of the network stays saved and in memory for this page', async () => {
    const storage = await storageOf();
    await storage.writeRemoteKey(KEY);
    keyAnswer = async () => { throw new TypeError('Failed to fetch'); };
    const remote = await create();
    await remote.restore();
    expect(keyView(remote)).toEqual({ state: 'unverified', reason: 'no-network', saved: true });
    expect(await storage.readRemoteKey(), 'still the key of this browser').toBe(KEY);
  });

  test('an answer that cannot be read is an error: the key is neither kept nor saved', async () => {
    keyAnswer = async () => json({ data: [] });
    const remote = await create();
    await remote.connect(KEY);
    expect(keyView(remote)).toEqual({ state: 'error', saved: false });
    expect(await (await storageOf()).readRemoteKey()).toBeNull();
    expect(remote.createProvider(budget)).toBeNull();
  });

  test('without IndexedDB the accepted key is connected for this page only, and the view says it is not saved', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const remote = await create();
    await remote.connect(KEY);
    expect(keyView(remote)).toEqual({ state: 'connected', saved: false, freeRemaining: 900 });
    expect(remote.createProvider(budget)).not.toBeNull();
  });

  test('a check still in flight cannot reconnect a key that was forgotten meanwhile', async () => {
    const held = Promise.withResolvers<Response>();
    keyAnswer = () => held.promise;
    const remote = await create();
    const pending = remote.connect(KEY);
    expect(keyView(remote).state, 'the badge says the key is being checked').toBe('checking');
    expect(remote.createProvider(budget), 'no session starts on a key nobody has accepted yet').toBeNull();
    remote.disconnect();
    held.resolve(json({ data: { free_model_daily_requests: { remaining: 900 } } }));
    await pending;
    expect(keyView(remote)).toEqual({ state: 'none', saved: false });
    expect(await (await storageOf()).readRemoteKey(), 'the forgotten key is not saved behind the forget').toBeNull();
    expect(remote.createProvider(budget)).toBeNull();
  });

  test('connecting a second key replaces the first in the page and in the browser', async () => {
    const storage = await storageOf();
    const remote = await create();
    await remote.connect(KEY);
    await remote.connect(OTHER_KEY);
    expect(keyView(remote).state).toBe('connected');
    expect(await storage.readRemoteKey()).toBe(OTHER_KEY);
    const provider = remote.createProvider(budget)!;
    await provider.initialize();
    expect(keyChecks().at(-1)![1].headers.Authorization, 'the session uses the key connected last').toBe(`Bearer ${OTHER_KEY}`);
  });

  test('terminal teardown ends the providers and drops the page copy, and leaves the saved key to the next load', async () => {
    const storage = await storageOf();
    const remote = await create();
    await remote.connect(KEY);
    const provider = remote.createProvider(budget)!;
    await provider.initialize();
    await remote.dispose();
    expect(provider.getStatus().state).toBe('stopped');
    expect(remote.createProvider(budget)).toBeNull();
    expect(await storage.readRemoteKey(), 'leaving the page is not forgetting the key').toBe(KEY);
  });
});
