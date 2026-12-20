/**
 * The desktop look with the mouse in the suite's own browser. The pointer free: the documented
 * fallback is a drag with the right button. A press of that button is cancelled for the interaction
 * relay, and a cancelled pointerdown brings no compatibility mouse events, so the look follows
 * pointer moves.
 *
 * The headless shell delivers no mouse movement under a real capture. So the captured look is
 * read here with the capture imitated: the canvas reports itself as the lock element, and the
 * moves are the browser's own. `look-captured.spec.ts` reads it with a real capture.
 */
import { expect, test } from './support.js';
import { closeLab, readSnapshot, ui } from './ui.js';
import { SWITCH, TURN, dragWithTheRightButton, sessionAtTheSwitch } from './mouse.js';

test('a drag with the right button turns the look, and turning back brings the aim home', async ({ page }) => {
  // Headless Chromium freezes under a locked pointer on a software renderer. The page has a
  // documented path for a browser that refuses the lock: the free cursor aims, the right button looks.
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException('Pointer lock is off in the suite', 'NotSupportedError'));
  });
  const { x, y } = await sessionAtTheSwitch(page);
  // 300 px is 43 degrees of look: the switch leaves the aim.
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + 300, y, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.mouse.move(x, y);
  await expect(ui.aim(page), 'the look turned away from the switch').not.toHaveText(SWITCH, { timeout: 15000 });
  expect((await readSnapshot(page)).world.controls.ceiling_light, 'nothing was pressed: a look is not a press').toBe(1);
  await closeLab(page);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x - 300, y, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.mouse.move(x, y);
  await expect(ui.aim(page), 'turned back, the switch is under the aim again').toHaveText(SWITCH, { timeout: 15000 });
});

test('with the pointer captured, moving the mouse turns the look, and the press that captures it presses nothing', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = function (this: HTMLCanvasElement) {
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => this });
      document.dispatchEvent(new Event('pointerlockchange'));
      return Promise.resolve();
    };
    document.exitPointerLock = () => {
      delete (document as Document & { pointerLockElement?: Element }).pointerLockElement;
      document.dispatchEvent(new Event('pointerlockchange'));
    };
  });
  const { x, y } = await sessionAtTheSwitch(page);
  // Turned away with the pointer free, so that the press about to capture it aims at nothing.
  await dragWithTheRightButton(page, x, y, -1);
  await expect(ui.aim(page), 'turned away from the switch').not.toHaveText(SWITCH, { timeout: 15000 });
  await page.mouse.click(x, y);
  await expect.poll(() => page.evaluate(() => document.pointerLockElement?.tagName ?? ''), 'the left press captures the pointer').toBe('CANVAS');
  await page.mouse.move(x + TURN, y, { steps: 10 });
  await expect(ui.aim(page), 'the captured mouse turns the look back onto the switch').toHaveText(SWITCH, { timeout: 15000 });
  expect((await readSnapshot(page)).world.controls.ceiling_light, 'neither the capture nor the move pressed the switch').toBe(1);
});
