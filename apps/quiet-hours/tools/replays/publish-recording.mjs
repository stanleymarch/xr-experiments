#!/usr/bin/env node
/**
 * Turns the export of a live model session into an OBSERVATION//REPLAY
 * recording of the published catalogue.
 *
 * From apps/quiet-hours:
 *   node tools/replays/publish-recording.mjs <exported-session.json> \
 *     --id recorded-free-router-01 --title "Free router, two inhabitants, 2026-12-08"
 *
 * Only the session's identity is rewritten: the recording id, the provenance
 * `recorded-model` and its label. Events, decisions, raw model answers and
 * metadata stay exactly as the session produced them. The result must pass the
 * production envelope validator and the catalogue rules the player applies;
 * otherwise nothing is written. A file that contains anything shaped like an
 * OpenRouter key is refused: the export never holds one, and a recording must
 * not become the place where one appears.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const LABEL = 'RECORDED//REMOTE';
const KEY_PATTERN = /sk-or-v1-[A-Za-z0-9]{16,}/u;

const [source, ...rest] = process.argv.slice(2);
const args = {};
for (let index = 0; index < rest.length; index += 1) {
  if (!rest[index].startsWith('--')) continue;
  const [name, inline] = rest[index].slice(2).split('=');
  if (inline !== undefined) args[name] = inline;
  else args[name] = rest[++index];
}
if (!source || !args.id || !args.title) {
  console.error('usage: node tools/replays/publish-recording.mjs <exported-session.json> --id <recording-id> --title "<title>"');
  process.exit(2);
}

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const text = readFileSync(resolve(source), 'utf8');
if (KEY_PATTERN.test(text)) {
  console.error('Refusing to publish: the file contains a string shaped like an OpenRouter key.');
  process.exit(1);
}
const envelope = JSON.parse(text);
if (envelope.format !== 'quiet-hours/session' || envelope.version !== 1) {
  console.error('Refusing to publish: not a quiet-hours/session version 1 export.');
  process.exit(1);
}
if (envelope.session.provenance !== 'live-remote' && envelope.session.provenance !== 'live-local') {
  console.error(`Refusing to publish: provenance "${envelope.session.provenance}" is not a live model session.`);
  process.exit(1);
}
// The live metadata keeps the route (`modelId`) but not the provider kind;
// the catalogue entry and the session must agree on both.
const PROVIDER = { 'live-remote': 'remote', 'live-local': 'local' };
envelope.session.id = args.id;
envelope.session.provider = PROVIDER[envelope.session.provenance];
envelope.session.provenance = 'recorded-model';
envelope.session.label = LABEL;

const server = await createServer({
  configFile: false,
  root: app,
  server: { middlewareMode: true },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
  logLevel: 'error',
});
try {
  const { LAYOUT_VERSION } = await server.ssrLoadModule('/src/environment/room-layout.ts');
  const { validateEnvelope } = await server.ssrLoadModule('/src/simulation/replay.ts');
  const validation = validateEnvelope(envelope, LAYOUT_VERSION);
  if (!validation.ok) {
    console.error(`Refusing to publish: the export is not a valid session (${validation.failure}: ${validation.detail}).`);
    process.exit(1);
  }
  const { listRecordings } = await server.ssrLoadModule('/src/replay/index.ts');
  const descriptor = {
    id: envelope.session.id,
    title: args.title,
    provenance: 'recorded-model',
    provider: envelope.session.provider,
    ...(envelope.session.modelId !== undefined ? { modelId: envelope.session.modelId } : {}),
    label: LABEL,
    eventCount: envelope.events.length,
    durationSec: ((envelope.events.at(-1)?.simulationTimeMs ?? envelope.initialState.simulationTimeMs) - envelope.initialState.simulationTimeMs) / 1000,
    demo: false,
  };
  const index = JSON.parse(readFileSync(resolve(app, 'public/replays/index.json'), 'utf8'));
  const next = [...index.filter((entry) => entry.id !== descriptor.id), descriptor];
  const files = new Map([
    ['index.json', `${JSON.stringify(next, null, 2)}\n`],
    [`${descriptor.id}.json`, `${JSON.stringify(envelope, null, 2)}\n`],
  ]);
  // Prove the player accepts the catalogue before anything reaches the disk:
  // its own loader reads the candidate files from a local HTTP origin.
  const httpServer = createHttpServer((request, response) => {
    const name = (request.url ?? '').replace(/^\/replays\//u, '').replace(/^\//u, '');
    const body = files.get(name);
    if (body === undefined) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(body);
  });
  await new Promise((ready) => httpServer.listen(0, '127.0.0.1', ready));
  try {
    const { listRecordings, loadRecording } = await server.ssrLoadModule('/src/replay/index.ts');
    const origin = `http://127.0.0.1:${httpServer.address().port}/`;
    const recordings = await listRecordings(origin);
    const listed = recordings.find((entry) => entry.id === descriptor.id);
    if (listed === undefined) throw new Error('The candidate catalogue does not list the recording.');
    await loadRecording(origin, descriptor.id);
    console.log(`the player loads ${descriptor.id}: ${recordings.length} recording(s) in the candidate catalogue`);
  } finally {
    httpServer.close();
  }
  writeFileSync(resolve(app, 'public/replays', `${descriptor.id}.json`), files.get(`${descriptor.id}.json`));
  writeFileSync(resolve(app, 'public/replays/index.json'), files.get('index.json'));
  console.log(`published ${descriptor.id}: ${descriptor.eventCount} events, ${descriptor.durationSec.toFixed(1)} s, provider ${descriptor.provider}${descriptor.modelId ? `, model ${descriptor.modelId}` : ''}; catalogue now lists ${next.length} recording(s).`);
} finally {
  await server.close();
}
