/**
 * Start screen of the built app, served from `dist/` under the GitHub Pages
 * publish prefix. Every test here also ends with the automatic check from
 * ./support.js: no uncaught exception, no console error, no local asset that
 * answered 4xx/5xx or HTML instead of its own type.
 */
import type { BrowserContext } from '@playwright/test';
import { en, ru } from '../../src/ui/i18n/index.js';
import { expect, test } from './support.js';
import { horizontalOverflow, openApp, selectLanguage, startSession, ui } from './ui.js';

/** The device reports immersive-VR support; no real session can start from it. */
async function pretendImmersiveVr(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'xr', {
      configurable: true,
      value: {
        isSessionSupported: (mode: string) => Promise.resolve(mode === 'immersive-vr'),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
  });
}

test.describe('start screen', () => {
  test('loads under the publish prefix', async ({ page }) => {
    const response = await openApp(page);
    expect(response?.status(), 'document status').toBe(200);
    expect(new URL(page.url()).pathname, 'served from the publish prefix').toMatch(/\/xr-experiments\/iwsdk\/quiet-hours\/$/u);
    await expect(ui.title(page), 'title').toHaveText('QUIET//HOURS');
    await expect(ui.startButton(page)).toBeVisible();
    await expect(ui.language(page).locator('option')).toHaveCount(2);
    await expect(ui.feedback(page), 'no failure reported on load').toHaveText('');
  });

  test('switches visible strings between RU and EN', async ({ page }) => {
    await openApp(page);
    await expect(ui.startButton(page)).toBeVisible();
    const dictionaries = { ru, en } as const;
    for (const language of ['ru', 'en', 'ru'] as const) {
      await selectLanguage(page, language);
      await expect(ui.startButton(page)).toHaveText(dictionaries[language].start);
      await expect(ui.story(page)).toHaveText(dictionaries[language].story);
      await expect(ui.subtitle(page)).toHaveText(dictionaries[language].subtitle);
    }
  });

  for (const width of [1024, 390]) {
    test(`has no horizontal overflow at ${width}px in RU and EN`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      await openApp(page);
      await expect(ui.startButton(page)).toBeVisible();
      for (const language of ['ru', 'en'] as const) {
        await selectLanguage(page, language);
        expect(await horizontalOverflow(page), `start screen, ${language}, ${width}px`).toEqual([]);
      }
      const start = await ui.startButton(page).boundingBox();
      expect(start, 'Start button is laid out').not.toBeNull();
      expect(start!.x, 'Start button inside the viewport').toBeGreaterThanOrEqual(0);
      expect(start!.x + start!.width, 'Start button inside the viewport').toBeLessThanOrEqual(width + 1);
    });
  }

  test.describe('Enter VR', () => {
    test('on an immersive-VR device it is the start screen’s Primary action: one press begins the session as chosen and goes for VR', async ({ context, page }) => {
      await pretendImmersiveVr(context);
      await openApp(page);
      await expect(ui.enterVr(page), 'nothing else has to be pressed first on a headset').toBeEnabled();
      const launchButtons = page.locator('#ui-root .qh-launch button');
      await expect(launchButtons.first(), 'the way into VR comes first').toContainText(/Enter VR|Войти в VR/u);
      await expect(launchButtons.first(), 'and is the Primary action').toHaveClass(/qh-primary/u);
      await expect(launchButtons.nth(1), 'Start stays, and says that it stays flat').toContainText(/Start without VR|Начать без VR/u);
      await ui.checkDevice(page).click();
      await expect(page.locator('.qh-device-verdict'), 'the check says what the device can do').toContainText(/Immersive VR: available|Иммерсивный VR: доступен/u);
      await ui.enterVr(page).click();
      // Headless Chromium has no real XR session to enter: the session is running on the flat screen all the same, and the way into VR stays open.
      await expect(page.locator('#ui-root > main.qh-start'), 'the session began from that press').toBeHidden();
      await expect(ui.enterVr(page), 'still offered during the session').toBeEnabled();
      await ui.exit(page).click();
      await expect(ui.start(page)).toBeVisible();
      await expect(ui.enterVr(page), 'offered again on the start screen after Exit').toBeEnabled();
    });

    test('the device check says what a flat browser without VR or WebGPU can and cannot do', async ({ page }) => {
      await openApp(page);
      await ui.checkDevice(page).click();
      const verdict = page.locator('.qh-device-verdict');
      await expect(verdict).toContainText(/Immersive VR: not available|Иммерсивный VR: в этом браузере недоступен/u);
      await expect(verdict).toContainText(/WebGPU/u);
      await expect(page.locator('.qh-model-status'), 'the model says what is happening to it').toContainText(/WebGPU|Загрузка|Downloading|Ожидание|Idle/u);
    });

    test('stays disabled without immersive-VR support', async ({ page }) => {
      test.skip(test.info().project.name === 'mobile-start', 'the mobile project covers the start UI only');
      await openApp(page);
      await ui.checkDevice(page).click();
      await expect(ui.enterVr(page)).toBeDisabled();
      await startSession(page, 'procedural');
      await expect(ui.enterVr(page), 'headless Chromium has no immersive VR').toBeDisabled();
    });
  });
});
