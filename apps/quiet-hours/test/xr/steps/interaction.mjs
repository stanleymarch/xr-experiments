/**
 * Pending integration-owner run; never run by the interaction worker.
 *
 * Prerequisites: managed IWSDK 1.2.0 browser, active unpaused live session,
 * no resident/reservation in floor_zone_01, and entered immersive-vr.
 * Run inside `browser run test/xr/steps/interaction.mjs --workspace .`.
 * This step uses the installed IWER_DEVICE.remote.dispatch and framework
 * inspection bridge, not nested managed-browser CLI calls or app-state edits.
 * Sequence: ray-select floor_zone_01 -> deliberate upper confirmation ->
 * tracked head outside seated envelope for >1s -> visible veil, unchanged
 * origin -> safety Floor return -> floor origin Y=0, veil cleared.
 * DOM upper confirmation is an actual app control, not a bridge mutation.
 * Also exercise the integration owner's XR upper-entry control manually.
 */
import assert from 'node:assert/strict';

export default async function run({ frame }) {
  const dispatch = (surface, method, params = {}) => frame.evaluate(async ({ surface, method, params }) => {
    const bridge = surface === 'xr' ? window.IWER_DEVICE?.remote : window.FRAMEWORK_MCP_RUNTIME;
    if (typeof bridge?.dispatch !== 'function') throw new Error(`Missing ${surface} bridge`);
    return bridge.dispatch(method, params);
  }, { surface, method, params });
  const settle = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));
  const hold = await frame.evaluate(() => window.FRAMEWORK_MCP_RUNTIME.acquireRenderHold());
  try {
    const status = await dispatch('xr', 'get_session_status');
    assert.equal(status.sessionActive, true, 'An actual XR session is required');
    const hierarchy = await dispatch('framework', 'get_scene_hierarchy', { maxDepth: 8, maxChildren: 200 });
    const nodes = [];
    const visit = (node, parent = null) => {
      nodes.push({ node, parent });
      for (const child of node.children ?? []) visit(child, node);
    };
    visit(hierarchy);
    const target = nodes.find(({ node }) => node.name === 'teleport:floor_zone_01')?.node;
    const head = nodes.find(({ node }) => node.name === 'xr-origin-head');
    assert.ok(target, 'Registered floor_zone_01 ray target must exist');
    assert.ok(head?.parent, 'Tracked head and its player origin must exist');
    const transform = (uuid) => dispatch('framework', 'get_object_transform', { uuid });
    await dispatch('xr', 'set_transform', { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
    await settle();
    const targetPose = await transform(target.uuid);
    const [x, y, z] = targetPose.positionRelativeToXROrigin;
    await dispatch('xr', 'look_at', { device: 'controller-right', target: { x, y, z } });
    await dispatch('xr', 'select', { device: 'controller-right', duration: 0.2 });
    await settle();
    const floorEyes = await transform(head.node.uuid);
    assert.ok(Math.abs(floorEyes.globalPosition[0] - (-0.02)) < 0.03, 'Floor teleport places eyes at layout X=.93');
    assert.ok(Math.abs(floorEyes.globalPosition[2] - (-1.28)) < 0.03, 'Floor teleport places eyes at layout Z=1.46');

    const views = frame.locator('.qh-viewpoints');
    if ((await views.getAttribute('open')) === null) await views.locator('summary').click();
    const upperButtons = views.getByRole('button', { name: /^(Upper berth|Верхняя кровать)$/ });
    await upperButtons.first().click();
    await upperButtons.last().click();
    await settle();
    const seated = await transform(head.node.uuid);
    assert.ok(Math.abs(seated.globalPosition[0] - 0.73) < 0.03);
    assert.ok(Math.abs(seated.globalPosition[1] - 2.05) < 0.03);
    assert.ok(Math.abs(seated.globalPosition[2] - (-0.87)) < 0.03);
    const originBefore = await transform(head.parent.uuid);

    // Move only the emulated tracked head, never the application origin.
    await dispatch('xr', 'set_transform', { device: 'headset', position: { x: 0.7, y: 1.6, z: 0 } });
    await settle(1200);
    assert.equal(await frame.locator('.qh-veil').isVisible(), true, 'Safety UI must report the outside-envelope veil');
    const originOutside = await transform(head.parent.uuid);
    assert.deepEqual(originOutside.globalPosition, originBefore.globalPosition, 'Head tracking must never recenter the origin');
    assert.deepEqual(originOutside.globalQuaternion, originBefore.globalQuaternion, 'Veil must never rotate the origin');

    await frame.locator('.qh-veil').getByRole('button', { name: /^(Floor return|Вернуться на пол)$/ }).click();
    await settle(1200);
    assert.equal(await frame.locator('.qh-veil').isVisible(), false);
    const floorOrigin = await transform(head.parent.uuid);
    assert.ok(Math.abs(floorOrigin.globalPosition[1]) < 0.001, 'Safety floor return resets origin Y=0');
    return { floorTeleport: floorEyes.globalPosition, upperEyes: seated.globalPosition, veilObserved: true, originUnchangedOutside: true, floorOrigin: floorOrigin.globalPosition };
  } finally {
    // Leave the user with a normal tracked head pose; do not end their session.
    await dispatch('xr', 'set_transform', { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
    await frame.evaluate((id) => window.FRAMEWORK_MCP_RUNTIME.releaseRenderHold(id), hold);
  }
}
