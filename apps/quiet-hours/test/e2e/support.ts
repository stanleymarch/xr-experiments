/**
 * Shared foundation of the QUIET//HOURS end-to-end suite.
 *
 * Every spec imports `test` from here. One automatic fixture observes the
 * whole browser context for the lifetime of a test:
 *
 * - `observed.requests`: every request (page and dedicated workers), with its
 *   response, its failure and the stub that answered it, plus a way to
 *   install stubs.
 * - `observed.browserLog`: console messages and uncaught exceptions.
 *
 * The fixture also batches animation frames (see `batchAnimationFrames`).
 *
 * When a test ends, the suite fails it if the page produced a critical
 * problem: an uncaught exception, a console error, or a local asset under the
 * publish prefix that answered with 4xx/5xx or with HTML instead of the
 * requested script, JSON, WASM, font or model. Browser-generated
 * "Failed to load resource" messages about requests a test stub answered
 * itself are the test's own doing and are not counted.
 */
import { expect, test as base } from '@playwright/test';
import type { BrowserContext, ConsoleMessage, Request, Response, Route } from '@playwright/test';

export interface RecordedRequest {
  readonly request: Request;
  /** Wall-clock time (ms) at which the test first saw the request. */
  readonly at: number;
  response: Response | null;
  failure: string | null;
}

/**
 * Answers a stubbed request itself. Returning 'continue' lets the request
 * through to the network without counting it as stubbed.
 */
export type StubHandler = (route: Route) => Promise<'continue' | void> | 'continue' | void;

export interface ResponseFacts {
  status: number | null;
  contentType: string | null;
}

export interface BrowserLog {
  console: ConsoleMessage[];
  /** Messages of uncaught exceptions and unhandled rejections. */
  uncaught: string[];
}

/** Passively records every request of the browser context, workers included. */
export class RequestRecorder {
  private readonly context: BrowserContext;
  private readonly entries = new Map<Request, RecordedRequest>();
  /** URLs answered by a test stub; their browser-level console errors are not app problems. */
  private readonly stubbedUrls = new Set<string>();

  constructor(context: BrowserContext) {
    this.context = context;
    context.on('request', (request) => {
      if (!this.entries.has(request)) this.entries.set(request, { request, at: Date.now(), response: null, failure: null });
    });
    context.on('response', (response) => {
      const entry = this.entries.get(response.request());
      if (entry) entry.response = response;
    });
    context.on('requestfinished', (request) => {
      const entry = this.entries.get(request);
      // The 'response' event usually set it first; a late read fills what it can.
      if (entry && entry.response === null) void request.response().then((response) => {
        if (response !== null) entry.response = response;
      });
    });
    context.on('requestfailed', (request) => {
      const entry = this.entries.get(request);
      if (entry) entry.failure = request.failure()?.errorText ?? 'failed';
    });
  }

  all(): RecordedRequest[] {
    return [...this.entries.values()];
  }

  /** Requests whose URL contains `url` or matches `url`. */
  to(url: string | RegExp): RecordedRequest[] {
    return this.all().filter((entry) => (typeof url === 'string' ? entry.request.url().includes(url) : url.test(entry.request.url())));
  }

  /** Final response of a recorded request. A failed request has none; an in-flight one is waited for. */
  async factsOf(entry: RecordedRequest, timeout = 5_000): Promise<ResponseFacts> {
    let response = entry.response;
    if (response === null && entry.failure === null) {
      const expired = Promise.withResolvers<void>();
      const timer = setTimeout(expired.resolve, timeout);
      try {
        response = await Promise.race([entry.request.response(), expired.promise.then((): null => null)]);
      } finally {
        clearTimeout(timer);
      }
    }
    return {
      status: response === null ? null : response.status(),
      contentType: response === null ? null : response.headers()['content-type'] ?? null,
    };
  }

  /**
   * Answer matching requests from the test instead of the network. Every
   * answered request is recorded as stubbed.
   */
  async stub(pattern: RegExp | string, handler: StubHandler): Promise<void> {
    await this.context.route(pattern, async (route) => {
      if ((await handler(route)) === 'continue') return route.continue();
      this.stubbedUrls.add(route.request().url());
    });
  }

  wasStubbed(url: string): boolean {
    return this.stubbedUrls.has(url);
  }
}

const RESOURCE_ERROR = /^Failed to load resource\b/u;

async function criticalProblems(browserLog: BrowserLog, requests: RequestRecorder, baseUrl: string): Promise<string[]> {
  const problems: string[] = [];
  for (const message of browserLog.uncaught) problems.push(`uncaught exception: ${message}`);
  for (const message of browserLog.console) {
    if (message.type() !== 'error') continue;
    const text = message.text();
    // Chromium also reports a failed load in the console. An error status or an
    // abort coming from a test stub is the test's own doing; ERR_ABORTED is a
    // request the app cancelled on purpose (pause, exit).
    if (RESOURCE_ERROR.test(text)) {
      const url = message.location().url;
      if (url && requests.wasStubbed(url)) continue;
      if (/ERR_ABORTED/u.test(text)) continue;
    }
    problems.push(`console error: ${text} (${message.location().url}:${message.location().lineNumber})`);
  }
  for (const entry of requests.all()) {
    const url = entry.request.url();
    if (!url.startsWith(baseUrl) || requests.wasStubbed(url)) continue;
    const facts = await requests.factsOf(entry);
    if (facts.status === null) {
      if (entry.failure !== null && !/ERR_ABORTED/u.test(entry.failure)) problems.push(`request failed: ${entry.request.method()} ${url} (${entry.failure})`);
      continue;
    }
    if (facts.status >= 400) problems.push(`HTTP ${facts.status}: ${entry.request.method()} ${url}`);
    if (entry.request.resourceType() !== 'document' && facts.contentType !== null && /text\/html/iu.test(facts.contentType)) {
      problems.push(`HTML instead of ${entry.request.resourceType()}: ${entry.request.method()} ${url}`);
    }
  }
  return problems;
}

/** One batch of animation frames per this many milliseconds. */
const FRAME_INTERVAL_MS = 800;

/**
 * Delivers animation frames in batches at a fixed cadence. The suite checks
 * the interface, the controller and the network, not how fast a machine
 * rasterises the room: without a GPU one software-rendered frame takes about a
 * second and starves input. Clocks, timers and Playwright's own frame checks
 * are untouched; each batch still runs every registered callback, in order.
 */
function batchAnimationFrames({ interval }: { interval: number }): void {
  const native = window.requestAnimationFrame.bind(window);
  const waiting = new Map<number, FrameRequestCallback>();
  let next = 1;
  let last = -Infinity;
  let scheduled = false;
  const pump = (time: number): void => {
    scheduled = false;
    if (waiting.size === 0) return;
    if (time - last >= interval) {
      last = time;
      const due = [...waiting.values()];
      waiting.clear();
      // A failing callback is reported, as the browser would, without starving the others.
      for (const callback of due) {
        try {
          callback(time);
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    }
    if (waiting.size > 0 && !scheduled) {
      scheduled = true;
      native(pump);
    }
  };
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    const handle = next++;
    waiting.set(handle, callback);
    if (!scheduled) {
      scheduled = true;
      native(pump);
    }
    return handle;
  };
  window.cancelAnimationFrame = (handle: number): void => {
    waiting.delete(handle);
  };
}

export interface Observed {
  /** Every network request seen in this test's browser context. */
  requests: RequestRecorder;
  browserLog: BrowserLog;
}

export interface Support {
  observed: Observed;
}

export const test = base.extend<Support>({
  observed: [
    async ({ context, baseURL }, use) => {
      await context.addInitScript(batchAnimationFrames, { interval: FRAME_INTERVAL_MS });
      const observed: Observed = { requests: new RequestRecorder(context), browserLog: { console: [], uncaught: [] } };
      context.on('console', (message) => observed.browserLog.console.push(message));
      context.on('weberror', (error) => observed.browserLog.uncaught.push(error.error().message));
      await use(observed);
      const problems = await criticalProblems(observed.browserLog, observed.requests, baseURL ?? '');
      expect(problems, 'critical console, page or local-asset problems').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
