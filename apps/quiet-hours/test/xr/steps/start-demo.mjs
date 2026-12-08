/** Starts the authored offline recording through the app's real start controls. */
export default async function run({ frame }) {
  await frame.waitForFunction(() => {
    const buttons = [...document.querySelectorAll('button')];
    return buttons.some((button) => /^(Start (in desktop|on desktop)|Начать на компьютере)/.test(button.textContent.trim()));
  }, { timeout: 30000 });
  const select = frame.locator('select').filter({ has: frame.locator('option[value="replay"]') }).first();
  await select.selectOption('replay');
  await frame.locator('select').filter({ has: frame.locator('option[value="scripted-demo"]') }).first().selectOption('scripted-demo');
  // The live status line keeps shifting the layout under Playwright's
  // actionability checks; a direct DOM click starts the flat session without
  // needing XR user activation.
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
    return hud && /scripted-demo/.test(hud.textContent);
  }, { timeout: 15000 });
  return { started: true, status: await frame.locator('.qh-status').textContent() };
}
