/**
 * ECS mirror of the QUIET//HOURS session for `ecs query`, `ecs find` and
 * `ecs set-component` from the CLI, MCP and the editor inspector.
 *
 * Declaration only: no systems, DOM or renderer imports. The mirror is a read
 * model of `WorldState` and of the controller snapshot; writing a field here
 * changes nothing in the room, whose only door is the command bus.
 */
import { createComponent, Types } from '@iwsdk/core';

const aperture = { type: Types.Float32, default: 0, min: 0, max: 1 } as const;

export const QuietHoursState = createComponent(
  'QuietHoursState',
  {
    revision: { type: Types.Float64, default: 0, min: 0 },
    simulationTimeMs: { type: Types.Float64, default: 0, min: 0 },
    /** `alone` until the deliberate cohabitation action, then `cohabitation`. */
    phase: { type: Types.String, default: 'alone' },
    /** Experience mode A (procedural baseline), B (observation) or C (intervention). */
    mode: { type: Types.String, default: 'A' },
    ceilingLight: aperture,
    curtain: aperture,
    window: aperture,
    door: aperture,
    laptopLid: aperture,
    laptopScreen: aperture,
    wardrobe: aperture,
    drawerA: aperture,
    drawerB: aperture,
    paused: { type: Types.Boolean, default: false },
    veilActive: { type: Types.Boolean, default: false },
    seatedUpper: { type: Types.Boolean, default: false },
  },
  'Mirror of the live QUIET//HOURS session: revision, simulation clock, phase, mode, shared controls and safety flags.',
);

export const Inhabitant = createComponent(
  'Inhabitant',
  {
    actorId: { type: Types.String, default: '' },
    /** `resident` or `visitor`. */
    kind: { type: Types.String, default: 'resident' },
    zoneId: { type: Types.String, default: '' },
    scale: { type: Types.Float32, default: 1, min: 0.6, max: 1.4 },
    form: { type: Types.String, default: 'compact' },
    emitter: { type: Types.Float32, default: 0, min: 0, max: 1 },
    /** `pulse`, `hum`, `rustle`, or `none` while silent. */
    soundPreset: { type: Types.String, default: 'none' },
    moving: { type: Types.Boolean, default: false },
    /** Motive of the behaviour layer's current intention, or empty at rest. */
    intention: { type: Types.String, default: '' },
  },
  'Mirror of one present inhabitant: identity, place, body, emitter, sound and current intention.',
);
