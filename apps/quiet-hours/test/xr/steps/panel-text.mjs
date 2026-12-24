/**
 * The world-space panels' text as the renderer holds it, inside the live session. Every surface
 * and every glyph mesh of a panel must draw after the room's safety veil (render order 1100): a
 * font's glyph meshes are created when the font arrives, long after the panel loads, so the order
 * has to be the one the markup declares and the components inherit. Each text's font must hold
 * every character of its text, and a text with line breaks must keep them.
 */
export default async function run({ frame }) {
  return frame.evaluate(() => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world;
    const panels = {};
    for (const id of ['safety-panel', 'lab-panel']) {
      const asset = world.requireSceneObject(id);
      const texts = [];
      const surfaces = new Set();
      asset.traverse((object) => {
        if (object.fontSignal !== undefined) texts.push(object);
        if (object.isMesh && object.visible && object.material?.visible === true && object.count > 0) surfaces.add(object.renderOrder);
      });
      const manager = texts[0]?.root.value.glyphGroupManager;
      const groups = manager ? [...manager.map.values()].flatMap((inner) => [...inner.values()]) : [];
      panels[id] = {
        surfaces: [...surfaces],
        families: [...new Set(texts.map((text) => text.properties.value.fontFamily))],
        glyphGroups: groups.map((group) => ({
          renderOrder: group.mesh?.renderOrder ?? null,
          visible: group.mesh?.visible ?? false,
          count: group.mesh?.count ?? 0,
          glyphs: group.glyphs.filter(Boolean).length,
        })),
        texts: texts.map((text) => {
          const value = String(text.properties.value.text ?? '');
          const font = text.fontSignal.value;
          const characters = [...new Set(value.replace(/\s/gu, ''))];
          return {
            text: value.slice(0, 40),
            family: text.properties.value.fontFamily,
            loaded: font != null,
            missing: font == null ? 0 : characters.filter((character) => !font.glyphInfoMap.has(character)).length,
            multiline: value.includes('\n'),
            whiteSpace: text.properties.value.whiteSpace,
          };
        }),
      };
    }
    return { panels };
  });
}
