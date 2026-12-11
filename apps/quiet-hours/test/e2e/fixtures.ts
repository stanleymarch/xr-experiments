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
import { ui } from './ui.js';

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
  /** `hang` holds the request until `release()`; `paid` answers with a nonzero cost. */
  completions: 'answer' | 'hang' | 'paid';
  /** Chat content the fixture service returns for every revision. */
  content: string;
  release(): Promise<void>;
}

/** Intercepts everything under https://openrouter.ai/ for the whole context. */
export async function stubOpenRouter(
  requests: RequestRecorder,
  overrides: Partial<Pick<OpenRouterStub, 'catalog' | 'completions' | 'content'>> = {},
): Promise<OpenRouterStub> {
  const hung = Promise.withResolvers<void>();
  const stub: OpenRouterStub = {
    catalog: 'ok',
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
        return json(route, 200, {
          data: { label: 'e2e fixture', usage: 0, limit_remaining: 100, is_free_tier: true, free_model_daily_requests: { used: 0, limit: 50, remaining: 50 } },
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

/** Selects REMOTE, waits for the public catalog and connects `key`; the free router is the only route. */
export async function connectRemote(page: Page, requests: RequestRecorder, key: string): Promise<void> {
  await ui.intelligence(page).selectOption('remote');
  await expect.poll(() => requests.to(MODELS_URL).length, 'selecting REMOTE refreshes the public catalog').toBeGreaterThan(0);
  await ui.remoteKey(page).fill(key);
  await ui.remoteConnect(page).click();
  await expect(ui.notice(page, 'notice.remoteConnected').or(ui.notice(page, 'notice.remoteUnavailable')).first(), 'key connection is reported').toBeVisible({ timeout: 20_000 });
  await expect(ui.notice(page, 'notice.remoteConnected'), 'key connection').toBeVisible();
}
