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
    test('is disabled until a session runs', async ({ context, page }) => {
      test.skip(test.info().project.name === 'mobile-start', 'the mobile project covers the start UI only');
      await pretendImmersiveVr(context);
      await openApp(page);
      await expect(ui.enterVr(page), 'no session yet').toBeDisabled();
      await ui.checkDevice(page).click();
      await expect(ui.enterVr(page), 'a device check alone does not open VR entry').toBeDisabled();
      await startSession(page, 'procedural');
      await expect(ui.enterVr(page), 'a running session on an immersive-VR device').toBeEnabled();
      await ui.exit(page).click();
      await expect(ui.start(page)).toBeVisible();
      await expect(ui.enterVr(page), 'disabled again after Exit').toBeDisabled();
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
