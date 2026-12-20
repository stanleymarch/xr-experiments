import 'fake-indexeddb/auto';
import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionStore } from '../../../src/runtime/contracts.js';
import { exportSession, forgetRemoteKey, openSessionStore, readPreferences, readRemoteKey, writePreferences, writeRemoteKey } from '../../../src/storage/index.js';
import { storedFixture } from './fixtures.js';

let store: SessionStore | undefined;
beforeEach(async () => { await Dexie.delete('quiet-hours'); });
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  store?.close();
  store = undefined;
  await Dexie.delete('quiet-hours');
});

describe('IndexedDB session persistence', () => {
  it('round-trips complete sessions across closing and reopening the database', async () => {
    const fixture = storedFixture();
    store = await openSessionStore();
    expect(store.isPersistent()).toBe(true);
    await store.create(fixture.metadata, fixture.initialState);
    await store.appendEvents(fixture.metadata.id, fixture.events);
    await store.addCheckpoint(fixture.metadata.id, fixture.checkpoints[0]);
    await store.setSurvey(fixture.metadata.id, fixture.survey!);
    await store.setPhysicalSummary(fixture.metadata.id, fixture.physicalSummary!);
    store.close();
    store = await openSessionStore();
    expect(store.isPersistent()).toBe(true);
    expect(await store.load(fixture.metadata.id)).toEqual(fixture);
    const loaded = await store.load(fixture.metadata.id);
    loaded!.metadata.label = 'caller mutation';
    expect((await store.load(fixture.metadata.id))!.metadata.label).toBeUndefined();
  });

  it('orders events by seq and treats re-appending a seq as a no-op, even with different data', async () => {
    const fixture = storedFixture();
    store = await openSessionStore();
    await store.create(fixture.metadata, fixture.initialState);
    await store.appendEvents(fixture.metadata.id, [...fixture.events].reverse());
    const modified = structuredClone(fixture.events[0]);
    modified.note = 'must not replace the first event';
    await Promise.all([
      store.appendEvents(fixture.metadata.id, [modified]),
      store.appendEvents(fixture.metadata.id, fixture.events),
    ]);
    store.close();
    store = await openSessionStore();
    expect((await store.load(fixture.metadata.id))!.events).toEqual(fixture.events);
  });

  it('lists newest first and deletes only the selected session and its child rows', async () => {
    store = await openSessionStore();
    const first = storedFixture('first'), second = storedFixture('second');
    second.metadata.updatedAt = '2026-12-02T10:00:00Z';
    for (const fixture of [first, second]) {
      await store.create(fixture.metadata, fixture.initialState);
      await store.appendEvents(fixture.metadata.id, fixture.events);
      await store.addCheckpoint(fixture.metadata.id, fixture.checkpoints[0]);
    }
    expect((await store.list()).map(({ id }) => id)).toEqual(['second', 'first']);
    expect((await store.list())[0]).toMatchObject({ eventCount: 3, acceptedOperations: 3, durationSec: 0 });
    await store.updateMetadata('first', { updatedAt: '2026-12-03T10:00:00Z', label: 'Restored' });
    expect((await store.list())[0]).toMatchObject({ id: 'first', label: 'Restored' });
    await store.delete('first');
    await store.create(first.metadata, first.initialState);
    store.close();
    store = await openSessionStore();
    expect(await store.load('first')).toMatchObject({ events: [], checkpoints: [] });
    expect(await store.load('second')).toMatchObject({ events: second.events, checkpoints: second.checkpoints });
    expect(await store.load('missing')).toBeNull();
  });

  it('persists UI preference patches separately and drops undeclared runtime properties', async () => {
    store = await openSessionStore();
    await writePreferences({ language: 'ru', volume: 0.25, extra: 'not persisted' } as { language: 'ru'; volume: number });
    await writePreferences({ volume: 0.5 });
    const fixture = storedFixture();
    Object.assign(fixture.metadata, { secret: 'not persisted' });
    Object.assign(fixture.initialState.controls, { extra: 'not persisted' });
    await store.create(fixture.metadata, fixture.initialState);
    store.close();
    store = await openSessionStore();
    expect(await readPreferences()).toEqual({ language: 'ru', volume: 0.5 });
    expect(JSON.stringify(await store.load(fixture.metadata.id))).not.toContain('not persisted');
  });

  it('does not save physical aggregates without consent and removes them when consent is revoked', async () => {
    const fixture = storedFixture();
    fixture.metadata.consents.persistPhysical = false;
    store = await openSessionStore();
    await store.create(fixture.metadata, fixture.initialState);
    await store.setPhysicalSummary(fixture.metadata.id, fixture.physicalSummary!);
    expect((await store.load(fixture.metadata.id))!.physicalSummary).toBeUndefined();
    await store.updateMetadata(fixture.metadata.id, { consents: { remoteSignals: false, persistPhysical: true } });
    await store.setPhysicalSummary(fixture.metadata.id, fixture.physicalSummary!);
    expect((await store.load(fixture.metadata.id))!.physicalSummary).toEqual(fixture.physicalSummary);
    await store.updateMetadata(fixture.metadata.id, { consents: { remoteSignals: false, persistPhysical: false } });
    store.close();
    store = await openSessionStore();
    expect((await store.load(fixture.metadata.id))!.physicalSummary).toBeUndefined();
  });
});

describe('honest memory-only fallback', () => {
  it('works without IndexedDB, including subsequent writes, preferences and Export', async () => {
    vi.stubGlobal('indexedDB', undefined);
    store = await openSessionStore();
    expect(store.isPersistent()).toBe(false);
    const fixture = storedFixture();
    await store.create(fixture.metadata, fixture.initialState);
    await store.appendEvents(fixture.metadata.id, fixture.events);
    await writePreferences({ language: 'ru' });
    expect(await readPreferences()).toEqual({ language: 'ru' });
    const loaded = (await store.load(fixture.metadata.id))!;
    expect(JSON.parse(await exportSession(loaded, { includePhysical: false }).text()).events).toEqual(fixture.events);
  });

  it('falls back when opening fails', async () => {
    vi.spyOn(Dexie.prototype, 'open').mockRejectedValue(new DOMException('Storage denied', 'SecurityError'));
    store = await openSessionStore();
    expect(store.isPersistent()).toBe(false);
    const fixture = storedFixture();
    await store.create(fixture.metadata, fixture.initialState);
    expect(await store.load(fixture.metadata.id)).toMatchObject({ metadata: fixture.metadata });
  });

  it('retains existing sessions and the failed write when quota fails', async () => {
    store = await openSessionStore();
    const first = storedFixture('first'), second = storedFixture('second');
    await store.create(first.metadata, first.initialState);
    await store.create(second.metadata, second.initialState);
    const transaction = vi.spyOn(Dexie.prototype, 'transaction').mockRejectedValue(new DOMException('Storage full', 'QuotaExceededError'));
    await expect(store.appendEvents('first', first.events)).resolves.toBeUndefined();
    transaction.mockRestore();
    expect(store.isPersistent()).toBe(false);
    expect((await store.list()).map(({ id }) => id)).toEqual(['first', 'second']);
    const loaded = (await store.load('first'))!;
    expect(JSON.parse(await exportSession(loaded, { includePhysical: false }).text()).events).toEqual(first.events);
    await store.setSurvey('first', first.survey!);
    expect((await store.load('first'))!.survey).toEqual(first.survey);
  });

  it('returns memory-only rather than hanging on a blocked version upgrade', async () => {
    const raw = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('quiet-hours', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    raw.onversionchange = () => {};
    try {
      store = await openSessionStore();
      expect(store.isPersistent()).toBe(false);
      const fixture = storedFixture();
      await store.create(fixture.metadata, fixture.initialState);
      const loaded = (await store.load(fixture.metadata.id))!;
      expect(JSON.parse(await exportSession(loaded, { includePhysical: false }).text()).session.id).toBe(fixture.metadata.id);
    } finally {
      raw.close();
    }
  });
});

/** What the database itself holds in `secrets`, read without the application. */
async function rawSecrets(): Promise<unknown[]> {
  const opened = Promise.withResolvers<IDBDatabase>();
  const request = indexedDB.open('quiet-hours');
  request.onsuccess = () => opened.resolve(request.result);
  request.onerror = () => opened.reject(request.error);
  const database = await opened.promise;
  try {
    const read = Promise.withResolvers<unknown[]>();
    const query = database.transaction('secrets', 'readonly').objectStore('secrets').getAll();
    query.onsuccess = () => read.resolve(query.result);
    query.onerror = () => read.reject(query.error);
    return await read.promise;
  } finally {
    database.close();
  }
}

describe('the remembered OpenRouter key', () => {
  const KEY = 'unit-storage-key-0123456789abcdef';

  it('is saved in a table of its own, read again once the browser reopens the database, and kept out of sessions, preferences and exports', async () => {
    store = await openSessionStore();
    expect(await readRemoteKey(), 'nothing is remembered before a key was saved').toBeNull();
    expect(await writeRemoteKey(KEY), 'saved on disk').toBe(true);
    store!.close();
    store = await openSessionStore();
    expect(await readRemoteKey()).toBe(KEY);
    expect(await rawSecrets(), 'the database holds exactly this one secret').toEqual([{ name: 'openrouter-key', value: KEY }]);
    const fixture = storedFixture();
    await store!.create(fixture.metadata, fixture.initialState);
    await store!.setSurvey(fixture.metadata.id, fixture.survey!);
    const loaded = (await store!.load(fixture.metadata.id))!;
    expect(JSON.stringify([await readPreferences(), await store!.list(), loaded]), 'preferences and sessions').not.toContain(KEY);
    expect(await exportSession(loaded, { includePhysical: true }).text(), 'export').not.toContain(KEY);
  });

  it('is deleted when forgotten, on disk as well as in this page', async () => {
    store = await openSessionStore();
    await writeRemoteKey(KEY);
    await forgetRemoteKey();
    expect(await readRemoteKey()).toBeNull();
    store!.close();
    store = await openSessionStore();
    expect(await readRemoteKey(), 'nothing is left for the next load to reconnect').toBeNull();
    expect(await rawSecrets()).toEqual([]);
  });

  it('is kept for the page only, and writing says so, when there is no IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined);
    store = await openSessionStore();
    expect(store!.isPersistent()).toBe(false);
    expect(await writeRemoteKey(KEY), 'not saved on disk').toBe(false);
    expect(await readRemoteKey(), 'kept for this page').toBe(KEY);
    await forgetRemoteKey();
    expect(await readRemoteKey()).toBeNull();
  });

  it('is kept for the page only, and writing says so, when the disk refuses the write', async () => {
    store = await openSessionStore();
    const transaction = vi.spyOn(Dexie.prototype, 'transaction').mockRejectedValue(new DOMException('Storage full', 'QuotaExceededError'));
    expect(await writeRemoteKey(KEY), 'the disk refused').toBe(false);
    transaction.mockRestore();
    expect(store!.isPersistent()).toBe(false);
    expect(await readRemoteKey(), 'kept for this page').toBe(KEY);
  });
});
