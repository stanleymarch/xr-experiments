/**
 * Startup on a slow or flaky link, against the built app. The first published build waited for
 * every room file under a hard 30-second timeout with no retry and died on a 1.5 Mbit/s line;
 * these two tests are the regression.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './support.js';
import { startSession, ui } from './ui.js';

/** Chromium's own network emulation, applied to this page before it navigates. */
async function throttle(page: Page, downloadBytesPerSecond: number, latencyMs: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    downloadThroughput: downloadBytesPerSecond,
    uploadThroughput: 37_500,
    latency: latencyMs,
    connectionType: 'cellular4g',
  });
}

test.describe('startup', () => {
  test('opens and runs a session on a 1.5 Mbit/s link', async ({ page }) => {
    await throttle(page, 187_500, 150);
    await page.goto('./');
    await expect(ui.start(page), 'the start screen must not need a fast link').toBeVisible({ timeout: 90_000 });
    await startSession(page, 'demo');
  });

  test('recovers when a room file fails once', async ({ page, observed }) => {
    let attempts = 0;
    await observed.requests.stub(/wood_floor_diff_1k\.webp/u, async (route) => {
      attempts += 1;
      if (attempts > 1) return 'continue';
      await route.abort('failed');
    });
    await page.goto('./');
    await expect(ui.start(page), 'one failed file must not end the visit').toBeVisible({ timeout: 60_000 });
    expect(attempts, 'the file was requested again').toBeGreaterThan(1);
    await startSession(page, 'demo');
  });
});
