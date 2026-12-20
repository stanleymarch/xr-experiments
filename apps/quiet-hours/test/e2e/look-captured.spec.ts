/**
 * The desktop look with the pointer really captured by the browser: the path a visitor on a
 * computer takes. The suite's headless shell delivers no mouse movement under a real capture;
 * Chromium's new headless mode does, so this file runs in the full browser.
 */
import { expect, test } from './support.js';
import { readSnapshot, ui } from './ui.js';
import { SWITCH, TURN, dragWithTheRightButton, sessionAtTheSwitch } from './mouse.js';

test.use({ channel: 'chromium' });

test('with the pointer really captured, moving the mouse turns the look, and Escape lets go of the pointer', async ({ page }) => {
  const { x, y } = await sessionAtTheSwitch(page);
  // Turned away with the pointer free, so that the press about to capture it aims at nothing.
  await dragWithTheRightButton(page, x, y, -1);
  await expect(ui.aim(page), 'turned away from the switch').not.toHaveText(SWITCH, { timeout: 15000 });
  await page.mouse.click(x, y);
  await expect.poll(() => page.evaluate(() => document.pointerLockElement?.tagName ?? ''), 'the browser captures the pointer').toBe('CANVAS');
  await page.mouse.move(x + TURN, y, { steps: 10 });
  await expect(ui.aim(page), 'the captured mouse turns the look back onto the switch').toHaveText(SWITCH, { timeout: 30000 });
  // Under the capture nothing but the canvas takes the mouse: Escape lets go of it first.
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => document.pointerLockElement?.tagName ?? null), 'Escape lets go of the pointer').toBe(null);
  expect((await readSnapshot(page)).world.controls.ceiling_light, 'neither the capture nor the move pressed the switch').toBe(1);
});
