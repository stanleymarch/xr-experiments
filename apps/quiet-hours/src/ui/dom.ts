import type { AppBridge, AppSnapshot, Intelligence, Language, StartOptions } from '../runtime/contracts.js';
import type { ExperienceMode, Survey } from '../simulation/types.js';
import { translate, noticeText } from './i18n/index.js';
import type { TranslationKey } from './i18n/index.js';
import { formatBytes, formatLab, selectUiView, writeText } from './view-model.js';
import type { UiBinding } from './binding.js';
import { FREE_ROUTER_ID } from '../inference/remote/catalog.js';
import './styles.css';


/** Form drafts are local; every world/safety value comes from the bridge snapshot. */
export function createDomUi(root: HTMLElement, bridge: AppBridge, baseUrl: string): UiBinding {
  const doc = root.ownerDocument;
  let snapshot = bridge.getSnapshot();
  let destroyed = false;
  let previousLanguage: Language | null = null;
  let skippedSurveyId: string | null = null;
  const cleanups: (() => void)[] = [];
  const translations: { element: HTMLElement; key: TranslationKey }[] = [];
  const labRows = new Map<string, { details: HTMLDetailsElement; summary: HTMLElement; pre: HTMLElement }>();
  const noticeTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const originalLanguage = root.getAttribute('lang');
  const existingEnter = root.querySelector<HTMLButtonElement>('#enter-vr');
  const existingExit = root.querySelector<HTMLButtonElement>('#exit-vr');
  const savedButtons = [existingEnter, existingExit].filter((button): button is HTMLButtonElement => button !== null);
  for (const button of savedButtons) button.remove();
  const originalChildren = [...root.childNodes];
  root.replaceChildren();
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
  function listen(node: EventTarget, name: string, callback: EventListener, capture = false): void {
    node.addEventListener(name, callback, capture);
    cleanups.push(() => node.removeEventListener(name, callback, capture));
  }
  function action(parent: HTMLElement, key: TranslationKey, callback: () => void, className?: string): HTMLButtonElement {
    const button = labelled('button', parent, key, className);
    button.type = 'button';
    listen(button, 'click', callback);
    return button;
  }
  function field(parent: HTMLElement, key: TranslationKey, type: string): HTMLInputElement {
    const label = element('label', parent, 'qh-field');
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
  function section(parent: HTMLElement, key: TranslationKey): HTMLElement {
    const node = element('section', parent, 'qh-section');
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
    ['geologica-cyrillic-ext.woff2', 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F'],
    ['geologica-cyrillic.woff2', 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'],
    ['geologica-latin.woff2', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'],
  ];
  fontStyle.textContent = fontFaces.map(([file, range]) => `@font-face { font-family: Geologica; font-style: normal; font-weight: 100 900; font-display: swap; src: url(${JSON.stringify(fontBase + file)}) format('woff2'); unicode-range: ${range}; }`).join('\n');

  const start = element('main', root, 'qh-start qh-interactive');
  const header = element('header', start, 'qh-header');
  const title = element('div', header);
  labelled('h1', title, 'title');
  labelled('p', title, 'subtitle', 'qh-muted');
  const languageLabel = element('label', header);
  labelled('span', languageLabel, 'language');
  const language = element('select', languageLabel);
  for (const [value, name] of [['ru', 'RU'], ['en', 'EN']]) {
    const option = element('option', language);
    option.value = value;
    writeText(option, name);
  }
  listen(language, 'change', () => bridge.setLanguage(language.value as Language));
  labelled('p', start, 'story', 'qh-story');

  const modeGroup = element('fieldset', start, 'qh-section');
  labelled('legend', modeGroup, 'modes');
  const modeInputs: HTMLInputElement[] = [];
  for (const value of ['A', 'B', 'C'] as const) {
    const label = element('label', modeGroup, 'qh-choice');
    const radio = element('input', label);
    radio.type = 'radio'; radio.name = 'qh-mode'; radio.value = value; radio.checked = value === 'A';
    const copy = element('span', label);
    labelled('span', copy, `mode${value}`);
    labelled('small', copy, `mode${value}Detail`);
    modeInputs.push(radio);
    listen(radio, 'change', () => {
      if (value !== 'A' && intelligence.value === 'procedural') intelligence.value = 'local';
      if (value === 'A') intelligence.value = 'procedural';
      refreshSelection();
    });
  }

  const intelligenceSection = section(start, 'intelligence');
  const intelligence = selectField(intelligenceSection, 'intelligence');
  for (const [value, key] of [['procedural', 'procedural'], ['local', 'local'], ['remote', 'remote'], ['replay', 'replay']] as const) {
    const option = labelled('option', intelligence, key);
    option.value = value;
  }
  const provenance = element('p', intelligenceSection, 'qh-muted');
  listen(intelligence, 'change', () => {
    if (intelligence.value === 'procedural') modeInputs[0].checked = true;
    else if (modeInputs[0].checked && ['local', 'remote'].includes(intelligence.value)) modeInputs[2].checked = true;
    refreshSelection();
    if (intelligence.value === 'remote') void run(() => bridge.refreshRemoteCatalog());
    if (intelligence.value === 'local') void run(() => bridge.refreshModelStatus());
  });

  const modelBlock = section(intelligenceSection, 'model');
  const modelText = element('pre', modelBlock);
  const modelFiles = element('pre', modelBlock, 'qh-file-list');
  const license = labelled('a', modelBlock, 'license');
  license.target = '_blank'; license.rel = 'noopener noreferrer';
  const licenseNote = element('p', modelBlock, 'qh-muted');
  const modelButtons = element('div', modelBlock, 'qh-row');
  const download = action(modelButtons, 'download', () => void run(() => bridge.downloadModel()));
  const cancel = action(modelButtons, 'cancel', () => void run(() => bridge.cancelDownload()));
  action(modelButtons, 'clearCache', () => void run(() => bridge.clearModelCache()));
  labelled('p', modelBlock, 'cachePrivacy', 'qh-muted');

  const remoteBlock = section(intelligenceSection, 'remoteLabel');
  labelled('p', remoteBlock, 'remoteDisclosure');
  labelled('p', remoteBlock, 'keyPrivacy', 'qh-muted');
  const key = field(remoteBlock, 'key', 'password');
  key.autocomplete = 'off'; key.spellcheck = false;
  const remoteButtons = element('div', remoteBlock, 'qh-row');
  action(remoteButtons, 'connect', () => {
    // Never keep a key in form state, snapshots, attributes, logs or StartOptions.
    void run(() => {
      try { return bridge.connectRemote(key.value); }
      finally { key.value = ''; }
    });
  });
  action(remoteButtons, 'disconnect', () => { key.value = ''; bridge.disconnectRemote(); });
  action(remoteButtons, 'refreshCatalog', () => void run(() => bridge.refreshRemoteCatalog()));
  const remoteModel = selectField(remoteBlock, 'freeModel');
  labelled('p', remoteBlock, 'freeRouterHint', 'qh-muted');
  listen(remoteModel, 'change', () => bridge.selectRemoteModel(remoteModel.value));
  const cap = field(remoteBlock, 'cap', 'number');
  cap.min = '30'; cap.max = '50'; cap.step = '1'; cap.value = '30';
  listen(cap, 'change', () => { if (cap.reportValidity()) bridge.setRemoteCap(Number(cap.value)); });
  const remoteStatus = element('p', remoteBlock);
  const remoteLock = element('p', remoteBlock, 'qh-muted');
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
  const support = element('p', deviceSection);
  labelled('p', deviceSection, 'deviceDetail', 'qh-muted');
  action(deviceSection, 'checkDevice', () => void run(() => bridge.detectDevice()));
  labelled('p', deviceSection, 'desktopHelp');
  labelled('p', deviceSection, 'vrHelp');
  const volume = field(deviceSection, 'volume', 'range');
  volume.min = '0'; volume.max = '1'; volume.step = '0.01';
  listen(volume, 'input', () => bridge.setVolume(Number(volume.value)));
  const persistPhysical = checkbox(deviceSection, 'persistPhysical');
  const warning = labelled('p', deviceSection, 'warning', 'qh-warning');
  warning.id = 'qh-start-warning';
  const launch = element('div', deviceSection, 'qh-row');
  const startButton = action(launch, 'start', () => void run(async () => {
    const result = await bridge.start(startOptions());
    if (!result.ok) feedback(result.failure ?? 'notice.operation-failed', { detail: '' });
  }), 'qh-primary');
  startButton.setAttribute('aria-describedby', warning.id);
  const enterVr = existingEnter ?? element('button');
  enterVr.id = 'enter-vr'; enterVr.type = 'button';
  translations.push({ element: enterVr, key: 'enterVr' });
  launch.append(enterVr);
  listen(enterVr, 'click', () => bridge.enterXr());

  const sessionsSection = section(start, 'sessions');
  const sessionsList = element('ul', sessionsSection, 'qh-sessions');
  const fileActions = element('div', sessionsSection, 'qh-row');
  const importInput = field(sessionsSection, 'import', 'file');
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
  const exportButton = action(fileActions, 'export', () => void exportCurrent());
  labelled('p', sessionsSection, 'importLimit', 'qh-muted');

  const session = element('section', root, 'qh-session');
  const safety = element('div', session, 'qh-hud qh-safety');
  safety.setAttribute('role', 'group');
  const status = element('p', safety, 'qh-status');
  const safetyButtons = element('div', safety, 'qh-row');
  const pause = action(safetyButtons, 'pause', () => snapshot.session?.paused ? bridge.resume() : bridge.pause());
  const mute = action(safetyButtons, 'mute', () => bridge.setMuted(!snapshot.muted));
  const exit = existingExit ?? element('button');
  exit.id = 'exit-vr'; exit.type = 'button';
  translations.push({ element: exit, key: 'exit' });
  safetyButtons.append(exit);
  listen(exit, 'click', () => {
    void run(() => bridge.exit());
  });
  action(safetyButtons, 'lab', () => bridge.setLabOpen(!snapshot.labOpen));
  const cohabitation = action(safety, 'cohabitation', () => bridge.beginCohabitation());
  const unsaved = labelled('p', safety, 'unsaved', 'qh-muted');

  const views = element('details', session, 'qh-hud qh-viewpoints');
  labelled('summary', views, 'viewpoints');
  const viewButtons = element('div', views, 'qh-row');
  for (const [keyName, viewpoint] of [['standing', 'floor_standing'], ['seated', 'floor_seated'], ['lower', 'lower_bed']] as const) {
    action(viewButtons, keyName, () => bridge.setViewpoint(viewpoint));
  }
  action(viewButtons, 'upper', () => { upperConfirmation.hidden = false; upperAccept.focus(); });
  action(viewButtons, 'floorReturn', () => bridge.returnToFloor());
  const upperConfirmation = element('div', views);
  upperConfirmation.hidden = true;
  labelled('p', upperConfirmation, 'upperConfirm');
  const upperAccept = action(upperConfirmation, 'upper', () => { upperConfirmation.hidden = true; bridge.enterUpperBerth(); });
  action(upperConfirmation, 'cancelChoice', () => { upperConfirmation.hidden = true; });

  const inputs = element('details', session, 'qh-hud');
  labelled('summary', inputs, 'consents');
  labelled('p', inputs, 'inputsPrivacy');
  for (const [keyName, kind] of [['microphone', 'microphone'], ['tracking', 'tracking'], ['synthetic', 'synthetic']] as const) {
    const input = checkbox(inputs, keyName);
    listen(input, 'change', () => bridge.setPhysicalConsent(kind, input.checked));
  }

  const replayTransport = element('div', session, 'qh-hud qh-stack');
  labelled('h2', replayTransport, 'replayTransport');
  const replayButtons = element('div', replayTransport, 'qh-row');
  const replayPlay = action(replayButtons, 'play', () => snapshot.session?.paused ? bridge.replayPlay() : bridge.replayPause());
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
  }));
  labelled('p', replayTransport, 'forkDetail', 'qh-muted');

  const veil = element('div', session, 'qh-veil');
  const veilContent = element('div', veil);
  labelled('p', veilContent, 'veil');
  const veilButtons = element('div', veilContent, 'qh-row');
  action(veilButtons, 'floorReturn', () => bridge.returnToFloor());
  action(veilButtons, 'reseat', () => bridge.enterUpperBerth());

  const lab = element('aside', root, 'qh-lab');
  lab.setAttribute('aria-label', 'LAB');
  const labHeader = element('header', lab);
  labelled('h2', labHeader, 'labTitle');
  const labClose = action(labHeader, 'close', () => bridge.setLabOpen(false));
  labelled('p', lab, 'labDisclaimer', 'qh-muted');
  const labContent = element('div', lab);
  const labActions = element('div', lab, 'qh-row');
  action(labActions, 'export', () => void exportCurrent());
  action(labActions, 'reset', () => {
    if (doc.defaultView?.confirm(translate(snapshot.language, 'resetConfirm'))) void run(() => bridge.resetRoom());
  });

  const survey = section(start, 'survey');
  survey.hidden = true;
  labelled('p', survey, 'surveyPrivacy');
  const surveyInputs = new Map<keyof Omit<Survey, 'submittedAt' | 'note'>, HTMLSelectElement>();
  for (const keyName of ['comfort', 'privacy', 'predictability', 'control', 'crampedness', 'presence'] as const) {
    const select = selectField(survey, keyName);
    const empty = element('option', select); empty.value = ''; writeText(empty, '—');
    for (let value = 1; value <= 5; value++) { const option = element('option', select); option.value = String(value); writeText(option, value); }
    surveyInputs.set(keyName, select);
  }
  action(survey, 'surveySubmit', () => void run(async () => {
    if ([...surveyInputs.values()].some((select) => !select.value)) { surveyInputs.values().next().value?.focus(); return; }
    const values = Object.fromEntries([...surveyInputs].map(([keyName, select]) => [keyName, Number(select.value)])) as Omit<Survey, 'submittedAt' | 'note'>;
    await bridge.submitSurvey({ ...values, submittedAt: new Date().toISOString() });
    survey.hidden = true;
    feedback('notice.survey-saved');
  }));
  action(survey, 'skip', () => { skippedSurveyId = snapshot.lastEnded?.id ?? null; survey.hidden = true; });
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
      ...(selected === 'remote' ? { remoteModelId: snapshot.remote?.selectedModelId ?? undefined, remoteSessionCap: snapshot.remote?.attemptsCap ?? 30 } : {}),
      ...(selected === 'replay' ? { recordingId: recording.value } : {}),
    };
  }
  function refreshSelection(): void {
    if (intelligence.value !== 'remote') key.value = '';
    modelBlock.hidden = intelligence.value !== 'local';
    remoteBlock.hidden = intelligence.value !== 'remote';
    replayBlock.hidden = intelligence.value !== 'replay';
    persistPhysical.closest('label')!.hidden = intelligence.value === 'replay';
    writeText(provenance, translate(snapshot.language, intelligence.value === 'procedural' ? 'provenance.procedural-baseline' : intelligence.value === 'local' ? 'provenance.live-local' : intelligence.value === 'remote' ? 'provenance.live-remote' : 'replayDetail'));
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
  let remoteSignature = '';
  let noticesSignature = '';
  let labSignature = '';
  let labWasOpen = false;
  let focusBeforeLab: HTMLElement | null = null;
  function update(next: AppSnapshot): void {
    if (destroyed) return;
    snapshot = next;
    const t = (keyName: TranslationKey) => translate(snapshot.language, keyName);
    const changedLanguage = previousLanguage !== snapshot.language;
    if (changedLanguage) {
      root.lang = snapshot.language;
      for (const entry of translations) writeText(entry.element, t(entry.key));
      previousLanguage = snapshot.language;
    }
    language.value = snapshot.language;
    const view = selectUiView(snapshot);
    start.hidden = !view.start; session.hidden = !view.session; lab.hidden = !view.lab;
    if (view.lab && !labWasOpen) {
      focusBeforeLab = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
      labClose.focus();
    } else if (!view.lab && labWasOpen) {
      focusBeforeLab?.focus();
    }
    labWasOpen = view.lab;
    survey.hidden = !view.survey || skippedSurveyId === snapshot.lastEnded?.id;
    if (view.session) key.value = '';
    replayTransport.hidden = !view.replay; inputs.hidden = view.replay;
    veil.hidden = !view.veil;
    session.classList.toggle('qh-veiled', view.veil);
    writeText(status, view.status);
    writeText(pause, t(view.pauseKey)); writeText(mute, t(view.muteKey));
    pause.setAttribute('aria-pressed', String(snapshot.session?.paused ?? false));
    mute.setAttribute('aria-pressed', String(snapshot.muted));
    safety.setAttribute('aria-label', t('safety'));
    cohabitation.hidden = snapshot.session?.phase !== 'alone' || view.replay;
    unsaved.hidden = snapshot.session?.persistent !== false;
    exportButton.disabled = !view.canExport;
    enterVr.disabled = snapshot.screen === 'start' || snapshot.device?.immersiveVr !== true;
    // XR entry is app-owned. Keep this stable node available during a session too.
    if (view.session && enterVr.parentElement !== safetyButtons) safetyButtons.append(enterVr);
    if (view.start && enterVr.parentElement !== launch) launch.append(enterVr);
    if (view.session && languageLabel.parentElement !== safety) safety.append(languageLabel);
    if (view.start && languageLabel.parentElement !== header) header.append(languageLabel);
    enterVr.hidden = snapshot.xrActive;
    volume.value = String(snapshot.volume);
    // Whole and half seconds print cleanly; a raw division shows 25.268100000038147.
    if (doc.activeElement !== seek) seek.value = String(Math.round((snapshot.session?.simulationTimeMs ?? 0) / 100) / 10);
    speed.value = String(snapshot.session?.replaySpeed ?? 1);
    writeText(replayPlay, t(snapshot.session?.paused ? 'play' : 'pause'));
    writeText(support, snapshot.device ? translate(snapshot.language, 'support', { desktop: t(snapshot.device.pointerLock || snapshot.device.touch ? 'yes' : 'no'), vr: t(snapshot.device.immersiveVr ? 'yes' : 'no'), gpu: t(snapshot.device.webgpu ? 'yes' : 'no') }) : t('deviceUnknown'));
    const model = snapshot.model;
    writeText(modelText, model ? `${model.modelId}\n${t('revision')}: ${model.revision}\n${model.dtype}\n${t(`provider.${model.status.state}`)}\n${t('total')}: ${formatBytes(model.totalBytes, snapshot.language)}${model.status.progress === undefined ? '' : `\n${Math.round(model.status.progress * 100)}%`}${model.status.detail ? `\n${model.status.detail}` : ''}` : t('modelMissing'));
    writeText(modelFiles, model?.files.map((file) => `${file.complete ? '[✓]' : '[ ]'} ${file.path} · ${formatBytes(file.bytes, snapshot.language)}`).join('\n') ?? '');
    license.hidden = !model;
    // The pinned manifest supplies this link; no model output or import string becomes a URL.
    if (model) license.href = model.license.url;
    writeText(licenseNote, model ? `${model.license.name}\n${model.license.note}` : '');
    download.disabled = !model || ['downloading', 'compiling', 'initializing', 'ready'].includes(model.status.state);
    cancel.disabled = !model || !['downloading', 'compiling', 'initializing'].includes(model.status.state);
    const remote = snapshot.remote;
    writeText(remoteStatus, remote ? `${t(`provider.${remote.status.state}`)} · ${translate(snapshot.language, 'attempts', { used: remote.attemptsUsed, cap: remote.attemptsCap })}${remote.status.detail ? `\n${remote.status.detail}` : ''}${remote.catalogError ? `\n${remote.catalogError}` : ''}` : t('remote-unavailable'));
    writeText(remoteLock, t(remote?.lockHeld === null ? 'lockUnavailable' : remote?.lockHeld ? 'lockHeld' : 'lockMissing'));
    if (doc.activeElement !== cap) cap.value = String(remote?.attemptsCap ?? 30);
    const remoteKey = JSON.stringify([snapshot.language, remote?.catalog ?? []]);
    if (remoteKey !== remoteSignature) {
      remoteModel.replaceChildren();
      for (const modelEntry of remote?.catalog ?? []) { const option = element('option', remoteModel); option.value = modelEntry.id; writeText(option, modelEntry.id === FREE_ROUTER_ID ? t('freeRouterOption') : `${modelEntry.name} / ${modelEntry.id}`); }
      remoteSignature = remoteKey;
    }
    remoteModel.value = remote?.selectedModelId ?? '';
    const listKey = JSON.stringify(snapshot.sessions);
    if (listKey !== sessionListSignature || changedLanguage) {
      sessionsList.replaceChildren();
      for (const item of snapshot.sessions) {
        const row = element('li', sessionsList);
        writeText(element('p', row), `${item.label ?? item.id} · ${t(`provenance.${item.provenance}`)} · ${item.mode} · ${item.modelId ?? ''} · ${item.durationSec.toFixed(1)} s`);
        const buttons = element('div', row, 'qh-row');
        const resume = element('button', buttons); resume.type = 'button'; writeText(resume, t('resumePrevious'));
        resume.onclick = () => void run(async () => { const result = await bridge.start({ ...startOptions(), resumeSessionId: item.id }); if (!result.ok) feedback(result.failure ?? 'invalid'); });
        const remove = element('button', buttons); remove.type = 'button'; writeText(remove, t('deleteSession'));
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
      noticeList.replaceChildren();
      for (const notice of snapshot.notices) {
        const row = element('div', noticeList, 'qh-notice'); row.dataset.level = notice.level;
        if (notice.level === 'error') row.setAttribute('role', 'alert');
        writeText(element('p', row), noticeText(snapshot.language, notice));
        const dismiss = element('button', row); dismiss.type = 'button'; writeText(dismiss, t('close'));
        dismiss.onclick = () => bridge.dismissNotice(notice.id);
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
      cleanups.length = 0;
      translations.length = 0;
      labRows.clear();
      if (originalLanguage === null) root.removeAttribute('lang');
      else root.lang = originalLanguage;
      root.replaceChildren(...originalChildren, ...savedButtons);
    },
  };
}
