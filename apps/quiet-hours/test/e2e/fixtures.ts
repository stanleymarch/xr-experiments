/**
 * Route fixtures for OpenRouter and the helpers built on them.
 *
 * NOT LIVE INFERENCE EVIDENCE. No model runs here and nothing in these
 * fixtures says that a free model, CORS or the service itself works today.
 * They only stand in for the service so the suite can assert, deterministically
 * and offline, what the application sends and withholds.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import type { RequestRecorder } from './support.js';
import { anyLanguage, contains, ui } from './ui.js';
import { translate } from '../../src/ui/i18n/index.js';
import type { TranslationKey } from '../../src/ui/i18n/index.js';

export const OPENROUTER = 'https://openrouter.ai/api/v1';
export const MODELS_URL = `${OPENROUTER}/models`;
export const KEY_URL = `${OPENROUTER}/key`;
export const COMPLETIONS_URL = `${OPENROUTER}/chat/completions`;

/** Free text models the fixture catalog offers. */
export const FREE_STRUCTURED = 'fixture/structured:free';
export const FREE_PLAIN = 'fixture/plain:free';
/** OpenRouter's own free router, listed by the live catalog with structured outputs (measured 2026-12-08). */
export const FREE_ROUTER = 'openrouter/free';
/** The model the fixture service reports as the one that actually answered. */
export const ROUTED_MODEL = 'fixture/routed-model';
/** A fake key: never a credential, and easy to spot if the application leaks it. */
export const SENTINEL_KEY = `sk-e2e-sentinel-${randomUUID()}`;
/** Free requests the fixture service reports for a key. */
export const FREE_REMAINING = 50;
/** The one place the application may keep a key: its own IndexedDB database and the table of that key alone. */
export const KEY_STORE = 'quiet-hours/secrets';

const model = (id: string, pricing: Record<string, unknown>, parameters: string[], output: string[] = ['text']) => ({
  id,
  name: id,
  architecture: { input_modalities: ['text'], output_modalities: output },
  pricing,
  supported_parameters: parameters,
});

/** Two zero-price text models plus entries that must be filtered out. */
export function catalogPayload(): unknown {
  return {
    data: [
      model(FREE_ROUTER, { prompt: '0', completion: '0', request: '0', image: '0', input_cache_read: '0' }, ['structured_outputs']),
      model(FREE_PLAIN, { prompt: 0, completion: '0.0' }, ['response_format']),
      model('fixture/paid:free', { prompt: '0', completion: '0.001' }, []),
      model('fixture/unknown-price:free', { prompt: 0 }, []),
      model('fixture/non-text:free', { prompt: 0, completion: 0 }, [], ['image']),
    ],
  };
}

const answer = (content: string, cost: number) => ({
  model: ROUTED_MODEL,
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1200, completion_tokens: 48, cost },
});

export interface OpenRouterStub {
  catalog: 'ok' | 'offline' | 'http-500';
  /** How `/key` answers the key that is checked: accepted, refused (401), rate-limited (429), or not reachable at all. */
  key: 'ok' | 'unauthorized' | 'rate-limited' | 'offline';
  /** `hang` holds the request until `release()`; `paid` answers with a nonzero cost. */
  completions: 'answer' | 'hang' | 'paid';
  /** Chat content the fixture service returns for every revision. */
  content: string;
  release(): Promise<void>;
}

/** Intercepts everything under https://openrouter.ai/ for the whole context. */
export async function stubOpenRouter(
  requests: RequestRecorder,
  overrides: Partial<Pick<OpenRouterStub, 'catalog' | 'key' | 'completions' | 'content'>> = {},
): Promise<OpenRouterStub> {
  const hung = Promise.withResolvers<void>();
  const stub: OpenRouterStub = {
    catalog: 'ok',
    key: 'ok',
    completions: 'answer',
    content: '{"waitSec":20}',
    release: async () => {
      hung.resolve();
    },
    ...overrides,
  };
  // A forgotten release must not hold the context open forever.
  setTimeout(() => hung.resolve(), 60_000).unref();
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) }).catch(() => undefined);
  await requests.stub(/^https:\/\/openrouter\.ai\//u, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors }).catch(() => undefined);
    switch (new URL(request.url()).pathname) {
      case '/api/v1/models':
        if (stub.catalog === 'offline') return route.abort('connectionfailed').catch(() => undefined);
        return json(route, stub.catalog === 'http-500' ? 500 : 200, stub.catalog === 'http-500' ? { error: { code: 500 } } : catalogPayload());
      case '/api/v1/key':
        if (stub.key === 'offline') return route.abort('connectionfailed').catch(() => undefined);
        if (stub.key === 'unauthorized') return json(route, 401, { error: { code: 401, message: 'No auth credentials found' } });
        if (stub.key === 'rate-limited') return json(route, 429, { error: { code: 429, message: 'Rate limit exceeded' } });
        return json(route, 200, {
          data: { label: 'e2e fixture', usage: 0, limit_remaining: 100, is_free_tier: true, free_model_daily_requests: { used: 0, limit: 50, remaining: FREE_REMAINING } },
        });
      case '/api/v1/chat/completions':
        if (stub.completions === 'hang') await hung.promise;
        return json(route, 200, answer(stub.content, stub.completions === 'paid' ? 0.001 : 0));
      default:
        return json(route, 404, { error: { code: 404, message: 'e2e fixture: unexpected OpenRouter path' } });
    }
  });
  return stub;
}

// --- The key, from the field to the browser --------------------------------------------------------

/** The badge under the key field: the standing of the key, there for as long as the block is. */
export const keyBadge = (page: Page) => ui.remote(page).locator('#qh-key-badge');
/** «Отключить и забыть ключ»: this page's copy and the browser's both go. */
export const forgetKey = (page: Page) => ui.remote(page).getByRole('button', { name: anyLanguage('disconnect') });
/** Connect, once a key is in use: disabled, and it says so. */
export const connectedButton = (page: Page) => ui.remote(page).getByRole('button', { name: anyLanguage('connectedLabel') });

/** REMOTE chosen: its block is in view and the public catalog has been read. */
export async function selectRemote(page: Page, requests: RequestRecorder): Promise<void> {
  await ui.intelligence(page).selectOption('remote');
  await expect(ui.remote(page)).toBeVisible();
  await expect.poll(() => requests.to(MODELS_URL).length, 'selecting REMOTE refreshes the public catalog').toBeGreaterThan(0);
}

/** A key typed and Connect pressed; what came of it is read off the badge. */
export async function enterKey(page: Page, key: string): Promise<void> {
  await ui.remoteKey(page).fill(key);
  await ui.remoteConnect(page).click();
}

/** A sentence of the badge that carries a reason, as a person reads it in the language of the interface. */
export async function badgeSentence(page: Page, sentence: TranslationKey, reason: TranslationKey): Promise<string> {
  const language = (await ui.root(page).getAttribute('lang')) === 'en' ? 'en' : 'ru';
  return translate(language, sentence, { reason: translate(language, reason) });
}

/** Selects REMOTE, types `key`, connects it and waits for the badge and the toast to say it is connected and saved. */
export async function connectRemote(page: Page, requests: RequestRecorder, key: string): Promise<void> {
  await selectRemote(page, requests);
  await enterKey(page, key);
  await expect(keyBadge(page), 'the badge says the key is connected').toContainText(contains('keyBadge.connected'), { timeout: 60_000 });
  await expect(ui.notice(page, 'notice.remoteConnected'), 'the toast says it once').toBeVisible();
}

/** Raw content of every IndexedDB database of this origin, read without the application. */
export async function readIndexedDb(page: Page): Promise<{ name: string; stores: Record<string, unknown[]> }[]> {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const result: { name: string; stores: Record<string, unknown[]> }[] = [];
    for (const { name } of databases) {
      if (name === undefined) continue;
      const opened = Promise.withResolvers<IDBDatabase>();
      const opening = indexedDB.open(name);
      opening.onsuccess = () => opened.resolve(opening.result);
      opening.onerror = () => opened.reject(opening.error);
      const database = await opened.promise;
      const stores: Record<string, unknown[]> = {};
      await Promise.all(
        [...database.objectStoreNames].map((storeName) => {
          const read = Promise.withResolvers<unknown[]>();
          const request = database.transaction(storeName, 'readonly').objectStore(storeName).getAll();
          request.onsuccess = () => read.resolve(request.result);
          request.onerror = () => read.reject(request.error);
          return read.promise.then((rows) => {
            stores[storeName] = rows;
          });
        }),
      );
      database.close();
      result.push({ name, stores });
    }
    return result;
  });
}

/** Every IndexedDB table, as `database/store`, that holds `secret`. */
export async function storedIn(page: Page, secret: string): Promise<string[]> {
  const places: string[] = [];
  for (const database of await readIndexedDb(page)) {
    for (const [store, rows] of Object.entries(database.stores)) {
      if (JSON.stringify(rows).includes(secret)) places.push(`${database.name}/${store}`);
    }
  }
  return places;
}

/** Local and session storage of this origin, as one text: a stored key would show in it. */
export function webStorageText(page: Page): Promise<string> {
  return page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
}
