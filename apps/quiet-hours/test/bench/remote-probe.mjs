#!/usr/bin/env node
/**
 * Live probe of OpenRouter's free routes through the production provider: the
 * same catalog check, zero-price guards, schema negotiation and single bounded
 * repair the app performs. Its report says which free routes answer with
 * applicable cognitive revisions today, with what latency, and which model the
 * free router actually picked. It says nothing about browser CORS or the
 * running experience; the browser live check covers those.
 *
 *   QUIET_HOURS_LIVE_KEY=… node test/bench/remote-probe.mjs \
 *     [--models openrouter/free,a/model:free|all] [--cases all|triage|id,…] [--out name]
 *
 * The key exists only in this process and travels only in the Authorization
 * header to openrouter.ai. It is never written to a report or the console; a
 * report that would contain it is refused.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { buildCase, loadSimulation, selectCases } from './cases.mjs';

const COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
/** Probe attempts of one route never exceed the app's largest session cap. */
const CAP = 50;

const parseArgs = (argv) => {
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (!argv[index].startsWith('--')) continue;
    const [name, inline] = argv[index].slice(2).split('=');
    if (inline !== undefined) out[name] = inline;
    else if (argv[index + 1] !== undefined && !argv[index + 1].startsWith('--')) out[name] = argv[++index];
    else out[name] = 'true';
  }
  return out;
};

const key = process.env.QUIET_HOURS_LIVE_KEY ?? '';
if (!key) {
  console.error('QUIET_HOURS_LIVE_KEY is not set: nothing was sent.');
  process.exit(2);
}
const args = parseArgs(process.argv.slice(2));
const cases = selectCases(args.cases ?? 'all');
/** Answer tokens of one revision; a reasoning cap, when given, is added to it by the provider. */
const maxNewTokens = Number(args['max-tokens'] ?? 384);
const reasoning = args['reasoning-effort'] !== undefined || args['reasoning-tokens'] !== undefined
  ? { ...(args['reasoning-effort'] !== undefined ? { effort: args['reasoning-effort'] } : {}),
    ...(args['reasoning-tokens'] !== undefined ? { maxTokens: Number(args['reasoning-tokens']) } : {}) }
  : undefined;
const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const slug = (id) => id.replace(/[^A-Za-z0-9.-]+/gu, '_');

// The provider reads only the transport-level facts of a completion. The probe
// also keeps what the route answered, for the cases the host has to repair.
let lastCompletion = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await realFetch(input, init);
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  if (url === COMPLETIONS_URL) {
    lastCompletion = { http: response.status, retryAfter: response.headers.get('retry-after') };
    const raw = await response.clone().text().catch(() => '');
    let body = null;
    try { body = JSON.parse(raw); } catch { body = null; }
    const choice = body?.choices?.[0];
    const message = choice?.message ?? {};
    lastCompletion = {
      http: response.status,
      retryAfter: response.headers.get('retry-after'),
      model: typeof body?.model === 'string' ? body.model : null,
      content: typeof message.content === 'string' ? message.content : null,
      contentType: message.content === undefined ? 'absent' : typeof message.content,
      reasoningChars: typeof message.reasoning === 'string' ? message.reasoning.length : 0,
      finishReason: choice?.finish_reason ?? null,
      nativeFinishReason: choice?.native_finish_reason ?? null,
      usage: body?.usage ? { promptTokens: body.usage.prompt_tokens ?? null, completionTokens: body.usage.completion_tokens ?? null, cost: body.usage.cost ?? null } : null,
      error: body?.error ? JSON.stringify(body.error).slice(0, 400) : null,
      // The first part of the body, for responses whose shape the provider refuses.
      rawBody: raw.slice(0, 1500),
    };
  }
  return response;
};
const settle = () => new Promise((done) => setTimeout(done, 100));

const server = await createServer({
  configFile: false,
  root,
  server: { middlewareMode: true },
  // Only the simulation, prompt and provider modules are loaded; the app entry needs its IWSDK virtual module.
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
  logLevel: 'error',
});

const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const percentile = (values, share) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
};
const round = (value) => (value === null ? null : Math.round(value));

try {
  const simulation = await loadSimulation(server);
  const { OpenRouterProvider } = await server.ssrLoadModule('/src/inference/remote/openrouter-provider.ts');
  const { RemoteCatalog, FREE_ROUTER_ID } = await server.ssrLoadModule('/src/inference/remote/catalog.ts');
  const { buildMessages, estimateTokens } = await server.ssrLoadModule('/src/agents/prompt.ts');
  const { parseRevision } = await server.ssrLoadModule('/src/agents/cognition/parse.ts');
  const { LIMITS } = await server.ssrLoadModule('/src/simulation/types.ts');
  const catalog = new RemoteCatalog();
  const offered = await catalog.refresh();
  const wanted = args.models ?? 'all';
  const routes = wanted === 'all' ? offered : wanted.split(',').map((id) => id.trim()).filter(Boolean).map((id) => {
    const route = offered.find((entry) => entry.id === id);
    if (!route) throw new Error(`"${id}" is not in the current zero-price text catalog.`);
    return route;
  });

  const RESUME_LIMIT = 2;
  const RESUME_WAIT_MS = 20_000;
  /**
   * One generation through the production provider. A rate limit is handled
   * the way the person at the screen would: wait for Retry-After, resume
   * explicitly, ask again. A refusal is recorded, never thrown.
   */
  const attempt = async (provider, messages) => {
    const turns = [];
    for (let round = 0; round <= RESUME_LIMIT; round += 1) {
      lastCompletion = null;
      const started = performance.now();
      let outcome;
      try {
        const result = await provider.generate({ messages, maxNewTokens });
        outcome = { refused: null, text: result.text, usage: result.usage ?? null, finishReason: result.finishReason ?? null };
      } catch (error) {
        outcome = { refused: `${error.code ?? 'error'}: ${error.message}`, text: null, usage: null, finishReason: null };
      }
      await settle();
      const http = lastCompletion ?? {};
      turns.push({
        ...outcome,
        ms: Math.round(performance.now() - started),
        http: http.http ?? null,
        routedModel: http.model ?? null,
        reasoningChars: http.reasoningChars ?? 0,
        nativeFinishReason: http.nativeFinishReason ?? null,
        retryAfter: http.retryAfter ?? null,
        contentType: http.contentType ?? null,
        rawBody: http.http === 200 && outcome.refused !== null ? http.rawBody ?? null : null,
        httpError: http.error ?? null,
        rawExcerpt: (outcome.text ?? http.content ?? '').slice(0, 700),
      });
      const status = provider.getStatus();
      if (!(outcome.refused ?? '').startsWith('rate-limited') || status.state !== 'paused' || round === RESUME_LIMIT) break;
      const wait = Math.min(RESUME_WAIT_MS, Math.max(0, (status.retryAtMs ?? Date.now()) - Date.now()) + 300);
      await new Promise((done) => setTimeout(done, wait));
      try { provider.resume(); } catch (error) { turns.push({ refused: `resume: ${error.message}` }); break; }
    }
    return { ...turns[turns.length - 1], rateLimitedTurns: turns.length - 1, turns };
  };
  /** The host's two gates: schema, then the current world. */
  const evaluate = (state, actorId, text) => {
    const parsed = parseRevision(text, false);
    if (!parsed.ok) return { valid: false, gate: 'schema', error: parsed.error, revision: null };
    const world = simulation.applyRevision(state, actorId, parsed.revision, { mode: 'C', layer: 'cognitive' });
    if (world.status !== 'accepted') return { valid: false, gate: 'world', error: `${world.reasonCode ?? 'rejected'}: ${world.reasonDetail ?? ''}`, revision: parsed.revision };
    return { valid: true, gate: 'world', error: null, revision: parsed.revision };
  };

  const summary = [];
  for (const route of routes) {
    let used = 0;
    const provider = new OpenRouterProvider({
      sessionId: `probe:${route.id}:${stamp}`, modelId: route.id, apiKey: key, catalog,
      allowFallbacks: args.fallbacks === 'true', reasoning,
      getAttemptsUsed: () => used, setAttemptsUsed: (value) => { used = value; }, getSessionCap: () => CAP,
    });
    const record = {
      route: route.id, name: route.name, structuredOutputs: route.structuredOutputs, responseFormat: route.responseFormat,
      maxNewTokens, reasoning: reasoning ?? null, allowFallbacks: args.fallbacks === 'true', startedAt: new Date().toISOString(), cases: [],
    };
    try {
      await provider.initialize();
      const status = provider.getStatus();
      record.keyCheck = { state: status.state, accountFreeRemaining: status.accountFreeRemaining, lockHeld: status.lockHeld };
    } catch (error) {
      record.initializeError = `${error.code ?? 'error'}: ${error.message}`;
    }
    if (record.initializeError === undefined) {
      for (const definition of cases) {
        const { state, actorId, observation } = buildCase(simulation, definition);
        const messages = buildMessages(observation, { reduced: false });
        const entry = { id: definition.id, actorId, promptTokensEstimate: estimateTokens(messages) };
        const first = await attempt(provider, messages);
        const text = first.text ?? lastCompletion?.content;
        const verdict = text !== undefined && text !== null ? evaluate(state, actorId, text) : { valid: false, gate: 'transport', error: first.refused ?? first.httpError ?? 'no completion', revision: null };
        entry.first = { ...first, ...verdict, revision: verdict.revision };
        if (verdict.valid) {
          entry.repair = null;
          entry.valid = true;
        } else if (first.refused !== null && first.text === null && text == null) {
          // Nothing to repair from: a transport refusal is final for this case.
          entry.repair = null;
          entry.valid = false;
        } else {
          const repair = await attempt(provider, buildMessages(observation, { reduced: false, repair: { raw: text ?? '', error: verdict.error } }));
          const repairText = repair.text ?? lastCompletion?.content;
          const repaired = repairText !== undefined && repairText !== null ? evaluate(state, actorId, repairText) : { valid: false, gate: 'transport', error: repair.refused ?? repair.httpError ?? 'no completion', revision: null };
          entry.repair = { ...repair, ...repaired, revision: repaired.revision };
          entry.valid = repaired.valid;
        }
        record.cases.push(entry);
        console.log(`${route.id.padEnd(44)} ${definition.id.padEnd(28)} ${entry.valid ? 'valid' : 'INVALID'}${entry.repair ? ' (after repair)' : ''}  ${first.ms} ms${first.routedModel && first.routedModel !== route.id ? `  via ${first.routedModel}` : ''}${entry.valid ? '' : `  [${entry.first.gate}: ${(entry.repair ?? entry.first).error}]`}`);
      }
      await provider.dispose();
    }
    const latencies = record.cases.flatMap((entry) => [entry.first, ...(entry.repair ? [entry.repair] : [])]).map((turn) => turn.ms);
    const refusals = record.cases.flatMap((entry) => [entry.first, entry.repair]).filter((turn) => turn && turn.refused !== null);
    record.summary = {
      cases: record.cases.length,
      validFirstAttempt: record.cases.filter((entry) => entry.first.valid).length,
      validAfterRepair: record.cases.filter((entry) => entry.valid).length,
      schemaFailures: record.cases.filter((entry) => entry.first.gate === 'schema').length,
      worldRejections: record.cases.filter((entry) => entry.first.gate === 'world').length,
      transportRefusals: refusals.length,
      refusalKinds: [...new Set(refusals.map((turn) => turn.refused.split(':')[0]))],
      medianMs: round(median(latencies)), p95Ms: round(percentile(latencies, 0.95)),
      truncated: record.cases.filter((entry) => (entry.repair ?? entry.first).finishReason === 'length').length,
      attemptsUsed: used,
      rateLimitedTurns: record.cases.reduce((total, entry) => total + entry.first.rateLimitedTurns + (entry.repair?.rateLimitedTurns ?? 0), 0),
      routedModels: [...new Set(record.cases.flatMap((entry) => [entry.first.routedModel, entry.repair?.routedModel]).filter(Boolean))],
      promptTokensMedian: round(median(record.cases.map((entry) => entry.first.usage?.promptTokens).filter(Number.isFinite))),
      completionTokensMedian: round(median(record.cases.flatMap((entry) => [entry.first.usage?.completionTokens, entry.repair?.usage?.completionTokens]).filter(Number.isFinite))),
    };
    summary.push({ route: record.route, ...record.summary, initializeError: record.initializeError });
    const report = JSON.stringify(record, null, 2);
    if (report.includes(key)) throw new Error('Refusing to write a report that contains the credential.');
    mkdirSync(resolve(root, 'artifacts/bench'), { recursive: true });
    writeFileSync(resolve(root, 'artifacts/bench', `remote-probe-${slug(route.id)}-${stamp}.json`), `${report}\n`);
    console.log(`  → ${record.route}: ${record.summary.validAfterRepair}/${record.summary.cases} applicable (first attempt ${record.summary.validFirstAttempt}), median ${record.summary.medianMs} ms, p95 ${record.summary.p95Ms} ms, routed: ${record.summary.routedModels.join(', ') || '-'}`);
  }
  const overview = JSON.stringify({ startedAt: stamp, cases: cases.map((definition) => definition.id), defaultRoute: FREE_ROUTER_ID, routes: summary }, null, 2);
  if (overview.includes(key)) throw new Error('Refusing to write a summary that contains the credential.');
  const outName = args.out ?? `remote-probe-summary-${stamp}.json`;
  writeFileSync(resolve(root, 'artifacts/bench', outName), `${overview}\n`);
  console.log(`\nwrote artifacts/bench/${outName}`);
} finally {
  await server.close();
}
