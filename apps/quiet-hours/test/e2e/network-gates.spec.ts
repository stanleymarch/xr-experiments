/**
 * Network gates of the honest ways to start (plan, Verification 6).
 *
 * NOT LIVE INFERENCE EVIDENCE. OpenRouter is replaced by route fixtures from
 * ./fixtures.js: no model runs, and nothing proven here says that the public
 * catalog, CORS, a free model or the service itself works today. What is
 * proven is which requests the application sends, what it puts in them and
 * what it never sends.
 *
 *   Gate A  SCRIPTED//DEMO (and choosing LOCAL before Download): no request
 *           leaves the publish prefix; no OpenRouter, no Hugging Face.
 *   Gate B  REMOTE selected without a key: only the public catalog is read;
 *           /key and /chat/completions are never called.
 *   Gate C  A key is connected and remote autonomy is started: every
 *           generation carries exactly the zero-price guards, and none is sent
 *           before a cognitive turn is due.
 */
import { z } from 'zod';
import type { Request } from '@playwright/test';
import { COMPLETIONS_URL, FREE_PLAIN, FREE_STRUCTURED, KEY_URL, MODELS_URL, ROUTED_MODEL, SENTINEL_KEY, connectRemote, stubOpenRouter } from './fixtures.js';
import { expect, test } from './support.js';
import type { RequestRecorder } from './support.js';
import { anyLanguage, closeLab, openApp, openLab, readLabRecord, readSnapshot, readStatus, startSession, ui } from './ui.js';

/** What the suite reads from a chat-completions request body; unknown fields are kept so they can be refused. */
const CompletionBodySchema = z.looseObject({
  model: z.string(),
  messages: z.array(z.unknown()),
  max_tokens: z.number(),
  stream: z.boolean(),
  provider: z.record(z.string(), z.unknown()),
  response_format: z.unknown().optional(),
  reasoning: z.record(z.string(), z.unknown()).optional(),
});

const REQUEST_FIELDS = ['max_tokens', 'messages', 'model', 'provider', 'response_format', 'reasoning', 'stream'];
/** Strictly numeric zero for every price: a string, -0 or 0.001 all fail toEqual/toBe. */
const ZERO_PRICE = { prompt: 0, completion: 0, request: 0, image: 0 };

async function authorization(request: Request): Promise<string | undefined> {
  return (await request.allHeaders()).authorization;
}

/** One field of a LAB record, with the key proven present. */
function labField(record: unknown, key: string): unknown {
  if (record === null || typeof record !== 'object' || !(key in record)) {
    throw new Error(`LAB record without "${key}": ${JSON.stringify(record)}`);
  }
  // 'in' proved the key; indexed access needs the wider record shape.
  const values = record as Record<string, unknown>;
  return values[key];
}

/** Safety net for offline gates: if the application reaches out, nothing leaves the machine. */
async function keepTrafficLocal(requests: RequestRecorder, baseUrl: string): Promise<void> {
  await requests.stub(/^https?:\/\//u, (route) => (route.request().url().startsWith(baseUrl) ? 'continue' : route.abort('blockedbyclient')));
}

/** Every request answered 200 with its own type and stayed inside `base`. */
async function expectLocalAndIntact(requests: RequestRecorder, base: string): Promise<void> {
  const entries = requests.all();
  const leaving = entries.filter((entry) => !entry.request.url().startsWith(base)).map((entry) => entry.request.url());
  expect(leaving, 'requests outside the publish prefix').toEqual([]);
  for (const entry of entries) {
    const facts = await requests.factsOf(entry);
    expect(facts.status, entry.request.url()).toBe(200);
    if (entry.request.resourceType() !== 'document') expect(facts.contentType, entry.request.url()).not.toMatch(/text\/html/iu);
  }
}

test.describe('Gate A: offline demo', () => {
  test('SCRIPTED//DEMO plays with zero requests to OpenRouter or Hugging Face', async ({ page, observed, baseURL }) => {
    const { requests } = observed;
    const base = baseURL ?? '';
    await keepTrafficLocal(requests, base);
    await openApp(page);
    await startSession(page, 'demo');
    await ui.speed(page).selectOption('4');
    await expect.poll(async () => (await readStatus(page)).timeMs, { timeout: 40_000 }).toBeGreaterThanOrEqual(50_000);
    await openLab(page);
    await closeLab(page);
    await ui.pause(page).click();
    await ui.pause(page).click();
    await ui.mute(page).click();
    await ui.mute(page).click();

    await expectLocalAndIntact(requests, base);
    const recording = requests.to('/replays/scripted-demo.json');
    expect(recording, 'the recording is a local file').toHaveLength(1);
    expect((await requests.factsOf(recording[0])).contentType).toMatch(/application\/json/iu);
  });

  test('choosing LOCAL reads nothing outside the publish prefix before Download', async ({ page, observed, baseURL }) => {
    const { requests } = observed;
    const base = baseURL ?? '';
    await keepTrafficLocal(requests, base);
    await openApp(page);
    await ui.intelligence(page).selectOption('local');
    await expect(ui.downloadButton(page), 'the explicit Download action').toBeVisible();
    await page.waitForTimeout(2_500);
    // Download was never pressed: only a cache-presence check may have happened.
    await expectLocalAndIntact(requests, base);
  });
});

test.describe('Gate B: REMOTE selected, no key', () => {
  test('reads the public free catalog and never calls /key', async ({ page, observed }) => {
    const { requests } = observed;
    await stubOpenRouter(requests);
    await openApp(page);
    await expect(ui.startButton(page)).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(requests.to('openrouter.ai'), 'nothing is fetched before REMOTE is chosen').toEqual([]);

    await ui.intelligence(page).selectOption('remote');
    await expect.poll(() => requests.to(MODELS_URL).length, 'selecting REMOTE refreshes the public catalog').toBe(1);
    const catalog = requests.to(MODELS_URL)[0];
    expect(catalog.request.method()).toBe('GET');
    expect(await authorization(catalog.request), 'the public catalog is read anonymously').toBeUndefined();
    await expect(ui.remoteModel(page).locator(`option[value="${FREE_STRUCTURED}"]`), 'the catalog response reached the picker').toBeAttached();
    const offered = await ui.remoteModel(page).locator('option').evaluateAll((options) =>
      options.map((option) => {
        // evaluateAll types its elements as SVGElement | HTMLElement; an <option> is always an HTMLOptionElement.
        const listed = option as HTMLOptionElement;
        return listed.value;
      }),
    );
    expect(offered).toEqual(expect.arrayContaining([FREE_STRUCTURED, FREE_PLAIN]));
    for (const excluded of ['fixture/paid:free', 'fixture/unknown-price:free', 'fixture/non-text:free']) {
      expect(offered, 'paid, unpriced and non-text models are not offered').not.toContain(excluded);
    }

    await ui.refreshCatalog(page).click();
    await expect.poll(() => requests.to(MODELS_URL).length).toBe(2);
    await page.waitForTimeout(1_500);
    expect(requests.to(KEY_URL), '/key needs a connected key').toEqual([]);
    expect(requests.to(COMPLETIONS_URL)).toEqual([]);

    // Starting without a key is refused locally, without any request.
    await ui.startButton(page).click();
    await expect(ui.feedback(page)).toHaveText(anyLanguage('remote-unavailable'));
    await expect(ui.session(page)).toBeHidden();
    expect(requests.to(KEY_URL)).toEqual([]);
    expect(requests.to(COMPLETIONS_URL)).toEqual([]);
  });

  for (const [catalog, condition] of [
    ['offline', 'offline'],
    ['http-500', 'HTTP 500'],
  ] as const) {
    test(`reports an unavailable catalog (${condition}) and sends no generation`, async ({ page, observed }) => {
      const { requests } = observed;
      await stubOpenRouter(requests, { catalog });
      await openApp(page);
      await ui.intelligence(page).selectOption('remote');
      await expect(ui.remote(page), 'the catalog failure is visible').toContainText(
        catalog === 'http-500' ? /OpenRouter catalog HTTP 500/u : /OpenRouter catalog could not be fetched or decoded/u,
      );
      expect(requests.to(KEY_URL)).toEqual([]);
      expect(requests.to(COMPLETIONS_URL)).toEqual([]);
      await page.waitForTimeout(2_000);
      expect(requests.to(MODELS_URL), 'no automatic retry').toHaveLength(1);
    });
  }
});

test.describe('Gate C: key connected, remote autonomy started', () => {
  for (const model of [FREE_STRUCTURED, FREE_PLAIN]) {
    test(`sends only zero-price guarded requests for ${model}, and only when a turn is due`, async ({ page, observed }) => {
      test.setTimeout(150_000);
      const { requests } = observed;
      await stubOpenRouter(requests, { content: '{"preferences":{"illumination":0.6},"memory":"e2e fixture note","waitSec":20}' });
      await openApp(page);
      await connectRemote(page, requests, SENTINEL_KEY, model);
      await startSession(page, 'remote');
      await page.waitForTimeout(3_000);
      expect(requests.to(COMPLETIONS_URL), 'alone in the room: no cognitive turn is due').toEqual([]);

      const cohabitationAt = Date.now();
      await ui.cohabitation(page).click();
      await expect.poll(() => requests.to(COMPLETIONS_URL).length, 'the first generation is sent').toBeGreaterThanOrEqual(1);
      const first = requests.to(COMPLETIONS_URL)[0];
      expect(first.at - cohabitationAt, 'not before the first inhabitant is due').toBeGreaterThanOrEqual(1_300);
      // Initialisation with the connected key precedes the first generation.
      await expect.poll(() => requests.to(KEY_URL).length, '/key is read once the key is in use').toBeGreaterThanOrEqual(1);
      expect(await authorization(requests.to(KEY_URL)[0].request)).toBe(`Bearer ${SENTINEL_KEY}`);
      await expect.poll(() => requests.to(COMPLETIONS_URL).length, 'the second inhabitant follows').toBeGreaterThanOrEqual(2);
      const second = requests.to(COMPLETIONS_URL)[1];
      expect(second.at - first.at, 'at most one generation per 6 seconds').toBeGreaterThanOrEqual(5_700);

      const structured = model === FREE_STRUCTURED;
      for (const entry of requests.to(COMPLETIONS_URL)) {
        expect(await authorization(entry.request)).toBe(`Bearer ${SENTINEL_KEY}`);
        const body = CompletionBodySchema.parse(await entry.request.postDataJSON());
        expect(Object.keys(body).filter((field) => !REQUEST_FIELDS.includes(field)), 'no other request fields').toEqual([]);
        expect(body.model, 'one named free model, no models[] routing').toBe(model);
        expect(body).not.toHaveProperty('models');
        expect(body.stream).toBe(false);
        // The live API refuses a scalar top-level `max_price` with HTTP 400; the guards live in `provider` only.
        expect(body).not.toHaveProperty('max_price');
        // Fallbacks stay inside the zero-price catalog (`provider.max_price` binds every endpoint);
        // the revision needs no reasoning, and the free routes that think by default return no
        // content within the revision's budget (measured live).
        expect(body.provider, 'the zero-price guards').toEqual({
          allow_fallbacks: true,
          max_price: ZERO_PRICE,
          ...(structured ? { require_parameters: true } : {}),
        });
        expect(body.reasoning, 'reasoning is switched off').toEqual({ effort: 'none' });
        if (structured) expect(body.response_format).toMatchObject({ type: 'json_schema' });
      }

      // Both stubbed revisions were validated and applied to the actor that observed.
      await expect
        .poll(async () => (await readSnapshot(page)).world.agents.map((agent) => agent.preferences.illumination), { timeout: 15_000 })
        .toEqual([0.6, 0.6]);
      // The LAB shows the model that actually answered; more turns may follow.
      await expect
        .poll(async () => labField(await readLabRecord(page, 'provider'), 'actualModel'), { timeout: 15_000 })
        .toBe(ROUTED_MODEL);
      await expect
        .poll(async () => Number(labField(await readLabRecord(page, 'provider'), 'attemptsUsed')))
        .toBeGreaterThanOrEqual(2);
      expect(labField(await readLabRecord(page, 'provider'), 'attemptsCap')).toBe(30);
      await closeLab(page);
      await ui.exit(page).click();
    });
  }
});
