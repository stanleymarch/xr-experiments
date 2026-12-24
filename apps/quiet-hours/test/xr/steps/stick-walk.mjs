/**
 * The visitor's origin in layout metres (x right of the door, z toward the
 * window), the direction the head looks on the floor in the same axes, the
 * head's yaw in the origin's own frame that would look straight at the window,
 * and what the left thumbstick reads, inside the live session. Read between
 * device commands: the orchestrator sets the stick, and the page runs its own
 * loop meanwhile.
 */
export default async function run({ frame }) {
  return frame.evaluate(() => {
    const w = window.FRAMEWORK_MCP_RUNTIME.world;
    const Vector3 = w.player.position.constructor;
    const Quaternion = w.player.quaternion.constructor;
    const origin = w.player.position;
    // The head is an Object3D, whose world direction is its +Z: the way it looks is the opposite.
    const back = w.player.head.getWorldDirection(new Vector3());
    // Device poses are set in the origin's frame, which the snap turns rotate: the yaw that
    // looks at the window there is the window's direction brought into that frame.
    const toWindow = new Vector3(0, 0, -1).applyQuaternion(w.player.getWorldQuaternion(new Quaternion()).invert());
    const pad = w.input.xr.gamepads.left;
    return {
      layout: [+(origin.x + 0.95).toFixed(3), +origin.y.toFixed(3), +(-origin.z + 0.18).toFixed(3)],
      // Degrees about +Y, from looking down -Z (0) toward +X (90).
      yawDeg: +((Math.atan2(-back.x, back.z) * 180) / Math.PI).toFixed(1),
      forward: [-back.x, back.z].map((value) => +value.toFixed(3)),
      windowYawDeg: +((Math.atan2(-toWindow.x, -toWindow.z) * 180) / Math.PI).toFixed(1),
      stick: pad ? pad.getAxesValues('xr-standard-thumbstick') ?? null : 'no gamepad',
    };
  });
}
