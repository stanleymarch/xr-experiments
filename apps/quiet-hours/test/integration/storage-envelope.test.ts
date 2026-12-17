import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionStore, StoredSession } from '../../src/runtime/contracts.js';
import type { SessionEnvelope } from '../../src/simulation/types.js';
import { validateEnvelope, seekToTime } from '../../src/simulation/replay.js';
import { exportSession, importSession, openSessionStore } from '../../src/storage/index.js';
import { envelopeFixture, storedFixture } from '../unit/storage/fixtures.js';

let store: SessionStore;
beforeEach(async () => {
  await Dexie.delete('quiet-hours');
  store = await openSessionStore();
});
afterEach(async () => {
  store.close();
  await Dexie.delete('quiet-hours');
});

describe('session export and non-destructive import', () => {
  it('exports, validates, imports and replays all recorded transitions identically', async () => {
    const fixture = storedFixture();
    const blob = exportSession(fixture, { includePhysical: true });
    const exported = JSON.parse(await blob.text()) as SessionEnvelope;
    expect(blob.type).toBe('application/json');
    expect(validateEnvelope(exported, fixture.initialState.layoutVersion)).toEqual({ ok: true });
    const result = await importSession(blob, fixture.initialState.layoutVersion);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.detail);
    expect(result.envelope).toEqual(exported);
    expect(await store.load(fixture.metadata.id)).toEqual(fixture);
    for (const speed of [0.25, 1, 4]) {
      const imported = (await store.load(fixture.metadata.id))!;
      expect(seekToTime(imported.initialState, imported.checkpoints, imported.events, 1000 * speed))
        .toEqual(seekToTime(fixture.initialState, fixture.checkpoints, fixture.events, 1000 * speed));
    }
    store.close();
    store = await openSessionStore();
    expect(await store.load(fixture.metadata.id)).toEqual(fixture);
  });

  it('keeps existing sessions unchanged and assigns successive collision-copy ids', async () => {
    const fixture = storedFixture();
    await store.create(fixture.metadata, fixture.initialState);
    await store.appendEvents(fixture.metadata.id, fixture.events);
    const original = await store.load(fixture.metadata.id);
    const envelope = envelopeFixture();
    envelope.session.paused = false;
    envelope.session.provider = 'openrouter';
    const data = JSON.stringify(envelope);
    const [first, second] = await Promise.all([
      importSession(data, fixture.initialState.layoutVersion),
      importSession(data, fixture.initialState.layoutVersion),
    ]);
    expect(first).toMatchObject({ ok: true, envelope: { session: { id: 'storage-session-copy-1', paused: true, provider: 'openrouter' } } });
    expect(second).toMatchObject({ ok: true, envelope: { session: { id: 'storage-session-copy-2', paused: true } } });
    expect(await store.load(fixture.metadata.id)).toEqual(original);
    expect((await store.list()).map(({ id }) => id)).toEqual(['storage-session', 'storage-session-copy-1', 'storage-session-copy-2']);
  });

  it('imports a recording made before bodies grew as a legacy session and stores it with that model', async () => {
    const text = readFileSync(resolve('public/replays/recorded-free-router-04.json'), 'utf8');
    const published = JSON.parse(text) as StoredSession & SessionEnvelope;
    expect(published.initialState).not.toHaveProperty('bodyModel');
    const result = await importSession(text, published.initialState.layoutVersion);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.detail);
    expect(result.envelope.initialState.bodyModel).toBe('legacy');
    expect(result.envelope.checkpoints.map((checkpoint) => checkpoint.state.bodyModel)).toEqual(result.envelope.checkpoints.map(() => 'legacy'));
    const stored = (await store.load(published.session.id))!;
    expect(stored.initialState.bodyModel).toBe('legacy');
    expect(stored.checkpoints.every((checkpoint) => checkpoint.state.bodyModel === 'legacy')).toBe(true);
  });

  it('retains the id length limit when adding a collision suffix', async () => {
    const envelope = envelopeFixture('x'.repeat(48));
    const data = JSON.stringify(envelope);
    await importSession(data, envelope.initialState.layoutVersion);
    const result = await importSession(data, envelope.initialState.layoutVersion);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.detail);
    expect(result.envelope.session.id).toBe(`${'x'.repeat(41)}-copy-1`);
    expect(validateEnvelope(result.envelope, envelope.initialState.layoutVersion)).toEqual({ ok: true });
  });

  it('includes physical summaries only by explicit export option and never invents them', async () => {
    const fixture = storedFixture();
    const privateExport = JSON.parse(await exportSession(fixture, { includePhysical: false }).text());
    const consentedExport = JSON.parse(await exportSession(fixture, { includePhysical: true }).text());
    expect(privateExport).not.toHaveProperty('physicalSummary');
    expect(consentedExport.physicalSummary).toEqual(fixture.physicalSummary);
    delete fixture.physicalSummary;
    expect(JSON.parse(await exportSession(fixture, { includePhysical: true }).text())).not.toHaveProperty('physicalSummary');
    const result = await importSession(JSON.stringify(privateExport), fixture.initialState.layoutVersion);
    expect(result.ok).toBe(true);
    expect((await store.load(fixture.metadata.id))!.physicalSummary).toBeUndefined();
  });

  it('drops undeclared runtime keys on export, including nested state keys', async () => {
    const fixture = storedFixture();
    Object.assign(fixture, { privateKey: 'not for export' });
    Object.assign(fixture.metadata, { privateKey: 'not for export' });
    Object.assign(fixture.initialState.controls, { privateKey: 'not for export' });
    Object.assign(fixture.events[0].changes[0], { privateKey: 'not for export' });
    const text = await exportSession(fixture, { includePhysical: false }).text();
    expect(text).not.toContain('not for export');
    expect(validateEnvelope(JSON.parse(text), fixture.initialState.layoutVersion)).toEqual({ ok: true });
  });

  it.each([
    ['truncated JSON', (envelope: SessionEnvelope) => JSON.stringify(envelope).slice(0, -8), 'invalid-json'],
    ['wrong version', (envelope: SessionEnvelope) => JSON.stringify({ ...envelope, version: 2 }), 'unsupported-version'],
    ['wrong format', (envelope: SessionEnvelope) => JSON.stringify({ ...envelope, format: 'another/session' }), 'unsupported-version'],
    ['unknown root key', (envelope: SessionEnvelope) => JSON.stringify({ ...envelope, assetUrl: 'https://invalid.invalid/model' }), 'invalid'],
    ['unknown nested key', (envelope: SessionEnvelope) => JSON.stringify({ ...envelope, session: { ...envelope.session, secret: 'not allowed' } }), 'invalid'],
    ['non-monotonic seq', (envelope: SessionEnvelope) => { envelope.events[1].seq = envelope.events[0].seq; return JSON.stringify(envelope); }, 'invalid'],
    ['non-monotonic time', (envelope: SessionEnvelope) => { envelope.events[0].simulationTimeMs = 100; return JSON.stringify(envelope); }, 'invalid'],
    ['tampered before', (envelope: SessionEnvelope) => {
      const change = envelope.events[1].changes.find((entry) => entry.kind === 'preference');
      if (!change || change.kind !== 'preference') throw new Error('Fixture lacks a preference change');
      change.before = 0.1;
      return JSON.stringify(envelope);
    }, 'invalid'],
    ['too many events', (envelope: SessionEnvelope) => JSON.stringify({ ...envelope, events: Array(10001).fill(envelope.events[1]) }), 'too-many-events'],
  ])('rejects %s without writing or replacing any session', async (_, serialize, failure) => {
    const fixture = storedFixture('kept');
    await store.create(fixture.metadata, fixture.initialState);
    const before = await store.load('kept');
    const result = await importSession(serialize(envelopeFixture('kept')), fixture.initialState.layoutVersion);
    expect(result).toMatchObject({ ok: false, failure });
    expect(await store.load('kept')).toEqual(before);
    expect((await store.list()).map(({ id }) => id)).toEqual(['kept']);
    store.close();
    store = await openSessionStore();
    expect(await store.load('kept')).toEqual(before);
    expect((await store.list()).map(({ id }) => id)).toEqual(['kept']);
  });

  it('rejects oversized UTF-8 data and Blobs before attempting to parse', async () => {
    const text = 'я'.repeat(5 * 1024 * 1024 + 1);
    for (const data of [text, new Blob([text])]) {
      expect(await importSession(data, 1)).toMatchObject({ ok: false, failure: 'too-large' });
    }
    expect(await store.list()).toEqual([]);
  });

  it('rejects a layout mismatch without storing the archive', async () => {
    const envelope = envelopeFixture();
    expect(await importSession(JSON.stringify(envelope), envelope.initialState.layoutVersion + 1))
      .toMatchObject({ ok: false, failure: 'layout-mismatch' });
    expect(await store.list()).toEqual([]);
  });
});
