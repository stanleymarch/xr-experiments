/**
 * QUIET//HOURS — limited controller feedback.
 *
 * The only tactile channel of the experience: a short, capped pulse on
 * both controllers when the bunk frame takes a knock and the visitor rests
 * on a berth. Hands tracked by a camera have no actuator and simply feel
 * nothing. Nothing here can shake the camera.
 */
import type { World } from '@iwsdk/core';

export interface Haptics {
  /** `intensity` 0..1 and `durationMs` are capped here, whatever the caller asks. */
  pulse(intensity: number, durationMs: number): void;
}

/** Hard limits: never full strength, never longer than a knock lasts. */
export const HAPTIC_LIMITS = { intensity: 0.6, durationMs: 120 } as const;

interface Actuator { pulse(value: number, duration: number): unknown }

export function createControllerHaptics(world: World): Haptics {
  return {
    pulse(intensity, durationMs) {
      const input = world.input;
      if (!input) return;
      const value = Math.max(0, Math.min(HAPTIC_LIMITS.intensity, intensity));
      const duration = Math.max(0, Math.min(HAPTIC_LIMITS.durationMs, durationMs));
      for (const handedness of ['left', 'right'] as const) {
        const gamepad = input.xr.getPrimaryInputSource(handedness)?.gamepad as { hapticActuators?: Actuator[] } | undefined;
        const actuator = gamepad?.hapticActuators?.[0];
        if (!actuator) continue;
        const result = actuator.pulse(value, duration);
        if (result instanceof Promise) result.catch(() => undefined);
      }
    },
  };
}
