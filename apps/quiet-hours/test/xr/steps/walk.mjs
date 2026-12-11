/**
 * Desktop walking through real key presses on the page: the origin moves
 * through the room at a walking pace and stops at the furniture, with the
 * body staying on the floor. Runs in a live flat session before XR is entered.
 * Positions come back in layout metres (x right of the door, z toward the window).
 */
export default async function run({ page, frame }) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const pose = () => frame.evaluate(() => {
    const w = window.FRAMEWORK_MCP_RUNTIME.world;
    const p = w.player.position;
    return { layout: [+(p.x + 0.95).toFixed(3), +(-p.z + 0.18).toFixed(3)], floorY: +p.y.toFixed(3), keys: [...w.input.keyboard.pressedKeys], focus: document.hasFocus() };
  });
  const hold = async (key, ms) => {
    await page.keyboard.down(key);
    await sleep(500);
    const during = await pose();
    await sleep(ms);
    await page.keyboard.up(key);
    await sleep(500);
    return during;
  };
  // A real click on the scene gives the page focus, as it does for a person.
  await page.mouse.click(640, 620);
  await sleep(500);
  const start = await pose();
  const forwardKeys = (await hold('KeyW', 3000)).keys;
  const afterForward = await pose();
  await hold('KeyD', 4500);
  const afterRight = await pose();
  await hold('KeyA', 7000);
  const afterLeft = await pose();
  await hold('KeyS', 7000);
  const afterBack = await pose();
  return { start, forwardKeys, afterForward, afterRight, afterLeft, afterBack };
}
