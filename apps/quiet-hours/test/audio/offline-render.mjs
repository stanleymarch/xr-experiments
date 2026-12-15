#!/usr/bin/env node
/**
 * Run from the app root: node test/audio/offline-render.mjs
 * Chromium renders production audio code, no audio device or model/network needed.
 * The in-memory server transpiles only the explicitly allowed source modules;
 * it does not load the app entry, IWSDK runtime or a Vite dev server.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import ts from 'typescript';

const appRoot = new URL('../../', import.meta.url);
const modules = new Set([
  '/src/audio/audio-engine.js', '/src/audio/recipes.js', '/src/audio/room-acoustics.js',
  '/src/environment/room-layout.js', '/src/simulation/types.js',
]);
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<!doctype html><title>QUIET//HOURS offline audio verification</title>');
      return;
    }
    if (!modules.has(pathname)) {
      response.writeHead(404);
      response.end();
      return;
    }
    const source = await readFile(new URL(pathname.slice(1).replace(/\.js$/, '.ts'), appRoot), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
    });
    response.writeHead(200, { 'Content-Type': 'text/javascript' });
    response.end(outputText);
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});

let browser;
try {
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    console.error(`NOT VERIFIED: Playwright Chromium unavailable: ${error.message}`);
    process.exitCode = 2;
  }
  if (browser) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/`);
    const result = await page.evaluate(async () => {
      const audio = await import('/src/audio/audio-engine.js');
      const recipes = await import('/src/audio/recipes.js');
      const layout = await import('/src/environment/room-layout.js');
      const rate = 48_000;
      const seconds = 2;
      const position = { x: 0.95, y: 1.6, z: 1.18 };
      const controls = {
        ceiling_light: 0.5, window: 1, door: 1, curtain: 1, laptop_lid: 1, laptop_screen: 0.5,
      };
      const nativeAudioContext = globalThis.AudioContext;
      const rows = [];
      const failures = [];

      function measure(buffer, start = 0, end = seconds) {
        let peak = 0;
        let power = 0;
        let samples = 0;
        const channelPower = [];
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
          const data = buffer.getChannelData(channel);
          let ownPower = 0;
          for (let i = Math.floor(start * rate); i < Math.min(data.length, Math.floor(end * rate)); i++) {
            peak = Math.max(peak, Math.abs(data[i]));
            ownPower += data[i] * data[i];
            samples++;
          }
          power += ownPower;
          channelPower.push(ownPower);
        }
        return { peak, rms: Math.sqrt(power / samples), channelPower };
      }

      async function render(name, setup, changes = []) {
        const offline = new OfflineAudioContext(2, rate * seconds, rate);
        // Test-only context adapter: keep OfflineAudioContext rendering lifecycle
        // in this harness, while every node and synthesis/control call is real.
        const context = new Proxy(offline, {
          get(target, key) {
            if (key === 'resume' || key === 'close') return async () => {};
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        globalThis.AudioContext = function OfflineBackedContext() { return context; };
        const engine = audio.createAudioEngine();
        try {
          await engine.start();
          engine.setVolume(1);
          engine.updateListener({ position: { x: 0.95, y: 1.6, z: 0.18 }, yaw: 0 });
          engine.setRoom({ controls, bodies: [{ actorId: 'A', extents: { x: 0.36, y: 0.52, z: 0.5 } }] });
          setup(engine, offline);
          const gates = changes.map(({ at, action }) => offline.suspend(at).then(async () => {
            action(engine);
            await offline.resume();
          }));
          const buffer = await offline.startRendering();
          await Promise.all(gates);
          const stats = measure(buffer);
          rows.push({ name, peak: stats.peak, rms: stats.rms });
          if (!Number.isFinite(stats.peak) || stats.peak > audio.MASTER_CEILING) {
            failures.push(`${name}: peak ${stats.peak} exceeds ceiling ${audio.MASTER_CEILING}`);
          }
          if (!(stats.peak > 0.0001 && stats.rms > 0.00001)) failures.push(`${name}: silent render`);
          // Audible, not merely non-silent: a metre from the listener every household sound peaks above
          // -34 dBFS and every voice above -40 dBFS. Before the makeup the click peaked at 0.0014 (-57 dBFS).
          if (name.startsWith('household/') && stats.peak < 0.02) failures.push(`${name}: too quiet to hear, peak ${stats.peak}`);
          if (name.startsWith('agent/') && stats.peak < 0.01) failures.push(`${name}: too quiet to hear, peak ${stats.peak}`);
          return { buffer, stats };
        } finally {
          await engine.dispose();
          globalThis.AudioContext = nativeAudioContext;
        }
      }

      for (const kind of ['click', 'creak', 'rustle', 'step', 'knock', 'drawer']) {
        await render(`household/${kind}`, (engine) => engine.playHousehold(kind, position));
      }
      for (const preset of ['pulse', 'hum', 'rustle']) {
        for (const frequencyHz of [80, 400, 1200]) {
          await render(`agent/${preset}/${frequencyHz}Hz`, (engine) => {
            engine.startAgentSound('A', { preset, gain: 0.15, frequencyHz }, position);
          });
        }
        const stopped = await render(`stop/${preset}`, (engine) => {
          engine.startAgentSound('A', { preset, gain: 0.15, frequencyHz: 400 }, position);
        }, [{ at: 1, action: (engine) => engine.stopAgentSound('A') }]);
        if (measure(stopped.buffer, 1.4).peak > 1e-7) failures.push(`stop/${preset}: non-silent released tail`);
      }
      const muted = await render('mute/hum', (engine) => {
        engine.startAgentSound('A', { preset: 'hum', gain: 0.15, frequencyHz: 400 }, position);
      }, [{ at: 0.5, action: (engine) => engine.setMuted(true) }]);
      // Allow the compressor's lookahead latency to drain, not a lingering source.
      if (measure(muted.buffer, 0.6).peak > 1e-7) failures.push('mute: output did not become silent');
      const paused = await render('pause-resume/hum', (engine) => {
        engine.startAgentSound('A', { preset: 'hum', gain: 0.15, frequencyHz: 400 }, position);
      }, [
        { at: 0.6, action: (engine) => engine.pause() },
        { at: 1, action: (engine) => engine.resume() },
      ]);
      if (measure(paused.buffer, 1.2).peak > 1e-7) failures.push('resume resurrected a stopped source');

      // Real mono point-source panning: layout-left must energize the left ear.
      const left = await render('panning/left', (engine) => {
        engine.startAgentSound('A', { preset: 'hum', gain: 0.15, frequencyHz: 400 },
          { x: 0.15, y: 1.6, z: 0.18 });
      });
      if (!(left.stats.channelPower[0] > left.stats.channelPower[1] * 1.5)) failures.push('layout left/right panning reversed');

      // Drive the production limiter much harder than any allowed command can.
      const stress = new OfflineAudioContext(2, rate * seconds, rate);
      const chain = audio.buildMasterChain(stress);
      const source = stress.createOscillator();
      source.type = 'square';
      source.frequency.value = 120;
      const drive = stress.createGain();
      drive.gain.value = 100;
      source.connect(drive).connect(chain.input);
      source.start(0.01);
      const stressStats = measure(await stress.startRendering());
      rows.push({ name: 'limiter/100x-overdrive', peak: stressStats.peak, rms: stressStats.rms });
      if (!(stressStats.peak <= audio.MASTER_CEILING && stressStats.peak > 0.6)) {
        failures.push(`limiter overdrive violated its ceiling or was silent: ${stressStats.peak}`);
      }
      // Production noise must be synthesized, zero-centered and non-constant.
      const noise = recipes.createNoiseBuffer(stress, 0.05).getChannelData(0);
      if (noise.every((x) => x === noise[0])) failures.push('noise buffer is constant');
      if (layout.layoutToWorld(position).z >= 0) failures.push('unexpected layout/world boundary');
      return { rate, seconds, ceiling: audio.MASTER_CEILING, rows, failures };
    });
    console.log(`OfflineAudioContext: ${result.rate} Hz, ${result.seconds} s/sound; digital peak ceiling ${result.ceiling}`);
    for (const row of result.rows) {
      console.log(`${row.name.padEnd(27)} peak=${row.peak.toFixed(7)} RMS=${row.rms.toFixed(7)}`);
    }
    assert.deepEqual(pageErrors, [], 'Browser page errors');
    assert.deepEqual(result.failures, [], 'Offline render failures');
    console.log('PASS: all sounds non-silent; ceiling, spatialization, stop, mute and pause/resume verified.');
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
