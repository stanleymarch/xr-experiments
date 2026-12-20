/**
 * Every named teleport anchor as the scene holds it: where its marker stands in scene metres, and
 * whether the page refuses it right now (an anchor whose zone a body occupies is refused by design).
 */
export default async function run({ frame }) {
  return frame.evaluate(() => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world;
    const anchors = [];
    world.scene.traverse((object) => {
      if (!/^teleport:/u.test(object.name)) return;
      const point = object.getWorldPosition(object.position.clone());
      anchors.push({ name: object.name, blocked: object.userData.teleportBlocked === true, world: [point.x, point.y, point.z] });
    });
    return { anchors };
  });
}
