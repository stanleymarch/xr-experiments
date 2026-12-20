/**
 * The shared ceiling lamp hangs on a rocker for every actor: on from half up and off below, never a
 * dim level, whoever asks (a hand, a body's drive, a composition or a model's word). A body that
 * wants dim light has its own emitter for that.
 */
import { describe, expect, it } from 'vitest';
import type { ActionContext, WorldState } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';
import { createInitialState } from '../../../src/simulation/state.js';
import { advanceWorld } from '../../../src/simulation/advance.js';
import { applyAction, applyRevision, rockerLevel } from '../../../src/simulation/apply-action.js';

const A = 'RESIDENT//01';
const behaviour: ActionContext = { mode: 'C', layer: 'behaviour' };
const model: ActionContext = { mode: 'C', layer: 'cognitive' };
const hand: ActionContext = { mode: 'C', layer: 'human', humanOrigin: { x: 0.95, y: 1.5, z: 0.2 } };

/** A room with both inhabitants and the lamp as given, the first inhabitant standing by the switch. */
function room(lamp: 0 | 1): WorldState {
  const state = createInitialState();
  state.controls.ceiling_light = lamp;
  state.human.position = { x: 0.15, y: 0, z: 0.12 };
  applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
  applyAction(state, A, { action: 'MOVE', target: 'entrance_zone' }, behaviour);
  advanceWorld(state, state.agents[A].motion!.durationMs);
  return state;
}

const setLamp = (state: WorldState, value: number, ctx: ActionContext, actor: string = A) =>
  applyAction(state, actor, { action: 'SET_LIGHT', target: 'ceiling_light', value }, ctx);

describe('the shared lamp on its rocker', () => {
  it('is on from half up and off below', () => {
    expect([0, 0.1, 0.303, 0.4, 0.499].map(rockerLevel)).toEqual([0, 0, 0, 0, 0]);
    expect([0.5, 0.6, 0.794, 1].map(rockerLevel)).toEqual([1, 1, 1, 1]);
  });

  it("takes a model's word as the nearest of its two states", () => {
    const lit = room(1);
    expect(setLamp(lit, 0.4, model).status).toBe('accepted');
    expect(lit.controls.ceiling_light).toBe(0);
    const dark = room(0);
    expect(setLamp(dark, 0.6, model).status).toBe('accepted');
    expect(dark.controls.ceiling_light).toBe(1);
  });

  it('takes a hand press as it is', () => {
    const lit = room(1);
    expect(setLamp(lit, 0, hand, HUMAN_ACTOR_ID).status).toBe('accepted');
    expect(lit.controls.ceiling_light).toBe(0);
    const dark = room(0);
    expect(setLamp(dark, 1, hand, HUMAN_ACTOR_ID).status).toBe('accepted');
    expect(dark.controls.ceiling_light).toBe(1);
  });

  it('lets a composition of the shared lamp ask only one of its two states', () => {
    for (const [asked, level] of [[0.303, 0], [0.794, 1]] as const) {
      const state = room(0);
      const result = applyRevision(state, A, {
        composition: { audience: 'self', spatial: null, light: { principle: 'steady', level: asked, periodSec: 16, target: 'ceiling_light' }, acoustic: null },
        waitSec: 60,
      }, model);
      expect(result.status, `asked ${asked}`).toBe('accepted');
      expect(state.agents[A].profile.composition?.light?.level, `asked ${asked}`).toBe(level);
    }
  });
});
