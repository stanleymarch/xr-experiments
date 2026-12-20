/**
 * The OpenRouter key, from the field to the next load.
 *
 * NOT LIVE INFERENCE EVIDENCE. OpenRouter is a route fixture: what is proven
 * is what the interface shows about the key, and where the key is and is not
 * kept. The badge under the key field is the sign; the toast only repeats it.
 */
import { KEY_STORE, KEY_URL, SENTINEL_KEY, badgeSentence, connectedButton, connectRemote, enterKey, forgetKey, keyBadge, selectRemote, storedIn, stubOpenRouter, webStorageText } from './fixtures.js';
import type { RequestRecorder } from './support.js';
import { expect, test } from './support.js';
import { anyLanguage, contains, openApp, startSession, ui } from './ui.js';

/** Every request that carried a key so far, as the Authorization header it carried. */
const keyChecks = (requests: RequestRecorder): string[] => requests.to(KEY_URL).map((entry) => entry.request.headers().authorization);

test.describe('the OpenRouter key', () => {
  test('a key that checks out is saved in this browser: the badge says so after eight seconds and after a reload', async ({ page, observed }) => {
    test.setTimeout(240_000);
    const { requests } = observed;
    await stubOpenRouter(requests);
    await openApp(page);
    await selectRemote(page, requests);
    await expect(keyBadge(page), 'before any key is given').toHaveText(anyLanguage('keyBadge.none'));
    expect(await storedIn(page, SENTINEL_KEY), 'nothing is stored before the visitor acts').toEqual([]);

    await enterKey(page, SENTINEL_KEY);
    await expect(keyBadge(page), 'the badge is the first to say it').toContainText(contains('keyBadge.connected'), { timeout: 60_000 });
    await expect(keyBadge(page), 'with the free quota OpenRouter reports').toContainText(contains('keyBadge.quota', { remaining: 50 }));
    await expect(keyBadge(page)).toHaveAttribute('data-state', 'connected');
    await expect(ui.remoteKey(page), 'the input clears on connection').toHaveValue('');
    await expect(connectedButton(page), 'while connected, Connect is disabled and says so').toBeDisabled();
    expect(keyChecks(requests), 'the check carried the key, and nothing else has so far').toEqual([`Bearer ${SENTINEL_KEY}`]);
    expect(await storedIn(page, SENTINEL_KEY), "the browser's one copy").toEqual([KEY_STORE]);
    expect(await webStorageText(page), 'local and session storage').not.toContain(SENTINEL_KEY);

    // Eight seconds on: the toast has passed, the badge has not.
    await page.waitForTimeout(8_000);
    await expect(ui.notice(page, 'notice.remoteConnected')).toHaveCount(0);
    await expect(keyBadge(page)).toHaveText(contains('keyBadge.connected'));

    // The next load connects the saved key by itself; nothing is typed.
    await openApp(page);
    await selectRemote(page, requests);
    await expect(keyBadge(page), 'the saved key reconnected by itself').toHaveText(contains('keyBadge.connected'));
    await expect(ui.remoteKey(page)).toHaveValue('');
    await expect(connectedButton(page)).toBeDisabled();
    expect(keyChecks(requests).at(-1), 'checked again with the saved key').toBe(`Bearer ${SENTINEL_KEY}`);

    // And a remote session starts on it.
    await startSession(page, 'remote');
    await expect(ui.session(page)).toBeVisible();
  });

  test('a key OpenRouter refuses is not saved, and the badge names the reason', async ({ page, observed }) => {
    const { requests } = observed;
    await stubOpenRouter(requests, { key: 'unauthorized' });
    await openApp(page);
    await selectRemote(page, requests);
    const refused = await badgeSentence(page, 'keyBadge.refused', 'keyReason.invalid-key');
    await enterKey(page, SENTINEL_KEY);

    await expect(ui.notice(page, 'notice.remoteKeyRefused'), 'the toast repeats the verdict').toBeVisible();
    await expect(keyBadge(page), 'the reason is in the language of the interface').toHaveText(refused, { timeout: 60_000 });
    await expect(keyBadge(page)).toHaveAttribute('data-state', 'refused');
    expect(await storedIn(page, SENTINEL_KEY), 'nothing is stored for a refused key').toEqual([]);
    await expect(ui.remoteKey(page)).toHaveValue('');
    await expect(ui.remoteConnect(page), 'Connect works again').toBeEnabled();

    // A remote session is still refused locally, without any request (once the room is in and Start means it).
    await expect(ui.roomStatus(page), 'the room is in').toBeHidden({ timeout: 90_000 });
    await ui.startButton(page).click();
    await expect(ui.feedback(page)).toHaveText(anyLanguage('remote-unavailable'));
    await expect(ui.session(page)).toBeHidden();
    expect(keyChecks(requests)).toHaveLength(1);
  });

  test('«Отключить и забыть ключ» returns to «Ключа нет», deletes the key from this browser, and nothing reconnects on the next load', async ({ page, observed }) => {
    test.setTimeout(200_000);
    const { requests } = observed;
    await stubOpenRouter(requests);
    await openApp(page);
    await connectRemote(page, requests, SENTINEL_KEY);
    expect(await storedIn(page, SENTINEL_KEY)).toEqual([KEY_STORE]);

    await forgetKey(page).click();
    await expect(ui.notice(page, 'notice.remoteDisconnected')).toBeVisible();
    await expect(ui.notice(page, 'notice.remoteConnected'), 'the new verdict replaces the toast it supersedes').toHaveCount(0);
    await expect(keyBadge(page)).toHaveText(anyLanguage('keyBadge.none'));
    await expect.poll(() => storedIn(page, SENTINEL_KEY), 'deleted on disk').toEqual([]);
    await expect(ui.remoteConnect(page), 'Connect works again').toBeEnabled();
    await expect(forgetKey(page), 'nothing is left to forget').toBeDisabled();

    const checks = keyChecks(requests).length;
    await openApp(page);
    await selectRemote(page, requests);
    await expect(keyBadge(page), 'nothing reconnects').toHaveText(anyLanguage('keyBadge.none'));
    expect(keyChecks(requests)).toHaveLength(checks);
  });

  test('with no network the key stays in this tab only, the badge says so, and the next load has none of it', async ({ page, observed }) => {
    test.setTimeout(200_000);
    const { requests } = observed;
    await stubOpenRouter(requests, { key: 'offline' });
    await openApp(page);
    await selectRemote(page, requests);
    const unchecked = await badgeSentence(page, 'keyBadge.unverified', 'keyReason.no-network');
    await enterKey(page, SENTINEL_KEY);

    await expect(keyBadge(page)).toHaveText(unchecked, { timeout: 60_000 });
    await expect(keyBadge(page)).toHaveAttribute('data-state', 'unverified');
    expect(await storedIn(page, SENTINEL_KEY), 'a key that could not be checked is not saved').toEqual([]);

    await openApp(page);
    await selectRemote(page, requests);
    await expect(keyBadge(page)).toHaveText(anyLanguage('keyBadge.none'));
  });
});
