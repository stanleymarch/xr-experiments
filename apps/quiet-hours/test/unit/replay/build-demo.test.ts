import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildScriptedDemo } from '../../../src/replay/index.js';
import { DEMO_TITLE } from '../../../src/replay/scripted-demo.js';
import { completeState, replayEvents, validateEnvelope } from '../../../src/simulation/replay.js';
import type { RecordingDescriptor } from '../../../src/replay/index.js';
import type { SessionEnvelope, WorldState } from '../../../src/simulation/types.js';

const directory = fileURLToPath(new URL('../../../public/replays/', import.meta.url));
const demo = buildScriptedDemo();
const descriptor: RecordingDescriptor = {
  id: demo.session.id, title: DEMO_TITLE, provenance: demo.session.provenance,
  provider: demo.session.provider, label: demo.session.label!,
  eventCount: demo.events.length,
  durationSec: (demo.events.at(-1)!.simulationTimeMs - demo.initialState.simulationTimeMs) / 1000,
  demo: true,
};

describe('authored offline demonstration', () => {
  it('is deterministic, honestly labelled, validated and exactly replayable', () => {
    expect(JSON.stringify(buildScriptedDemo())).toBe(JSON.stringify(demo));
    expect(validateEnvelope(demo, demo.initialState.layoutVersion)).toEqual({ ok: true });
    expect(demo.session).toMatchObject({ provenance: 'scripted-demo', label: 'SCRIPTED//DEMO', provider: 'scripted-demo' });
    expect(demo.events.filter((event) => !event.derived).every((event) => event.layer === 'scripted' && event.provenance?.provider === 'scripted-demo')).toBe(true);
    expect(demo.events.some((event) => event.raw !== undefined)).toBe(false);
    expect(descriptor.durationSec).toBeGreaterThanOrEqual(90);
    expect(descriptor.durationSec).toBeLessThanOrEqual(130);
    expect(replayEvents(demo.initialState, demo.events)).toEqual(demo.checkpoints.at(-1)!.state);
  });

  it('realizes every household beat, two rejections and a complete visitor exit', () => {
    const commands = demo.events.filter((event) => !event.derived);
    const accepted = commands.filter((event) => event.status === 'accepted');
    for (const action of ['BEGIN_COHABITATION', 'SET_LIGHT', 'PLAY_SOUND', 'STOP_SOUND', 'RESIZE_BODY', 'SET_DOOR', 'INVITE_VISITOR', 'WAIT', 'LEAVE', 'SET_CURTAIN', 'SET_WINDOW', 'SET_LAPTOP', 'MOVE_OBJECT', 'SET_COMPOSITION', 'SET_LOCAL_LIGHT']) {
      expect(accepted.some((event) => event.action === action), action).toBe(true);
    }
    expect(commands.filter((event) => event.status === 'rejected').map((event) => event.reasonCode).sort()).toEqual(['OCCUPIED', 'RATE_LIMITED']);
    expect(accepted.filter((event) => event.action === 'PLACE_OBJECT')).toHaveLength(2);
    const hum = accepted.find((event) => event.action === 'PLAY_SOUND')!;
    expect(hum).toMatchObject({ actorId: 'RESIDENT//02', value: { preset: 'hum' } });
    const light = accepted.find((event) => event.action === 'SET_LIGHT')!;
    const beforeLight = replayEvents(demo.initialState, demo.events, light.seq - 1);
    expect(beforeLight.agents['RESIDENT//01']).toMatchObject({ zoneId: 'entrance_zone', motion: null });
    for (const action of ['SET_CURTAIN', 'SET_WINDOW']) {
      const event = accepted.find((item) => item.action === action)!;
      expect(replayEvents(demo.initialState, demo.events, event.seq - 1).agents[event.actorId].zoneId).toBe('window_zone');
    }
    expect(accepted.find((event) => event.action === 'INVITE_VISITOR')!.actorId).toBe('RESIDENT//02');
    const visitorWait = accepted.find((event) => event.actorId === 'VISITOR//01' && event.action === 'WAIT')!;
    const visitorLeave = accepted.find((event) => event.actorId === 'VISITOR//01' && event.action === 'LEAVE')!;
    expect(visitorLeave.simulationTimeMs).toBeGreaterThanOrEqual(visitorWait.nextDueMs!);
    // The composition gesture: dedicated to the other inhabitant, realized as two full breaths of the declared period.
    const composition = accepted.find((event) => event.action === 'SET_COMPOSITION')!;
    expect(composition.actorId).toBe('RESIDENT//01');
    expect(composition.value).toMatchObject({ audience: 'RESIDENT//02', light: { principle: 'breathing', target: 'own_emitter', level: 0.5, periodSec: 10 } });
    const breath = accepted.filter((event) => event.actorId === 'RESIDENT//01' && event.action === 'SET_LOCAL_LIGHT' && event.target === 'own_emitter');
    expect(breath.map((event) => event.value)).toEqual([0.1, 0.5, 0.1, 0.5]);
    for (let index = 1; index < breath.length; index += 1) expect(breath[index].simulationTimeMs - breath[index - 1].simulationTimeMs).toBe(5000);
    for (const event of breath) expect(event.value as number).toBeLessThanOrEqual((composition.value as { light: { level: number } }).light.level);
    const final = demo.checkpoints.at(-1)!.state;
    expect(final.agents['VISITOR//01']).toBeUndefined();
    expect(final.counters.visitor).toBe(1);
    expect(Object.values(final.props).every((prop) => prop.ownerId !== 'VISITOR//01')).toBe(true);
    expect(Object.values(final.props)).toHaveLength(1);
  });

  it('rejects invalid seeds instead of producing corrupt metadata', () => {
    for (const seed of [NaN, Infinity, -1, 0.1]) expect(() => buildScriptedDemo(seed)).toThrow(RangeError);
    expect(validateEnvelope(buildScriptedDemo(42), 1)).toEqual({ ok: true });
  });

  it('builds or checks the shipped catalogue and recording', () => {
    const demoText = `${JSON.stringify(demo)}\n`;
    if (process.env.QUIET_HOURS_BUILD_DEMO === '1') {
      mkdirSync(directory, { recursive: true });
      // The builder rewrites the demo and its own entry; recordings of real sessions stay.
      const existing = JSON.parse(readFileSync(`${directory}/index.json`, 'utf8')) as RecordingDescriptor[];
      writeFileSync(`${directory}/scripted-demo.json`, demoText);
      writeFileSync(`${directory}/index.json`, `${JSON.stringify([descriptor, ...existing.filter((entry) => entry.id !== descriptor.id)], null, 2)}\n`);
    }
    expect(readFileSync(`${directory}/scripted-demo.json`, 'utf8')).toBe(demoText);
    const index = JSON.parse(readFileSync(`${directory}/index.json`, 'utf8')) as RecordingDescriptor[];
    expect(index[0], 'the authored demo leads the catalogue, exactly as built').toEqual(descriptor);
    expect(readFileSync(`${directory}/index.json`, 'utf8'), 'the catalogue keeps its canonical formatting').toBe(`${JSON.stringify(index, null, 2)}\n`);
  });

  it('ships recordings of real model sessions that validate and replay to their checkpoints', () => {
    const index = JSON.parse(readFileSync(`${directory}/index.json`, 'utf8')) as RecordingDescriptor[];
    const recordings = index.filter((entry) => entry.provenance === 'recorded-model');
    expect(recordings.length, 'live recordings travel with the experience').toBeGreaterThanOrEqual(2);
    for (const entry of recordings) {
      const text = readFileSync(`${directory}/${entry.id}.json`, 'utf8');
      expect(text, 'a recording never carries a credential').not.toMatch(/sk-or-v1-[A-Za-z0-9]{16,}/u);
      const envelope = JSON.parse(text) as SessionEnvelope;
      expect(validateEnvelope(envelope, envelope.initialState.layoutVersion)).toEqual({ ok: true });
      expect(envelope.session, 'the session says what the catalogue says').toMatchObject({
        id: entry.id, provenance: 'recorded-model', provider: entry.provider, modelId: entry.modelId, label: entry.label,
      });
      expect(envelope.events.length).toBe(entry.eventCount);
      // The human's tracked pose is a local fact of the session that took it, not an event:
      // a replay keeps the initial pose, so everything else must reproduce the checkpoint.
      // A session shorter than the checkpoint interval ships none; its whole log must replay.
      const withoutPose = (state: WorldState): WorldState => ({ ...structuredClone(state), human: structuredClone(envelope.initialState.human) });
      // A recording made before storage and the door's contact model replays onto its checkpoint once that
      // checkpoint is completed; the aperture a history entry ended at is a sum there, so both sides drop it.
      const withoutAperture = (state: WorldState): WorldState => ({ ...state, controlHistory: state.controlHistory.map(({ after: _after, ...entry }) => entry) });
      const last = envelope.checkpoints.at(-1);
      if (last) {
        const recorded = withoutAperture(withoutPose(completeState(structuredClone(last.state), envelope.initialState.controls)));
        expect(withoutAperture(withoutPose(replayEvents(envelope.initialState, envelope.events.filter((event) => event.seq <= last.seq))))).toEqual(recorded);
      }
      expect(replayEvents(envelope.initialState, envelope.events).nextSeq, 'the whole log replays').toBe(envelope.events.at(-1)!.seq + 1);
      expect(envelope.events.filter((event) => event.provenance?.provider === entry.provider).length, 'the cognitive decisions came from that provider').toBeGreaterThan(0);
    }
  });
});
