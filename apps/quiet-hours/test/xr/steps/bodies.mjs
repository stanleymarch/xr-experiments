/**
 * Reads where each inhabitant's body stands in the scene and where the simulation says its actor
 * is, in the same task. A body bound to the state it was built from stands still while its actor
 * walks to the switch and changes the light: the room then seems to answer nobody.
 */
export default async function run({ frame }) {
  return frame.evaluate(() => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world;
    const scene = {};
    world.scene.traverse((object) => {
      if (!/^inhabitant:/u.test(object.name)) return;
      const point = object.getWorldPosition(object.position.clone());
      // Scene metres back to layout metres: X runs from the door wall, Z from the door to the window.
      scene[object.name.slice('inhabitant:'.length)] = { x: point.x + 0.95, y: point.y, z: -point.z + 0.18 };
    });
    const simulated = {};
    for (const details of document.querySelectorAll('#ui-root aside.qh-lab details')) {
      const title = details.querySelector(':scope > summary')?.textContent.trim() ?? '';
      if (!/^(RESIDENT|VISITOR|GUEST)/u.test(title)) continue;
      const text = details.querySelector('pre')?.textContent ?? '';
      const match = /x (-?[\d.]+), y (-?[\d.]+), z (-?[\d.]+)/u.exec(text);
      if (match) simulated[title] = { x: Number(match[1]), y: Number(match[2]), z: Number(match[3]) };
    }
    return { scene, simulated };
  });
}
