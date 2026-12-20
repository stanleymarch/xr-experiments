/**
 * Folds the LAB through its own Close control. In XR the LAB is a world panel standing in front of
 * the visitor: left open, it takes the ray a later step means for a scene target.
 */
export default async function run({ frame }) {
  await frame.evaluate(() => {
    [...document.querySelectorAll('#ui-root aside.qh-lab button')].find((node) => /^(Close|Закрыть)$/u.test(node.textContent.trim()))?.click();
  });
  await frame.waitForFunction(() => document.querySelector('#ui-root aside.qh-lab') === null, { timeout: 10000 });
  return { closed: true };
}
