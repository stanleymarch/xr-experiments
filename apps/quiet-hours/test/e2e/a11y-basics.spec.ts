/**
 * Keyboard and screen-reader basics of the DOM interface: every control on
 * the safety path is reachable with Tab, shows where focus is, and works
 * without a pointer; notices are announced through live regions.
 */
import { expect, test } from './support.js';
import { anyLanguage, contains, expectFocusVisible, openApp, startSession, tabTo, ui } from './ui.js';

test.describe('keyboard', () => {
  test('Tab reaches Start and starts a session without a pointer', async ({ page }) => {
    await openApp(page);
    await tabTo(page, ui.startButton(page));
    await expectFocusVisible(ui.startButton(page));
    await page.keyboard.press('Enter');
    await expect(ui.session(page)).toBeVisible();
    await expect(ui.status(page)).toHaveText(/PROCEDURAL\/\/BASELINE/u);
  });

  test('Tab reaches Pause, Mute and Exit, and each works from the keyboard', async ({ page }) => {
    await openApp(page);
    await startSession(page, 'procedural');
    await tabTo(page, ui.pause(page));
    await expectFocusVisible(ui.pause(page));
    await page.keyboard.press('Enter');
    await expect(ui.pause(page)).toHaveAttribute('aria-pressed', 'true');
    await tabTo(page, ui.mute(page));
    await expectFocusVisible(ui.mute(page));
    await page.keyboard.press('Space');
    await expect(ui.mute(page)).toHaveAttribute('aria-pressed', 'true');
    await tabTo(page, ui.exit(page));
    await expectFocusVisible(ui.exit(page));
    await page.keyboard.press('Enter');
    await expect(ui.start(page)).toBeVisible();
  });

  test('Escape reaches the safety controls', async ({ page }) => {
    await openApp(page);
    await startSession(page, 'procedural');
    await ui.pause(page).focus();
    await page.keyboard.press('Escape');
    await expect(ui.pause(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(ui.pause(page)).toBeFocused();
    await ui.labButton(page).click();
    await page.keyboard.press('Escape');
    await expect(ui.lab(page), 'Escape closes the LAB first').toBeHidden();
    await expect(ui.pause(page), 'still paused').toHaveAttribute('aria-pressed', 'true');
  });
});

/** How a notice was announced at the moment it appeared. */
interface Announcement {
  text: string;
  role: string | null;
  level: string | null;
  live: boolean;
}

test.describe('announcements', () => {
  test('feedback is a status, errors are alerts and every notice sits in a live region', async ({ page }) => {
    await openApp(page);
    await expect(ui.notices(page)).toHaveAttribute('aria-live', 'polite');
    await expect(ui.feedback(page)).toHaveAttribute('role', 'status');
    // Notices dismiss themselves after a few seconds: record each one as it appears.
    await page.evaluate(() => {
      const announced: Announcement[] = [];
      Reflect.set(window, '__e2eAnnounced', announced);
      const region = document.querySelector('#ui-root .qh-notices');
      if (region === null) throw new Error('The notice region is missing.');
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof Element) || !node.classList.contains('qh-notice')) continue;
            announced.push({
              text: node.querySelector('p')?.textContent ?? '',
              role: node.getAttribute('role'),
              level: node.getAttribute('data-level'),
              live: node.closest('[aria-live="polite"]') !== null,
            });
          }
        }
        // Rows are appended to the list inside the live region, not to the region itself.
      }).observe(region, { childList: true, subtree: true });
    });
    const announcements = (): Promise<Announcement[]> => page.evaluate((): Announcement[] => Reflect.get(window, '__e2eAnnounced'));
    const refusal = expect.objectContaining({
      text: expect.stringMatching(contains('notice.importFailed', { detail: '' })),
      role: 'alert',
      level: 'error',
      live: true,
    });
    const started = expect.objectContaining({
      text: expect.stringMatching(contains('notice.sessionStarted')),
      role: null,
      live: true,
    });

    await ui.importInput(page).setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{ not json') });
    await expect.poll(announcements, 'a refused import is announced as an alert').toEqual(expect.arrayContaining([refusal]));
    await expect(ui.feedback(page)).toHaveText(anyLanguage('invalid-json'));

    await startSession(page, 'procedural');
    await expect.poll(announcements, 'a started session is announced in the live region, not as an alert').toEqual(
      expect.arrayContaining([refusal, started]),
    );
    for (const announcement of await announcements()) {
      expect(announcement.live, `notice inside the live region: "${announcement.text}"`).toBe(true);
      expect(announcement.role, `role of "${announcement.text}"`).toBe(announcement.level === 'error' ? 'alert' : null);
    }
  });
});
