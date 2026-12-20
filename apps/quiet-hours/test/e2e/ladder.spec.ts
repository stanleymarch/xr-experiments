/**
 * The bunk ladder on the desktop page. At its foot the ladder is the visitor's: E with nothing
 * else under the aim is the whole climb onto the upper berth; seated up there, where only the top
 * of an upright is in sight between the rails, E the same way brings the visitor back down to
 * the foot.
 *
 * Both trips move the body along the ladder, corner by corner. The visitor's pose is never an
 * event, so the LAB's record of it changes when they cross into another zone: each trip is read
 * once mid-way from that record, level with the berth and still short of where it ends.
 *
 * The suite delivers a frame every 800 ms and a trip covers at most 0.1 s of climb per frame, so
 * a climb of five seconds takes about a minute here. Each test makes one trip.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './support.js';
import { anyLanguage, closeLab, openApp, readSnapshot, startSession, ui } from './ui.js';

// The trips run on batched frames: see the note above.
test.setTimeout(300_000);

/** The ladder foot and the upper berth, in room metres: x, z, and the eyes' height above them. */
const FOOT = { x: 1.09, z: 2.075, eyes: 1.6 };
const BERTH = { x: 1.68, z: 1.05, eyes: 2.05 };

test.beforeEach(async ({ page }) => {
  // Headless Chromium freezes under a locked pointer on a software renderer. The page has a
  // documented path for a browser that refuses the lock: the free cursor aims and a click presses.
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException('Pointer lock is off in the suite', 'NotSupportedError'));
  });
  await openApp(page);
  await startSession(page, 'procedural');
  await ui.viewpoints(page).locator(':scope > summary').click();
});

function centre(page: Page): { x: number; y: number } {
  const { width, height } = page.viewportSize()!;
  return { x: width / 2, y: height / 2 };
}

/**
 * E held until the trip has begun. The suite delivers a frame every 800 ms, more under load, and a
 * key released between two frames is never seen. The aim leaves the page while a trip lasts.
 */
async function pressEForTheTrip(page: Page): Promise<void> {
  await page.keyboard.down('KeyE');
  await expect(ui.aim(page), 'the trip begins: nothing is aimed at while it lasts').toBeHidden({ timeout: 120_000 });
  await page.keyboard.up('KeyE');
}

async function eyesOf(page: Page): Promise<{ x: number; y: number; z: number }> {
  return (await readSnapshot(page)).world.human.position;
}

/** How far the eyes are from a spot, in metres, at most over x, z and height. */
async function distanceFrom(page: Page, spot: typeof FOOT | typeof BERTH): Promise<number> {
  const eyes = await eyesOf(page);
  return Math.max(Math.abs(eyes.x - spot.x), Math.abs(eyes.z - spot.z), Math.abs(eyes.y - spot.eyes));
}

test('E at the ladder foot climbs, and ends seated on the upper berth', async ({ page }) => {
  const { x, y } = centre(page);
  // Under load a viewpoint pressed before walking is ready is refused with a notice instead of a
  // turn; the block is retried, as a visitor who reads the notice tries again.
  await expect(async () => {
    await ui.viewpoints(page).getByRole('button', { name: anyLanguage('ladder') }).click();
    await page.mouse.move(x, y);
    await expect(ui.aim(page), 'at the foot the ladder is named and offered').toHaveText(anyLanguage('aim.ladder.up'), { timeout: 15000 });
  }).toPass({ timeout: 90_000 });
  await pressEForTheTrip(page);
  // Leaving the floor's zone by the ladder, the body is already level with the berth and still
  // over by the ladder's top, short of the seat: it rose by the boards, it was not moved there.
  await expect.poll(async () => {
    const eyes = await eyesOf(page);
    return eyes.y > BERTH.eyes - 0.1 && Math.hypot(eyes.x - BERTH.x, eyes.z - BERTH.z) > 0.2;
  }, { timeout: 200_000, message: 'on the way, level with the berth and still short of it' }).toBe(true);
  await expect.poll(() => distanceFrom(page, BERTH), { timeout: 200_000, message: 'the climb ends with the eyes of the upper berth viewpoint' }).toBeLessThan(0.03);
  // The reminder of the deliberate viewpoint is not repeated: the visitor climbed here themselves.
  await expect(ui.notice(page, 'notice.ladder.top'), 'told how to come back down').toBeVisible({ timeout: 10000 });
  await closeLab(page);
  await page.mouse.move(x, y);
  // From the berth the ladder is a small target under the rail; it is offered for the way down.
  await expect(ui.aim(page)).toHaveText(anyLanguage('aim.ladder.down'));
});

test('E from the upper berth climbs down, and ends standing at the ladder foot', async ({ page }) => {
  const upper = ui.viewpoints(page).getByRole('button', { name: anyLanguage('upper') });
  await upper.first().click();
  await upper.last().click();
  await expect(ui.notice(page, 'notice.upperBerthEntered')).toBeVisible();
  const { x, y } = centre(page);
  await page.mouse.move(x, y);
  await expect(ui.aim(page), 'from the berth the ladder is offered for the way down').toHaveText(anyLanguage('aim.ladder.down'), { timeout: 15000 });
  await pressEForTheTrip(page);
  // Entering the floor's zone by the ladder, the body is still at the berth's height, a good way
  // from the seat: it came along the level to the ladder's top, it was not dropped to the foot.
  await expect.poll(async () => {
    const eyes = await eyesOf(page);
    return eyes.y > BERTH.eyes - 0.1 && eyes.z > BERTH.z + 0.3 && eyes.x < BERTH.x - 0.2;
  }, { timeout: 200_000, message: 'on the way to the ladder\'s top, at the berth\'s height' }).toBe(true);
  await expect.poll(() => distanceFrom(page, FOOT), { timeout: 200_000, message: 'the descent ends standing at the ladder foot' }).toBeLessThan(0.03);
  await closeLab(page);
  await page.mouse.move(x, y);
  await expect(ui.aim(page), 'back at the foot, the ladder offers the climb again').toHaveText(anyLanguage('aim.ladder.up'), { timeout: 15000 });
});
