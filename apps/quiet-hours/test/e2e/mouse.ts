/**
 * Steps of the desktop look, shared by the look suites.
 */
import type { Page } from '@playwright/test';
import { expect } from './support.js';
import { aimCaption, closeLab, openApp, startSession, ui } from './ui.js';

export const SWITCH = aimCaption('aim.ready', 'control.light_switch');
/** 150 px is 21 degrees of look. */
export const TURN = 150;

/**
 * A procedural session at the door viewpoint, the switch under the aim and the cursor over the
 * reticle, the LAB closed.
 */
export async function sessionAtTheSwitch(page: Page): Promise<{ x: number; y: number }> {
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
    await expect(ui.aim(page), 'the door viewpoint sets the aim on the light switch').toHaveText(SWITCH, { timeout: 15000 });
  }).toPass({ timeout: 90_000 });
  await closeLab(page);
  await page.mouse.move(x, y);
  return { x, y };
}

/** Turns the look by `TURN` px, to the left or to the right, with a drag of the right button; the cursor ends where it began. */
export async function dragWithTheRightButton(page: Page, x: number, y: number, sign: 1 | -1): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + sign * TURN, y, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.mouse.move(x, y);
}
