/**
 * Privacy of the physical inputs and of the remote credential.
 *
 * The microphone is replaced by a recorder that denies every request, so the
 * suite can prove that the device is not touched before its separate opt-in.
 * The remote key is a random sentinel. It may be in exactly two places: the
 * Authorization header of OpenRouter requests, and, only after the visitor's
 * own Connect and once OpenRouter accepted it, the `secrets` table of the
 * app's IndexedDB database. Never in a session record, a download, a page, a
 * console line, web storage or any other part of a request. «Отключить и
 * забыть ключ» deletes the stored copy.
 */
import { readFile } from 'node:fs/promises';
import type { BrowserContext, Page } from '@playwright/test';
import { COMPLETIONS_URL, KEY_STORE, SENTINEL_KEY, enterKey, forgetKey, keyBadge, selectRemote, stubOpenRouter, storedIn, webStorageText } from './fixtures.js';
import { expect, test } from './support.js';
import { RESIDENTS, anyLanguage, closeLab, contains, openApp, openLab, readSnapshot, startSession, ui } from './ui.js';

async function userMediaCalls(page: Page): Promise<unknown[]> {
  return page.evaluate(() => Reflect.get(window, '__e2eUserMediaCalls'));
}

/** Replaces the microphone with a recorder that always denies. */
async function denyMicrophone(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const calls: unknown[] = [];
    Reflect.set(window, '__e2eUserMediaCalls', calls);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: (constraints: unknown) => {
          calls.push(JSON.parse(JSON.stringify(constraints)));
          return Promise.reject(new DOMException('e2e stub: permission denied', 'NotAllowedError'));
        },
      },
    });
  });
}

test.describe('microphone', () => {
  test('is never requested before its separate opt-in', async ({ context, page }) => {
    await denyMicrophone(context);
    await openApp(page);
    await startSession(page, 'procedural');
    await ui.cohabitation(page).click();
    await expect.poll(async () => (await readSnapshot(page)).world.agents.length, 'inhabitants present').toBe(RESIDENTS.length);
    await closeLab(page);

    // The other consents are not microphone consent.
    await ui.consents(page).locator('summary').click();
    await ui.consents(page).getByRole('checkbox', { name: anyLanguage('synthetic') }).check();
    await expect(ui.notice(page, 'notice.syntheticMic'), 'synthetic input is labelled DEMO').toBeVisible();
    await ui.consents(page).getByRole('checkbox', { name: anyLanguage('tracking') }).check();
    await page.waitForTimeout(3_000);
    expect(await userMediaCalls(page), 'getUserMedia calls before the microphone opt-in').toEqual([]);

    // Positive control: the opt-in itself is what reaches the device.
    await ui.consents(page).getByRole('checkbox', { name: anyLanguage('microphone') }).check();
    await expect.poll(async () => (await userMediaCalls(page)).length, 'the opt-in requests the microphone').toBe(1);
    await expect(ui.notice(page, 'notice.micDenied'), 'a denial is reported, not substituted').toBeVisible();
    expect((await userMediaCalls(page))[0]).toHaveProperty('audio');
  });
});

test.describe('remote key', () => {
  test('is kept only in IndexedDB, only once the visitor connects it, and travels only as an Authorization header', async ({ context, page, observed }) => {
    const { requests } = observed;
    await stubOpenRouter(requests, { content: '{"preferences":{"illumination":0.6},"memory":"e2e fixture note","waitSec":20}' });
    const consoleLines: string[] = [];
    context.on('console', async (message) => {
      const parts: string[] = [];
      for (const argument of message.args()) {
        try {
          parts.push(String(JSON.stringify(await argument.jsonValue())));
        } catch {
          parts.push(await argument.evaluate((value: unknown) => String(value)).catch(() => 'not serialisable'));
        }
      }
      consoleLines.push(`${message.type()}: ${parts.join(' ')}`);
    });

    await openApp(page);
    await selectRemote(page, requests);
    expect(await storedIn(page, SENTINEL_KEY), 'nothing is stored before the visitor acts').toEqual([]);

    await enterKey(page, SENTINEL_KEY);
    await expect(keyBadge(page), 'the badge says the key is connected').toContainText(contains('keyBadge.connected'), { timeout: 60_000 });
    await expect(ui.remoteKey(page), 'the input clears on connection').toHaveValue('');
    expect(await page.evaluate((sentinel) => document.documentElement.outerHTML.includes(sentinel), SENTINEL_KEY), 'page markup').toBe(false);
    expect(await storedIn(page, SENTINEL_KEY), "after Connect: the browser's one copy, in the key's own table").toEqual([KEY_STORE]);

    await startSession(page, 'remote');
    await ui.cohabitation(page).click();
    await expect.poll(() => requests.to(COMPLETIONS_URL).length, 'a stubbed generation ran with the key').toBeGreaterThanOrEqual(1);
    await ui.pause(page).click();
    await ui.pause(page).click();
    await openLab(page);
    const download = page.waitForEvent('download');
    await ui.lab(page).getByRole('button', { name: anyLanguage('export') }).click();
    const exported = await readFile(await (await download).path(), 'utf8');
    expect(exported, 'exported JSON').not.toContain(SENTINEL_KEY);
    expect(JSON.parse(exported)).toMatchObject({ format: 'quiet-hours/session', version: 1 });
    await expect(ui.feedback(page)).toHaveText(anyLanguage('notice.exported'));

    await closeLab(page);
    await ui.exit(page).click();
    await expect(ui.start(page)).toBeVisible();
    const exitAt = Date.now();
    await page.waitForTimeout(2_000);

    // Exit ends the session, not the key: it stays for the next one, and nothing more is sent with it.
    const databases = await page.evaluate(() => indexedDB.databases().then((list) => list.map(({ name }) => name)));
    expect(databases, 'the session database was written').toContain('quiet-hours');
    expect(await storedIn(page, SENTINEL_KEY), 'after a session and Exit: still the key alone, in the key alone table').toEqual([KEY_STORE]);
    await expect(keyBadge(page)).toContainText(contains('keyBadge.connected'));
    expect(await webStorageText(page), 'local and session storage').not.toContain(SENTINEL_KEY);
    expect(await ui.root(page).textContent(), 'visible text, notices and errors').not.toContain(SENTINEL_KEY);
    await page.waitForTimeout(300);
    expect(consoleLines.join('\n'), 'console output').not.toContain(SENTINEL_KEY);

    for (const entry of requests.all()) {
      const label = `${entry.request.method()} ${entry.request.url()}`;
      expect(entry.request.url(), `URL of ${label}`).not.toContain(SENTINEL_KEY);
      expect(entry.request.postData() ?? '', `body of ${label}`).not.toContain(SENTINEL_KEY);
      const headers = await entry.request.allHeaders();
      const others = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'authorization');
      expect(JSON.stringify(others), `headers of ${label}`).not.toContain(SENTINEL_KEY);
      if (entry.at >= exitAt) expect(headers.authorization, `no key after Exit: ${label}`).toBeUndefined();
    }
    expect(
      requests.to(COMPLETIONS_URL).some((entry) => entry.request.headers().authorization === `Bearer ${SENTINEL_KEY}`),
      'the key did authorise the generations',
    ).toBe(true);

    // Forget deletes the browser's copy, and nothing carries the key afterwards.
    const forgetAt = Date.now();
    await forgetKey(page).click();
    await expect(keyBadge(page)).toHaveText(anyLanguage('keyBadge.none'));
    await expect.poll(() => storedIn(page, SENTINEL_KEY), 'forgotten on disk').toEqual([]);
    await page.waitForTimeout(1_000);
    for (const entry of requests.all()) {
      if (entry.at >= forgetAt) expect((await entry.request.allHeaders()).authorization, `no key after Forget: ${entry.request.url()}`).toBeUndefined();
    }
  });
});
