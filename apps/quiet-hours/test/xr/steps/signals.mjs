/**
 * Reads the app's observable state inside the live XR session: shared-light
 * level, safety veil (mesh and DOM), world-space panel buttons, the tracked
 * head and player origin, inhabitant count and the visible notices. Actions
 * are driven by the orchestrator through the device bridge between CLI
 * commands; a `browser run` script draws every frame while it runs (software
 * GL: ~0.5 s per XR frame), so a press issued inside a script rarely lands on
 * a frame, while the ECS loop runs at the browser rate between commands.
 */
export default async function run({ frame }) {
  return frame.evaluate(() => {
    const world = window.FRAMEWORK_MCP_RUNTIME.world;
    let lamp = null;
    let veil = null;
    world.scene.traverse((object) => {
      if (object.isLight && lamp === null && /ceiling/i.test(object.name)) lamp = object.intensity;
      if (object.name === 'room-safety-veil') veil = { visible: object.visible, opacity: object.material?.opacity ?? null };
    });
    let head = null;
    let origin = null;
    world.scene.traverse((object) => {
      if (object.name === 'xr-origin-head' && head === null) {
        head = object.getWorldPosition(object.position.clone());
        if (object.parent) origin = object.parent.getWorldPosition(object.parent.position.clone());
      }
    });
    const round = (vector) => (vector ? vector.toArray().map((value) => Number(value.toFixed(3))) : null);
    const buttons = [...document.querySelectorAll('.qh-safety button[aria-pressed]')].map((button) => ({
      text: button.textContent.trim(),
      pressed: button.getAttribute('aria-pressed') === 'true',
    }));
    return {
      lamp: lamp === null ? null : Number(lamp.toFixed(2)),
      veil,
      veiledClass: document.querySelector('.qh-veiled') !== null,
      head: round(head),
      origin: round(origin),
      paused: buttons.some((button) => /^(Продолжить|Resume)$/u.test(button.text)),
      muted: buttons.some((button) => button.pressed && !/^(Пауза|Pause|Продолжить|Resume)$/u.test(button.text)),
      notices: [...document.querySelectorAll('.qh-notice')].map((row) => row.textContent.trim().slice(0, 80)),
      status: document.querySelector('.qh-status')?.textContent.trim() ?? null,
    };
  });
}
