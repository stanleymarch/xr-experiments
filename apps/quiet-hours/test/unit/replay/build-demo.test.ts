import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildScriptedDemo } from '../../../src/replay/index.js';
import { DEMO_TITLE } from '../../../src/replay/scripted-demo.js';
import { replayEvents, validateEnvelope } from '../../../src/simulation/replay.js';
import type { RecordingDescriptor } from '../../../src/replay/index.js';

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
    expect(descriptor.durationSec).toBeLessThanOrEqual(120);
    expect(replayEvents(demo.initialState, demo.events)).toEqual(demo.checkpoints.at(-1)!.state);
  });

  it('realizes every household beat, two rejections and a complete visitor exit', () => {
    const commands = demo.events.filter((event) => !event.derived);
    const accepted = commands.filter((event) => event.status === 'accepted');
    for (const action of ['BEGIN_COHABITATION', 'SET_LIGHT', 'PLAY_SOUND', 'STOP_SOUND', 'RESIZE_BODY', 'SET_DOOR', 'INVITE_VISITOR', 'WAIT', 'LEAVE', 'SET_CURTAIN', 'SET_WINDOW', 'SET_LAPTOP', 'MOVE_OBJECT']) {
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
    const files = { 'scripted-demo.json': `${JSON.stringify(demo)}\n`, 'index.json': `${JSON.stringify([descriptor], null, 2)}\n` };
    if (process.env.QUIET_HOURS_BUILD_DEMO === '1') {
      mkdirSync(directory, { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(`${directory}/${file}`, text);
    }
    for (const [file, text] of Object.entries(files)) expect(readFileSync(`${directory}/${file}`, 'utf8')).toBe(text);
  });
});
