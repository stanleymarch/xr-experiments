/**
 * Route selection and request shape of the remote adapter: OpenRouter's free
 * router is the default, no specific model is pinned by the app, a chosen
 * model is kept while it stays free, and every provider leaves the adapter
 * with the request settings that were measured against the live service.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RemoteIntelAdapter } from '../../../src/app/adapters.js';
import type { RemoteProviderOptions } from '../../../src/runtime/intelligence.js';

const ROUTER = 'openrouter/free';
const KEY = 'unit-test-key-0123456789abcdef';

const model = (id: string, parameters: string[] = []) => ({
  id, name: id,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  pricing: { prompt: '0', completion: '0' },
  supported_parameters: parameters,
});

let catalog: unknown[];
let fetchMock: ReturnType<typeof vi.fn>;
let adapter: RemoteIntelAdapter | undefined;

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('navigator', {});
  catalog = [model('a/first:free', ['structured_outputs']), model('b/second:free', ['response_format']), model(ROUTER, ['structured_outputs', 'response_format'])];
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: catalog }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/key')) return new Response(JSON.stringify({ data: { free_model_daily_requests: { remaining: 900, limit: 1000 } } }), { status: 200, headers: { 'content-type': 'application/json' } });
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function create(): Promise<RemoteIntelAdapter> {
  // A static import cannot work here: the provider keeps a page-global dispatch
  // clock, and only a fresh module graph (vi.resetModules) gives each test its own.
  const { RemoteIntelAdapter: Adapter } = await import('../../../src/app/adapters.js');
  adapter = new Adapter();
  return adapter;
}

const completions = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/chat/completions'));

test('the free router is the default route and leads the picker', async () => {
  const remote = await create();
  expect(remote.view().selectedModelId, 'nothing is selected or fetched before REMOTE').toBeNull();
  await remote.refreshCatalog();
  const view = remote.view();
  expect(view.selectedModelId).toBe(ROUTER);
  expect(view.catalog.map((entry) => entry.id)).toEqual([ROUTER, 'a/first:free', 'b/second:free']);
});

test('a chosen free model is kept across refreshes; one that left the catalog is not replaced silently', async () => {
  const remote = await create();
  await remote.refreshCatalog();
  remote.selectModel('b/second:free');
  expect(remote.view().selectedModelId).toBe('b/second:free');
  await remote.refreshCatalog();
  expect(remote.view().selectedModelId, 'an explicit choice survives a refresh').toBe('b/second:free');
  remote.selectModel('paid/model');
  expect(remote.view().selectedModelId, 'only catalog models can be chosen').toBe('b/second:free');
  catalog = [model('a/first:free')];
  await remote.refreshCatalog();
  expect(remote.view().selectedModelId).toBeNull();
});

test('every provider uses the free router and the measured request shape, never a pinned model', async () => {
  const remote = await create();
  await remote.refreshCatalog();
  expect(await remote.connect(KEY), 'a well-formed key connects').toBe(true);
  const budget: RemoteProviderOptions = { sessionId: 'session-one', getAttemptsUsed: () => 0, setAttemptsUsed: () => undefined, getSessionCap: () => 30 };
  const provider = remote.createProvider(budget);
  expect(provider, 'a connected key yields a provider').not.toBeNull();
  await provider!.initialize();
  await provider!.generate({ messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'observation' }], maxNewTokens: 384 });
  const body = JSON.parse(completions()[0][1].body) as Record<string, unknown>;
  expect(body.model).toBe(ROUTER);
  expect(body.provider, 'zero-price guards on every endpoint, fallbacks allowed inside them, routes must honour the request').toEqual({
    allow_fallbacks: true, max_price: { prompt: 0, completion: 0, request: 0, image: 0 }, require_parameters: true,
  });
  expect(body.reasoning, 'a revision needs no reasoning').toEqual({ effort: 'none' });
  expect(body).not.toHaveProperty('max_price');
  expect(JSON.stringify(remote.view())).not.toContain(KEY);
});

test('a refused key yields no provider and sends nothing', async () => {
  const remote = await create();
  await remote.refreshCatalog();
  expect(await remote.connect('too short')).toBe(false);
  const budget: RemoteProviderOptions = { sessionId: 'session-one', getAttemptsUsed: () => 0, setAttemptsUsed: () => undefined, getSessionCap: () => 30 };
  expect(remote.createProvider(budget)).toBeNull();
  expect(completions()).toHaveLength(0);
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/key'))).toHaveLength(0);
});
