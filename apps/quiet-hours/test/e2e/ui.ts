/**
 * DOM-level access to the start screen, the session HUD and the LAB of
 * QUIET//HOURS. The suite reads what a person sees: no test hook is required
 * and none is installed. Expected strings come from the app's own
 * dictionaries, so a control is found by whichever language is active.
 */
import { expect } from '@playwright/test';
import type { Locator, Page, Response } from '@playwright/test';
import type { SessionView, WorldView } from '../../src/runtime/contracts.js';
import { translate } from '../../src/ui/i18n/index.js';
import type { TranslationKey } from '../../src/ui/i18n/index.js';

type Params = Record<string, string | number>;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Unanchored "RU or EN" alternation of one or more dictionary entries. */
const either = (keys: TranslationKey[], params?: Params): string =>
  keys.flatMap((key) => [translate('ru', key, params), translate('en', key, params)]).map(escapeRegExp).join('|');

/** Exact match of the RU or the EN rendering of a dictionary entry. */
export const anyLanguage = (key: TranslationKey, params?: Params): RegExp => new RegExp(`^(?:${either([key], params)})$`, 'u');
/** Contains the RU or the EN rendering of a dictionary entry. */
export const contains = (key: TranslationKey, params?: Params): RegExp => new RegExp(`(?:${either([key], params)})`, 'u');

/** The aim caption in RU or EN, its control's name translated in the same language as the caption. */
export const aimCaption = (key: 'aim.ready' | 'aim.far', name: TranslationKey): RegExp => new RegExp(
  `^(?:${(['ru', 'en'] as const).map((language) => escapeRegExp(translate(language, key, { name: translate(language, name) }))).join('|')})$`, 'u');

export const RESIDENTS = ['RESIDENT//01', 'RESIDENT//02'] as const;

const heading = (page: Page, key: TranslationKey) => ({ has: page.getByRole('heading', { name: anyLanguage(key) }) });
const summary = (page: Page, title: RegExp) => ({ has: page.locator(':scope > summary', { hasText: title }) });

export const ui = {
  root: (page: Page) => page.locator('#ui-root'),
  start: (page: Page) => page.locator('#ui-root > main.qh-start'),
  session: (page: Page) => page.locator('#ui-root > section.qh-session'),
  title: (page: Page) => page.locator('#ui-root h1'),
  subtitle: (page: Page) => page.locator('#ui-root header p.qh-muted'),
  story: (page: Page) => page.locator('#ui-root .qh-story'),
  language: (page: Page) => page.locator('#ui-root select:has(option[value="ru"]):has(option[value="en"])'),
  mode: (page: Page, mode: 'A' | 'B' | 'C') => page.locator(`#ui-root input[name="qh-mode"][value="${mode}"]`),
  /** Section "02 / Intelligence and provenance". */
  intelligenceSection: (page: Page) => page.locator('#ui-root section.qh-section', heading(page, 'intelligence')),
  /** The select choosing procedural, local, remote or replay. */
  intelligence: (page: Page) => ui.intelligenceSection(page).locator(':scope > label.qh-field > select'),
  remote: (page: Page) => ui.intelligenceSection(page).locator(':scope > section.qh-section', heading(page, 'remoteLabel')),
  remoteKey: (page: Page) => ui.remote(page).locator('input[type="password"]'),
  remoteConnect: (page: Page) => ui.remote(page).getByRole('button', { name: anyLanguage('connect') }),
  refreshCatalog: (page: Page) => ui.remote(page).getByRole('button', { name: anyLanguage('refreshCatalog') }),
  model: (page: Page) => ui.intelligenceSection(page).locator(':scope > section.qh-section', heading(page, 'model')),
  downloadButton: (page: Page) => ui.model(page).getByRole('button', { name: anyLanguage('download') }),
  replay: (page: Page) => ui.intelligenceSection(page).locator(':scope > section.qh-section', heading(page, 'replay')),
  recording: (page: Page) => ui.replay(page).locator('select'),
  checkDevice: (page: Page) => page.getByRole('button', { name: anyLanguage('checkDevice') }),
  startButton: (page: Page) => page.getByRole('button', { name: anyLanguage('start') }),
  /** Startup progress in the launch bar; hidden once the room is in. */
  roomStatus: (page: Page) => page.locator('#ui-root .qh-launch > .qh-room-status'),
  enterVr: (page: Page) => page.locator('#enter-vr'),
  exit: (page: Page) => page.locator('#exit-vr'),
  safety: (page: Page) => page.locator('#ui-root .qh-safety'),
  /** One line: mode · provenance · provider · r<revision> · m:ss. */
  status: (page: Page) => page.locator('#ui-root .qh-status'),
  pause: (page: Page) => ui.safety(page).getByRole('button', { name: new RegExp(`^(?:${either(['pause', 'resume'])})$`, 'u') }),
  mute: (page: Page) => ui.safety(page).getByRole('button', { name: new RegExp(`^(?:${either(['mute', 'unmute'])})$`, 'u') }),
  labButton: (page: Page) => ui.safety(page).getByRole('button', { name: anyLanguage('lab') }),
  cohabitation: (page: Page) => ui.safety(page).getByRole('button', { name: anyLanguage('cohabitation') }),
  viewpoints: (page: Page) => page.locator('#ui-root details.qh-viewpoints'),
  doorView: (page: Page) => ui.viewpoints(page).getByRole('button', { name: anyLanguage('door') }),
  /** The caption under the view naming what the aim rests on. */
  aim: (page: Page) => page.locator('#ui-root .qh-aim'),
  /** The collapsible consents of a session. */
  consents: (page: Page) => page.locator('#ui-root section.qh-session > details.qh-hud:not(.qh-viewpoints)'),
  notices: (page: Page) => page.locator('#ui-root .qh-notices'),
  /** Operation feedback of the start screen and the LAB. */
  feedback: (page: Page) => page.locator('#ui-root .qh-notices > p[role="status"]'),
  /** The notice row showing `code` in the active language. */
  notice: (page: Page, code: TranslationKey, params?: Params) =>
    ui.notices(page).locator('.qh-notice').filter({ has: page.locator('p', { hasText: contains(code, params) }) }),
  lab: (page: Page) => page.locator('#ui-root aside.qh-lab'),
  /** A collapsible LAB record identified by its summary title. */
  labSection: (page: Page, key: TranslationKey) => ui.lab(page).locator('details').filter(summary(page, anyLanguage(key))),
  /** The LAB record of one inhabitant, titled by its actor id. */
  labAgent: (page: Page, actorId: string) =>
    ui.lab(page).locator('details').filter(summary(page, new RegExp(`^${escapeRegExp(actorId)}$`, 'u'))),
  /** Replay transport, shown only while playing a recording. */
  transport: (page: Page) => page.locator('#ui-root .qh-hud.qh-stack'),
  transportButton: (page: Page) => ui.transport(page).getByRole('button', { name: new RegExp(`^(?:${either(['play', 'pause'])})$`, 'u') }),
  seek: (page: Page) => ui.transport(page).locator('input[type="number"]'),
  speed: (page: Page) => ui.transport(page).locator('select'),
  fork: (page: Page) => ui.transport(page).getByRole('button', { name: anyLanguage('fork') }),
  sessions: (page: Page) => page.locator('#ui-root ul.qh-sessions > li'),
  importInput: (page: Page) => page.getByLabel(anyLanguage('import')),
};

export async function selectLanguage(page: Page, language: 'ru' | 'en'): Promise<void> {
  await ui.language(page).selectOption(language);
  await expect(ui.root(page)).toHaveAttribute('lang', language);
  await expect(ui.language(page)).toHaveValue(language);
}

export type IntelligenceChoice = 'procedural' | 'local' | 'remote' | 'replay' | 'demo';

const PROVENANCE_OF: Record<Exclude<IntelligenceChoice, 'replay'>, TranslationKey> = {
  procedural: 'provenance.procedural-baseline',
  local: 'provenance.live-local',
  remote: 'provenance.live-remote',
  demo: 'provenance.scripted-demo',
};

/**
 * Opens the built app and waits for its interface. The world preloads the room
 * first; under software rendering and load that takes several seconds.
 */
export async function openApp(page: Page): Promise<Response | null> {
  const response = await page.goto('./');
  await expect(ui.start(page), 'the start screen mounts').toBeVisible({ timeout: 60_000 });
  return response;
}

/**
 * Starts a session from the start screen and waits until it is running.
 * `demo` is the authored SCRIPTED//DEMO recording; `replay` needs `recordingId`.
 */
export async function startSession(
  page: Page,
  choice: IntelligenceChoice,
  options: { mode?: 'A' | 'B' | 'C'; recordingId?: string } = {},
): Promise<void> {
  await expect(ui.start(page)).toBeVisible();
  await ui.intelligence(page).selectOption(choice === 'demo' ? 'replay' : choice);
  if (choice === 'demo' || options.recordingId !== undefined) await ui.recording(page).selectOption(options.recordingId ?? 'scripted-demo');
  if (options.mode && choice !== 'replay' && choice !== 'demo') await ui.mode(page, options.mode).check();
  await ui.startButton(page).click();
  await expect(ui.session(page), 'Start must open a session').toBeVisible({ timeout: 45_000 });
  await expect(ui.start(page)).toBeHidden();
  if (choice !== 'replay') await expect(ui.status(page)).toHaveText(contains(PROVENANCE_OF[choice]));
}

export interface StatusLine {
  mode: string;
  provenance: string;
  provider: string;
  revision: number;
  /** Simulation time shown as m:ss, in milliseconds. */
  timeMs: number;
}

/** Parses the HUD status line. */
export async function readStatus(page: Page): Promise<StatusLine> {
  await expect(ui.status(page)).not.toBeEmpty();
  const parts = ((await ui.status(page).textContent()) ?? '').split(' · ').map((part) => part.trim());
  const time = /^(\d+):(\d{2})$/u.exec(parts.at(-1) ?? '');
  const revision = /^[rр](\d+)$/u.exec(parts.at(-2) ?? '');
  if (parts.length < 4 || time === null || revision === null) throw new Error(`Unexpected status line "${parts.join(' · ')}"`);
  return {
    mode: parts[0],
    provenance: parts[1],
    provider: parts.slice(2, -2).join(' · '),
    revision: Number(revision[1]),
    timeMs: Number(time[1]) * 60_000 + Number(time[2]) * 1_000,
  };
}

/** Opens the LAB when closed; the caller closes it before clicking covered controls. */
export async function openLab(page: Page): Promise<Locator> {
  const lab = ui.lab(page);
  if (!(await lab.isVisible())) await ui.labButton(page).click();
  await expect(lab).toBeVisible();
  return lab;
}

export async function closeLab(page: Page): Promise<void> {
  if (await ui.lab(page).isVisible()) await ui.lab(page).getByRole('button', { name: anyLanguage('close'), exact: true }).click();
  await expect(ui.lab(page)).toBeHidden();
}

/** The "State and shared controls" record of the LAB: the session and world views the UI holds. */
export interface SessionSnapshot {
  session: SessionView;
  world: WorldView;
}

async function readRecord(page: Page, section: Locator): Promise<unknown> {
  await openLab(page);
  return JSON.parse((await section.locator('pre').textContent()) ?? '') as unknown;
}

/** Exactly what the LAB is showing as session state; it updates when the UI updates. */
export async function readSnapshot(page: Page): Promise<SessionSnapshot> {
  const record = await readRecord(page, ui.lab(page).locator('details').first());
  if (record === null || typeof record !== 'object' || !('session' in record) || !('world' in record)) {
    throw new Error(`Unexpected LAB state record: ${JSON.stringify(record)}`);
  }
  // The LAB renders the AppSnapshot views verbatim; tests read their documented fields.
  return record as SessionSnapshot;
}

/** Any other LAB record as the JSON it shows. */
export function readLabRecord(page: Page, key: TranslationKey): Promise<unknown> {
  return readRecord(page, ui.labSection(page, key));
}

/** Elements of the UI that are wider than their box: content cut off or pushing a scrollbar. */
export function horizontalOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const offenders: string[] = [];
    const describe = (element: Element): string => {
      const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/u) : [];
      return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes.length ? `.${classes.join('.')}` : ''}`;
    };
    const documentElement = document.documentElement;
    if (documentElement.scrollWidth > documentElement.clientWidth + 1) {
      offenders.push(`html scrollWidth ${documentElement.scrollWidth} > ${documentElement.clientWidth}`);
    }
    for (const element of document.querySelectorAll('#ui-root, #ui-root *')) {
      if (!element.checkVisibility()) continue;
      // Visually hidden text (`.qh-sr`) is clipped to a one-pixel box on purpose; it lays nothing out.
      if (element.closest('.qh-sr')) continue;
      if (element.scrollWidth > element.clientWidth + 1) offenders.push(`${describe(element)} scrollWidth ${element.scrollWidth} > ${element.clientWidth}`);
    }
    return offenders;
  });
}

/** Presses Tab until `target` holds focus, without any pointer use. */
export async function tabTo(page: Page, target: Locator, maxPresses = 40): Promise<void> {
  await expect(target, 'the keyboard target is present').toBeVisible();
  for (let presses = 0; presses < maxPresses; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target, `reachable with at most ${maxPresses} Tab presses`).toBeFocused();
}

/** A keyboard-focused control shows where the focus is. */
export async function expectFocusVisible(target: Locator): Promise<void> {
  await expect(target).toBeFocused();
  expect(await target.evaluate((element) => element.matches(':focus-visible')), 'matches :focus-visible').toBe(true);
  const outline = await target.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
  });
  expect(outline.style, 'computed outline-style').not.toBe('none');
  expect(outline.width, 'computed outline-width in px').toBeGreaterThan(0);
}
