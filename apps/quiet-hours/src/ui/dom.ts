import type { AppBridge, AppSnapshot, Intelligence, Language, RemoteKeyState, RemoteKeyView, StartOptions } from '../runtime/contracts.js';
import type { ExperienceMode, Survey } from '../simulation/types.js';
import { translate, noticeText } from './i18n/index.js';
import type { TranslationKey } from './i18n/index.js';
import { formatBytes, formatLab, selectUiView, writeText } from './view-model.js';
import type { UiBinding } from './binding.js';
import './styles.css';

/** Stroke paths of the control icons (24-unit grid); a label always names the control too. */
const ICONS = {
  play: ['M8 5.5 19 12 8 18.5z'],
  pause: ['M8 5.5v13M16 5.5v13'],
  volume: ['M4 9.5h3.5L12 5.5v13l-4.5-4H4z', 'M15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10'],
  download: ['M12 4.5v11', 'M7.5 11.5 12 16l4.5-4.5', 'M5 16.5v1.5A1.5 1.5 0 0 0 6.5 19.5h11a1.5 1.5 0 0 0 1.5-1.5v-1.5'],
  volumeOff: ['M4 9.5h3.5L12 5.5v13l-4.5-4H4z', 'm16 9.5 5 5m0-5-5 5'],
  close: ['M6.5 6.5l11 11M17.5 6.5l-11 11'],
  headset: ['M3.5 10a3.5 3.5 0 0 1 3.5-3.5h10A3.5 3.5 0 0 1 20.5 10v3.5a3 3 0 0 1-3 3h-2.2l-1.6-1.8h-2.4l-1.6 1.8H6.5a3 3 0 0 1-3-3z'],
  exit: ['M13.5 4.5h-6A1.5 1.5 0 0 0 6 6v12a1.5 1.5 0 0 0 1.5 1.5h6', 'M11 12h9.5M17.5 9l3 3-3 3'],
  lab: ['M9.5 3.5h5M10 3.5v5.2L5.2 17a2 2 0 0 0 1.7 3h10.2a2 2 0 0 0 1.7-3L14 8.7V3.5', 'M8 14.5h8'],
  plus: ['M12 5.5v13M5.5 12h13'],
  shield: ['M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z', 'm9 12 2 2 4-4.5'],
  info: ['M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15z', 'M12 11v5M12 8v.2'],
  fork: ['M6.5 4.5v13a2 2 0 0 0 2 2h1', 'M4.5 6.5a2 2 0 1 0 4 0 2 2 0 1 0-4 0z', 'M15.5 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0z', 'M6.5 12c5.5 0 4-1.5 9-2'],
  // The badge of the key: one standing, one icon; two paths each, so one slot serves them all.
  keyNone: ['M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15z', 'M8 12h8'],
  keyCheck: ['M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15z', 'M12 7.5V12l3 2'],
  keyUnchecked: ['M5 10.5a10 10 0 0 1 3.5-2.2M15.5 8.5a10 10 0 0 1 3.5 2M8.5 13.5a6 6 0 0 1 3-1.6M14 12.3a6 6 0 0 1 1.5.9M11.3 16.3a2 2 0 0 1 1.4 0', 'm4.5 4.5 15 15'],
  keyRefused: ['M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15z', 'm9.25 9.25 5.5 5.5M14.75 9.25l-5.5 5.5'],
  keyError: ['M12 4 3.5 19h17z', 'M12 10v4M12 16.5v.2'],
} as const;
type IconName = keyof typeof ICONS;
const SVG_NS = 'http://www.w3.org/2000/svg';

export interface KeyBadge {
  state: RemoteKeyState;
  icon: IconName;
  text: string;
}

const KEY_ICONS: Record<RemoteKeyState, IconName> = {
  none: 'keyNone', checking: 'keyCheck', connected: 'shield', unverified: 'keyUnchecked', refused: 'keyRefused', error: 'keyError',
};

/** The badge under the key field: one sentence, one icon and one colour for each standing of the key. */
export function keyBadge(key: RemoteKeyView | undefined, language: Language): KeyBadge {
  const state = key?.state ?? 'none';
  const reason: Record<string, string> = key?.reason === undefined ? {} : { reason: translate(language, `keyReason.${key.reason}`) };
  let text = translate(language, `keyBadge.${state}`);
  if (state === 'connected') {
    if (!key?.saved) text = translate(language, 'keyBadge.connectedPageOnly');
    if (key?.freeRemaining !== undefined) text += translate(language, 'keyBadge.quota', { remaining: key.freeRemaining });
  } else if (state === 'unverified') {
    text = translate(language, key?.saved ? 'keyBadge.unverifiedSaved' : 'keyBadge.unverified', reason);
  } else if (state === 'refused') {
    text = translate(language, 'keyBadge.refused', reason);
  }
  return { state, icon: KEY_ICONS[state], text };
}

/** Form drafts are local; every world/safety value comes from the bridge snapshot. */
export function createDomUi(root: HTMLElement, bridge: AppBridge, baseUrl: string): UiBinding {
  const doc = root.ownerDocument;
  let snapshot = bridge.getSnapshot();
  let destroyed = false;
  let previousLanguage: Language | null = null;
  let skippedSurveyId: string | null = null;
  const cleanups: (() => void)[] = [];
  const translations: { element: HTMLElement; key: TranslationKey }[] = [];
  const modeTitles: HTMLElement[] = [];
  const ariaLabels: { element: HTMLElement; key: TranslationKey }[] = [];
  const labRows = new Map<string, { details: HTMLDetailsElement; summary: HTMLElement; pre: HTMLElement }>();
  const noticeTimers = new Map<number, ReturnType<typeof setTimeout>>();
  /** One row per notice, kept while the notice is: a kept row is not announced again when another one arrives. */
  const noticeRows = new Map<number, HTMLElement>();
  const originalLanguage = root.getAttribute('lang');
  const existingEnter = root.querySelector<HTMLButtonElement>('#enter-vr');
  const existingExit = root.querySelector<HTMLButtonElement>('#exit-vr');
  const savedButtons = [existingEnter, existingExit].filter((button): button is HTMLButtonElement => button !== null);
  for (const button of savedButtons) button.remove();
  const originalChildren = [...root.childNodes];
  root.replaceChildren();
  root.classList.remove('qh-boot');
  root.lang = snapshot.language;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, parent?: HTMLElement, className?: string): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    parent?.append(node);
    return node;
  }
  function labelled<K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, key: TranslationKey, className?: string) {
    const node = element(tag, parent, className);
    translations.push({ element: node, key });
    writeText(node, translate(snapshot.language, key));
    return node;
  }
  /** A mode name breaks after its "//" on a narrow screen, not inside a word. */
  function soften(node: HTMLElement): void {
    const [head, ...tail] = (node.textContent ?? '').split('//');
    if (tail.length === 0) return;
    node.replaceChildren(doc.createTextNode(`${head}//`), doc.createElement('wbr'), doc.createTextNode(tail.join('//')));
  }
  /** A named control with an icon before its label; the label stays its accessible name. */
  function icon(parent: HTMLElement, name: IconName): { set(next: IconName): void } {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const paths = ICONS[name].map((d) => {
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
      return path;
    });
    const slot = element('span', parent, 'qh-icon');
    slot.append(svg);
    return {
      set(next) {
        for (const [index, d] of ICONS[next].entries()) paths[index].setAttribute('d', d);
      },
    };
  }
  function listen(node: EventTarget, name: string, callback: EventListener, capture = false): void {
    node.addEventListener(name, callback, capture);
    cleanups.push(() => node.removeEventListener(name, callback, capture));
  }
  /** A named control with an optional icon before its label; the label stays its accessible name. */
  function build(parent: HTMLElement, key: TranslationKey, callback: () => void, className?: string, iconName?: IconName) {
    const button = element('button', parent, className);
    button.type = 'button';
    const swap = iconName ? icon(button, iconName) : undefined;
    const label = labelled('span', button, key);
    listen(button, 'click', callback);
    return { button, label, swap };
  }
  function action(parent: HTMLElement, key: TranslationKey, callback: () => void, className?: string, iconName?: IconName): HTMLButtonElement {
    return build(parent, key, callback, className, iconName).button;
  }
  /** An icon-only control whose accessible name follows the language. */
  function named(parent: HTMLElement, key: TranslationKey, callback: () => void, iconName: IconName): HTMLButtonElement {
    const button = element('button', parent, 'qh-icon-button');
    button.type = 'button';
    icon(button, iconName);
    ariaLabels.push({ element: button, key });
    button.setAttribute('aria-label', translate(snapshot.language, key));
    listen(button, 'click', callback);
    return button;
  }
  function field(parent: HTMLElement, key: TranslationKey, type: string, className = 'qh-field'): HTMLInputElement {
    const label = element('label', parent, className);
    labelled('span', label, key);
    const input = element('input', label);
    input.type = type;
    return input;
  }
  function checkbox(parent: HTMLElement, key: TranslationKey): HTMLInputElement {
    const label = element('label', parent);
    const input = element('input', label);
    input.type = 'checkbox';
    labelled('span', label, key);
    return input;
  }
  function section(parent: HTMLElement, key: TranslationKey, className?: string): HTMLElement {
    const node = element('section', parent, className ? `qh-section ${className}` : 'qh-section');
    labelled('h2', node, key);
    return node;
  }
  function selectField(parent: HTMLElement, key: TranslationKey): HTMLSelectElement {
    const label = element('label', parent, 'qh-field');
    labelled('span', label, key);
    return element('select', label);
  }
  function feedback(code: string, params?: Record<string, string | number>): void {
    writeText(operationFeedback, noticeText(snapshot.language, { code, params }));
  }
  async function run(task: () => Promise<unknown>): Promise<void> {
    try { await task(); } catch { if (!destroyed) feedback('notice.operation-failed', { detail: '' }); }
  }

  const fontStyle = element('style', root);
  // Runtime base injection keeps WOFF2 requests inside the nested Pages prefix.
  const fontBase = `${baseUrl.replace(/\/?$/u, '/')}assets/fonts/`;
  const fontFaces = [
    ['Geologica', 'geologica-cyrillic-ext.woff2', 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F'],
    ['Geologica', 'geologica-cyrillic.woff2', 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'],
    ['Geologica', 'geologica-latin.woff2', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'],
    ['Unbounded', 'unbounded-cyrillic-ext.woff2', 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F'],
    ['Unbounded', 'unbounded-cyrillic.woff2', 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'],
    ['Unbounded', 'unbounded-latin.woff2', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'],
  ];
  fontStyle.textContent = fontFaces.map(([family, file, range]) => `@font-face { font-family: ${family}; font-style: normal; font-weight: ${family === 'Unbounded' ? '200 900' : '100 900'}; font-display: swap; src: url(${JSON.stringify(fontBase + file)}) format('woff2'); unicode-range: ${range}; }`).join('\n');

  // --- Start screen ---------------------------------------------------------------------------
  const start = element('main', root, 'qh-start qh-interactive');
  const header = element('header', start, 'qh-header');
  const masthead = element('div', header, 'qh-masthead');
  // The house lockup of the author's experiences: the mark, the name, the subject line.
  const lockup = element('div', masthead, 'qh-lockup');
  const mark = element('span', lockup, 'qh-mark'); mark.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < 3; index++) element('i', mark);
  const brand = element('div', lockup, 'qh-brand');
  const name = element('b', brand);
  writeText(element('span', name), 'QUIET');
  writeText(element('span', name, 'qh-slash'), ' //');
  writeText(element('span', name), 'HOURS');
  labelled('small', brand, 'brandTagline');
  labelled('p', masthead, 'subtitle', 'qh-muted');
  labelled('h1', masthead, 'title');
  labelled('p', masthead, 'story', 'qh-story');
  const languageLabel = element('label', header, 'qh-language');
  labelled('span', languageLabel, 'language', 'qh-sr');
  const language = element('select', languageLabel);
  for (const [value, name] of [['ru', 'RU'], ['en', 'EN']]) {
    const option = element('option', language);
    option.value = value;
    writeText(option, name);
  }
  listen(language, 'change', () => bridge.setLanguage(language.value as Language));

  const modeGroup = element('fieldset', start, 'qh-section');
  labelled('legend', modeGroup, 'modes');
  const modeInputs: HTMLInputElement[] = [];
  for (const value of ['A', 'B', 'C'] as const) {
    const label = element('label', modeGroup, 'qh-choice');
    const radio = element('input', label);
    radio.type = 'radio'; radio.name = 'qh-mode'; radio.value = value; radio.checked = value === 'A';
    const copy = element('span', label);
    const title = labelled('span', copy, `mode${value}`);
    modeTitles.push(title);
    soften(title);
    labelled('small', copy, `mode${value}Detail`);
    modeInputs.push(radio);
    listen(radio, 'change', () => {
      if (value !== 'A' && intelligence.value === 'procedural') intelligence.value = 'local';
      if (value === 'A') intelligence.value = 'procedural';
      refreshSelection();
    });
  }

  const intelligenceSection = section(start, 'intelligence');
  const intelligence = selectField(intelligenceSection, 'intelligenceChoice');
  for (const [value, key] of [['procedural', 'procedural'], ['local', 'local'], ['remote', 'remote'], ['replay', 'replay']] as const) {
    const option = labelled('option', intelligence, key);
    option.value = value;
  }
  const provenance = element('p', intelligenceSection, 'qh-note');
  icon(provenance, 'info');
  const provenanceText = element('span', provenance);
  listen(intelligence, 'change', () => {
    if (intelligence.value === 'procedural') modeInputs[0].checked = true;
    else if (modeInputs[0].checked && ['local', 'remote'].includes(intelligence.value)) modeInputs[2].checked = true;
    refreshSelection();
    if (intelligence.value === 'local') void run(() => bridge.refreshModelStatus());
  });

  const modelBlock = section(intelligenceSection, 'model');
  const modelText = element('pre', modelBlock);
  const modelProgress = element('div', modelBlock, 'qh-progress');
  const modelBar = element('i', modelProgress);
  const modelFiles = element('pre', modelBlock, 'qh-file-list');
  // One line under the model's name that says what is happening to it now, spoken as it changes.
  const modelHeadline = element('p', modelBlock, 'qh-model-status');
  modelHeadline.setAttribute('role', 'status');
  const license = labelled('a', modelBlock, 'license');
  license.target = '_blank'; license.rel = 'noopener noreferrer';
  const licenseNote = element('p', modelBlock, 'qh-muted');
  const modelButtons = element('div', modelBlock, 'qh-row');
  const download = action(modelButtons, 'download', () => void run(() => bridge.downloadModel()), 'qh-primary', 'download');
  const cancel = action(modelButtons, 'cancel', () => void run(() => bridge.cancelDownload()), 'qh-bordered');
  action(modelButtons, 'clearCache', () => void run(() => bridge.clearModelCache()), 'qh-quiet qh-danger');
  labelled('p', modelBlock, 'cachePrivacy', 'qh-muted');

  const remoteBlock = section(intelligenceSection, 'remoteLabel');
  labelled('p', remoteBlock, 'remoteDisclosure');
  labelled('p', remoteBlock, 'keyPrivacy', 'qh-muted');
  const key = field(remoteBlock, 'key', 'password');
  key.autocomplete = 'off'; key.spellcheck = false; key.required = true;
  // The standing of the key, in view for as long as the block is: a toast passes, this stays.
  const keyState = element('p', remoteBlock, 'qh-key-badge');
  keyState.id = 'qh-key-badge';
  const keyStateIcon = icon(keyState, 'keyNone');
  const keyStateText = element('span', keyState);
  key.setAttribute('aria-describedby', keyState.id);
  const remoteButtons = element('div', remoteBlock, 'qh-row');
  const { button: connect, label: connectLabel } = build(remoteButtons, 'connect', () => {
    // Never keep a key in form state, snapshots, attributes, logs or StartOptions.
    if (!key.reportValidity()) return;
    void run(() => {
      try { return bridge.connectRemote(key.value); }
      finally { key.value = ''; }
    });
  }, 'qh-primary');
  const forget = action(remoteButtons, 'disconnect', () => { key.value = ''; bridge.disconnectRemote(); }, 'qh-bordered');
  action(remoteButtons, 'refreshCatalog', () => void run(() => bridge.refreshRemoteCatalog()), 'qh-quiet');
  // OpenRouter's free router is the only route: the platform picks a free model per request.
  const route = element('div', remoteBlock, 'qh-route');
  const routeLabel = element('strong', route);
  translations.push({ element: routeLabel, key: 'route' });
  writeText(routeLabel, translate(snapshot.language, 'route'));
  const routeHint = element('span', route);
  translations.push({ element: routeHint, key: 'freeRouterHint' });
  writeText(routeHint, translate(snapshot.language, 'freeRouterHint'));
  const cap = field(remoteBlock, 'cap', 'number');
  cap.min = '30'; cap.max = '50'; cap.step = '1'; cap.value = '30';
  listen(cap, 'change', () => { if (cap.reportValidity()) bridge.setRemoteCap(Number(cap.value)); });
  // The catalog's own failure, when it has one: the badge speaks of the key, this of the route.
  const remoteCatalog = element('p', remoteBlock, 'qh-muted');
  const remoteSignals = checkbox(remoteBlock, 'remoteSignals');

  const replayBlock = section(intelligenceSection, 'replay');
  labelled('p', replayBlock, 'replayDetail');
  const recording = selectField(replayBlock, 'recording');
  const demo = labelled('option', recording, 'demo');
  demo.value = 'scripted-demo';
  /** Bundled recordings of the published catalogue; the authored demo is always offered. */
  const bundled = new Set<string>([demo.value]);
  const bundledOptions = new Set<HTMLOptionElement>([demo]);
  void run(async () => {
    for (const item of await bridge.listRecordings()) {
      bundled.add(item.id);
      if ([...recording.options].some((option) => option.value === item.id)) continue;
      const option = element('option', recording);
      option.value = item.id;
      writeText(option, `${item.label} · ${Math.round(item.durationSec)} s`);
      bundledOptions.add(option);
    }
  });

  const deviceSection = section(start, 'device');
  // The check answers in three lines that say what each capability means for this experience.
  const support = element('ul', deviceSection, 'qh-device-verdict');
  const verdictVr = element('li', support), verdictFlat = element('li', support), verdictGpu = element('li', support);
  action(deviceSection, 'checkDevice', () => void run(async () => { await bridge.detectDevice(); feedback('notice.deviceChecked'); }), 'qh-bordered', 'shield');
  labelled('p', deviceSection, 'deviceDetail', 'qh-muted');
  const desktopHelp = labelled('p', deviceSection, 'desktopHelp');
  labelled('p', deviceSection, 'vrHelp');
  const volume = field(deviceSection, 'volume', 'range');
  volume.min = '0'; volume.max = '1'; volume.step = '0.01';
  listen(volume, 'input', () => bridge.setVolume(Number(volume.value)));
  const persistPhysical = checkbox(deviceSection, 'persistPhysical');
  const warning = labelled('p', deviceSection, 'warning', 'qh-warning');
  warning.id = 'qh-start-warning';

  // The launch bar stays within reach while the setup scrolls. On a headset "Enter VR" is the Primary action; elsewhere Start is.
  const launch = element('div', start, 'qh-launch');
  const startAction = build(launch, 'start', () => void run(async () => {
    const result = await bridge.start(startOptions());
    if (!result.ok) feedback(result.failure ?? 'notice.operation-failed', { detail: '' });
  }), 'qh-primary');
  const startButton = startAction.button;
  startButton.setAttribute('aria-describedby', warning.id);
  // Read by Start rather than announced: a counter that speaks eighteen times is noise.
  const roomStatus = element('p', launch, 'qh-room-status');
  roomStatus.id = 'qh-room-status';
  launch.prepend(roomStatus);
  startButton.setAttribute('aria-describedby', `${warning.id} ${roomStatus.id}`);
  let onStartScreen = true;
  const enterVr = existingEnter ?? element('button');
  enterVr.id = 'enter-vr'; enterVr.type = 'button'; enterVr.className = '';
  enterVr.replaceChildren();
  icon(enterVr, 'headset');
  const enterVrLabel = element('span', enterVr);
  translations.push({ element: enterVrLabel, key: 'enterVr' });
  writeText(enterVrLabel, translate(snapshot.language, 'enterVr'));
  listen(enterVr, 'click', () => void run(async () => {
    // From the start screen one press does both, in this order: the session begins as chosen on the screen, and the headset is entered while the press still counts.
    if (onStartScreen) {
      const result = await bridge.start(startOptions());
      if (!result.ok) { feedback(result.failure ?? 'notice.operation-failed', { detail: '' }); return; }
    }
    bridge.enterXr();
  }));

  const sessionsSection = section(start, 'sessions');
  const sessionsList = element('ul', sessionsSection, 'qh-sessions');
  const fileActions = element('div', sessionsSection, 'qh-row');
  const importInput = field(sessionsSection, 'import', 'file', 'qh-field qh-file');
  importInput.accept = '.json,application/json';
  listen(importInput, 'change', () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    void run(async () => {
      const result = await bridge.importSession(file);
      feedback(result.ok ? 'notice.importOk' : result.failure ?? 'invalid');
    });
  });
  const exportButton = action(fileActions, 'export', () => void exportCurrent(), 'qh-bordered');
  labelled('p', sessionsSection, 'importLimit', 'qh-muted');

  // --- Session HUD ----------------------------------------------------------------------------
  const session = element('section', root, 'qh-session');
  const safety = element('div', session, 'qh-hud qh-safety');
  safety.setAttribute('role', 'group');
  const safetyHead = element('div', safety, 'qh-hud-head');
  const status = element('p', safetyHead, 'qh-status');
  const safetyButtons = element('div', safety, 'qh-row');
  const { button: pause, label: pauseLabel, swap: pauseIcon } = build(safetyButtons, 'pause', () => snapshot.session?.paused ? bridge.resume() : bridge.pause(), undefined, 'pause');
  const { button: mute, label: muteLabel, swap: muteIcon } = build(safetyButtons, 'mute', () => bridge.setMuted(!snapshot.muted), undefined, 'volume');
  const exit = existingExit ?? element('button');
  exit.id = 'exit-vr'; exit.type = 'button'; exit.className = 'qh-bordered';
  exit.replaceChildren();
  icon(exit, 'exit');
  const exitLabel = element('span', exit);
  translations.push({ element: exitLabel, key: 'exit' });
  writeText(exitLabel, translate(snapshot.language, 'exit'));
  safetyButtons.append(exit);
  listen(exit, 'click', () => {
    void run(() => bridge.exit());
  });
  action(safetyButtons, 'lab', () => bridge.setLabOpen(!snapshot.labOpen), 'qh-bordered', 'lab');
  const cohabitation = action(safety, 'cohabitation', () => bridge.beginCohabitation(), 'qh-primary', 'plus');
  const unsaved = labelled('p', safety, 'unsaved', 'qh-muted');

  const views = element('details', session, 'qh-hud qh-viewpoints');
  labelled('summary', views, 'viewpoints');
  const viewButtons = element('div', views, 'qh-row');
  for (const [keyName, viewpoint] of [['standing', 'floor_standing'], ['seated', 'floor_seated'], ['door', 'door'], ['ladder', 'ladder'], ['nightstands', 'nightstands'], ['lower', 'lower_bed'], ['windowBed', 'window_bed']] as const) {
    action(viewButtons, keyName, () => bridge.setViewpoint(viewpoint), 'qh-bordered');
  }
  action(viewButtons, 'upper', () => { upperConfirmation.hidden = false; upperAccept.focus(); }, 'qh-bordered');
  action(viewButtons, 'floorReturn', () => bridge.returnToFloor(), 'qh-bordered');
  const upperConfirmation = element('div', views);
  upperConfirmation.hidden = true;
  labelled('p', upperConfirmation, 'upperConfirm');
  const upperRow = element('div', upperConfirmation, 'qh-row');
  const upperAccept = action(upperRow, 'upper', () => { upperConfirmation.hidden = true; bridge.enterUpperBerth(); }, 'qh-primary');
  action(upperRow, 'cancelChoice', () => { upperConfirmation.hidden = true; }, 'qh-bordered');

  const inputs = element('details', session, 'qh-hud');
  labelled('summary', inputs, 'consents');
  labelled('p', inputs, 'inputsPrivacy');
  for (const [keyName, kind] of [['microphone', 'microphone'], ['tracking', 'tracking'], ['synthetic', 'synthetic']] as const) {
    const input = checkbox(inputs, keyName);
    listen(input, 'change', () => bridge.setPhysicalConsent(kind, input.checked));
  }

  const replayTransport = element('div', session, 'qh-hud qh-stack');
  labelled('h2', replayTransport, 'replayTransport');
  const { label: replayLabel, swap: replayIcon } = build(replayTransport, 'play', () => snapshot.session?.paused ? bridge.replayPlay() : bridge.replayPause(), undefined, 'pause');
  const seek = field(replayTransport, 'seek', 'number');
  seek.min = '0'; seek.step = '0.25';
  listen(seek, 'change', () => { if (seek.reportValidity()) bridge.replaySeek(Number(seek.value) * 1000); });
  const speed = selectField(replayTransport, 'speed');
  for (const rate of [0.25, 0.5, 1, 2, 4]) {
    const option = element('option', speed); option.value = String(rate); writeText(option, `${rate}×`);
  }
  listen(speed, 'change', () => bridge.replaySetSpeed(Number(speed.value) as 0.25 | 0.5 | 1 | 2 | 4));
  action(replayTransport, 'fork', () => void run(async () => {
    const result = await bridge.forkReplay('A', 'procedural');
    if (!result.ok) feedback(result.failure ?? 'notice.operation-failed', { detail: '' });
  }), 'qh-bordered', 'fork');
  labelled('p', replayTransport, 'forkDetail', 'qh-muted');

  const veil = element('div', session, 'qh-veil');
  const veilContent = element('div', veil);
  labelled('p', veilContent, 'veil');
  const veilButtons = element('div', veilContent, 'qh-row');
  action(veilButtons, 'floorReturn', () => bridge.returnToFloor(), 'qh-primary');
  action(veilButtons, 'reseat', () => bridge.enterUpperBerth(), 'qh-bordered');

  // What the aim rests on: a caption under the middle of the view and, while the pointer is locked
  // there, a reticle at its centre. Decorative for assistive technology: a press is announced by its result.
  const aim = element('p', session, 'qh-aim');
  aim.setAttribute('aria-hidden', 'true');
  const reticle = element('span', session, 'qh-reticle');
  reticle.setAttribute('aria-hidden', 'true');
  listen(doc, 'pointerlockchange', updateAim);

  const lab = element('aside', root, 'qh-lab');
  lab.setAttribute('aria-label', 'LAB');
  const labHeader = element('header', lab);
  labelled('h2', labHeader, 'labTitle');
  const labCloseButton = named(labHeader, 'close', () => bridge.setLabOpen(false), 'close');
  labelled('p', lab, 'labDisclaimer', 'qh-muted');
  const labContent = element('div', lab);
  const labActions = element('div', lab, 'qh-row');
  action(labActions, 'export', () => void exportCurrent(), 'qh-bordered');
  action(labActions, 'reset', () => {
    if (doc.defaultView?.confirm(translate(snapshot.language, 'resetConfirm'))) void run(() => bridge.resetRoom());
  }, 'qh-quiet qh-danger');

  const survey = section(start, 'survey', 'qh-survey');
  survey.hidden = true;
  labelled('p', survey, 'surveyPrivacy');
  const surveyInputs = new Map<keyof Omit<Survey, 'submittedAt' | 'note'>, HTMLSelectElement>();
  for (const keyName of ['comfort', 'privacy', 'predictability', 'control', 'crampedness', 'presence'] as const) {
    const select = selectField(survey, keyName);
    const empty = element('option', select); empty.value = ''; writeText(empty, '—');
    for (let value = 1; value <= 5; value++) { const option = element('option', select); option.value = String(value); writeText(option, value); }
    surveyInputs.set(keyName, select);
  }
  const surveyActions = element('div', survey, 'qh-row');
  action(surveyActions, 'surveySubmit', () => void run(async () => {
    if ([...surveyInputs.values()].some((select) => !select.value)) { surveyInputs.values().next().value?.focus(); return; }
    const values = Object.fromEntries([...surveyInputs].map(([keyName, select]) => [keyName, Number(select.value)])) as Omit<Survey, 'submittedAt' | 'note'>;
    await bridge.submitSurvey({ ...values, submittedAt: new Date().toISOString() });
    survey.hidden = true;
    feedback('notice.survey-saved');
  }), 'qh-primary');
  action(surveyActions, 'skip', () => { skippedSurveyId = snapshot.lastEnded?.id ?? null; survey.hidden = true; }, 'qh-quiet');
  const notices = element('div', root, 'qh-notices');
  notices.setAttribute('aria-live', 'polite');
  const operationFeedback = element('p', notices);
  operationFeedback.setAttribute('role', 'status');
  const noticeList = element('div', notices);

  function startOptions(): StartOptions {
    const selected = intelligence.value as Intelligence;
    return {
      mode: (modeInputs.find((radio) => radio.checked)?.value ?? 'A') as ExperienceMode,
      intelligence: selected === 'replay' && bundled.has(recording.value) ? 'demo' : selected,
      language: snapshot.language, volume: snapshot.volume,
      consents: { remoteSignals: selected === 'remote' && remoteSignals.checked, persistPhysical: !['replay', 'demo'].includes(selected) && persistPhysical.checked },
      ...(selected === 'remote' ? { remoteSessionCap: snapshot.remote?.attemptsCap ?? 30 } : {}),
      ...(selected === 'replay' ? { recordingId: recording.value } : {}),
    };
  }
  /** REMOTE reached once is enough to read its catalog and to reconnect the key this browser saved. */
  let remoteEntered = false;
  function refreshSelection(): void {
    if (intelligence.value !== 'remote') key.value = '';
    modelBlock.hidden = intelligence.value !== 'local';
    remoteBlock.hidden = intelligence.value !== 'remote';
    if (!remoteBlock.hidden && !remoteEntered) {
      remoteEntered = true;
      void run(() => bridge.refreshRemoteCatalog());
    }
    replayBlock.hidden = intelligence.value !== 'replay';
    persistPhysical.closest('label')!.hidden = intelligence.value === 'replay';
    writeText(provenanceText, translate(snapshot.language, intelligence.value === 'procedural' ? 'provenance.procedural-baseline' : intelligence.value === 'local' ? 'provenance.live-local' : intelligence.value === 'remote' ? 'provenance.live-remote' : 'replayDetail'));
  }
  async function exportCurrent(): Promise<void> {
    await run(async () => {
      const blob = await bridge.exportSession();
      if (destroyed) return;
      const url = URL.createObjectURL(blob);
      const anchor = element('a', root);
      anchor.href = url; anchor.download = 'quiet-hours-session.json'; anchor.hidden = true;
      anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      feedback('notice.exported');
    });
  }

  let sessionListSignature = '';
  let noticesSignature = '';
  let labSignature = '';
  let labWasOpen = false;
  let focusBeforeLab: HTMLElement | null = null;
  /** The keys hint stays until the aim has rested on a control within reach: after that it is noise. */
  let keysHintDue = true;
  /** The caption and the reticle follow the snapshot and the pointer lock, which changes without a snapshot. */
  function updateAim(): void {
    const aimed = snapshot.aim;
    const desktop = snapshot.screen === 'session' && !snapshot.xrActive && !snapshot.labOpen && !snapshot.veilActive && snapshot.session?.replay !== true;
    const state = !desktop || !aimed ? 'none' : aimed.kind === 'prop' ? 'prop' : aimed.kind === 'ladder' ? aimed.way ? 'ready' : 'far' : aimed.reachable ? 'ready' : 'far';
    let text = '';
    if (desktop) {
      if (aimed?.kind === 'control') {
        text = translate(snapshot.language, aimed.reachable ? 'aim.ready' : 'aim.far', {
          name: translate(snapshot.language, `control.${aimed.anchorId}` as TranslationKey),
        });
      } else if (aimed?.kind === 'ladder') {
        text = translate(snapshot.language, aimed.way === 'up' ? 'aim.ladder.up' : aimed.way === 'down' ? 'aim.ladder.down' : 'aim.ladder.far');
      } else if (aimed?.kind === 'prop') text = translate(snapshot.language, 'aim.prop');
      else if (!snapshot.device?.touch && keysHintDue) text = translate(snapshot.language, 'aim.keys');
    }
    if (state === 'ready') keysHintDue = false;
    writeText(aim, text);
    aim.dataset.state = state;
    aim.hidden = text === '';
    reticle.dataset.state = state;
    reticle.hidden = !desktop || doc.pointerLockElement === null;
  }
  function update(next: AppSnapshot): void {
    if (destroyed) return;
    snapshot = next;
    const t = (keyName: TranslationKey) => translate(snapshot.language, keyName);
    const changedLanguage = previousLanguage !== snapshot.language;
    if (changedLanguage) {
      root.lang = snapshot.language;
      for (const entry of translations) writeText(entry.element, t(entry.key));
      for (const node of modeTitles) soften(node);
      for (const entry of ariaLabels) entry.element.setAttribute('aria-label', t(entry.key));
      previousLanguage = snapshot.language;
    }
    language.value = snapshot.language;
    const view = selectUiView(snapshot);
    start.hidden = !view.start; session.hidden = !view.session; lab.hidden = !view.lab;
    if (view.lab && !labWasOpen) {
      focusBeforeLab = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
      labCloseButton.focus();
    } else if (!view.lab && labWasOpen) {
      focusBeforeLab?.focus();
    }
    labWasOpen = view.lab;
    survey.hidden = !view.survey || skippedSurveyId === snapshot.lastEnded?.id;
    if (view.session) key.value = '';
    replayTransport.hidden = !view.replay; inputs.hidden = view.replay;
    veil.hidden = !view.veil;
    session.classList.toggle('qh-veiled', view.veil);
    updateAim();
    // Two lines, one meaning: the mode with its provenance, then provider, revision and time. The
    // separator between them is kept out of sight, so the text still reads as one sentence.
    const statusParts = view.status.split(' · ');
    status.replaceChildren();
    if (statusParts.length >= 3) {
      writeText(element('span', status, 'qh-status-mode'), statusParts.slice(0, 2).join(' · '));
      writeText(element('span', status, 'qh-sr'), ' · ');
      writeText(element('span', status, 'qh-status-rest'), statusParts.slice(2).join(' · '));
    } else writeText(status, view.status);
    writeText(pauseLabel, t(view.pauseKey)); writeText(muteLabel, t(view.muteKey));
    pauseIcon?.set(view.pauseKey === 'resume' ? 'play' : 'pause');
    muteIcon?.set(snapshot.muted ? 'volumeOff' : 'volume');
    replayIcon?.set(snapshot.session?.paused ? 'play' : 'pause');
    writeText(replayLabel, t(snapshot.session?.paused ? 'play' : 'pause'));
    pause.setAttribute('aria-pressed', String(snapshot.session?.paused ?? false));
    mute.setAttribute('aria-pressed', String(snapshot.muted));
    safety.setAttribute('aria-label', t('safety'));
    cohabitation.hidden = snapshot.session?.phase !== 'alone' || view.replay;
    unsaved.hidden = snapshot.session?.persistent !== false;
    exportButton.disabled = !view.canExport;
    roomStatus.hidden = snapshot.room === null;
    writeText(roomStatus, snapshot.room ? translate(snapshot.language, 'roomLoading', snapshot.room) : '');
    onStartScreen = view.start;
    const vrCapable = snapshot.device?.immersiveVr === true;
    enterVr.disabled = !vrCapable;
    // A headset browser has no pointer to lock: the keyboard help is not its paragraph.
    desktopHelp.hidden = vrCapable && !snapshot.device?.pointerLock;
    // On a headset "Enter VR" is the Primary action of the start screen and Start says it stays flat; elsewhere Start is Primary and Enter VR waits for a session.
    startButton.classList.toggle('qh-primary', !vrCapable);
    startButton.classList.toggle('qh-bordered', vrCapable);
    enterVr.classList.toggle('qh-primary', vrCapable && view.start);
    enterVr.classList.toggle('qh-bordered', !vrCapable && view.start);
    writeText(startAction.label, t(vrCapable ? 'startFlat' : 'start'));
    // XR entry is app-owned. Keep this stable node available during a session too.
    if (view.session && enterVr.parentElement !== safetyButtons) safetyButtons.append(enterVr);
    // On the start screen of a headset the way into VR comes before Start; elsewhere it follows Start.
    if (view.start && vrCapable) startButton.before(enterVr);
    else if (view.start && enterVr.parentElement !== launch) launch.append(enterVr);
    if (view.session && languageLabel.parentElement !== safetyHead) safetyHead.append(languageLabel);
    if (view.start && languageLabel.parentElement !== header) header.append(languageLabel);
    enterVr.hidden = snapshot.xrActive;
    volume.value = String(snapshot.volume);
    // Whole and half seconds print cleanly; a raw division shows 25.268100000038147.
    if (doc.activeElement !== seek) seek.value = String(Math.round((snapshot.session?.simulationTimeMs ?? 0) / 100) / 10);
    speed.value = String(snapshot.session?.replaySpeed ?? 1);
    const device = snapshot.device;
    writeText(verdictVr, device ? t(device.immersiveVr ? 'deviceVr.yes' : 'deviceVr.no') : t('deviceUnknown'));
    writeText(verdictFlat, device ? t(device.pointerLock || device.touch ? 'deviceFlat.yes' : 'deviceFlat.no') : '');
    writeText(verdictGpu, device ? t(device.webgpu ? 'deviceGpu.yes' : 'deviceGpu.no') : '');
    const model = snapshot.model;
    writeText(modelText, model ? `${model.modelId}\n${t('revision')}: ${model.revision}\n${model.dtype}\n${t(`provider.${model.status.state}`)}\n${t('total')}: ${formatBytes(model.totalBytes, snapshot.language)}${model.status.progress === undefined ? '' : `\n${Math.round(model.status.progress * 100)}%`}${model.status.detail ? `\n${model.status.detail}` : ''}` : t('modelMissing'));
    writeText(modelFiles, model?.files.map((file) => `${file.complete ? '[✓]' : '[ ]'} ${file.path} · ${formatBytes(file.bytes, snapshot.language)}`).join('\n') ?? '');
    const modelBusy = model !== null && ['downloading', 'compiling', 'initializing'].includes(model.status.state);
    modelProgress.hidden = !modelBusy;
    modelProgress.toggleAttribute('data-indeterminate', modelBusy && model?.status.progress === undefined);
    modelBar.style.width = modelBusy && model?.status.progress !== undefined ? `${Math.round(model.status.progress * 100)}%` : '';
    writeText(modelHeadline, model === null ? t('modelMissing')
      : model.status.state === 'downloading' ? `${t('provider.downloading')}: ${Math.round((model.status.progress ?? 0) * 100)}% · ${formatBytes(model.status.downloadedBytes ?? 0, snapshot.language)} / ${formatBytes(model.totalBytes, snapshot.language)}`
      : snapshot.device?.webgpu === false ? t('model.noWebgpu')
      : ['unavailable', 'cache-unavailable'].includes(model.status.state) ? translate(snapshot.language, 'model.blocked', { detail: model.status.detail ?? '' })
      : t(`provider.${model.status.state}`));
    license.hidden = !model;
    // The pinned manifest supplies this link; no model output or import string becomes a URL.
    if (model) license.href = model.license.url;
    writeText(licenseNote, model ? `${model.license.name}\n${model.license.note}` : '');
    // Nothing to press where the model cannot come: no WebGPU in this browser, or the last attempt was refused for good.
    download.disabled = !model || snapshot.device?.webgpu === false || ['downloading', 'compiling', 'initializing', 'ready', 'unavailable', 'cache-unavailable'].includes(model.status.state);
    cancel.disabled = !model || !['downloading', 'compiling', 'initializing'].includes(model.status.state);
    const remote = snapshot.remote;
    const badge = keyBadge(remote?.key, snapshot.language);
    if (keyState.dataset.state !== badge.state) {
      keyState.dataset.state = badge.state;
      keyStateIcon.set(badge.icon);
    }
    if (keyStateText.textContent !== badge.text) writeText(keyStateText, badge.text);
    // A key in use cannot be replaced until it is forgotten; nothing to forget, nothing to press.
    connect.disabled = badge.state === 'checking' || badge.state === 'connected';
    forget.disabled = badge.state === 'none';
    writeText(connectLabel, t(badge.state === 'connected' ? 'connectedLabel' : 'connect'));
    remoteCatalog.hidden = remote?.catalogError === undefined;
    writeText(remoteCatalog, remote?.catalogError ?? '');
    if (doc.activeElement !== cap) cap.value = String(remote?.attemptsCap ?? 30);
    const listKey = JSON.stringify(snapshot.sessions);
    if (listKey !== sessionListSignature || changedLanguage) {
      sessionsList.replaceChildren();
      for (const item of snapshot.sessions) {
        const row = element('li', sessionsList);
        writeText(element('p', row), `${item.label ?? item.id} · ${t(`provenance.${item.provenance}`)} · ${item.mode} · ${item.modelId ?? ''} · ${item.durationSec.toFixed(1)} s`);
        const buttons = element('div', row, 'qh-row');
        const resume = element('button', buttons); resume.type = 'button'; writeText(resume, t('resumePrevious'));
        resume.onclick = () => void run(async () => { const result = await bridge.start({ ...startOptions(), resumeSessionId: item.id }); if (!result.ok) feedback(result.failure ?? 'invalid'); });
        const remove = element('button', buttons, 'qh-quiet qh-danger'); remove.type = 'button'; writeText(remove, t('deleteSession'));
        remove.onclick = () => { if (doc.defaultView?.confirm(t('deleteConfirm'))) void run(() => bridge.deleteSession(item.id)); };
      }
      if (!snapshot.sessions.length) writeText(element('li', sessionsList), t('noSessions'));
      const selectedRecording = recording.value;
      for (const option of [...recording.options]) if (!bundledOptions.has(option)) option.remove();
      for (const item of snapshot.sessions) {
        if ([...recording.options].some((option) => option.value === item.id)) continue;
        const option = element('option', recording); option.value = item.id; writeText(option, `${item.label ?? item.id} · ${t(`provenance.${item.provenance}`)}`);
      }
      if ([...recording.options].some((option) => option.value === selectedRecording)) recording.value = selectedRecording;
      sessionListSignature = listKey;
    }
    const noticeKey = JSON.stringify(snapshot.notices);
    if (noticeKey !== noticesSignature || changedLanguage) {
      const currentNotices = new Set(snapshot.notices.map((notice) => notice.id));
      for (const [id, timer] of noticeTimers) {
        if (!currentNotices.has(id)) { clearTimeout(timer); noticeTimers.delete(id); }
      }
      // A row lives as long as its notice: a kept row is not announced again when another notice arrives.
      if (changedLanguage) { noticeList.replaceChildren(); noticeRows.clear(); }
      for (const [id, row] of noticeRows) {
        if (!currentNotices.has(id)) { row.remove(); noticeRows.delete(id); }
      }
      for (const notice of snapshot.notices) {
        if (!noticeRows.has(notice.id)) {
          const row = element('div', noticeList, 'qh-notice'); row.dataset.level = notice.level;
          if (notice.level === 'error') row.setAttribute('role', 'alert');
          writeText(element('p', row), noticeText(snapshot.language, notice));
          named(row, 'close', () => bridge.dismissNotice(notice.id), 'close');
          noticeRows.set(notice.id, row);
        }
        if (notice.ttlMs !== undefined && !noticeTimers.has(notice.id)) {
          noticeTimers.set(notice.id, setTimeout(() => bridge.dismissNotice(notice.id), notice.ttlMs));
        }
      }
      noticesSignature = noticeKey;
    }
    if (view.lab) {
      const records = bridge.getLab();
      const signature = JSON.stringify([
        snapshot.language, snapshot.session?.revision, snapshot.provider,
        records?.events.length, records?.events[records.events.length - 1]?.seq,
        records?.decisions.length, records?.behaviour.length, records?.scheduler,
        // Where the visitor is, to a quarter of a metre and their zone: their pose is no event, and
        // the record says where they are at the next update after they have moved.
        snapshot.world?.human.zoneId,
        ...(snapshot.world?.human.position ? [snapshot.world.human.position.x, snapshot.world.human.position.y, snapshot.world.human.position.z].map((value) => Math.round(value * 4)) : []),
      ]);
      if (signature !== labSignature) {
        const sections = formatLab(snapshot, records);
        const liveIds = new Set(sections.map((entry) => entry.id));
        for (const [id, row] of labRows) if (!liveIds.has(id)) { row.details.remove(); labRows.delete(id); }
        for (const entry of sections) {
          let row = labRows.get(entry.id);
          if (!row) {
            const details = element('details', labContent);
            const summary = element('summary', details);
            const pre = element('pre', details);
            row = { details, summary, pre };
            labRows.set(entry.id, row);
          }
          writeText(row.summary, entry.title);
          if (row.pre.textContent !== entry.text) writeText(row.pre, entry.text);
        }
        labSignature = signature;
      }
    }
    refreshSelection();
  }

  // Capture phase: IWSDK's browser input consumes Escape at the document level
  // (pointer-lock release) before bubble listeners would run. Capturing keeps
  // the safety path working and lets the IWSDK handler still receive it.
  listen(doc, 'keydown', (event) => {
    if ((event as KeyboardEvent).key !== 'Escape' || snapshot.screen !== 'session') return;
    if (snapshot.labOpen) bridge.setLabOpen(false);
    else { bridge.pause(); pause.focus(); }
  }, true);
  const unsubscribe = bridge.subscribe(update);
  update(snapshot);
  void run(() => bridge.listSessions());
  return {
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      key.value = '';
      unsubscribe();
      for (const cleanup of cleanups) cleanup();
      for (const timer of noticeTimers.values()) clearTimeout(timer);
      noticeTimers.clear();
      noticeRows.clear();
      cleanups.length = 0;
      translations.length = 0;
      ariaLabels.length = 0;
      labRows.clear();
      if (originalLanguage === null) root.removeAttribute('lang');
      else root.lang = originalLanguage;
      root.replaceChildren(...originalChildren, ...savedButtons);
      root.classList.add('qh-boot');
    },
  };
}
