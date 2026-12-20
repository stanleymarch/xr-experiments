/**
 * Starts a live REMOTE session on OpenRouter's free router through the app's
 * real start controls. The key comes from QUIET_HOURS_LIVE_KEY in the runner's
 * environment, is written straight into the app's password field with an
 * evaluation (a failed locator call would echo its argument) and is cleared by
 * the app on connection. It is never returned, logged or written anywhere.
 */
export default async function run({ frame }) {
  const key = process.env.QUIET_HOURS_LIVE_KEY ?? '';
  if (!key) return { error: 'QUIET_HOURS_LIVE_KEY is not set: nothing was sent.' };
  await frame.waitForFunction(() => [...document.querySelectorAll('button')]
    .some((button) => /^(Start (in desktop|on desktop)|Начать на компьютере)/.test(button.textContent.trim())), { timeout: 30000 });
  const intelligence = frame.locator('select').filter({ has: frame.locator('option[value="remote"]') }).first();
  await intelligence.selectOption('remote');
  // The free router is the only route: no model is offered or chosen.
  const modelPickers = await frame.locator('#ui-root select').filter({ has: frame.locator('option[value="openrouter/free"]') }).count();
  if (modelPickers !== 0) return { error: `a model picker is offered (${modelPickers})` };
  await frame.locator('#ui-root input[type="password"]').evaluate((input, value) => { input.value = value; }, key);
  await frame.evaluate(() => {
    [...document.querySelectorAll('button')].find((button) => /^(Connect key|Подключить ключ)$/u.test(button.textContent.trim()))?.click();
  });
  await frame.waitForFunction(() => /OpenRouter key connected and saved in this browser|Ключ OpenRouter подключён и сохранён в этом браузере/u
    .test(document.querySelector('#ui-root .qh-notices')?.textContent ?? ''), { timeout: 20000 });
  const keyFieldAfter = await frame.locator('#ui-root input[type="password"]').inputValue();
  await frame.evaluate(() => { (document.querySelector('input[name="qh-mode"][value="C"]'))?.click(); });
  const started = await frame.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((candidate) =>
      /^(Start (in desktop|on desktop)|Начать на компьютере)/u.test(candidate.textContent.trim()));
    button?.click();
    return button !== undefined;
  });
  if (!started) return { error: 'start button missing' };
  await frame.waitForFunction(() => {
    const hud = document.querySelector('.qh-status');
    return hud !== null && hud.textContent.trim().length > 4;
  }, { timeout: 45000 });
  return { started: true, route: 'openrouter/free', keyFieldCleared: keyFieldAfter === '', status: await frame.locator('.qh-status').textContent() };
}
