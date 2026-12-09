#!/usr/bin/env node
/**
 * From apps/quiet-hours: node tools/replays/build-scripted-demo.mjs
 *
 * The TypeScript builder is executed by the existing Vitest transform:
 * QUIET_HOURS_BUILD_DEMO=1 npx vitest run test/unit/replay/build-demo.test.ts
 * No tsx, vite-node, compiled-output shim, network or model is involved.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const result = spawnSync('npx', ['--no-install', 'vitest', 'run', 'test/unit/replay/build-demo.test.ts'], {
  cwd: fileURLToPath(new URL('../../', import.meta.url)),
  env: { ...process.env, QUIET_HOURS_BUILD_DEMO: '1' },
  stdio: 'inherit',
});
if (result.error) {
  console.error('Could not launch the app-local Vitest demo builder:', result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
