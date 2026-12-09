/**
 * Starts a live PROCEDURAL//BASELINE session through the app's real start
 * controls (mode A, no model, no network). The XR interaction sequence needs a
 * live session: playback is read-only for human commands.
 */
export default async function run({ frame }) {
  await frame.waitForFunction(() => {
    const buttons = [...document.querySelectorAll('button')];
    return buttons.some((button) => /^(Start (in desktop|on desktop)|Начать на компьютере)/.test(button.textContent.trim()));
  }, { timeout: 30000 });
  const intelligence = frame.locator('select').filter({ has: frame.locator('option[value="replay"]') }).first();
  await intelligence.selectOption('procedural');
  // The live status line keeps shifting the layout under Playwright's
  // actionability checks; a direct DOM click starts the flat session.
  const started = await frame.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((b) =>
      /^(Start (in desktop|on desktop)|Начать на компьютере)/.test(b.textContent.trim()),
    );
    button?.click();
    return button !== undefined;
  });
  if (!started) return { started: false, error: 'start button missing' };
  await frame.waitForFunction(() => {
    const hud = document.querySelector('.qh-status');
    return hud !== null && hud.textContent.trim().length > 4;
  }, { timeout: 15000 });
  return { started: true, status: await frame.locator('.qh-status').textContent() };
}
