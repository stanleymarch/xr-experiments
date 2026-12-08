/**
 * Privacy of the physical inputs and of the remote credential.
 *
 * The microphone is replaced by a recorder that denies every request, so the
 * suite can prove that the device is not touched before its separate opt-in.
 * The remote key is a random sentinel: it must only ever appear as the
 * Authorization header of OpenRouter requests, never in a database, a
 * download, a page, a console line or any other part of a request.
 */
import { readFile } from 'node:fs/promises';
import type { BrowserContext, Page } from '@playwright/test';
import { COMPLETIONS_URL, SENTINEL_KEY, connectRemote, stubOpenRouter } from './fixtures.js';
import { expect, test } from './support.js';
import { RESIDENTS, anyLanguage, closeLab, openApp, openLab, readSnapshot, startSession, ui } from './ui.js';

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

/** Raw content of every IndexedDB database of this origin, read without the application. */
function readIndexedDb(page: Page): Promise<{ name: string; stores: Record<string, unknown[]> }[]> {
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
  test('travels only as an Authorization header', async ({ context, page, observed }) => {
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
    await connectRemote(page, requests, SENTINEL_KEY);
    await expect(ui.remoteKey(page), 'the input clears on connection').toHaveValue('');
    expect(await page.evaluate((sentinel) => document.documentElement.outerHTML.includes(sentinel), SENTINEL_KEY), 'page markup').toBe(false);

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

    const databases = await readIndexedDb(page);
    expect(databases.map((database) => database.name), 'the session database was written').toContain('quiet-hours');
    for (const database of databases) expect(JSON.stringify(database.stores), `IndexedDB ${database.name}`).not.toContain(SENTINEL_KEY);
    const webStorage = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    expect(webStorage, 'local and session storage').not.toContain(SENTINEL_KEY);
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
  });
});
