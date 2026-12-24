import { readFileSync } from 'node:fs';
import { UIKit } from '@iwsdk/core';
import { describe, expect, it } from 'vitest';
import type { AppBridge, AppSnapshot, LabView, SessionView, WorldView } from '../../../src/runtime/contracts.js';
import type { AgentObservation, SessionMetrics } from '../../../src/simulation/types.js';
import { en, ru, NOTICE_CODES, noticeText, translate } from '../../../src/ui/i18n/index.js';
import { XR_FONT_CHARSET } from '../../../src/ui/xr-charset.js';
import { installXrFontCharset } from '../../../src/ui/xr-fonts.js';
import { decisionSource, formatBytes, formatLab, journalLines, latestObservation, selectUiView, selectXrView, writeText } from '../../../src/ui/view-model.js';
import type { WorldEvent } from '../../../src/simulation/types.js';

const session: SessionView = {
  id: 'test-session', mode: 'C', provenance: 'live-local', provider: 'local', modelId: 'test-model',
  paused: false, simulationTimeMs: 65_000, revision: 3, phase: 'cohabitation', replay: false,
  replaySpeed: 1, attemptsUsed: 2, attemptsCap: 30, consents: { remoteSignals: false, persistPhysical: false }, persistent: true,
};
function fixture(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  return { screen: 'start', language: 'en', volume: 0.3, muted: false, device: null, model: null, remote: null,
    session: null, lastEnded: null, world: null, provider: null, room: null, notices: [], sessions: [], labOpen: false, xrActive: false,
    veilActive: false, seatedUpper: false, ...overrides };
}
const preferences = { illumination: .5, acousticActivity: .5, density: .5, space: .5, stability: .5, contact: .5, novelty: .5, form: .5 };
const world: WorldView = {
  controls: { ceiling_light: .5, curtain: 0, window: 0, door: 0, laptop_lid: 0, laptop_screen: 0, wardrobe: 0, drawer_a: 0, drawer_b: 0 },
  agents: [{
    actorId: 'RESIDENT//01', kind: 'resident', present: true, zoneId: 'lower_bed', scale: 1, form: 'compact',
    emitter: 0, sound: null, moving: false, reservedZone: null, preferences, ruleCount: 0, composition: null,
    compositionAudience: 'self', memoryCount: 1, intention: null, position: { x: 1.78, y: 0.45, z: 1.27 },
  }],
  human: { position: { x: 0.95, y: 0, z: 0.18 }, zoneId: null },
  humanStance: 'floor', looseProps: 0, visitors: 0,
};
const observation: AgentObservation = {
  actorId: 'RESIDENT//01', revision: 1, simTimeSec: 60, mode: 'C',
  self: { zone: 'lower_bed', scale: 1, form: 'compact', emitter: 0, sound: null, moving: false, reservedZone: null },
  profile: { preferences, rules: [], composition: null, memory: ['<img src=x onerror=alert(1)>'] },
  world: { ceilingLight: .5, curtain: 0, window: 0, door: 0, laptop: null, localEmitters: 0, looseProps: 0, storage: { wardrobe: 0, drawer_a: 0, drawer_b: 0 }, props: [] },
  others: [], visitorsPresent: 0, changes: [], dedications: [], leaveRequestedBy: null, affordances: [], recentOutcomes: [], physical: { status: 'disabled', reason: 'consent' },
};
const metrics: SessionMetrics = {
  byLayer: { human: { accepted: 0, rejected: 0 }, behaviour: { accepted: 0, rejected: 0 }, cognitive: { accepted: 0, rejected: 0 }, system: { accepted: 0, rejected: 0 }, scripted: { accepted: 0, rejected: 0 }, replay: { accepted: 0, rejected: 0 } },
  humanOperations: 0, agentOperations: 0, rejections: 0, visitorsInvited: 0, lightEvents: 0, soundEvents: 0, cancelledChanges: 0, conflicts: 0, cognitiveRevisions: 0, preferenceChanges: 0, ruleChanges: 0, compositionsCreated: 0, compositionsByAudience: { self: 0, other: 0 }, behaviourByMotive: {},
};
function labFixture(): LabView {
  return {
    decisions: [{ id: 'decision-1', seq: 1, simulationTimeMs: 60_000, actorId: observation.actorId, status: 'accepted', raw: '<script>steal()</script>', revision: { waitSec: 40 }, repairUsed: true, reducedSchema: false, inferenceMs: 12 }],
    behaviour: [], scheduler: { running: true, paused: false, inFlight: false, activeActor: null, nextDueSec: { 'RESIDENT//01': 80 }, mode: 'C', cognition: 'model' },
    events: [{ seq: 1, simulationTimeMs: 60_000, actorId: observation.actorId, layer: 'cognitive', action: 'WAIT', status: 'accepted', changes: [], observation }], metrics,
  };
}

/** Code points a shipped TrueType face can draw, read from its `cmap` (formats 4 and 12). */
function codePointsOf(file: string): Set<number> {
  const bytes = readFileSync(new URL(`../../../public/assets/fonts/${file}`, import.meta.url));
  const u16 = (at: number) => bytes.readUInt16BE(at);
  const u32 = (at: number) => bytes.readUInt32BE(at);
  let cmap = -1;
  for (let index = 0; index < u16(4); index++) {
    const entry = 12 + 16 * index;
    if (bytes.toString('latin1', entry, entry + 4) === 'cmap') cmap = u32(entry + 8);
  }
  const covered = new Set<number>();
  for (let index = 0; index < u16(cmap + 2); index++) {
    const table = cmap + u32(cmap + 8 + 8 * index);
    if (u16(table) === 12) {
      for (let group = 0; group < u32(table + 12); group++) {
        const at = table + 16 + 12 * group;
        for (let code = u32(at); code <= u32(at + 4); code++) {
          if (u32(at + 8) + code - u32(at) !== 0) covered.add(code);
        }
      }
    } else if (u16(table) === 4) {
      const segments = u16(table + 6) / 2;
      const starts = table + 16 + 2 * segments;
      const deltas = starts + 2 * segments;
      const ranges = deltas + 2 * segments;
      for (let segment = 0; segment < segments; segment++) {
        const first = u16(starts + 2 * segment);
        const offset = u16(ranges + 2 * segment);
        for (let code = first; code <= u16(table + 14 + 2 * segment); code++) {
          const glyph = offset === 0
            ? (code + bytes.readInt16BE(deltas + 2 * segment)) & 0xffff
            : u16(ranges + 2 * segment + offset + 2 * (code - first));
          if (glyph !== 0) covered.add(code);
        }
      }
    }
  }
  return covered;
}

describe('RU/EN translation contract', () => {
  it('keeps every key and placeholder identical', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(ru[key].trim(), key).not.toBe('');
      expect([...en[key].matchAll(/\{(\w+)\}/gu)].map((match) => match[1]).sort(), key)
        .toEqual([...ru[key].matchAll(/\{(\w+)\}/gu)].map((match) => match[1]).sort());
    }
  });
  it('translates controller notice codes and refuses to interpolate inherited properties', () => {
    for (const code of NOTICE_CODES) {
      for (const language of ['ru', 'en'] as const) {
        expect(noticeText(language, { code, params: { detail: 'x', seconds: 12, code: 'x' } }), code).not.toContain('Unrecognised');
      }
    }
    expect(NOTICE_CODES).toEqual(expect.arrayContaining(['notice.remotePaidResponse', 'notice.inferencePausedHidden', 'notice.sessionRequired', 'notice.replayReadOnly']));
    expect(noticeText('ru', { code: 'notice.remotePaused429', params: { seconds: 17 } })).toContain('17 секунд');
    expect(noticeText('en', { code: '__proto__' })).toBe('Unrecognised notice: __proto__');
    expect(translate('ru', 'status', { mode: 'C', provenance: 'test', provider: 'local', revision: 4, time: '1:00' })).toContain('р4');
  });
});

describe('snapshot-only screen selection', () => {
  it('selects start, live, replay and veil views from the fake bridge snapshot', () => {
    let current = fixture();
    const bridge: Pick<AppBridge, 'getSnapshot'> = { getSnapshot: () => current };
    expect(selectUiView(bridge.getSnapshot())).toMatchObject({ start: true, session: false, replay: false, veil: false, survey: false, canExport: false });
    current = fixture({ screen: 'session', session });
    expect(selectUiView(bridge.getSnapshot())).toMatchObject({ start: false, session: true, replay: false, pauseKey: 'pause', muteKey: 'mute' });
    expect(selectUiView(current).status).toContain('Live local model');
    expect(selectUiView(current).status).toContain('1:05');
    current = fixture({ screen: 'session', session: { ...session, replay: true, paused: true, provenance: 'scripted-demo' }, muted: true });
    expect(selectUiView(bridge.getSnapshot())).toMatchObject({ replay: true, pauseKey: 'resume', muteKey: 'unmute' });
    expect(selectUiView(current).status).toContain('SCRIPTED//DEMO');
    current = { ...current, veilActive: true };
    expect(selectUiView(bridge.getSnapshot()).veil).toBe(true);
    current = { ...current, screen: 'start' };
    expect(selectUiView(bridge.getSnapshot()).veil).toBe(false);
    current = { ...current, session: null, lastEnded: { id: 'ended', at: '2026-12-05T00:00:00Z', surveySubmitted: false } };
    expect(selectUiView(current)).toMatchObject({ survey: true, canExport: true });
    current = { ...current, lastEnded: { ...current.lastEnded!, surveySubmitted: true } };
    expect(selectUiView(current).survey).toBe(false);
  });
  it('does not present an unknown download total as zero', () => {
    expect(formatBytes('unknown', 'en')).toBe('unknown');
    expect(formatBytes('unknown', 'ru')).toBe('неизвестно');
    expect(formatBytes(1024 * 1024, 'en')).toBe('1 MiB (1,048,576 B)');
  });
});

describe('world-space panel visibility', () => {
  const hidden = { safety: false, lab: false, upper: false, reseat: false, cohabitation: false };
  it('offers the upper berth only inside a live XR session and only before seating there', () => {
    let current = fixture();
    expect(selectXrView(current)).toEqual(hidden);
    current = fixture({ screen: 'session', session: { ...session, phase: 'alone' }, labOpen: true });
    expect(selectXrView(current)).toEqual(hidden);
    current = { ...current, xrActive: true };
    expect(selectXrView(current)).toEqual({ safety: true, lab: true, upper: true, reseat: false, cohabitation: true });
    current = { ...current, seatedUpper: true, veilActive: true };
    expect(selectXrView(current)).toEqual({ safety: true, lab: true, upper: false, reseat: true, cohabitation: true });
    current = { ...current, seatedUpper: false, veilActive: false, session: { ...session, replay: true } };
    expect(selectXrView(current)).toEqual({ safety: true, lab: true, upper: true, reseat: false, cohabitation: false });
    current = { ...current, screen: 'start', xrActive: false };
    expect(selectXrView(current)).toEqual(hidden);
  });
  it('rasterises every RU/EN letter, digit and slash the panels print into the Geologica atlas', () => {
    for (const sample of ['АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz', '0123456789', ' //:-_']) {
      for (const character of sample) expect(XR_FONT_CHARSET, character).toContain(character);
    }
    for (const dictionary of [en, ru]) {
      for (const text of Object.values(dictionary)) {
        for (const character of text) expect(XR_FONT_CHARSET, JSON.stringify(character)).toContain(character);
      }
    }
    expect(new Set(XR_FONT_CHARSET).size, 'charset lists each glyph once').toBe(XR_FONT_CHARSET.length);
  });
  it('ships a Geologica face that contains every atlas character', () => {
    const drawable = codePointsOf('Geologica-Regular.ttf');
    const missing = [...XR_FONT_CHARSET].filter((character) => character.codePointAt(0)! > 0x20 && !drawable.has(character.codePointAt(0)!));
    expect(missing).toEqual([]);
  });
  it('ships a baked Geologica atlas with every character of the charset, so no headset rasterises the font at run time', () => {
    const atlas = JSON.parse(readFileSync(new URL('../../../public/assets/fonts/geologica.msdf.json', import.meta.url), 'utf8')) as { chars: { char: string }[]; common: { scaleW: number } };
    const glyphs = new Set(atlas.chars.map((info) => info.char));
    const missing = [...XR_FONT_CHARSET].filter((character) => !glyphs.has(character));
    expect(missing, 'a string changed: run node tools/fonts/build-panel-fonts.mjs').toEqual([]);
    expect(atlas.common.scaleW, 'a page large enough for the whole charset').toBeGreaterThanOrEqual(1024);
  });
  it('answers the panel fonts from their baked atlases without the device rasteriser, and falls back to the loader without them', async () => {
    const original = UIKit.TTFLoader.prototype.loadAsync;
    let asked = 0;
    const empty = { pages: [] as string[], chars: [] as never[], info: {} as never, common: {} as never, distanceField: { fieldType: 'msdf', distanceRange: 4 }, kernings: [] };
    UIKit.TTFLoader.prototype.loadAsync = function (this: UIKit.TTFLoader) { asked += 1; return Promise.resolve({ Fallback: { 400: empty } }); };
    const restore = installXrFontCharset();
    const fetchBefore = globalThis.fetch;
    try {
      globalThis.fetch = ((input: RequestInfo | URL) => Promise.resolve(new Response(JSON.stringify({ ...empty, marked: String(input) }), { status: 200 }))) as typeof fetch;
      const served = await UIKit.TTFLoader.prototype.loadAsync('/xr-experiments/iwsdk/quiet-hours/assets/fonts/Geologica-Regular.ttf') as Record<string, Record<number, { marked?: string }>>;
      expect(asked, 'the device rasteriser is not asked').toBe(0);
      expect(served.Geologica?.[400]?.marked).toMatch(/assets\/fonts\/geologica\.msdf\.json$/u);
      globalThis.fetch = (() => Promise.resolve(new Response('missing', { status: 404 }))) as typeof fetch;
      const both = await UIKit.TTFLoader.prototype.loadAsync([{ url: '/x/assets/fonts/Geologica-Regular.ttf' }, { url: '/x/assets/fonts/unbounded-bold-latin.ttf' }]) as Record<string, unknown>;
      // An atlas already fetched stays; only the font without one goes to the loader.
      expect(asked, 'without a baked atlas the loader itself is asked, for that font').toBe(1);
      expect(Object.keys(both).sort()).toEqual(['Fallback', 'Geologica']);
      const other = await UIKit.TTFLoader.prototype.loadAsync('/x/assets/other.ttf') as Record<string, unknown>;
      expect(asked, 'a font that is not a panel font goes straight to the loader').toBe(2);
      expect(other.Fallback).toBeDefined();
    } finally {
      globalThis.fetch = fetchBefore;
      restore();
      UIKit.TTFLoader.prototype.loadAsync = original;
    }
  });
  it('keeps literal panel text inside the bundled atlas so the production preflight stays silent', () => {
    // @iwsdk/vite-plugin-dev's UIKitML preflight flags every literal glyph outside ASCII and a
    // few German letters; it cannot inspect a custom TTF, so localized text arrives at runtime.
    for (const name of ['safety', 'lab']) {
      const source = readFileSync(new URL(`../../../public/ui/${name}.uikitml`, import.meta.url), 'utf8');
      const literal = source.replace(/<style>[\s\S]*?<\/style>/gu, '').replace(/<!--[\s\S]*?-->/gu, '').replace(/<[^>]*>/gu, '');
      expect([...literal].filter((character) => character.trim() !== '' && !/[\x20-\x7e]/u.test(character)), name).toEqual([]);
    }
  });
  it('renders every runtime-written panel text with the custom Geologica family', () => {
    for (const name of ['safety', 'lab']) {
      const source = readFileSync(new URL(`../../../public/ui/${name}.uikitml`, import.meta.url), 'utf8');
      const rules = new Map([...source.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/gu)].map((match) => [match[1], match[2]]));
      const written = [...source.matchAll(/<(?:span|ButtonLabel)\b([^>]*\bid="[^"]+"[^>]*)>/gu)];
      expect(written.length, name).toBeGreaterThan(0);
      for (const [, attributes] of written) {
        const className = /\bclass="([^"]+)"/u.exec(attributes)?.[1] ?? '';
        expect(rules.get(className), `${name}: <${attributes}>`).toContain("font-family: 'Geologica'");
      }
    }
  });
  it('draws the static titles with the bundled Latin Unbounded face, which covers every title glyph', () => {
    const drawable = codePointsOf('unbounded-bold-latin.ttf');
    for (const name of ['safety', 'lab']) {
      const source = readFileSync(new URL(`../../../public/ui/${name}.uikitml`, import.meta.url), 'utf8');
      const rules = new Map([...source.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/gu)].map((match) => [match[1], match[2]]));
      for (const [, attributes, text] of source.matchAll(/<span\b([^>]*)>([^<]*)<\/span>/gu)) {
        if (/\bid="/u.test(attributes)) continue;
        const className = /\bclass="([^"]+)"/u.exec(attributes)?.[1] ?? '';
        expect(rules.get(className), `${name}: title`).toContain("font-family: 'Unbounded'");
        const missing = [...text].filter((character) => character.trim() !== '' && !drawable.has(character.codePointAt(0)!));
        expect(missing, `${name}: title "${text}"`).toEqual([]);
      }
    }
  });
});

describe('LAB records are literal read-only text', () => {
  it('passes memory and raw output to textContent without an HTML sink', () => {
    const lab = labFixture();
    const snapshot = fixture({ screen: 'session', session, world });
    const sections = formatLab(snapshot, lab);
    const sink = { textContent: null as string | null, set innerHTML(_value: string) { throw new Error('HTML sink forbidden'); } };
    const memoryText = sections.find((section) => section.id === `agent-${observation.actorId}`)!.text;
    writeText(sink, memoryText);
    expect(sink.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(sink.textContent).toContain('Generated record, not access to internal computation.');
    writeText(sink, sections.find((section) => section.id === 'decisions')!.text);
    expect(sink.textContent).toContain('<script>steal()</script>');
    expect(sink.textContent).toContain('Repair: true');
    expect(sink.textContent).toContain('Inference (ms): 12');
    expect(latestObservation(lab, observation.actorId)?.observation).toBe(observation);
    expect(latestObservation(lab, 'VISITOR//01')).toBeNull();
    expect(sections.find((section) => section.id === 'metrics')!.text).toContain('30 simulation seconds');
  });
  it('shows changes made after the last observation without rewriting that observation', () => {
    const lab = labFixture();
    lab.events.push({ seq: 2, simulationTimeMs: 61_000, actorId: observation.actorId, layer: 'cognitive', action: 'UPDATE_MEMORY', status: 'accepted', changes: [{ kind: 'memory', actorId: observation.actorId, added: { seq: 2, simulationTimeMs: 61_000, text: 'a later note' }, evicted: null }] });
    const actor = formatLab(fixture({ world }), lab).find((section) => section.id === `agent-${observation.actorId}`)!;
    expect(actor.text).toContain('a later note');
    expect(observation.profile.memory).toEqual(['<img src=x onerror=alert(1)>']);
  });
});

describe('the causal journal', () => {
  const base = { simulationTimeMs: 34_000, actorId: 'RESIDENT//02', status: 'accepted' as const, changes: [] as WorldEvent['changes'] };

  it('links every answer of the room to the act it answers and says who decided how', () => {
    const lines = journalLines([
      { ...base, seq: 12, layer: 'behaviour', action: 'SET_DOOR', target: 'door', motive: 'invite:rule', changes: [{ kind: 'control', target: 'door', before: 0, after: 1 }] },
      { ...base, seq: 13, layer: 'system', action: 'ACOUSTIC_EVENT', target: 'creak', derived: true, causeSeq: 12, value: { by: 'RESIDENT//02', level: 0.3 } },
      { ...base, seq: 14, layer: 'system', action: 'BUNK_CONTACT', target: 'bunk', derived: true, causeSeq: 12, value: { by: 'RESIDENT//02', source: 'door', level: 1 } },
      { ...base, seq: 15, actorId: 'RESIDENT//00', layer: 'human', action: 'SET_LIGHT', target: 'ceiling_light', changes: [{ kind: 'control', target: 'ceiling_light', before: 1, after: 0.75 }] },
      { ...base, seq: 16, actorId: 'RESIDENT//01', layer: 'cognitive', action: 'UPDATE_PREFERENCE', target: 'illumination', decisionId: 'cognition-3', provenance: { provider: 'remote', modelId: 'free-x' }, observation, changes: [{ kind: 'preference', actorId: 'RESIDENT//01', key: 'illumination', before: 0.25, after: 0.4 }] },
      { ...base, seq: 17, layer: 'behaviour', action: 'SET_LIGHT', target: 'ceiling_light', status: 'rejected', reasonCode: 'RATE_LIMITED' },
    ]);
    expect(lines).toEqual([
      '#12 0:34 RESIDENT//02 → SET_DOOR door 0→1 (invite:rule) [behaviour layer]',
      '#13 0:34   WORLD → ACOUSTIC_EVENT sound creak, level 0.3 ← #12',
      '#14 0:34   WORLD → BUNK_CONTACT door vibration, level 1 ← #12',
      '#15 0:34 RESIDENT//00 → SET_LIGHT ceiling_light 1→0.75 [visitor]',
      '#16 0:34 RESIDENT//01 OBSERVATION_UPDATED revision 1 [model free-x]',
      '#16 0:34 RESIDENT//01 → UPDATE_PREFERENCE illumination 0.25→0.4 [model free-x]',
      '#17 0:34 RESIDENT//02 → SET_LIGHT ceiling_light refused: RATE_LIMITED [behaviour layer]',
    ]);
  });

  it('keeps the last lines only and names each source honestly', () => {
    const many = Array.from({ length: 90 }, (_, index) => ({ ...base, seq: index, layer: 'system' as const, action: 'WAIT', derived: true }));
    expect(journalLines(many).map((line) => line.split(' ')[0])).toEqual(Array.from({ length: 80 }, (_, index) => `#${index + 10}`));
    expect(decisionSource({ layer: 'cognitive', provenance: { provider: 'procedural-baseline' } })).toBe('procedural cycle');
    expect(decisionSource({ layer: 'scripted', provenance: { provider: 'scripted-demo' } })).toBe('scripted demo');
    expect(decisionSource({ layer: 'human' })).toBe('visitor');
    expect(decisionSource({ layer: 'system', derived: true })).toBe('room');
    const section = formatLab(fixture({ world }), labFixture()).find((entry) => entry.id === 'journal')!;
    expect(section.text).toContain('OBSERVATION_UPDATED revision 1 [cognition]');
    const agent = formatLab(fixture({ world }), labFixture()).find((entry) => entry.id === 'agent-RESIDENT//01')!;
    expect(agent.text).toContain('Position (layout metres): x 1.78, y 0.45, z 1.27 · lower_bed');
    expect(agent.text).toContain('Decision source: cognition');
  });
});
