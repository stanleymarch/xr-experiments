#!/usr/bin/env node
import { chromium } from '@playwright/test';

// A fresh browser, never the IWSDK managed browser or a user's tab. No credential.
const origin = 'https://localhost:8095';
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  // Use the server's real static HTML but do not initialize the installation.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && ['/src/index.ts', '/@vite/client'].includes(url.pathname)) return route.abort();
    if (url.origin === origin || url.href === 'https://openrouter.ai/api/v1/models') return route.continue();
    return route.abort();
  });
  const navigation = await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  if (!navigation?.ok()) throw new Error(`Local static page HTTP ${navigation?.status() ?? 'unknown'}.`);
  const result = await page.evaluate(async () => {
    try {
      const { filterFreeModels } = await import('/src/inference/remote/catalog.ts');
      const response = await fetch('https://openrouter.ai/api/v1/models', {
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000),
      });
      const payload = await response.json();
      return { origin: location.origin, httpStatus: response.status, cors: 'readable',
        zeroPriceFreeTextModels: response.ok ? filterFreeModels(payload).filter((model) => model.id.endsWith(':free')).length : null };
    } catch (error) {
      return { origin: location.origin, httpStatus: null, cors: 'NOT VERIFIED',
        zeroPriceFreeTextModels: null, error: error instanceof Error ? error.message : 'Browser request failed.' };
    }
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.cors !== 'readable' || result.httpStatus !== 200) process.exitCode = 1;
} catch (error) {
  console.error(JSON.stringify({ cors: 'NOT VERIFIED', zeroPriceFreeTextModels: null,
    error: error instanceof Error ? error.message : 'Browser check failed.' }, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close();
}
