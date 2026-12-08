#!/usr/bin/env node
/**
 * XR test orchestrator for the managed IWSDK browser session started by
 * `npx @iwsdk/cli dev up --allow-browser-automation --ai-mode agent`.
 *
 * Flow (verified against the 1.2.0 managed runtime):
 *  1. wait until the managed browser reports browserCommandReady;
 *  2. `xr status` must report no session (world.xr.offer is "none");
 *  3. a Playwright step clicks the app's explicit DOM control (#enter-vr);
 *  4. `xr status` must report an immersive-vr session; capture a screenshot
 *     and the device state from outside the leased runner;
 *  5. exit through the app's own world-space control (controller ray select on
 *     the named target), never through an offered session;
 *  6. `xr status` must report no session again.
 *
 * Inside an immersive IWER session the DOM overlay is not clickable, so in-XR
 * steps go through `xr look-at` / `xr select`, and screenshots through
 * `browser screenshot` (headless rendering is on demand).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const workspace = resolve(here, '..', '..');
const artifacts = resolve(workspace, 'artifacts');
/** World-space control id that ends the session from inside XR. */
const EXIT_TARGET = process.env.QH_XR_EXIT_TARGET ?? 'exit-button';

const cli = (...args) =>
  spawnSync(
    process.execPath,
    [resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'), ...args],
    { cwd: workspace, encoding: 'utf8', timeout: 120_000 },
  );

const call = (...args) => {
  const r = cli(...args);
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { ok: false, error: { message: (r.stdout || r.stderr).slice(0, 500) } };
  }
};

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const session = () => {
  const r = call('xr', 'status');
  return r.ok ? r.data.result : { error: r.error?.message };
};

const runStep = (name) => {
  const r = call(
    'browser',
    'run',
    resolve(here, 'steps', name),
    '--workspace',
    workspace,
    '--timeout',
    '90000',
  );
  return r.ok ? r.data.result : { error: r.error?.message };
};

mkdirSync(artifacts, { recursive: true });

// 1. readiness
let ready = false;
for (let i = 0; i < 20 && !ready; i += 1) {
  const s = call('dev', 'status');
  ready = s.ok && s.data.state.browserCommandReady === true;
  if (!ready) {
    spawnSync(process.execPath, [
      resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'),
      'runtime',
      'wait',
      '--input-json',
      '{"timeoutMs":25000}',
    ], { cwd: workspace, encoding: 'utf8', timeout: 60_000 });
  }
}
check('managed browser command-ready', ready);
if (!ready) process.exit(1);

// 2. no session before
const before = session();
check('no session before', before.sessionActive === false, JSON.stringify(before));

// A previous run may have left the app on the session screen; reset to start.
call('browser', 'reload');
spawnSync(process.execPath, [
  resolve(workspace, 'node_modules', '@iwsdk', 'cli', 'dist', 'cli.js'),
  'runtime', 'wait', '--input-json', '{"timeoutMs":25000}',
], { cwd: workspace, encoding: 'utf8', timeout: 60_000 });
// 3. start the offline SCRIPTED//DEMO session through the real controls:
//    #enter-vr stays disabled on the start screen (two-gesture flow).
const demo = runStep('start-demo.mjs');
check('scripted demo session started', demo.error === undefined, JSON.stringify(demo));

// 4. explicit entry
const enter = runStep('enter.mjs');
check('enter step', enter.error === undefined, JSON.stringify(enter));

// 4. session active
const during = session();
check('immersive-vr session active', during.sessionActive === true && during.sessionMode === 'immersive-vr', JSON.stringify(during));
const shot = call('browser', 'screenshot', '--output-file', resolve(artifacts, 'xr-session.png'));
check('in-XR screenshot', shot.ok === true, shot.data?.screenshotPath);
const device = call('xr', 'get-device-state');
check('device state readable', device.ok === true, JSON.stringify(device.data?.result?.headset));

// 5. exit through the app's world-space control
const targets = call('xr', 'list-targets');
const exitTarget = targets.data?.result?.targets?.find((t) => t.name === EXIT_TARGET);
check(`world-space exit target "${EXIT_TARGET}" present`, exitTarget !== undefined);
if (exitTarget) {
  const look = call('xr', 'look-at', '--input-json', JSON.stringify({
    device: 'controller-right',
    target: exitTarget.position,
    moveToDistance: 1.2,
  }));
  const select = look.ok
    ? call('xr', 'select', '--input-json', '{"device":"controller-right","duration":0.25}')
    : look;
  check('ray select on exit control', select.ok === true, select.error?.message);
}

// 6. no session after
const after = session();
check('no session after', after.sessionActive === false, JSON.stringify(after));

const failed = results.filter((r) => !r.pass);
console.log(failed.length === 0 ? `XR PASS (${results.length} checks)` : `XR FAIL (${failed.length}/${results.length})`);
process.exit(failed.length === 0 ? 0 : 1);
