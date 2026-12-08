#!/usr/bin/env node
/**
 * Regenerates `test/bench/cases.json`: twelve fixed observations captured from
 * the real simulation core, so every prompt the benchmark sends is built from
 * data that has the exact production shape.
 *
 *   node test/bench/generate-cases.mjs
 *
 * The cases themselves live in `cases.mjs`, next to the live remote probe.
 */
import { writeFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { buildCase, CASES, loadSimulation } from './cases.mjs';

// No app config: the IWSDK dev plugin owns a workspace runtime and must not be started from here.
const server = await createServer({
  configFile: false,
  root: new URL('../../', import.meta.url).pathname,
  server: { middlewareMode: true },
  // Only the simulation modules are loaded through ssrLoadModule; the app entry needs its IWSDK virtual module.
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
  logLevel: 'error',
});
try {
  const simulation = await loadSimulation(server);
  const cases = [];
  for (const definition of CASES) {
    const { observation } = buildCase(simulation, definition);
    cases.push({ id: definition.id, title: definition.title, observation });
  }
  await writeFile(new URL('./cases.json', import.meta.url), `${JSON.stringify(cases, null, 2)}\n`);
  console.log(`generate-cases: wrote ${cases.length} cases to test/bench/cases.json`);
  for (const entry of cases) {
    const observed = entry.observation;
    console.log(`  ${entry.id.padEnd(30)} actor=${observed.actorId.padEnd(12)} zone=${observed.self.zone.padEnd(14)} changes=${observed.changes.length} affordances=${observed.affordances.length} outcomes=${observed.recentOutcomes.length}`);
  }
} finally {
  await server.close();
}
