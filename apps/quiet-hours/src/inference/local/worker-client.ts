/// <reference lib="es2024.promise" />
/**
 * Typed RPC over a worker port: correlated requests, validated incoming
 * messages and a single notification when the worker is gone.
 */
import type { ChatMessage } from '../../simulation/types.js';
import { WorkerFailureError } from '../worker/failure.js';
import type {
  CacheReport, GenerationOutcome, LoadReport, StartReport, WorkerEvent,
} from '../worker/protocol.js';
import { WorkerMessageSchema } from '../worker/protocol.js';

/** The slice of `Worker` the client relies on; an in-memory port can implement it too. */
export interface WorkerPort {
  postMessage(data: unknown): void;
  terminate(): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void;
}

export type WorkerExitReason = 'terminated' | 'crashed';

/** The worker no longer exists: every request still waiting for it failed. */
export class WorkerClosedError extends Error {
  readonly reason: WorkerExitReason;
  constructor(reason: WorkerExitReason, message: string) {
    super(message);
    this.name = 'WorkerClosedError';
    this.reason = reason;
  }
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export interface WorkerClientHandlers {
  onEvent(event: WorkerEvent): void;
  onExit(exit: { reason: WorkerExitReason; detail: string }): void;
}

export class WorkerClient {
  #pending = new Map<number, Pending>();
  #nextId = 1;
  #closed = false;

  constructor(private readonly port: WorkerPort, private readonly handlers: WorkerClientHandlers) {
    port.addEventListener('message', (event) => {
      if ('data' in event) this.#receive(event.data);
    });
    port.addEventListener('error', (event) => {
      this.#exit('crashed', `The model worker stopped unexpectedly${'message' in event && typeof event.message === 'string' ? `: ${event.message}` : '.'}`);
    });
    port.addEventListener('messageerror', () => {
      this.#rejectAll(new WorkerClosedError('crashed', 'The model worker sent a message that could not be read.'));
    });
  }

  get closed(): boolean { return this.#closed; }

  request(type: 'start', body: { manifest: unknown }): Promise<StartReport>;
  request(type: 'checkCache'): Promise<CacheReport>;
  request(type: 'download'): Promise<CacheReport>;
  request(type: 'load'): Promise<LoadReport>;
  request(type: 'generate', body: { generationId: number; messages: ChatMessage[]; maxNewTokens: number }): Promise<GenerationOutcome>;
  request(type: 'interrupt', body: { generationId: number }): Promise<null>;
  request(type: 'dispose'): Promise<null>;
  request(type: string, body?: Record<string, unknown>): Promise<unknown> {
    if (this.#closed) return Promise.reject(new WorkerClosedError('terminated', 'The model worker is not running.'));
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const id = this.#nextId++;
    this.#pending.set(id, { resolve, reject });
    try {
      this.port.postMessage({ id, type, ...body });
    } catch (error) {
      this.#pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
    return promise;
  }

  /** Stops the worker for good; pending requests fail and `onExit` fires exactly once. */
  terminate(detail: string): void {
    this.#exit('terminated', detail);
    this.port.terminate();
  }

  #exit(reason: WorkerExitReason, detail: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#rejectAll(new WorkerClosedError(reason, detail));
    this.handlers.onExit({ reason, detail });
  }

  #rejectAll(error: Error): void {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of pending) entry.reject(error);
  }

  #receive(data: unknown): void {
    const parsed = WorkerMessageSchema.safeParse(data);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.kind === 'event') {
      this.handlers.onEvent(message.event);
      return;
    }
    const pending = this.#pending.get(message.id);
    if (pending === undefined) return;
    this.#pending.delete(message.id);
    if (message.kind === 'response-ok') pending.resolve(message.result);
    else pending.reject(new WorkerFailureError(message.error.code, message.error.message));
  }
}
