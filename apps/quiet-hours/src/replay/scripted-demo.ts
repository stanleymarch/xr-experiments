/**
 * QUIET//HOURS — the authored offline demonstration.
 *
 * `SCRIPTED//DEMO` is a separate, clearly labelled mode: a short authored
 * sequence of household commands played through the real simulation core
 * (`applyAction` with a fake clock, `advanceWorld` for motion). Nothing here
 * is a model output, and nothing here runs when another provider fails. The
 * builder is deterministic: the same code yields the same events.
 *
 * Rebuild the shipped files with (see tools/replays/build-scripted-demo.mjs):
 *   node tools/replays/build-scripted-demo.mjs
 */
import { LAYOUT_VERSION } from '../environment/room-layout.js';
import type { ActionCommand, ActorId, ProvenanceInfo, ReasonCode, Vec3, SessionEnvelope, WorldEvent } from '../simulation/types.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../simulation/types.js';
import { advanceWorld } from '../simulation/advance.js';
import { applyAction } from '../simulation/apply-action.js';
import { createInitialState } from '../simulation/state.js';
import { actorCanReach, listPropSpots } from '../simulation/spatial.js';

export const DEMO_ID = 'scripted-demo';
export const DEMO_LABEL = 'SCRIPTED//DEMO';
export const DEMO_TITLE = 'Scripted demo · authored, offline';
/** Fixed authoring date: the demo is built, not recorded, so it has no recording time. */
const DEMO_AUTHORED_AT = '2026-12-06T00:00:00.000Z';
const PROVENANCE: ProvenanceInfo = { provider: DEMO_ID };

const A = 'RESIDENT//01', B = 'RESIDENT//02';
/** The visitor id the core assigns to the first invitation of a session. */
export const DEMO_VISITOR_ID = 'VISITOR//01';

class DemoBuildError extends Error {
  constructor(message: string) { super(message); this.name = 'DemoBuildError'; }
}

/**
 * Builds the demo envelope. `seed` is recorded in the session metadata and
 * selects the moved token's valid destination on its supporting surface.
 */
export function buildScriptedDemo(seed = 1): SessionEnvelope {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError('Demo seed must be a nonnegative safe integer.');
  const initialState = createInitialState();
  // An authored side-on observation pose leaves the doorway clear. This is
  // initial tracking context, not a bypass of the shared action validator.
  initialState.human.position = { x: 0.15, y: 0, z: 0.12 };
  initialState.human.zoneId = null;
  const state = structuredClone(initialState);
  const events: WorldEvent[] = [];
  let clock = 0;
  const tick = (timeMs: number): void => {
    if (timeMs > clock) {
      clock = timeMs;
      advanceWorld(state, clock, { onDerived: (event) => { events.push(event); } });
    }
  };
  const issue = (actor: ActorId, command: ActionCommand, motive: string, expected?: ReasonCode): void => {
    const result = applyAction(state, actor, command, { mode: 'C', layer: 'scripted', motive, provenance: PROVENANCE });
    events.push(result.event);
    for (const event of result.derived ?? []) events.push(event);
    if (expected ? result.status !== 'rejected' || result.event.reasonCode !== expected : result.status !== 'accepted') {
      throw new DemoBuildError(`Beat "${motive}" by ${actor} (${command.action}) yielded ${result.status}/${result.event.reasonCode ?? '-'}, expected ${expected ? `rejected/${expected}` : 'accepted'}.`);
    }
  };
  const settle = (gapMs: number): void => {
    // Let every motion in flight finish, then wait a little longer.
    while (Object.values(state.agents).some((actor) => actor.motion)) {
      const end = Math.min(...Object.values(state.agents).filter((actor) => actor.motion).map((actor) => actor.motion!.startTimeMs + actor.motion!.durationMs));
      tick(Math.max(clock + 1, end));
    }
    tick(clock + gapMs);
  };
  const nextSpot = (actor: ActorId, propId: string): Vec3 => {
    const prop = state.props[propId];
    const spots = listPropSpots(state, state.agents[actor].zoneId, prop.size)
      .filter((point) => (point.x !== prop.position.x || point.z !== prop.position.z) && actorCanReach(state, actor, point));
    if (!spots.length) throw new DemoBuildError(`No free spot to move ${propId} to.`);
    spots.sort((left, right) => (Math.hypot(right.x - prop.position.x, right.z - prop.position.z) - Math.hypot(left.x - prop.position.x, left.z - prop.position.z)) || left.x - right.x || left.z - right.z);
    return spots[seed % spots.length];
  };

  tick(0);
  issue(HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, 'scripted/cohabitation');
  tick(800);
  issue(B, { action: 'PLAY_SOUND', target: B, value: { preset: 'hum', gain: 0.05, frequencyHz: 190, durationSec: 30 } }, 'scripted/hum');
  tick(4000);
  issue(A, { action: 'MOVE', target: 'entrance_zone' }, 'scripted/to-switch');
  settle(2500);
  // The narrow entrance cannot hold another full-size resident body.
  issue(B, { action: 'MOVE', target: 'entrance_zone' }, 'scripted/entrance-occupied', 'OCCUPIED');
  issue(B, { action: 'RESIZE_BODY', value: 0.6 }, 'scripted/body-resize');
  // RESIDENT//01 has walked to the entrance: the switch is in reach. It is a rocker: with one press the lit room goes dark.
  issue(A, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0 }, 'scripted/light-off');
  tick(clock + LIMITS.lightMinIntervalMs - 1000);
  // Deliberate rejection 2: a second shared-light change inside the 2 s safety interval.
  issue(A, { action: 'SET_LIGHT', target: 'ceiling_light', value: 1 }, 'scripted/light-too-soon', 'RATE_LIMITED');
  tick(clock + 1500);
  // The two seconds past, the press that was refused lights the room again.
  issue(A, { action: 'SET_LIGHT', target: 'ceiling_light', value: 1 }, 'scripted/light-on');
  issue(B, { action: 'STOP_SOUND', target: B }, 'scripted/hum-stop');
  issue(B, { action: 'MOVE', target: 'window_zone' }, 'scripted/to-window');
  settle(2000);
  issue(B, { action: 'SET_CURTAIN', target: 'curtain', value: 0.85 }, 'scripted/curtain-aside');
  tick(clock + 2500);
  issue(B, { action: 'SET_WINDOW', target: 'window', value: 0.6 }, 'scripted/window-ajar');
  tick(clock + 1500);
  // RESIDENT//01 leaves the entrance for the upper berth; the laptop is there.
  // Only one body may be in transit: RESIDENT//01 climbs to the upper berth
  // (where the laptop lies) before RESIDENT//02 walks down the aisle.
  issue(A, { action: 'MOVE', target: 'upper_bed' }, 'scripted/to-upper-berth');
  settle(1500);
  issue(B, { action: 'MOVE', target: 'entrance_zone' }, 'scripted/to-door');
  settle(1500);
  issue(B, { action: 'SET_DOOR', target: 'door', value: 1 }, 'scripted/door-open');
  tick(clock + 1500);
  issue(B, { action: 'INVITE_VISITOR' }, 'scripted/invite');
  // The doorway holds one body: the inviter makes room for its guest, which comes in by itself once it has.
  issue(B, { action: 'MOVE', target: 'cabinet_zone' }, 'scripted/makes-room');
  issue(A, { action: 'SET_LAPTOP', target: 'laptop', value: 0.35 }, 'scripted/laptop-lid');
  settle(1500);
  const visitor = DEMO_VISITOR_ID;
  issue(visitor, { action: 'WAIT', waitSec: 8 }, 'scripted/visitor-waits');
  issue(A, { action: 'SET_LOCAL_LIGHT', target: 'laptop_screen', value: 0.6 }, 'scripted/laptop-screen');
  tick(clock + 2000);
  issue(visitor, { action: 'PLACE_OBJECT', target: 'entrance_zone', value: { kind: 'token' } }, 'scripted/visitor-token');
  tick(clock + 2000);
  issue(A, { action: 'PLACE_OBJECT', target: 'upper_bed', value: { kind: 'token' } }, 'scripted/berth-token');
  const berthToken = Object.values(state.props).find((prop) => prop.ownerId === A);
  if (!berthToken) throw new DemoBuildError('The berth token was not created.');
  tick(clock + 2000);
  issue(A, { action: 'MOVE_OBJECT', target: berthToken.id, value: { position: nextSpot(A, berthToken.id) } }, 'scripted/token-moved');
  tick(clock + 4000);
  issue(visitor, { action: 'LEAVE' }, 'scripted/visitor-leaves');
  settle(1500);
  issue(B, { action: 'SET_DOOR', target: 'door', value: 0 }, 'scripted/door-closed');
  // The gesture of the work: RESIDENT//01 dedicates a composition to RESIDENT//02,
  // a slow breath of light from its own body. It is offered, not agreed on.
  issue(A, { action: 'SET_COMPOSITION', value: { audience: B, light: { principle: 'breathing', level: 0.5, periodSec: 10, target: 'own_emitter' } } }, 'scripted/composition-for-02');
  for (let breath = 0; breath < 2; breath += 1) {
    // Each breath takes the declared ten-second period: five seconds out, five seconds in.
    issue(A, { action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: 0.1 }, 'scripted/breath-out');
    tick(clock + 5000);
    issue(A, { action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: 0.5 }, 'scripted/breath-in');
    tick(clock + 5000);
  }
  tick(Math.max(clock + 2000, 96_000));
  issue(A, { action: 'WAIT', waitSec: 20 }, 'scripted/quiet');
  issue(B, { action: 'WAIT', waitSec: 20 }, 'scripted/quiet');
  return {
    format: 'quiet-hours/session',
    version: 1,
    session: {
      id: DEMO_ID, createdAt: DEMO_AUTHORED_AT, updatedAt: DEMO_AUTHORED_AT, mode: 'C',
      provenance: 'scripted-demo', provider: DEMO_ID, params: { authored: true },
      seed, layoutVersion: LAYOUT_VERSION, remoteAttemptsUsed: 0, remoteSessionCap: LIMITS.remoteSessionCapDefault,
      consents: { remoteSignals: false, persistPhysical: false }, language: 'en', paused: false, label: DEMO_LABEL,
    },
    initialState,
    events,
    checkpoints: [{ seq: state.nextSeq - 1, simulationTimeMs: state.simulationTimeMs, state: structuredClone(state) }],
  };
}
