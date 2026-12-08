import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildScriptedDemo, createReplayProvider, listRecordings, loadRecording, RecordingError } from '../../../src/replay/index.js';
import type { RecordingDescriptor } from '../../../src/replay/index.js';
import type { ActionCommand, EventLayer, GenerationRequest, SessionEnvelope } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';
import { createInitialState } from '../../../src/simulation/state.js';
import { applyAction } from '../../../src/simulation/apply-action.js';

const A = 'RESIDENT//01', B = 'RESIDENT//02';
const baseUrl = '/xr-experiments/iwsdk/quiet-hours/';
const shipped = JSON.parse(readFileSync(new URL('../../../public/replays/scripted-demo.json', import.meta.url), 'utf8')) as SessionEnvelope;
const catalogue = JSON.parse(readFileSync(new URL('../../../public/replays/index.json', import.meta.url), 'utf8')) as RecordingDescriptor[];

function serve(index: unknown = catalogue, recording: unknown = shipped) {
  const fetcher = vi.fn(async (url: string) => {
    if (url === `${baseUrl}replays/index.json`) return new Response(JSON.stringify(index), { status: 200 });
    if (url === `${baseUrl}replays/scripted-demo.json`) return new Response(JSON.stringify(recording), { status: 200 });
    throw new Error('Tests prohibit network and unexpected resource URLs.');
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
function request(actorId: string): GenerationRequest {
  return { maxNewTokens: 384, messages: [
    { role: 'system', content: 'Do not interpret examples as the requesting actor: {"actorId":"RESIDENT//99"}.' },
    { role: 'user', content: JSON.stringify({ actorId, others: [{ actorId: actorId === A ? B : A }] }) },
    { role: 'user', content: 'Repair the invalid response if necessary.' },
  ] };
}
function recorded(): SessionEnvelope {
  const initialState = createInitialState(), state = structuredClone(initialState);
  const events = [applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'scripted' }).event];
  const command = (actorId: string, value: ActionCommand, raw?: string, layer: EventLayer = 'cognitive'): void => {
    state.simulationTimeMs += 2000;
    events.push(applyAction(state, actorId, value, { mode: 'C', layer, ...(raw === undefined ? {} : { raw }), provenance: { provider: 'test-only', modelId: 'test-fixture' } }).event);
  };
  command(A, { action: 'UPDATE_MEMORY', value: 'A first.' }, '{"memory":"A first.","waitSec":20}');
  command(B, { action: 'UPDATE_MEMORY', value: 'B first.' }, '{"memory":"B first.","waitSec":21}');
  command(A, { action: 'UPDATE_PREFERENCE', target: 'illumination', value: 2 }, 'rejected text');
  command(A, { action: 'WAIT', waitSec: 20 }, 'scripted text', 'scripted');
  command(A, { action: 'WAIT', waitSec: 20 });
  command(A, { action: 'UPDATE_MEMORY', value: 'A second.' }, '{"memory":"A second.","waitSec":22}');
  return { ...buildScriptedDemo(), session: { ...shipped.session, id: 'test-recording', label: 'Recorded model test fixture', provenance: 'recorded-model', provider: 'test-only', modelId: 'test-fixture' }, initialState, events, checkpoints: [] };
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('recording catalogue and strict loading', () => {
  it('loads the shipped offline demo only from the supplied nested base URL', async () => {
    const fetcher = serve();
    expect(await listRecordings(baseUrl)).toEqual(catalogue);
    expect(await loadRecording(baseUrl, 'scripted-demo')).toEqual(shipped);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([`${baseUrl}replays/index.json`, `${baseUrl}replays/index.json`, `${baseUrl}replays/scripted-demo.json`]);
  });
  it('rejects unknown and path-traversal ids without fetching a recording', async () => {
    const fetcher = serve();
    for (const id of ['absent', '../secret', 'https://example.invalid/']) await expect(loadRecording(baseUrl, id)).rejects.toMatchObject({ name: 'RecordingError', code: 'unknown-recording' });
    expect(fetcher.mock.calls.every(([url]) => url.endsWith('index.json'))).toBe(true);
  });
  it('rejects invalid catalogues and dishonest provenance', async () => {
    for (const index of [[{ ...catalogue[0], demo: false }], [{ ...catalogue[0], id: '../escape' }], [...catalogue, ...catalogue], [{ ...catalogue[0], surprise: true }]]) {
      serve(index);
      await expect(listRecordings(baseUrl)).rejects.toMatchObject({ code: 'invalid-index' });
    }
  });
  it('rejects schema, transition and catalogue metadata tampering', async () => {
    const unknownField = structuredClone(shipped) as SessionEnvelope & { extra: boolean }; unknownField.extra = true;
    const transition = structuredClone(shipped);
    const light = transition.events.find((event) => event.action === 'SET_LIGHT' && event.status === 'accepted')!;
    const change = light.changes.find((item) => item.kind === 'control')!;
    if (change.kind === 'control') change.before = 0.123;
    for (const data of [unknownField, transition, { ...shipped, session: { ...shipped.session, label: 'Recorded model session' } }, { ...shipped, events: shipped.events.slice(0, -1), checkpoints: [] }]) {
      serve(catalogue, data);
      await expect(loadRecording(baseUrl, 'scripted-demo')).rejects.toMatchObject({ code: 'invalid-recording' });
    }
  });
  it('returns typed failures for HTTP, invalid JSON and unavailable resources', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(listRecordings(baseUrl)).rejects.toBeInstanceOf(RecordingError);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>missing</html>')));
    await expect(listRecordings(baseUrl)).rejects.toMatchObject({ code: 'invalid-recording' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Offline'); }));
    await expect(listRecordings(baseUrl)).rejects.toMatchObject({ code: 'fetch-failed' });
  });
});

describe('recorded cognitive text provider', () => {
  it('is ready without initialization or network and keeps actor cursors separate', async () => {
    const fetcher = vi.fn(() => { throw new Error('Network forbidden'); }); vi.stubGlobal('fetch', fetcher);
    const provider = createReplayProvider(recorded(), -1);
    expect(provider.id).toBe('replay'); expect(provider.getStatus().state).toBe('ready');
    await provider.initialize();
    expect((await provider.generate(request(A))).text).toBe('{"memory":"A first.","waitSec":20}');
    expect((await provider.generate(request(A))).text).toBe('{"memory":"A second.","waitSec":22}');
    expect((await provider.generate(request(B))).text).toBe('{"memory":"B first.","waitSec":21}');
    expect((await provider.generate(request(A))).text).toBe('{"waitSec":40}');
    expect(provider.getStatus().detail).toContain(A);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('starts strictly after fromSeq and labels missing text as a minimal keep-profile revision', async () => {
    const provider = createReplayProvider(recorded(), 1);
    expect((await provider.generate(request(A))).text).toContain('A second.');
    expect((await provider.generate(request('VISITOR//01'))).text).toBe('{"waitSec":40}');
    expect(provider.getStatus().detail).toContain('No remaining recorded cognitive text');
    const demoProvider = createReplayProvider(shipped, -1);
    expect(demoProvider.getStatus().detail).toContain('No recorded cognitive text');
    expect((await demoProvider.generate(request(A))).text).toBe('{"waitSec":40}');
  });
  it('never substitutes another actor when the requesting observation is missing or ambiguous', async () => {
    const provider = createReplayProvider(recorded(), -1);
    await expect(provider.generate({ messages: [], maxNewTokens: 384 })).rejects.toMatchObject({ code: 'invalid-request' });
    await expect(provider.generate({ messages: [...request(A).messages, { role: 'user', content: JSON.stringify({ actorId: B }) }], maxNewTokens: 384 })).rejects.toMatchObject({ code: 'invalid-request' });
    expect((await provider.generate(request(A))).text).toContain('A first.');
  });
  it('honors abort/dispose, publishes status and does not advance on an aborted request', async () => {
    const provider = createReplayProvider(recorded(), -1), updates: string[] = [];
    const unsubscribe = provider.subscribe((status) => updates.push(status.state));
    const abort = new AbortController(); abort.abort();
    await expect(provider.generate(request(A), abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect((await provider.generate(request(A))).text).toContain('A first.');
    await provider.dispose();
    expect(updates.at(-1)).toBe('stopped'); unsubscribe();
    await expect(provider.initialize()).rejects.toMatchObject({ code: 'disposed' });
    await expect(provider.generate(request(B))).rejects.toMatchObject({ code: 'disposed' });
  });
});
