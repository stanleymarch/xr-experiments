import { describe, expect, it } from 'vitest';
import { DownloadProgressSchema, WorkerEventSchema, WorkerFailureSchema, WorkerMessageSchema } from '../../../src/inference/worker/protocol.js';

/**
 * This file exists to fail at import time: constructing these unions throws when
 * two members share a discriminator value (a real bug caught in the e2e harness —
 * `Duplicate discriminator value "response"`). Loading the module is the test.
 */
describe('worker protocol schemas construct', () => {
  it('builds every union without duplicate discriminator values', () => {
    expect(WorkerMessageSchema).toBeDefined();
    expect(WorkerEventSchema).toBeDefined();
    expect(WorkerFailureSchema).toBeDefined();
    expect(DownloadProgressSchema).toBeDefined();
  });

  it('accepts each message kind and rejects malformed ones', () => {
    expect(WorkerMessageSchema.safeParse({ kind: 'response-ok', id: 1, result: null }).success).toBe(true);
    expect(WorkerMessageSchema.safeParse({ kind: 'response-ok', id: 1, result: { anything: true } }).success).toBe(true);
    expect(WorkerMessageSchema.safeParse({ kind: 'response-error', id: 2, error: { code: 'aborted', message: 'cancelled' } }).success).toBe(true);
    expect(WorkerMessageSchema.safeParse({ kind: 'event', event: { type: 'load-progress', progress: { status: 'progress', file: 'config.json', progress: 50 } } }).success).toBe(true);
    expect(WorkerMessageSchema.safeParse({ kind: 'event', event: { type: 'generation-progress', progress: { generationId: 1, completionTokens: 0, firstTokenMs: null } } }).success).toBe(true);

    // Ids must be positive integers; unknown kinds and unknown error codes are unreadable.
    expect(WorkerMessageSchema.safeParse({ kind: 'response-ok', id: 0, result: null }).success).toBe(false);
    expect(WorkerMessageSchema.safeParse({ kind: 'response', id: 1, ok: true, result: null }).success).toBe(false);
    expect(WorkerMessageSchema.safeParse({ kind: 'response-error', id: 1, error: { code: 'no-such-code', message: 'x' } }).success).toBe(false);
    expect(WorkerMessageSchema.safeParse({ kind: 'event', event: { type: 'load-progress', progress: { status: 'progress', file: 'config.json', progress: 50, extra: 1 } } }).success).toBe(false);
  });

  it('validates download progress including its phase enum', () => {
    expect(DownloadProgressSchema.safeParse({
      path: 'config.json', phase: 'verifying', receivedBytes: 10, size: 10,
      fileIndex: 0, fileCount: 6, cachedBytes: 10, totalBytes: 100,
    }).success).toBe(true);
    expect(DownloadProgressSchema.safeParse({
      path: 'config.json', phase: 'teleporting', receivedBytes: 10, size: 10,
      fileIndex: 0, fileCount: 6, cachedBytes: 10, totalBytes: 100,
    }).success).toBe(false);
  });
});
