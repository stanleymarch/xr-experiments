/**
 * The desktop look where the pointer cannot be locked: the documented fallback is a drag with the
 * right button. A press of that button is cancelled for the interaction relay, and a cancelled
 * pointerdown brings no compatibility mouse events, so the look has to follow pointer moves.
 */
import { expect, test } from './support.js';
import { aimCaption, closeLab, openApp, readSnapshot, startSession, ui } from './ui.js';

test('a drag with the right button turns the look, and turning back brings the aim home', async ({ page }) => {
  // Headless Chromium freezes under a locked pointer on a software renderer. The page has a
  // documented path for a browser that refuses the lock: the free cursor aims, the right button looks.
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException('Pointer lock is off in the suite', 'NotSupportedError'));
  });
  await openApp(page);
  await startSession(page, 'procedural');
  const { width, height } = page.viewportSize()!;
  const x = width / 2, y = height / 2;
  await ui.viewpoints(page).locator(':scope > summary').click();
  // Under load a viewpoint pressed before walking is ready is refused with a notice instead of a
  // turn; the block is retried, as a visitor who reads the notice tries again.
  await expect(async () => {
    await ui.doorView(page).click();
    await page.mouse.move(x, y);
    await expect(ui.aim(page), 'the door viewpoint sets the aim on the light switch').toHaveText(aimCaption('aim.ready', 'control.light_switch'), { timeout: 15000 });
  }).toPass({ timeout: 90_000 });
  const drag = async (dx: number): Promise<void> => {
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    await page.mouse.move(x, y);
  };
  // 300 px is 43 degrees of look: the switch leaves the aim.
  await drag(300);
  await expect(ui.aim(page), 'the look turned away from the switch').not.toHaveText(aimCaption('aim.ready', 'control.light_switch'), { timeout: 15000 });
  expect((await readSnapshot(page)).world.controls.ceiling_light, 'nothing was pressed: a look is not a press').toBe(1);
  await closeLab(page);
  await page.mouse.move(x, y);
  await drag(-300);
  await expect(ui.aim(page), 'turned back, the switch is under the aim again').toHaveText(aimCaption('aim.ready', 'control.light_switch'), { timeout: 15000 });
});
