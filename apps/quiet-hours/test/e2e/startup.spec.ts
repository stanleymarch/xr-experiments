/**
 * Startup on a slow or flaky link, against the built app. The first published build waited for
 * every room file under a hard 30-second timeout with no retry and died on a 1.5 Mbit/s line;
 * these tests are the regression.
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
  test('the start screen comes before the room on a 1.5 Mbit/s link, and a Start pressed meanwhile is held', async ({ page, observed }) => {
    await throttle(page, 187_500, 150);
    await page.goto('./');
    await expect(ui.start(page), 'the start screen is text and must not wait for the room').toBeVisible({ timeout: 60_000 });
    await expect(ui.roomStatus(page)).toHaveText(/(?:комнату|Loading the room)/u);
    // Start is not switched off: a press made now is held, and the session opens once the room is in.
    await ui.intelligence(page).selectOption('replay');
    await ui.recording(page).selectOption('scripted-demo');
    await ui.startButton(page).click();
    await expect(ui.feedback(page)).toHaveText(/(?:ещё загружается|still loading)/u);
    await expect(ui.session(page), 'the held Start runs once the room is in').toBeVisible({ timeout: 60_000 });
    await expect(ui.roomStatus(page), 'the progress line leaves once the room is in').toBeHidden();
    expect(observed.requests.to(/puresky_512\.hdr/u), 'the SDK environment and the room share one download').toHaveLength(1);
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
    // The start screen is text and comes first; a retry can only be proven once the room is in.
    await expect(ui.roomStatus(page), 'the room still arrives').toBeHidden({ timeout: 60_000 });
    expect(attempts, 'the file was requested again').toBeGreaterThan(1);
    await startSession(page, 'demo');
  });

  test('recovers when the sky fails once, and the SDK environment is none the worse', async ({ page, observed }) => {
    let attempts = 0;
    await observed.requests.stub(/puresky_512\.hdr/u, async (route) => {
      attempts += 1;
      if (attempts > 1) return 'continue';
      await route.abort('failed');
    });
    await page.goto('./');
    await expect(ui.start(page), 'one failed sky must not end the visit').toBeVisible({ timeout: 60_000 });
    await expect(ui.roomStatus(page), 'the room still arrives').toBeHidden({ timeout: 60_000 });
    expect(attempts, 'the sky was requested again').toBeGreaterThan(1);
    await startSession(page, 'demo');
  });

  test('offers Retry when the room cannot be loaded at all', async ({ page, observed }) => {
    let refuse = true;
    await observed.requests.stub(/assets\/textures\/.*/u, (route) => (refuse ? route.abort('failed') : 'continue'));
    await page.goto('./');
    await expect(page.locator('#qh-boot-status'), 'a sentence, not a stack-trace style alert').toHaveAttribute('role', 'alert', { timeout: 30_000 });
    await expect(page.locator('#qh-boot-status')).toHaveText(/(?:Комната не загрузилась|could not be loaded)/u);
    // The interface gives way to the cover: there is nothing to start without the room.
    await expect(ui.start(page)).toBeHidden();
    refuse = false;
    await Promise.all([page.waitForEvent('load'), page.locator('#qh-boot-retry').click()]);
    await startSession(page, 'demo');
  });
});
