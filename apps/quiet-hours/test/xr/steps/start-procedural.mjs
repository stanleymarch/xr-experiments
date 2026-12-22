/**
 * Starts a live PROCEDURAL//BASELINE session through the app's real start
 * controls (mode A, no model, no network). The XR interaction sequence needs a
 * live session: playback is read-only for human commands.
 *
 * QH_START_VIA=enter presses "Enter VR" on the start screen instead of Start:
 * on a headset that one press begins the session and enters XR.
 */
const START = /^(Start (in desktop|on desktop|without VR)|Начать( на компьютере| без VR))/u;
export default async function run({ frame }) {
  await frame.waitForFunction((pattern) => {
    const source = new RegExp(pattern, 'u');
    return [...document.querySelectorAll('button')].some((button) => source.test(button.textContent.trim()));
  }, START.source, { timeout: 30000 });
  const intelligence = frame.locator('select').filter({ has: frame.locator('option[value="replay"]') }).first();
  await intelligence.selectOption('procedural');
  // The live status line keeps shifting the layout under Playwright's
  // actionability checks; a direct DOM click starts the flat session.
  const viaEnter = process.env.QH_START_VIA === 'enter';
  const started = await frame.evaluate(({ pattern, viaEnter }) => {
    const source = new RegExp(pattern, 'u');
    const button = viaEnter
      ? document.querySelector('#enter-vr')
      : [...document.querySelectorAll('button')].find((b) => source.test(b.textContent.trim()));
    if (!(button instanceof HTMLButtonElement) || button.disabled) return false;
    button.click();
    return true;
  }, { pattern: START.source, viaEnter });
  if (!started) return { started: false, error: viaEnter ? 'Enter VR is disabled on this device' : 'start button missing', viaEnter };
  await frame.waitForFunction(() => {
    const hud = document.querySelector('.qh-status');
    return hud !== null && hud.textContent.trim().length > 4;
  }, { timeout: 15000 });
  return { started: true, viaEnter, status: await frame.locator('.qh-status').textContent() };
}
