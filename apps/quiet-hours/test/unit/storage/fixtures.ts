import type { StoredSession } from '../../../src/runtime/contracts.js';
import type { SessionEnvelope } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';
import { createInitialState } from '../../../src/simulation/state.js';
import { applyAction } from '../../../src/simulation/apply-action.js';

export function storedFixture(id = 'storage-session'): StoredSession {
  const initialState = createInitialState();
  const state = structuredClone(initialState);
  const events = [
    applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' }).event,
    applyAction(state, 'RESIDENT//01', { action: 'UPDATE_PREFERENCE', target: 'space', value: 0.8 }, { mode: 'C', layer: 'cognitive' }).event,
    applyAction(state, 'RESIDENT//02', { action: 'SET_LOCAL_LIGHT', target: 'own_emitter', value: 0.3 }, { mode: 'C', layer: 'behaviour' }).event,
  ];
  return {
    metadata: {
      id, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
      mode: 'C', provenance: 'scripted-demo', seed: 1, layoutVersion: initialState.layoutVersion,
      remoteAttemptsUsed: 0, remoteSessionCap: 30,
      consents: { remoteSignals: false, persistPhysical: true }, language: 'en', paused: true,
    },
    initialState, events,
    checkpoints: [{ seq: state.nextSeq - 1, simulationTimeMs: state.simulationTimeMs, state }],
    survey: { comfort: 3, privacy: 4, predictability: 2, control: 3, crampedness: 4, presence: 4, submittedAt: '2026-12-01T10:10:00Z' },
    physicalSummary: { movementSec: { still: 10, small: 4, large: 2 }, mic: { meanRms: 0.1, maxRms: 0.5, samples: 20 }, source: 'desktop-simulated' },
  };
}

export function envelopeFixture(id = 'storage-session'): SessionEnvelope {
  const stored = storedFixture(id);
  return {
    format: 'quiet-hours/session', version: 1,
    session: stored.metadata, initialState: stored.initialState,
    events: stored.events, checkpoints: stored.checkpoints, survey: stored.survey,
  };
}
