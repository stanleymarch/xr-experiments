import { Dexie } from 'dexie';
import type { Table } from 'dexie';
import { z } from 'zod';
import type { SessionStore, StoredSession } from '../runtime/contracts.js';
import type { Checkpoint, PhysicalSummary, SessionEnvelope, SessionMetadata, SessionSummary, Survey, WorldEvent, WorldState } from '../simulation/types.js';
import { CheckpointSchema, PersistedObservationSchema, PhysicalSummarySchema, SessionMetadataSchema, SurveySchema, WorldEventSchema, WorldStateSchema } from '../simulation/schemas.js';
import { whitelist } from './serialization.js';

export interface UiPreferences {
  language?: 'ru' | 'en';
  volume?: number;
}
const UiPreferencesSchema = z.strictObject({
  language: z.enum(['ru', 'en']).optional(),
  volume: z.number().min(0).max(1).optional(),
});
const PersistedEventSchema = WorldEventSchema.safeExtend({ observation: PersistedObservationSchema.optional() });

type SessionRow = Pick<SessionMetadata, 'id' | 'createdAt' | 'updatedAt' | 'mode' | 'provenance' | 'provider' | 'modelId' | 'label'> & {
  metadata: SessionMetadata;
  initialState: WorldState;
  survey?: Survey;
  physicalSummary?: PhysicalSummary;
};
interface EventRow { sessionId: string; seq: number; event: WorldEvent }
type CheckpointRow = Checkpoint & { sessionId: string };
interface PreferenceRow { key: keyof UiPreferences; value: UiPreferences[keyof UiPreferences] }
/** One named secret; the only one is the OpenRouter key the visitor connected and OpenRouter accepted. */
interface SecretRow { name: string; value: string }
const REMOTE_KEY_NAME = 'openrouter-key';
interface MemorySession {
  row: SessionRow;
  events: Map<number, WorldEvent>;
  checkpoints: Map<number, Checkpoint>;
}

class SessionDatabase extends Dexie {
  sessions: Table<SessionRow, string>;
  events: Table<EventRow, [string, number]>;
  checkpoints: Table<CheckpointRow, [string, number]>;
  preferences: Table<PreferenceRow, string>;
  secrets: Table<SecretRow, string>;

  constructor() {
    super('quiet-hours', { indexedDB: globalThis.indexedDB, IDBKeyRange: globalThis.IDBKeyRange });
    this.version(1).stores({
      sessions: 'id,createdAt,updatedAt,mode,provenance,provider,modelId,label',
      events: '[sessionId+seq],sessionId',
      checkpoints: '[sessionId+seq],sessionId',
      preferences: 'key',
    });
    // A table of its own: no session, preference or export ever reads it.
    this.version(2).stores({ secrets: 'name' });
    this.sessions = this.table('sessions');
    this.events = this.table('events');
    this.checkpoints = this.table('checkpoints');
    this.preferences = this.table('preferences');
    this.secrets = this.table('secrets');
  }
}

function sessionRow(metadata: SessionMetadata, initialState: WorldState): SessionRow {
  const { id, createdAt, updatedAt, mode, provenance, provider, modelId, label } = metadata;
  return { id, createdAt, updatedAt, mode, provenance, provider, modelId, label, metadata, initialState };
}

/** A serialized memory mirror preserves the current session even if a later
 * IndexedDB transaction fails. Only successful database writes remain Saved.
 */
export class BrowserSessionStore implements SessionStore {
  private database: SessionDatabase | null = null;
  private sessions = new Map<string, MemorySession>();
  private preferences: UiPreferences = {};
  private remoteKey: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  async open(): Promise<void> {
    if (!globalThis.indexedDB) return;
    const database = new SessionDatabase();
    let blocked = false;
    const blockedOpening = new Promise<false>((resolve) => {
      database.on('blocked', () => {
        blocked = true;
        database.close();
        resolve(false);
      });
    });
    try {
      const opened = await Promise.race([database.open().then(() => true), blockedOpening]);
      if (!opened || blocked) return;
      const [sessions, events, checkpoints, preferences, secret] = await database.transaction('r', database.tables, () => Promise.all([
        database.sessions.toArray(), database.events.toArray(), database.checkpoints.toArray(), database.preferences.toArray(),
        database.secrets.get(REMOTE_KEY_NAME),
      ]));
      for (const row of sessions) this.sessions.set(row.id, { row, events: new Map(), checkpoints: new Map() });
      for (const row of events) this.sessions.get(row.sessionId)?.events.set(row.seq, row.event);
      for (const { sessionId, ...checkpoint } of checkpoints) this.sessions.get(sessionId)?.checkpoints.set(checkpoint.seq, checkpoint);
      const parsed = UiPreferencesSchema.safeParse(Object.fromEntries(preferences.map(({ key, value }) => [key, value])));
      if (parsed.success) this.preferences = parsed.data;
      this.remoteKey = secret?.value ?? null;
      this.database = database;
      database.on('versionchange', () => this.fallBack());
      database.on('close', () => { if (this.database === database) this.database = null; });
    } catch {
      database.close();
    }
  }

  isPersistent(): boolean { return this.database !== null; }

  private fallBack(): void {
    const database = this.database;
    this.database = null;
    database?.close();
  }

  private schedule<T>(task: () => T | Promise<T>, fallback: T): Promise<T> {
    const result = this.queue.then(task).catch(() => {
      this.fallBack();
      return fallback;
    });
    this.queue = result;
    return result;
  }

  private async persist(write: (database: SessionDatabase) => PromiseLike<unknown>): Promise<void> {
    if (!this.database) return;
    try {
      await write(this.database);
    } catch {
      this.fallBack();
    }
  }

  list(): Promise<SessionSummary[]> {
    return this.schedule(() => [...this.sessions.values()].map(({ row, events, checkpoints }) => {
      let time = row.initialState.simulationTimeMs;
      let acceptedOperations = row.initialState.acceptedOperations;
      for (const event of events.values()) {
        time = Math.max(time, event.simulationTimeMs);
        if (event.status === 'accepted' && !event.derived && event.action !== 'WAIT') acceptedOperations += 1;
      }
      for (const checkpoint of checkpoints.values()) time = Math.max(time, checkpoint.simulationTimeMs);
      const { id, createdAt, updatedAt, mode, provenance, provider, modelId, label } = row;
      return {
        id, createdAt, updatedAt, mode, provenance, provider, modelId, label,
        eventCount: events.size,
        acceptedOperations,
        durationSec: time / 1000,
      };
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)), []);
  }

  create(metadata: SessionMetadata, initialState: WorldState): Promise<void> {
    return this.schedule(async () => {
      const cleanMetadata = SessionMetadataSchema.parse(whitelist(SessionMetadataSchema, metadata));
      const cleanState = WorldStateSchema.parse(whitelist(WorldStateSchema, initialState)) as WorldState;
      if (this.sessions.has(cleanMetadata.id)) return;
      const row = sessionRow(cleanMetadata, cleanState);
      this.sessions.set(row.id, { row, events: new Map(), checkpoints: new Map() });
      await this.persist((database) => database.sessions.add(row));
    }, undefined);
  }

  appendEvents(sessionId: string, events: WorldEvent[]): Promise<void> {
    return this.schedule(async () => {
      const session = this.sessions.get(sessionId);
      if (!session) return;
      const additions = new Map<number, WorldEvent>();
      for (const event of events) {
        if (session.events.has(event.seq) || additions.has(event.seq)) continue;
        const clean = PersistedEventSchema.parse(whitelist(PersistedEventSchema, event)) as WorldEvent;
        additions.set(clean.seq, clean);
      }
      if (!additions.size) return;
      for (const [seq, event] of additions) session.events.set(seq, event);
      await this.persist((database) => database.transaction('rw', database.events, async () => {
        const rows = [...additions].map(([seq, event]) => ({ sessionId, seq, event }));
        const existing = await database.events.bulkGet(rows.map(({ seq }) => [sessionId, seq]));
        const missing = rows.filter((_, index) => !existing[index]);
        if (missing.length) await database.events.bulkAdd(missing);
      }));
    }, undefined);
  }

  addCheckpoint(sessionId: string, checkpoint: Checkpoint): Promise<void> {
    return this.schedule(async () => {
      const session = this.sessions.get(sessionId);
      if (!session) return;
      const clean = CheckpointSchema.parse(whitelist(CheckpointSchema, checkpoint)) as Checkpoint;
      session.checkpoints.set(clean.seq, clean);
      await this.persist((database) => database.checkpoints.put({ sessionId, ...clean }));
    }, undefined);
  }

  updateMetadata(sessionId: string, patch: Partial<SessionMetadata>): Promise<void> {
    return this.schedule(async () => {
      const session = this.sessions.get(sessionId);
      if (!session) return;
      const metadata = SessionMetadataSchema.parse(whitelist(SessionMetadataSchema, { ...session.row.metadata, ...patch, id: sessionId }));
      session.row = { ...session.row, ...sessionRow(metadata, session.row.initialState) };
      if (!metadata.consents.persistPhysical) delete session.row.physicalSummary;
      await this.persist((database) => database.sessions.put(session.row));
    }, undefined);
  }

  setSurvey(sessionId: string, survey: Survey): Promise<void> {
    return this.schedule(async () => {
      const session = this.sessions.get(sessionId);
      if (!session) return;
      session.row.survey = SurveySchema.parse(whitelist(SurveySchema, survey));
      await this.persist((database) => database.sessions.put(session.row));
    }, undefined);
  }

  setPhysicalSummary(sessionId: string, summary: PhysicalSummary): Promise<void> {
    return this.schedule(async () => {
      const session = this.sessions.get(sessionId);
      if (!session?.row.metadata.consents.persistPhysical) return;
      session.row.physicalSummary = PhysicalSummarySchema.parse(whitelist(PhysicalSummarySchema, summary));
      await this.persist((database) => database.sessions.put(session.row));
    }, undefined);
  }

  load(sessionId: string): Promise<StoredSession | null> {
    return this.schedule(() => {
      const session = this.sessions.get(sessionId);
      if (!session) return null;
      const { metadata, initialState, survey, physicalSummary } = session.row;
      return structuredClone({
        metadata, initialState,
        events: [...session.events.values()].sort((a, b) => a.seq - b.seq),
        checkpoints: [...session.checkpoints.values()].sort((a, b) => a.seq - b.seq),
        ...(survey ? { survey } : {}),
        ...(physicalSummary ? { physicalSummary } : {}),
      });
    }, null);
  }

  delete(sessionId: string): Promise<void> {
    return this.schedule(async () => {
      this.sessions.delete(sessionId);
      await this.persist((database) => database.transaction('rw', database.sessions, database.events, database.checkpoints, async () => {
        await database.sessions.delete(sessionId);
        await database.events.where('sessionId').equals(sessionId).delete();
        await database.checkpoints.where('sessionId').equals(sessionId).delete();
      }));
    }, undefined);
  }

  importEnvelope(envelope: SessionEnvelope): Promise<SessionEnvelope> {
    return this.schedule(async () => {
      const imported = structuredClone(envelope);
      const originalId = imported.session.id;
      let copy = 1;
      while (this.sessions.has(imported.session.id)) {
        const suffix = `-copy-${copy++}`;
        imported.session.id = `${originalId.slice(0, 48 - suffix.length)}${suffix}`;
      }
      // Imported archives never authorize running a provider or a clock.
      imported.session.paused = true;
      const row = sessionRow(imported.session, imported.initialState);
      if (imported.survey) row.survey = imported.survey;
      if (imported.physicalSummary && imported.session.consents.persistPhysical) row.physicalSummary = imported.physicalSummary;
      const sessionId = row.id;
      this.sessions.set(sessionId, {
        row,
        events: new Map(imported.events.map((event) => [event.seq, event])),
        checkpoints: new Map(imported.checkpoints.map((checkpoint) => [checkpoint.seq, checkpoint])),
      });
      await this.persist((database) => database.transaction('rw', database.sessions, database.events, database.checkpoints, async () => {
        await database.sessions.add(row);
        if (imported.events.length) await database.events.bulkAdd(imported.events.map((event) => ({ sessionId, seq: event.seq, event })));
        if (imported.checkpoints.length) await database.checkpoints.bulkAdd(imported.checkpoints.map((checkpoint) => ({ sessionId, ...checkpoint })));
      }));
      return imported;
    }, envelope);
  }

  readPreferences(): Promise<UiPreferences> {
    return this.schedule(() => ({ ...this.preferences }), {});
  }

  writePreferences(patch: UiPreferences): Promise<void> {
    return this.schedule(async () => {
      const clean = UiPreferencesSchema.parse(whitelist(UiPreferencesSchema, patch));
      this.preferences = { ...this.preferences, ...clean };
      const rows = Object.entries(clean).map(([key, value]) => ({ key: key as keyof UiPreferences, value }));
      if (rows.length) await this.persist((database) => database.preferences.bulkPut(rows));
    }, undefined);
  }

  /** The OpenRouter key this browser was asked to remember; null when none is. */
  readRemoteKey(): Promise<string | null> {
    return this.schedule(() => this.remoteKey, null);
  }

  /** Remembers the key; false when it could only be kept for this page. */
  writeRemoteKey(key: string): Promise<boolean> {
    return this.schedule(async () => {
      this.remoteKey = key;
      await this.persist((database) => database.transaction('rw', database.secrets, () => database.secrets.put({ name: REMOTE_KEY_NAME, value: key })));
      return this.isPersistent();
    }, false);
  }

  forgetRemoteKey(): Promise<void> {
    return this.schedule(async () => {
      this.remoteKey = null;
      await this.persist((database) => database.transaction('rw', database.secrets, () => database.secrets.delete(REMOTE_KEY_NAME)));
    }, undefined);
  }

  close(): void { this.fallBack(); }
}
