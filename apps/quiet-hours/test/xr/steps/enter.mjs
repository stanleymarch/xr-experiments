/**
 * Enters XR through the app's own explicit control. world.xr.offer is "none",
 * so there is no offered session to accept: the click on #enter-vr is the
 * user gesture that calls world.launchXR(). A session must be running first
 * (the button stays disabled on the start screen).
 */
export default async function run({ frame }) {
  await frame.waitForFunction(() => {
    const button = document.querySelector('#enter-vr');
    return button !== null && !button.disabled;
  }, { timeout: 30000 });
  await frame.evaluate(() => document.querySelector('#enter-vr').click());
  await new Promise((resolve) => setTimeout(resolve, 3000));
  return { clicked: '#enter-vr' };
}
