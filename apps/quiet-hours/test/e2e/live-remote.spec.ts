/**
 * Live OpenRouter check through the real interface of the built app: the
 * public catalog over CORS, a key typed into the app's own field, the free
 * router as the default route, a mode C session whose cognitive revisions
 * come from the service, the behaviour that follows, the request guards on
 * the wire and the exported session.
 *
 * Skipped unless QUIET_HOURS_LIVE_KEY holds a key whose free requests the
 * person running the suite chose to spend:
 *
 *   npm run build && QUIET_HOURS_LIVE_KEY=… npx playwright test test/e2e/live-remote.spec.ts --project=desktop-1366
 *
 * The key is delivered to the password field with an evaluation (a failed
 * locator call would echo its argument), tracing is off for this file and
 * nothing asserts on the field's content. Facts are written to
 * artifacts/live: model answers, routed models, request guards and the
 * exported session; never the key.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { RequestRecorder } from './support.js';
import { COMPLETIONS_URL, MODELS_URL } from './fixtures.js';
import { parseDecisions } from './lab-text.mjs';
import { expect, test } from './support.js';
import { RESIDENTS, anyLanguage, closeLab, contains, openApp, openLab, readSnapshot, ui } from './ui.js';

test.use({ trace: 'off' });

const key = process.env.QUIET_HOURS_LIVE_KEY ?? '';
const artifacts = resolve('artifacts', 'live');

interface CompletionFacts {
  status: number | null;
  failure: string | null;
  routedModel: string | null;
  cost: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  guards: { model: string; allowFallbacks: boolean; maxPrice: unknown; scalarMaxPrice: boolean; requireParameters: boolean; reasoning: unknown };
}

async function completionFacts(requests: RequestRecorder): Promise<CompletionFacts[]> {
  const facts: CompletionFacts[] = [];
  for (const entry of requests.to(COMPLETIONS_URL)) {
    const response = entry.response;
    let body: Record<string, unknown> | null = null;
    try { body = entry.request.postDataJSON() as Record<string, unknown> | null; } catch { body = null; }
    const provider = (body?.provider ?? {}) as Record<string, unknown>;
    let payload: Record<string, unknown> | null = null;
    if (response !== null && response.status() === 200) payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const usage = (payload?.usage ?? {}) as Record<string, unknown>;
    facts.push({
      status: response?.status() ?? null,
      failure: entry.failure,
      routedModel: typeof payload?.model === 'string' ? payload.model : null,
      cost: typeof usage.cost === 'number' ? usage.cost : null,
      promptTokens: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : null,
      completionTokens: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null,
      guards: {
        model: String(body?.model ?? ''),
        allowFallbacks: provider.allow_fallbacks === true,
        maxPrice: provider.max_price ?? null,
        scalarMaxPrice: body !== null && 'max_price' in body,
        requireParameters: provider.require_parameters === true,
        reasoning: body?.reasoning ?? null,
      },
    });
  }
  return facts;
}

/** The text of one LAB record, through the LAB's own control. */
async function labText(page: Page, title: Parameters<typeof ui.labSection>[1]): Promise<string> {
  await openLab(page);
  return (await ui.labSection(page, title).locator('pre').textContent()) ?? '';
}

test.describe('live OpenRouter', () => {
  test.skip(key === '', 'QUIET_HOURS_LIVE_KEY is not set: no request was sent.');

  test('the free router answers with applicable revisions inside a live session', async ({ page, observed }) => {
    test.setTimeout(480_000);
    await mkdir(artifacts, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');

    await openApp(page);
    await ui.intelligence(page).selectOption('remote');
    await expect.poll(() => observed.requests.to(MODELS_URL).length, 'the public catalog loads over CORS').toBeGreaterThan(0);
    const catalogEntry = observed.requests.to(MODELS_URL).at(-1)!;
    const catalogFacts = await observed.requests.factsOf(catalogEntry, 20_000);
    expect(catalogFacts.status, `catalog HTTP status (${catalogEntry.failure ?? 'no failure recorded'})`).toBe(200);
    const catalog = (await catalogEntry.response!.json()) as { data: { id: string; architecture: { input_modalities: string[]; output_modalities: string[] }; reasoning?: { mandatory?: boolean } }[] };
    const freeText = catalog.data.filter((model) => model.id.endsWith(':free') && model.architecture.input_modalities.includes('text') && model.architecture.output_modalities.includes('text'))
      .map((model) => ({ id: model.id, mandatoryReasoning: model.reasoning?.mandatory === true }));

    // The router is the default and is explained; nothing specific is pinned.
    await expect(ui.remoteModel(page).locator('option').first(), 'the free router leads the picker').toHaveJSProperty('value', 'openrouter/free');
    await expect(ui.remoteModel(page), 'the router is selected by default').toHaveValue('openrouter/free');
    await expect(ui.remote(page), 'the router is explained').toContainText(contains('freeRouterHint'));
    await expect(ui.remote(page), 'where the key lives is explained').toContainText(contains('keyPrivacy'));
    const offered = await ui.remoteModel(page).locator('option').evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    for (const model of freeText.filter((entry) => entry.mandatoryReasoning)) {
      expect(offered, `${model.id} must reason first and cannot return a revision within its budget`).not.toContain(model.id);
    }

    // The key reaches the field without passing through a locator call's arguments.
    await ui.remoteKey(page).evaluate((input: HTMLInputElement, value: string) => { input.value = value; }, key);
    await ui.remoteConnect(page).click();
    await expect(ui.notice(page, 'notice.remoteConnected'), 'key connection').toBeVisible({ timeout: 20_000 });
    expect(await ui.remoteKey(page).inputValue(), 'the field clears on connection').toBe('');

    await ui.mode(page, 'C').check();
    await ui.startButton(page).click();
    await expect(ui.session(page)).toBeVisible({ timeout: 45_000 });
    await expect(ui.status(page)).toHaveText(contains('provenance.live-remote'));
    await ui.cohabitation(page).click();
    await expect(ui.notice(page, 'notice.cohabitationStarted')).toBeVisible();

    // The first revision arrives from the service; later ones are collected for the report.
    await expect.poll(async () => parseDecisions(await labText(page, 'decisions')).length, 'the first cognitive revision from the free router', { timeout: 150_000 }).toBeGreaterThan(0);
    const deadline = Date.now() + 150_000;
    let decisions = parseDecisions(await labText(page, 'decisions'));
    while (Date.now() < deadline) {
      const acceptedActors = new Set(decisions.filter((decision) => decision.status === 'accepted').map((decision) => decision.actorId));
      if (acceptedActors.size >= RESIDENTS.length && decisions.length >= 5) break;
      await page.waitForTimeout(4_000);
      decisions = parseDecisions(await labText(page, 'decisions'));
    }
    const behaviour = JSON.parse(await labText(page, 'behaviour')) as Record<string, unknown>[];
    const history = JSON.parse(await labText(page, 'history')) as Record<string, unknown>[];
    const provider = JSON.parse(await labText(page, 'provider')) as Record<string, unknown>;
    const metrics = JSON.parse((await labText(page, 'metrics')).split('\n\n')[0]) as Record<string, unknown>;
    const snapshot = await readSnapshot(page);
    const completions = await completionFacts(observed.requests);

    const accepted = decisions.filter((decision) => decision.status === 'accepted');
    expect(accepted.map((decision) => decision.actorId), 'both inhabitants received applicable revisions').toEqual(expect.arrayContaining([...RESIDENTS]));
    expect(completions.length, 'generation requests reached the service').toBeGreaterThan(0);
    for (const completion of completions) {
      expect(completion.guards.model, 'every request names the free router').toBe('openrouter/free');
      expect(completion.guards.scalarMaxPrice, 'no scalar top-level max_price: the live API refuses it').toBe(false);
      expect(completion.guards.maxPrice, 'the zero-price guards travel with every request').toEqual({ prompt: 0, completion: 0, request: 0, image: 0 });
      expect(completion.guards.reasoning, 'a revision needs no reasoning').toEqual({ effort: 'none' });
      expect(completion.cost ?? 0, 'no answer reports a cost').toBe(0);
    }
    const routed = completions.map((completion) => completion.routedModel).filter((model): model is string => model !== null);
    expect(routed.length, 'the service names the model that answered').toBeGreaterThan(0);
    expect(provider.actualModel, 'the LAB shows the model that answered').toBeTruthy();
    expect(JSON.stringify(decisions)).not.toContain(key);

    // The exported session is the recording of this live run and carries no credential.
    const download = page.waitForEvent('download');
    await ui.lab(page).getByRole('button', { name: anyLanguage('export') }).click();
    const exported = await readFile(await (await download).path(), 'utf8');
    expect(exported, 'the export carries no credential').not.toContain(key);
    const envelope = JSON.parse(exported) as { format: string; session: Record<string, unknown>; events: { seq: number; provenance?: { modelId?: string }; actorId?: string; action?: string; status?: string }[] };
    expect(envelope.format).toBe('quiet-hours/session');
    await closeLab(page);
    await writeFile(resolve(artifacts, `session-router-${stamp}.json`), exported);

    const answered = [...new Set(envelope.events.map((event) => event.provenance?.modelId).filter((model): model is string => typeof model === 'string'))];
    await writeFile(resolve(artifacts, `live-report-${stamp}.json`), `${JSON.stringify({
      at: new Date().toISOString(),
      catalogFreeTextModels: freeText,
      offeredRoutes: offered,
      routedModels: routed,
      modelsInRecording: answered,
      completions,
      provider,
      decisions,
      history,
      behaviour,
      metrics,
      session: envelope.session,
      eventCount: envelope.events.length,
      snapshotAgents: snapshot.world.agents.map((agent) => ({ actorId: agent.actorId, zone: agent.zoneId ?? null })),
      exportedSession: `session-router-${stamp}.json`,
    }, null, 2)}\n`);
  });
});
