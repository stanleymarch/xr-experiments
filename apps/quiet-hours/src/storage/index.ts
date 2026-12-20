import type { ImportFailure, SessionStore } from '../runtime/contracts.js';
import type { SessionEnvelope } from '../simulation/types.js';
import { LIMITS } from '../simulation/types.js';
import { validateEnvelope } from '../simulation/replay.js';
import { SessionEnvelopeSchema } from '../simulation/schemas.js';
import { MAX_SESSION_BYTES } from './serialization.js';
import { BrowserSessionStore } from './store.js';
import type { UiPreferences } from './store.js';

export { exportSession } from './serialization.js';
export type { UiPreferences } from './store.js';

let opening: Promise<BrowserSessionStore> | null = null;

async function getStore(): Promise<BrowserSessionStore> {
  if (!opening) {
    const store = new BrowserSessionStore();
    const close = store.close.bind(store);
    store.close = () => {
      close();
      opening = null;
    };
    opening = store.open().catch(() => undefined).then(() => store);
  }
  return opening;
}

export async function openSessionStore(): Promise<SessionStore> {
  return getStore();
}

export async function readPreferences(): Promise<UiPreferences> {
  return (await getStore()).readPreferences();
}

export async function writePreferences(patch: UiPreferences): Promise<void> {
  await (await getStore()).writePreferences(patch);
}

/** The OpenRouter key this browser was asked to remember; null when none is. */
export async function readRemoteKey(): Promise<string | null> {
  return (await getStore()).readRemoteKey();
}

/** Remembers the OpenRouter key in this browser; false when it could only be kept for this page. */
export async function writeRemoteKey(key: string): Promise<boolean> {
  return (await getStore()).writeRemoteKey(key);
}

export async function forgetRemoteKey(): Promise<void> {
  await (await getStore()).forgetRemoteKey();
}

type ImportSessionResult = { ok: true; envelope: SessionEnvelope } | { ok: false; failure: ImportFailure; detail: string };

export async function importSession(data: string | Blob, expectedLayoutVersion: number): Promise<ImportSessionResult> {
  const size = typeof data === 'string' ? new Blob([data]).size : data.size;
  if (size > MAX_SESSION_BYTES) return { ok: false, failure: 'too-large', detail: 'Session exceeds 10 MiB.' };
  let input: unknown;
  try {
    input = JSON.parse(typeof data === 'string' ? data : await data.text());
  } catch {
    return { ok: false, failure: 'invalid-json', detail: 'Session is not complete JSON.' };
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, failure: 'invalid', detail: 'Session must be an object.' };
  }
  const header = input as Record<string, unknown>;
  if (header.format !== 'quiet-hours/session' || header.version !== 1) {
    return { ok: false, failure: 'unsupported-version', detail: 'Unsupported session format or version.' };
  }
  if (Array.isArray(header.events) && header.events.length > LIMITS.maxEvents) {
    return { ok: false, failure: 'too-many-events', detail: 'Session exceeds 10000 events.' };
  }
  const parsed = SessionEnvelopeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, failure: 'invalid', detail: parsed.error.issues[0]?.message ?? 'Invalid session envelope.' };
  const validation = validateEnvelope(parsed.data, expectedLayoutVersion);
  if (!validation.ok) return validation;
  const envelope = await (await getStore()).importEnvelope(parsed.data as SessionEnvelope);
  return { ok: true, envelope };
}
