/**
 * A live session on the desktop HUD, started with the procedural baseline:
 * cohabitation, the LAB, Pause, Mute, Exit and the deliberate upper berth.
 * The simulation runs on real time; each test starts its own session.
 */
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { COMPLETIONS_URL, SENTINEL_KEY, connectRemote, stubOpenRouter } from './fixtures.js';
import { expect, test } from './support.js';
import { RESIDENTS, aimCaption, anyLanguage, closeLab, contains, horizontalOverflow, openApp, openLab, readSnapshot, readStatus, selectLanguage, startSession, ui } from './ui.js';

async function openProcedural(page: Page): Promise<void> {
  await openApp(page);
  await startSession(page, 'procedural');
}

async function cohabitate(page: Page): Promise<void> {
  await ui.cohabitation(page).click();
  // The confirmation dismisses itself after 4 s; the button only hides on a later frame.
  await expect(ui.notice(page, 'notice.cohabitationStarted')).toBeVisible();
  await expect(ui.cohabitation(page), 'offered only while alone').toBeHidden();
}

/** Distinct colours in a piece of the picture where only the 3D view can be. */
async function distinctColours(png: Buffer): Promise<number> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const colours = new Set<number>();
  for (let i = 0; i < data.length; i += info.channels) colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
  return colours.size;
}

test.describe('the 3D view', () => {
  test('is visible behind the session interface, not hidden under an opaque layer', async ({ page }) => {
    await openApp(page);
    await startSession(page, 'demo');
    await page.waitForTimeout(1500);
    // Pixels, not the DOM: an opaque interface layer once covered the room with a flat theme colour.
    const view = await page.screenshot({ clip: { x: 720, y: 60, width: 560, height: 240 } });
    expect(await distinctColours(view), 'a flat colour here means something covers the room').toBeGreaterThan(40);
  });
});

test.describe('procedural session', () => {
  test('runs alone until Begin cohabitation spawns both inhabitants', async ({ page }) => {
    await openProcedural(page);
    const status = await readStatus(page);
    expect(status.mode).toBe('A');
    expect(status.provenance).toBe('PROCEDURAL//BASELINE');
    expect((await readSnapshot(page)).world.agents, 'alone: nobody is present yet').toEqual([]);
    await closeLab(page);
    await expect(ui.cohabitation(page)).toBeVisible();

    await cohabitate(page);
    await expect.poll(async () => (await readSnapshot(page)).world.agents.map((agent) => agent.actorId), 'both inhabitants').toEqual([...RESIDENTS]);
    for (const actorId of RESIDENTS) await expect(ui.labAgent(page, actorId), `LAB record of ${actorId}`).toBeVisible();
    expect((await readSnapshot(page)).session.phase).toBe('cohabitation');
  });

  test('keeps running without any human prompt after cohabitation', async ({ page }) => {
    await openProcedural(page);
    await cohabitate(page);
    const before = await readSnapshot(page);
    // No pointer and no key from here on: the inhabitants act on their own. A
    // logged cognitive turn is the autonomous act; it may still be rejected or
    // end in a WAIT, and neither counts as a world change, so the world
    // revision need not move at all.
    await expect(ui.labSection(page, 'decisions').locator('pre'), 'a first cognitive revision').not.toHaveText(anyLanguage('empty'), { timeout: 15_000 });
    // The LAB state record refreshes once per animation frame and the test fixture batches frames
    // every 800 ms: a quick first turn can be logged before the record has moved once.
    await expect.poll(async () => (await readSnapshot(page)).session.simulationTimeMs - before.session.simulationTimeMs, 'the clock keeps running without any input', { timeout: 10_000 }).toBeGreaterThan(400);
    expect((await readSnapshot(page)).session.paused).toBe(false);
  });

  test('the LAB shows its disclaimer and the operational conflict definition', async ({ page }) => {
    await openProcedural(page);
    const lab = await openLab(page);
    await expect(lab).toHaveAttribute('aria-label', 'LAB');
    await expect(lab.getByRole('heading', { name: anyLanguage('labTitle') })).toBeVisible();
    await expect(lab.getByText(anyLanguage('labDisclaimer')).first()).toBeVisible();
    await expect(ui.labSection(page, 'metrics').locator('pre')).toHaveText(contains('conflicts'));
    await closeLab(page);
    await expect(lab).toBeHidden();
  });

  test('Pause freezes simulation time and Resume continues it', async ({ page }) => {
    await openProcedural(page);
    await expect.poll(async () => (await readStatus(page)).timeMs).toBeGreaterThan(0);
    await ui.pause(page).click();
    await expect(ui.pause(page)).toHaveText(anyLanguage('resume'));
    await expect(ui.pause(page)).toHaveAttribute('aria-pressed', 'true');
    expect((await readSnapshot(page)).session.paused, 'the session reports paused').toBe(true);
    const frozen = (await readStatus(page)).timeMs;
    await page.waitForTimeout(2_500);
    expect((await readStatus(page)).timeMs, 'no simulation time passes while paused').toBe(frozen);
    await closeLab(page);

    await ui.pause(page).click();
    await expect(ui.pause(page)).toHaveText(anyLanguage('pause'));
    await expect(ui.pause(page)).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await readStatus(page)).timeMs).toBeGreaterThan(frozen);
  });

  test('Mute toggles and reports its state', async ({ page }) => {
    await openProcedural(page);
    await expect(ui.mute(page)).toHaveText(anyLanguage('mute'));
    await expect(ui.mute(page)).toHaveAttribute('aria-pressed', 'false');
    await ui.mute(page).click();
    await expect(ui.mute(page)).toHaveText(anyLanguage('unmute'));
    await expect(ui.mute(page)).toHaveAttribute('aria-pressed', 'true');
    await ui.mute(page).click();
    await expect(ui.mute(page)).toHaveText(anyLanguage('mute'));
    await expect(ui.mute(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('Exit returns to the start screen and keeps the session for resuming', async ({ page }) => {
    await openProcedural(page);
    const { session } = await readSnapshot(page);
    await closeLab(page);
    await ui.exit(page).click();
    await expect(ui.session(page)).toBeHidden();
    await expect(ui.start(page)).toBeVisible();
    await expect(ui.enterVr(page)).toBeDisabled();
    const stored = ui.sessions(page).filter({ hasText: session.id });
    await expect(stored).toHaveCount(1);
    await expect(stored.getByRole('button', { name: anyLanguage('resumePrevious') })).toBeVisible();
  });

  test('the upper berth viewpoint needs a deliberate second confirmation', async ({ page }) => {
    await openProcedural(page);
    await ui.viewpoints(page).locator('summary').click();
    const upper = ui.viewpoints(page).getByRole('button', { name: anyLanguage('upper') });
    await upper.first().click();
    await expect(ui.viewpoints(page)).toContainText(contains('upperConfirm'));
    await expect(ui.notice(page, 'notice.upperBerthEntered')).toHaveCount(0);
    await ui.viewpoints(page).getByRole('button', { name: anyLanguage('cancelChoice') }).click();
    await expect(ui.notice(page, 'notice.upperBerthEntered'), 'cancelled: nothing happened').toHaveCount(0);
    await upper.first().click();
    await upper.last().click();
    await expect(ui.notice(page, 'notice.upperBerthEntered')).toBeVisible();
    await ui.viewpoints(page).getByRole('button', { name: anyLanguage('floorReturn') }).click();
    await expect(ui.notice(page, 'notice.floorRestored')).toBeVisible();
  });

  test('the HUD fits the viewport in RU and EN', async ({ page }) => {
    await openProcedural(page);
    await cohabitate(page);
    for (const language of ['ru', 'en'] as const) {
      await selectLanguage(page, language);
      expect(await horizontalOverflow(page), `session HUD, ${language}`).toEqual([]);
    }
    await openLab(page);
    expect(await horizontalOverflow(page), 'LAB open').toEqual([]);
    await closeLab(page);
  });

  test('Pause, Mute and Exit stay available while a remote generation hangs', async ({ page, observed }) => {
    const { requests } = observed;
    const stub = await stubOpenRouter(requests, { completions: 'hang' });
    await openApp(page);
    await connectRemote(page, requests, SENTINEL_KEY);
    await startSession(page, 'remote');
    await cohabitate(page);
    await expect.poll(() => requests.to(COMPLETIONS_URL).length, 'a generation is sent and never answered').toBe(1);

    await ui.pause(page).click();
    await expect(ui.pause(page)).toHaveAttribute('aria-pressed', 'true');
    await ui.mute(page).click();
    await expect(ui.mute(page)).toHaveAttribute('aria-pressed', 'true');
    const exitAt = Date.now();
    await ui.exit(page).click();
    await expect(ui.start(page), 'Exit does not wait for the model promise').toBeVisible({ timeout: 5_000 });
    expect(Date.now() - exitAt, 'Exit returns promptly').toBeLessThan(5_000);
    await page.waitForTimeout(1_500);
    expect(requests.to(COMPLETIONS_URL).length, 'no further generation after Exit').toBe(1);
    await stub.release();
  });
});

test.describe('the desktop aim', () => {
  test('the door viewpoint sets the aim on the light switch, names it, and a press turns the lamp off', async ({ page }) => {
  // Headless Chromium freezes under a locked pointer on a software renderer. The page has a
  // documented path for a browser that refuses the lock: the free cursor aims and a click presses.
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException('Pointer lock is off in the suite', 'NotSupportedError'));
  });
    await openProcedural(page);
    // Nothing under the aim yet: the caption says how a press is made.
    await expect(ui.aim(page)).toHaveText(anyLanguage('aim.keys'));
    await ui.viewpoints(page).locator(':scope > summary').click();
    const { width, height } = page.viewportSize()!;
    // Under load a viewpoint pressed before walking is ready is refused with a notice instead of a
    // turn; the block is retried, as a visitor who reads the notice tries again.
    await expect(async () => {
      await ui.doorView(page).click();
      await page.mouse.move(width / 2, height / 2);
      await expect(ui.aim(page), 'the switch is named and within reach').toHaveText(aimCaption('aim.ready', 'control.light_switch'), { timeout: 5000 });
    }).toPass({ timeout: 30_000 });
    // Reading a LAB record opens the LAB, and the LAB covers the aim: the lamp is read only after the press.
    // A hand's press lasts across a frame, as a real click does; the suite delivers one frame every 800 ms, so the press is held past one.
    await page.mouse.down();
    await page.waitForTimeout(1000);
    await page.mouse.up();
    await expect.poll(async () => (await readSnapshot(page)).world.controls.ceiling_light, 'the lamp is off after one press').toBe(0);
  });

  test('a control seen from too far is named and marked out of reach', async ({ page }) => {
    const { width, height } = page.viewportSize()!;
    test.skip(width / height < 1.6, 'the laptop sits 45 degrees off the aim: inside a 16:9 field, outside a 4:3 one');
    await openProcedural(page);
    // Standing at the start (eyes 0.95, 1.6, 0.18, turned to the window), the laptop on the upper bunk
    // (1.66, 1.47, 0.9) stands 0.72 m ahead, 0.71 m to the right and 0.13 m down: past an arm's reach.
    // The camera's field is 68 degrees tall.
    const halfHeight = Math.tan(34 * Math.PI / 180);
    const depth = 0.9 - 0.18;
    const x = width / 2 + (Math.tan(Math.atan2(1.66 - 0.95, depth)) / (halfHeight * width / height)) * (width / 2);
    const y = height / 2 + (Math.tan(Math.atan2(1.6 - 1.47, depth)) / halfHeight) * (height / 2);
    await ui.viewpoints(page).locator(':scope > summary').click();
    await ui.viewpoints(page).getByRole('button', { name: anyLanguage('standing') }).click();
    await page.mouse.move(x, y);
    await expect(ui.aim(page), 'named, and said to be out of reach').toHaveText(aimCaption('aim.far', 'control.laptop'));
  });
});
