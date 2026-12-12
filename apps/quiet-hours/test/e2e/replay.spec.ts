/**
 * OBSERVATION//REPLAY: the authored SCRIPTED//DEMO recording and the published
 * recordings of real model sessions, played through the replay transport. The
 * transport is the observable state: its time field mirrors the simulation
 * clock, its select the playback speed and its button the paused state.
 * Nothing here is evidence of live model inference: a recording is a
 * recording, whatever produced it.
 */
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './support.js';
import { anyLanguage, closeLab, openApp, readSnapshot, readStatus, startSession, ui } from './ui.js';

/** The bundled recording's last whole second of simulation time, read from the recording itself. */
function recordingEndSeconds(path: URL): number {
  const recording: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const last = recording !== null && typeof recording === 'object' && 'events' in recording && Array.isArray(recording.events) ? recording.events.at(-1) : undefined;
  if (last === null || typeof last !== 'object' || !('simulationTimeMs' in last) || typeof last.simulationTimeMs !== 'number') throw new Error(`The recording has no last event: ${path}`);
  return Math.floor(last.simulationTimeMs / 1000);
}
const RECORDING_END = recordingEndSeconds(new URL('../../public/replays/scripted-demo.json', import.meta.url));
/** The stored list prints the recording's length the way the catalogue states it, to one decimal. */
const RECORDING_LENGTH = `${(JSON.parse(readFileSync(new URL('../../public/replays/index.json', import.meta.url), 'utf8')) as { id: string; durationSec: number }[]).find((entry) => entry.id === 'scripted-demo')!.durationSec.toFixed(1)} s`;

async function openDemo(page: Page): Promise<void> {
  await openApp(page);
  await startSession(page, 'demo');
}

/**
 * Simulation seconds per wall second, measured between the transport's own
 * time updates: the field mirrors the simulation clock whenever a frame runs.
 */
function playbackRate(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const field = document.querySelector<HTMLInputElement>('#ui-root .qh-hud.qh-stack input[type="number"]');
    if (field === null) throw new Error('The replay transport has no time field.');
    const samples: { at: number; value: number }[] = [];
    const measured = Promise.withResolvers<number>();
    const started = performance.now();
    let previous = Number(field.value);
    const tick = (): void => {
      const value = Number(field.value);
      if (value !== previous) {
        previous = value;
        samples.push({ at: performance.now(), value });
      }
      const first = samples[0];
      const last = samples.at(-1);
      if (first !== undefined && last !== undefined && samples.length >= 5) {
        measured.resolve(((last.value - first.value) * 1000) / (last.at - first.at));
      } else if (performance.now() - started > 30_000) {
        measured.reject(new Error('The transport time field stopped updating.'));
      } else {
        setTimeout(tick, 50);
      }
    };
    tick();
    return measured.promise;
  });
}

/** Moves the transport to a simulation time; the status line follows on its next update. */
async function seekTo(page: Page, seconds: number): Promise<void> {
  await ui.seek(page).fill(String(seconds));
  await ui.seek(page).press('Tab');
  const minutes = Math.floor(seconds / 60);
  await expect(ui.status(page)).toHaveText(new RegExp(` · ${minutes}:${String(seconds % 60).padStart(2, '0')}$`, 'u'));
  await expect(ui.seek(page)).toHaveValue(String(seconds));
}

test.describe('SCRIPTED//DEMO replay', () => {
  test('plays the authored recording under its own provenance', async ({ page }) => {
    await openDemo(page);
    expect((await readStatus(page)).provenance).toMatch(/SCRIPTED\/\/DEMO/u);
    const { session } = await readSnapshot(page);
    expect(session.replay).toBe(true);
    expect(session.id).toBe('scripted-demo');
    await closeLab(page);
    await expect(ui.transport(page)).toBeVisible();
    await expect(ui.transport(page).getByRole('heading', { name: anyLanguage('replayTransport') })).toBeVisible();
    await expect(ui.speed(page)).toHaveValue('1');
    await expect(ui.transportButton(page), 'playing').toHaveText(anyLanguage('pause'));
    await expect(ui.cohabitation(page), 'a recording is not a live session').toBeHidden();
  });

  // [speed, slowest and fastest accepted simulation seconds per wall second]
  for (const [speed, slowest, fastest] of [
    [0.25, 0.12, 0.55],
    [1, 0.6, 1.5],
    [4, 2.5, 5.5],
  ] as const) {
    test(`plays at ${speed}x`, async ({ page }) => {
      await openDemo(page);
      await ui.speed(page).selectOption(String(speed));
      await expect(ui.speed(page)).toHaveValue(String(speed));
      const rate = await playbackRate(page);
      expect(rate, `simulation seconds per wall second at ${speed}x`).toBeGreaterThanOrEqual(slowest);
      expect(rate, `simulation seconds per wall second at ${speed}x`).toBeLessThanOrEqual(fastest);
    });
  }

  test('pauses, seeks and resumes through the transport', async ({ page }) => {
    await openDemo(page);
    await expect.poll(async () => (await readStatus(page)).timeMs, 'the recording is playing').toBeGreaterThan(0);
    await ui.transportButton(page).click();
    await expect(ui.transportButton(page), 'paused').toHaveText(anyLanguage('play'));
    await expect(ui.pause(page)).toHaveAttribute('aria-pressed', 'true');
    const held = Number(await ui.seek(page).inputValue());
    expect(held, 'time had started running').toBeGreaterThan(0);
    await page.waitForTimeout(1_500);
    expect(Number(await ui.seek(page).inputValue()), 'time stands still while paused').toBe(held);

    await seekTo(page, 60);
    const late = (await readStatus(page)).revision;
    await seekTo(page, 5);
    expect((await readStatus(page)).revision, 'seeking back removes the later recorded events').toBeLessThan(late);

    await seekTo(page, 100);
    await ui.speed(page).selectOption('4');
    await ui.transportButton(page).click();
    await expect(ui.transportButton(page), 'playing again').toHaveText(anyLanguage('pause'));
    await expect(ui.notice(page, 'notice.replayEnded'), 'the recording runs to its end').toBeVisible({ timeout: 30_000 });
    await expect(ui.pause(page), 'ended: paused').toHaveAttribute('aria-pressed', 'true');
    await expect(ui.status(page)).toHaveText(new RegExp(` · ${Math.floor(RECORDING_END / 60)}:${String(RECORDING_END % 60).padStart(2, '0')}$`, 'u'));
  });

  test('Fork creates a new live session and leaves the recording unchanged', async ({ page }) => {
    await openDemo(page);
    await ui.transportButton(page).click();
    await expect(ui.transportButton(page)).toHaveText(anyLanguage('play'));
    await seekTo(page, 30);
    const recording = (await readSnapshot(page)).session;
    await closeLab(page);

    await ui.fork(page).click();
    await expect(ui.notice(page, 'notice.forked')).toBeVisible();
    await expect(ui.transport(page), 'no longer a replay').toBeHidden();
    await expect(ui.status(page)).toHaveText(/PROCEDURAL\/\/BASELINE/u);
    const forked = (await readSnapshot(page)).session;
    expect(forked.id, 'a different session id').not.toBe(recording.id);
    expect(forked.replay).toBe(false);
    expect(forked.provenance).toBe('procedural-baseline');
    expect(forked.simulationTimeMs, 'continues from the fork point').toBeGreaterThanOrEqual(30_000);
    // Live: it moves on without any input.
    await expect.poll(async () => (await readSnapshot(page)).session.revision, { timeout: 20_000 }).toBeGreaterThan(forked.revision);

    await closeLab(page);
    await ui.exit(page).click();
    const stored = ui.sessions(page);
    await expect(stored.filter({ hasText: `fork of ${recording.id}` }), 'the fork is stored as its own session').toHaveCount(1);
    await expect(stored.filter({ hasText: 'SCRIPTED//DEMO' }).filter({ hasText: RECORDING_LENGTH }), 'the recording keeps its full length').toHaveCount(1);
  });
});

/** The recordings of real model sessions the experience ships with. */
const recorded = (JSON.parse(readFileSync(new URL('../../public/replays/index.json', import.meta.url), 'utf8')) as { id: string; provenance: string }[])
  .filter((entry) => entry.provenance === 'recorded-model');

test.describe('recorded model sessions', () => {
  for (const recording of recorded) {
    test(`plays "${recording.id}" as a recorded model session`, async ({ page }) => {
      await openApp(page);
      await startSession(page, 'replay', { recordingId: recording.id });
      expect((await readStatus(page)).provenance).toMatch(/Recorded model session|Запись сессии модели/u);
      const { session } = await readSnapshot(page);
      expect(session.replay).toBe(true);
      expect(session.id).toBe(recording.id);
      // Archive playback applies the recorded event stream itself; it does not run
      // new cognitive turns. What grows is the world revision as events land.
      await page.waitForTimeout(8_000);
      const settled = (await readSnapshot(page)).session.revision;
      await expect.poll(async () => (await readSnapshot(page)).session.revision, 'the recorded events keep being applied as the recording plays', { timeout: 60_000 }).toBeGreaterThan(settled);
      await closeLab(page);
      await expect(ui.transport(page)).toBeVisible();
      await expect(ui.cohabitation(page), 'a recording is not a live session').toBeHidden();
      await expect(ui.status(page)).toHaveText(/RECORDED\/\/REMOTE|openrouter\/free/u);
    });
  }
});
