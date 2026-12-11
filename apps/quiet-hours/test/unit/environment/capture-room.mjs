import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';

// Exercises the production RoomView API inside the existing managed IWSDK world.
// A temporary second view replaces (hides) the initial view only during captures.
export default async function run({ page, frame, workspaceRoot }) {
  await page.setViewportSize({ width: 800, height: 640 });
  // Run after `iwsdk browser reload`: a cold page loads every asset from disk.
  await frame.waitForFunction(() => window.FRAMEWORK_MCP_RUNTIME?.world?.scene?.getObjectByName('room'), undefined, { timeout: 120000 });
  const state = await frame.evaluateHandle(async () => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world;
    const old = world.scene.getObjectByName('room');
    const { createRoomView } = await import('/src/environment/room/room-view.ts');
    const sets = {
      floor: old.getObjectByName('room-shell').children[0].material,
      plaster: old.getObjectByName('room-shell').children[1].material,
      wood: old.getObjectByName('room-bunk').children[0].material,
      fabric: old.getObjectByName('room-curtain-folded-panel').material,
    };
    const textures = {};
    for (const [key, material] of Object.entries(sets)) textures[key] = { color: material.map, normal: material.normalMap, roughness: material.roughnessMap };
    const room = createRoomView({ quality: 'high', textures, sky: world.scene.background ?? undefined, camera: world.camera });
    old.visible = false;
    // The room the visitor sees is this hard room dressed with bedding, a curtain and day clothes.
    const soft = await import('/src/environment/soft-goods/index.ts');
    const foldedPanel = room.root.getObjectByName('room-curtain-folded-panel');
    if (foldedPanel) foldedPanel.visible = false;
    let goods = [], goodsQuality = null;
    const dress = (preset, curtainOpen) => {
      if (goodsQuality !== preset) {
        for (const view of goods) view.dispose();
        goods = [soft.createBedding(preset), soft.createCurtain(preset), soft.createDayClothes(preset)];
        for (const view of goods) room.root.add(view.root);
        goodsQuality = preset;
      }
      goods[1].setOpen(curtainOpen);
      goods[1].update(10, 0);
    };
    const entity = world.createTransformEntity(room.root, world.getSceneEntity('room-root'));
    const cameraPosition = world.camera.position.clone(), cameraQuaternion = world.camera.quaternion.clone();
    return { world, old, room, entity, cameraPosition, cameraQuaternion, dress, get goods() { return goods; } };
  });
  // Evening throughout: the lamp is the room's own light, the sky comes in only
  // through an open sash and an open curtain (aperture 1), and both closed with
  // the lamp off is the dark room.
  const scenarios = [
    { name: 'entrance-lamp-high', quality: 'high', ceiling: 1, aperture: 1, position: [0, 1.6, 0], target: [0.2, 1.25, -2.95] },
    { name: 'window-door-lamp-high', quality: 'high', ceiling: 1, aperture: 1, position: [0.2, 1.6, -2.88], target: [0.05, 1.25, 0] },
    { name: 'upper-berth-lamp-high', quality: 'high', ceiling: 1, aperture: 0, position: [0.73, 2.05, -0.87], target: [-0.75, 1.65, -1.3] },
    { name: 'lower-berth-lamp-high', quality: 'high', ceiling: 1, aperture: 0, position: [0.77, 0.82, -1.22], target: [-0.7, 0.85, -1.5] },
    { name: 'entrance-lamp-low', quality: 'low', ceiling: 1, aperture: 0, position: [0, 1.6, 0], target: [0.2, 1.25, -2.95] },
    { name: 'entrance-sky-high', quality: 'high', ceiling: 0, aperture: 1, position: [0, 1.6, 0], target: [0.2, 1.25, -2.95] },
    { name: 'entrance-dark-high', quality: 'high', ceiling: 0, aperture: 0, position: [0, 1.6, 0], target: [0.2, 1.25, -2.95] },
  ];
  const results = [];
  try {
    for (const scenario of scenarios) {
      const { imageData, ...measured } = await state.evaluate((s, scenario) => {
        s.room.setQuality(scenario.quality);
        s.dress(scenario.quality, scenario.aperture);
        s.room.setControl('ceiling_light', scenario.ceiling);
        s.room.setControl('curtain', scenario.aperture); s.room.setControl('window', scenario.aperture);
        for (let i = 0; i < 12; i++) s.room.update(0.1, i / 10);
        const camera = s.world.camera, position = camera.position.clone().set(...scenario.position);
        camera.parent.updateWorldMatrix(true, false); camera.parent.worldToLocal(position); camera.position.copy(position);
        camera.lookAt(...scenario.target); camera.updateMatrixWorld(true);
        s.room.update(0.1, 0);
        // Read pixels in the rendering task: the SDK's non-preserved drawing
        // buffer may already be cleared after an awaited compositor frame.
        s.world.renderer.render(s.world.scene, camera);
        const render = { ...s.world.renderer.info.render };
        const imageData = s.world.renderer.domElement.toDataURL('image/png').split(',')[1];
        const glare = s.room.root.getObjectByName('room-lamp-glare');
        const scene = s.world.scene;
        return {
          imageData, render,
          shadowLights: s.room.root.children.filter(object => object.isLight && object.castShadow).map(object => object.name),
          shadowMap: s.room.root.children.find(object => object.isLight && object.castShadow)?.shadow.mapSize.x ?? 0,
          glare: { visible: glare.visible, opacity: glare.material.opacity, scale: glare.scale.x },
          sky: { background: !!scene.background?.isTexture, backgroundIntensity: scene.backgroundIntensity },
        };
      }, scenario);
      const png = Buffer.from(imageData, 'base64');
      await writeFile(path.join(workspaceRoot, 'artifacts', `room-${scenario.name}.png`), png);
      const crop = await sharp(png).extract({ left: 300, top: 380, width: 170, height: 50 }).png().toBuffer();
      // stats() reads its input, not pending pipeline operations; materialize the crop.
      const [whole, patch] = await Promise.all([sharp(png).stats(), sharp(crop).stats()]);
      // Weighted normalized sRGB channels, not linear-light radiance.
      const luminance = stats => (0.2126 * stats.channels[0].mean + 0.7152 * stats.channels[1].mean + 0.0722 * stats.channels[2].mean) / 255;
      const light = { frameMean: luminance(whole), wallPatchMean: luminance(patch) };
      console.log(`${scenario.name}: ${measured.render.calls} calls, ${measured.render.triangles} triangles; frame ${light.frameMean.toFixed(3)}, wall ${light.wallPatchMean.toFixed(3)}, glare ${measured.glare.opacity.toFixed(3)}`);
      results.push({ ...scenario, ...measured, light, pngBytes: png.length });
    }
    const controls = await state.evaluate(async s => {
      const result = [];
      for (const value of [0, 1]) {
        for (const target of ['door', 'window', 'curtain', 'laptop_lid']) s.room.setControl(target, value);
        s.dress('high', value);
        for (let i = 0; i < 12; i++) s.room.update(0.1, i / 10);
        result.push({ value, door: s.room.root.getObjectByName('room-door-hinge').rotation.y, window: s.room.root.getObjectByName('room-window-sash').rotation.y, curtain: s.room.root.getObjectByName('room-curtain').scale.x, lid: s.room.root.getObjectByName('room-laptop-lid-pivot').rotation.x, daylight: s.room.root.getObjectByName('room-window-daylight').intensity });
      }
      s.room.setVeil(true); for (let i = 0; i < 12; i++) s.room.update(0.1, i / 10);
      const veil = s.room.root.getObjectByName('room-safety-veil');
      return { result, veil: { visible: veil.visible, opacity: veil.material.opacity }, interactionKeys: Object.keys(s.room.interactionMeshes) };
    });
    await writeFile(path.join(workspaceRoot, 'artifacts', 'room-render-evidence.json'), JSON.stringify({ results, controls }, null, 2));
    const byName = Object.fromEntries(results.map(result => [result.name, result]));
    for (const result of results) {
      assert.ok(result.render.calls > 0, `${result.name}: no rendered calls`);
      assert.ok(result.render.calls <= (result.quality === 'low' ? 80 : 140), `${result.name}: draw-call budget exceeded`);
      assert.ok(result.render.triangles <= 250000, `${result.name}: triangle budget exceeded`);
      const caster = result.ceiling ? ['room-ceiling-light'] : result.aperture ? ['room-window-daylight'] : [];
    assert.deepEqual(result.shadowLights, caster, `${result.name}: shadow caster`);
    assert.equal(result.shadowMap, caster.length ? (result.quality === 'low' ? 512 : 1024) : 0);
    assert.ok(result.sky.background, `${result.name}: HDR sky background missing`);
    assert.ok(Math.abs(result.sky.backgroundIntensity - 0.22) < 1e-6, `${result.name}: the sky must keep its evening intensity`);
  }
  // The lamp alone relights the whole room; the evening sky alone lights it measurably, and less.
  for (const result of results.filter((entry) => entry.ceiling === 1)) {
    // The wall patch is cut for the entrance framing; other viewpoints are judged by the whole frame.
    if (/^entrance-/u.test(result.name)) assert.ok(result.light.wallPatchMean >= 0.45, `${result.name}: wall too dim`);
    assert.ok(result.light.frameMean >= 0.30, `${result.name}: frame too dim`);
  }
  assert.ok(byName['entrance-sky-high'].light.frameMean >= 0.03, 'The open window does not let the evening sky in');
  assert.ok(byName['entrance-sky-high'].light.frameMean > byName['entrance-dark-high'].light.frameMean, 'An open window must lighten a dark room');
  assert.ok(byName['entrance-dark-high'].light.frameMean < 0.12, 'Lamp off and window closed is not dark');
  // Glare: strong for the upper seated eyes with the lamp on, absent at lamp off.
  const upperLamp = byName['upper-berth-lamp-high'].glare;
  const entranceLamp = byName['entrance-lamp-high'].glare;
  const entranceSky = byName['entrance-sky-high'].glare;
  assert.ok(upperLamp.visible && upperLamp.opacity > 0.5, 'Upper-berth glare missing');
  assert.ok(upperLamp.scale > entranceLamp.scale, 'Glare should grow toward the bulb');
  assert.equal(entranceSky.visible, false, 'Glare must be invisible with the lamp off');
  assert.ok(entranceLamp.opacity < 0.35, 'Entrance glare should stay subtle');
    const [closed, open] = controls.result;
    for (const key of ['door', 'window', 'lid']) assert.ok(Math.abs(closed[key]) < 1e-6);
    assert.ok(open.door < -1.5 && open.window < -1.4 && open.lid < -1.8);
    assert.equal(closed.curtain, 1); assert.ok(Math.abs(open.curtain - 0.12) < 1e-6);
    assert.equal(closed.daylight, 0); assert.ok(Math.abs(open.daylight - 1.1) < 1e-6);
    assert.deepEqual(controls.veil, { visible: true, opacity: 1 });
    assert.deepEqual(controls.interactionKeys.sort(), ['curtain_pull', 'door_handle', 'laptop', 'laptop_screen', 'light_switch', 'window_latch']);
    return {
      results: results.map(({ name, render, shadowMap, shadowLights, light, pngBytes, glare, sky }) => ({ name, render, shadowMap, shadowLights, light, pngBytes, glare, sky })),
      controls,
    };
  } finally {
    await state.evaluate(s => { for (const view of s.goods) view.dispose(); s.room.dispose(); s.entity.dispose(); s.old.visible = true; s.world.camera.position.copy(s.cameraPosition); s.world.camera.quaternion.copy(s.cameraQuaternion); });
    await state.dispose();
  }
}
