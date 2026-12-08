#!/usr/bin/env node
/**
 * Regenerates `test/bench/cases.json`: twelve fixed observations captured from
 * the real simulation core, so every prompt the benchmark sends is built from
 * data that has the exact production shape.
 *
 *   node test/bench/generate-cases.mjs
 *
 * Each case is a fresh initial state plus deterministic actions. A case whose
 * setup action is rejected aborts the run: the case would no longer exercise
 * what its name claims.
 */
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';

const A = 'RESIDENT//01';
const B = 'RESIDENT//02';
const HUMAN = 'RESIDENT//00';
const DISABLED = { status: 'disabled', reason: 'No consent.' };

/** Applies one command and fails unless it was accepted (unless a rejection is the point). */
function act(setup, actorId, command, expect = 'accepted') {
  const human = actorId === HUMAN;
  // Same context the real host passes: the human acts from its current eye position.
  const humanOrigin = { ...setup.state.human.position, y: setup.state.human.eyesY };
  const context = { mode: 'C', layer: human ? 'human' : 'behaviour', ...(human ? { humanOrigin } : {}) };
  const result = setup.applyAction(setup.state, actorId, command, context);
  setup.events.push(result.event);
  for (const derived of result.derived ?? []) setup.events.push(derived);
  if (result.status !== expect) {
    throw new Error(`${setup.name}: ${command.action} by ${actorId} was ${result.status} (${result.event.reasonCode ?? 'no reason'}), expected ${expect}.`);
  }
  return result;
}

/** The human is not an event source for position: stand it beside the ceiling-light switch (reach limit 0.75 m). */
function standAtLightSwitch(setup) {
  const besideSwitch = { x: 1.4, y: 0, z: 0.22 };
  Object.assign(setup.state.human, { position: besideSwitch, zoneId: 'entrance_zone' });
}

function revise(setup, actorId, revision) {
  const result = setup.applyRevision(setup.state, actorId, revision, { mode: 'C', layer: 'cognitive' });
  for (const event of result.events) setup.events.push(event);
  if (result.status !== 'accepted') throw new Error(`${setup.name}: revision for ${actorId} was rejected (${result.reasonCode ?? result.reasonDetail}).`);
  return result;
}

/** `advanceWorld` takes an absolute time, so move the clock forward by `ms` from wherever it is. */
function elapse(setup, ms) {
  setup.advance(setup.state, setup.state.simulationTimeMs + ms, { onDerived: (event) => setup.events.push(event) });
}

const CASES = [
  {
    id: 'r01-calm-wait', actorId: A,
    title: 'Resident 01, calm room, nothing to react to (WAIT is a valid answer)',
    run(setup) { elapse(setup, 30_000); },
  },
  {
    id: 'r02-calm-wait', actorId: B,
    title: 'Resident 02, calm room, nothing to react to (WAIT is a valid answer)',
    run(setup) { elapse(setup, 30_000); },
  },
  {
    id: 'r01-light-changed-by-human', actorId: A,
    title: 'Resident 01: the human switched the shared ceiling light off',
    run(setup) { elapse(setup, 5_000); standAtLightSwitch(setup); act(setup, HUMAN, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0 }); },
  },
  {
    id: 'r02-light-changed-by-human', actorId: B,
    title: 'Resident 02: the human set the shared ceiling light bright',
    // The room starts lit, so "set bright" must follow a dimming to be a change at all.
    run(setup) { elapse(setup, 5_000); standAtLightSwitch(setup); act(setup, HUMAN, { action: 'SET_LIGHT', target: 'ceiling_light', value: 0.15 }); elapse(setup, 3_000); act(setup, HUMAN, { action: 'SET_LIGHT', target: 'ceiling_light', value: 1 }); },
  },
  {
    id: 'r01-path-blocked', actorId: A,
    title: 'Resident 01: its own move was rejected because the path was blocked',
    // Probed: with the human standing mid-aisle, Resident 01 cannot reach the entrance (PATH_BLOCKED).
    run(setup) {
      const midAisle = { x: 1.0, y: 0, z: 1.45 };
      Object.assign(setup.state.human, { position: midAisle, zoneId: 'floor_zone_01' });
      elapse(setup, 2_000);
      act(setup, A, { action: 'MOVE', target: 'entrance_zone' }, 'rejected');
      elapse(setup, 2_000);
    },
  },
  {
    id: 'r02-capacity', actorId: B,
    title: 'Resident 02: a surface it wanted was at capacity',
    // window_zone holds one body: Resident 01 takes it, so Resident 02's own request has to be refused.
    run(setup) {
      elapse(setup, 2_000);
      act(setup, A, { action: 'OCCUPY', target: 'window_zone' });
      elapse(setup, 20_000);
      act(setup, B, { action: 'OCCUPY', target: 'window_zone' }, 'rejected');
      elapse(setup, 2_000);
    },
  },
  {
    id: 'r01-memory-preference', actorId: A,
    title: 'Resident 01: already keeps a note and a shifted preference',
    run(setup) {
      elapse(setup, 2_000);
      revise(setup, A, { preferences: { illumination: 0.7, stability: 0.65 }, memory: 'The ceiling light was switched off by the human near the doorway.', waitSec: 20 });
      elapse(setup, 25_000);
    },
  },
  {
    id: 'r02-sound', actorId: B,
    title: 'Resident 02: Resident 01 is making a sound nearby',
    run(setup) { elapse(setup, 2_000); act(setup, A, { action: 'PLAY_SOUND', target: A, value: { preset: 'hum', gain: 0.08, frequencyHz: 160, durationSec: 20 } }); elapse(setup, 3_000); },
  },
  {
    id: 'r01-body', actorId: A,
    title: 'Resident 01: its body was enlarged and is now in the extended form',
    run(setup) { elapse(setup, 2_000); act(setup, A, { action: 'RESIZE_BODY', value: 1.3 }); elapse(setup, 2_000); act(setup, A, { action: 'RECONFIGURE_BODY', value: 'extended' }); elapse(setup, 2_000); },
  },
  {
    id: 'r01-dedication', actorId: A,
    title: 'Resident 01: Resident 02 dedicated a light composition to it',
    run(setup) {
      elapse(setup, 2_000);
      revise(setup, B, { composition: { audience: A, light: { principle: 'pooled', level: 0.4, periodSec: 20, target: 'own_emitter' } }, waitSec: 30 });
      elapse(setup, 10_000);
    },
  },
  {
    id: 'r02-dedication', actorId: B,
    title: 'Resident 02: Resident 01 dedicated a spatial composition to it',
    run(setup) {
      elapse(setup, 2_000);
      revise(setup, A, { composition: { audience: B, spatial: { principle: 'ring', anchor: 'window_zone', count: 3 } }, waitSec: 30 });
      elapse(setup, 10_000);
    },
  },
  {
    id: 'visitor-neutral', actorId: 'VISITOR//01',
    title: 'Visitor: neutral perception, first moments after arriving',
    // Probed facts behind this setup:
    // - the invite needs an open door and the inviter within reach of the handle, i.e. in the entrance zone;
    // - it is BLOCKED while the human stands in the doorway, where it starts (the guest's route keeps
    //   0.25 m from the head);
    // - a plain MOVE parks the inviter in the middle of the entrance (0.93, 0.30), which leaves the
    //   guest no free spot in a zone of capacity 2 (OCCUPIED). Only the wardrobe side of the entrance
    //   works, and no action addresses a position inside a zone, so the inviter is placed there.
    run(setup) {
      const atWindow = { x: 1.0, y: 0, z: 3.0 };
      const besideTheDoor = { x: 0.72, y: 0, z: 0.32 };
      Object.assign(setup.state.human, { position: atWindow, zoneId: 'window_zone' });
      elapse(setup, 2_000);
      Object.assign(setup.state.agents[A], { position: besideTheDoor, zoneId: 'entrance_zone', motion: null, reservation: null });
      act(setup, A, { action: 'SET_DOOR', target: 'door', value: 1 });
      act(setup, A, { action: 'INVITE_VISITOR' });
      elapse(setup, 25_000);
    },
  },
];

// No app config: the IWSDK dev plugin owns a workspace runtime and must not be started from here.
const server = await createServer({
  configFile: false,
  root: new URL('../../', import.meta.url).pathname,
  server: { middlewareMode: true },
  // Only the simulation modules are loaded through ssrLoadModule; the app entry needs its IWSDK virtual module.
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
  logLevel: 'error',
});
try {
  const { createInitialState } = await server.ssrLoadModule('/src/simulation/state.ts');
  const { applyAction, applyRevision } = await server.ssrLoadModule('/src/simulation/apply-action.ts');
  const { advanceWorld } = await server.ssrLoadModule('/src/simulation/advance.ts');
  const { buildObservation } = await server.ssrLoadModule('/src/agents/observation.ts');

  const cases = [];
  for (const definition of CASES) {
    const events = [];
    const state = createInitialState();
    const setup = { name: definition.id, state, events, applyAction, applyRevision, advance: advanceWorld };
    const begun = applyAction(state, HUMAN, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'system' });
    events.push(begun.event);
    for (const derived of begun.derived ?? []) events.push(derived);
    definition.run(setup);
    const actorId = definition.actorId === 'VISITOR//01' && !state.agents['VISITOR//01']?.present ? A : definition.actorId;
    const observation = buildObservation(state, actorId, { physical: DISABLED, mode: 'C', events, sinceSeq: -1 });
    cases.push({ id: definition.id, title: definition.title, observation });
  }
  await writeFile(new URL('./cases.json', import.meta.url), `${JSON.stringify(cases, null, 2)}\n`);
  console.log(`generate-cases: wrote ${cases.length} cases to test/bench/cases.json`);
  for (const entry of cases) {
    const observed = entry.observation;
    console.log(`  ${entry.id.padEnd(30)} actor=${observed.actorId.padEnd(12)} zone=${observed.self.zone.padEnd(14)} changes=${observed.changes.length} affordances=${observed.affordances.length} outcomes=${observed.recentOutcomes.length}`);
  }
} finally {
  await server.close();
}
