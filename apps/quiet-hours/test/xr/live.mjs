#!/usr/bin/env node
/**
 * Live OpenRouter session inside the managed immersive-vr runtime (IWER):
 * the free router through the app's real start screen, cohabitation and the
 * human's own light change through world-space controls, the revisions the
 * service returns, and the exported session.
 *
 *   QUIET_HOURS_LIVE_KEY=… node test/xr/live.mjs
 *
 * The key lives in this process and in the runner's environment only; it is
 * typed into the app's password field and cleared there on connection. Reports
 * go to artifacts/live and never contain it. Actions inside XR are the same
 * device-bridge gestures as test/xr/run.mjs; state is read by short steps.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '..', '..');
const out = resolve(workspace, 'artifacts', 'live');
const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
if (!process.env.QUIET_HOURS_LIVE_KEY) {
  console.error('QUIET_HOURS_LIVE_KEY is not set: nothing was sent.');
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const cli = (...args) => spawnSync(process.execPath, [resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'), ...args],
  { cwd: workspace, encoding: 'utf8', timeout: 120_000 });
const call = (...args) => {
  const result = cli(...args);
  try { return JSON.parse(result.stdout); } catch { return { ok: false, error: { message: (result.stdout || result.stderr).slice(0, 500) } }; }
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const xr = (method, params) => call('xr', method, '--input-json', JSON.stringify(params));
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 260)}` : ''}`);
};
const runStep = (name, env = {}) => {
  const result = cli('browser', 'run', resolve(here, 'steps', name), '--workspace', workspace, '--timeout', '60000');
  if (!result.ok && result.error) return { error: result.error.message };
  try {
    const parsed = JSON.parse(result.stdout);
    return parsed.ok ? parsed.data.result : { error: parsed.error?.message ?? 'step failed' };
  } catch { return { error: (result.stdout || result.stderr).slice(0, 400) }; }
};
/** The runner inherits this process' environment; the export name is passed the same way. */
const runStepWith = (name, extraEnv) => {
  const previous = { ...process.env, ...extraEnv };
  const result = spawnSync(process.execPath, [resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'), 'browser', 'run',
    resolve(here, 'steps', name), '--workspace', workspace, '--timeout', '60000'], { cwd: workspace, encoding: 'utf8', timeout: 120_000, env: previous });
  try {
    const parsed = JSON.parse(result.stdout);
    return parsed.ok ? parsed.data.result : { error: parsed.error?.message ?? 'step failed' };
  } catch { return { error: (result.stdout || result.stderr).slice(0, 400) }; }
};
const target = (name) => call('xr', 'list-targets').data?.result?.targets?.find((entry) => entry.name === name)?.position;
const press = async (name, moveToDistance) => {
  const position = target(name);
  if (!position) return false;
  const look = xr('look-at', { device: 'controller-right', target: position, ...(moveToDistance ? { moveToDistance } : {}) });
  await sleep(1200);
  const select = xr('select', { device: 'controller-right', duration: 0.25 });
  return look.ok === true && select.ok === true;
};
const session = () => { const r = call('xr', 'status'); return r.ok ? r.data.result : { error: r.error?.message }; };

// 1. readiness and a fresh page
let ready = false;
for (let index = 0; index < 20 && !ready; index += 1) {
  const status = call('dev', 'status');
  ready = status.ok && status.data.state.browserCommandReady === true;
  if (!ready) {
    spawnSync(process.execPath, [resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'), 'runtime', 'wait', '--input-json', '{"timeoutMs":25000}'],
      { cwd: workspace, encoding: 'utf8', timeout: 60_000 });
  }
}
check('managed browser command-ready', ready);
if (!ready) process.exit(1);
call('browser', 'reload');
spawnSync(process.execPath, [resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'), 'runtime', 'wait', '--input-json', '{"timeoutMs":25000}'],
  { cwd: workspace, encoding: 'utf8', timeout: 60_000 });

// 2. a live REMOTE session through the real start screen
const start = runStep('start-remote.mjs');
check('live remote session started on the free router', start.started === true && start.selectedModel === 'openrouter/free', start);
if (start.started !== true) process.exit(1);
check('the key field is cleared after connection', start.keyFieldCleared === true);

// 3. enter XR
check('enter step', runStep('enter.mjs').clicked === '#enter-vr');
const during = session();
check('immersive-vr session active', during.sessionActive === true && during.sessionMode === 'immersive-vr', during.sessionMode);

// 4. cohabitation from the world panel
const cohabited = await press('cohabitation-button', 1.0);
await sleep(3000);
let lab = runStep('lab.mjs');
check('cohabitation started from the world panel', cohabited && Array.isArray(lab?.state?.world?.agents) && lab.state.world.agents.length >= 2,
  { cohabited, agents: lab?.state?.world?.agents?.map((agent) => agent.actorId) });

// 5. the service's revisions arrive for both inhabitants
const accepted = (record) => (record?.decisions ?? []).filter((decision) => decision.status === 'accepted');
let waited = 0;
while (new Set(accepted(lab).map((decision) => decision.actorId)).size < 2 && waited < 180_000) {
  await sleep(12_000); waited += 12_000;
  lab = runStep('lab.mjs');
}
const firstActors = [...new Set(accepted(lab).map((decision) => decision.actorId))];
check('both inhabitants received an applicable revision from the service', firstActors.length >= 2, { actors: firstActors, waitedMs: waited });
const provider = lab?.provider ?? null;
check('the LAB names the model that answered', typeof provider?.actualModel === 'string' && provider.actualModel.length > 0, provider?.actualModel);

// 6. the human changes the shared light from inside XR
const beforeIntervention = lab?.state?.session?.simulationTimeMs ?? null;
const decisionsBefore = (lab?.decisions ?? []).length;
xr('set-transform', { device: 'controller-right', position: { x: 0.1, y: 1.3, z: 0 } });
await sleep(600);
const lampBefore = runStep('signals.mjs').lamp;
const pressed = await press('control:light_switch');
await sleep(1800);
const lampAfter = runStep('signals.mjs').lamp;
check('the human switched the shared ceiling light by ray', pressed && lampBefore !== null && lampAfter !== null && Math.abs(lampAfter - lampBefore) > 3,
  { pressed, before: lampBefore, after: lampAfter });

// 7. a revision follows the intervention (the salient wake-up)
let after = null;
waited = 0;
while (after === null && waited < 150_000) {
  await sleep(12_000); waited += 12_000;
  lab = runStep('lab.mjs');
  after = (lab?.decisions ?? []).find((decision) => decision.simulationTimeMs > (beforeIntervention ?? Infinity)) ?? null;
}
check('a cognitive revision followed the human intervention', after !== null, after ? { actorId: after.actorId, status: after.status, modelId: after.modelId, inferenceMs: after.inferenceMs } : { waitedMs: waited });

// 8. let the session run a little longer, then leave the headset
const deadline = Date.now() + 90_000;
while (Date.now() < deadline && (lab?.decisions ?? []).length < Math.max(decisionsBefore + 5, 6)) {
  await sleep(12_000);
  lab = runStep('lab.mjs');
}
const shot = call('browser', 'screenshot', '--output-file', resolve(out, `xr-live-${stamp}.png`));
check('in-XR screenshot of the live session', shot.ok === true);
await xr('set-transform', { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
const exitPosition = target('exit-button');
if (exitPosition) {
  const look = xr('look-at', { device: 'controller-right', target: exitPosition, moveToDistance: 1.2 });
  await sleep(1200);
  const select = look.ok ? xr('select', { device: 'controller-right', duration: 0.25 }) : look;
  check('ray select on exit control', select.ok === true, select.error?.message);
}
await sleep(3000);
const ended = session();
check('no session after', ended.sessionActive === false);

// 9. the exported session is the recording of this run
const exportName = `session-xr-${stamp}.json`;
const exported = runStepWith('export.mjs', { QH_EXPORT_NAME: exportName });
check('session exported through the app', exported?.format === 'quiet-hours/session' && exported.events > 0, exported?.error ?? { events: exported.events });

// 10. report (never the key)
const decisions = lab?.decisions ?? [];
const report = {
  at: new Date().toISOString(),
  route: start.selectedModel,
  routedModels: [...new Set(decisions.map((decision) => decision.modelId).filter(Boolean))],
  provider,
  decisions,
  behaviour: lab?.behaviour ?? null,
  metrics: lab?.metrics ?? null,
  scheduler: lab?.scheduler ?? null,
  humanIntervention: { atSimulationMs: beforeIntervention, lampBefore, lampAfter, revisionAfter: after },
  session: exported?.session ?? null,
  exported: exported?.path ?? null,
  screenshot: resolve(out, `xr-live-${stamp}.png`),
};
const text = JSON.stringify(report, null, 2);
if (text.includes(process.env.QUIET_HOURS_LIVE_KEY)) throw new Error('Refusing to write a report that contains the credential.');
writeFileSync(resolve(out, `xr-live-report-${stamp}.json`), `${text}\n`);
const failed = results.filter((result) => !result.pass);
console.log(failed.length === 0 ? `LIVE XR PASS (${results.length} checks)` : `LIVE XR FAIL (${failed.length}/${results.length})`);
process.exit(failed.length === 0 ? 0 : 1);
