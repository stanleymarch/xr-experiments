/**
 * Bilingual (EN + RU) presentation strings for WEATHER//ROOM.
 *
 * Presentation layer only: every user-facing string rendered by the spatial
 * UIKitML panel (panel.ts), the browser DOM panel (browser-panel.ts), and
 * the UIKitML markup defaults lives here. The data layer
 * (weather-data.ts / providers.ts) stays English-only; known data-layer
 * phrases (loader labels, demo reasons, fallback location fragments) are
 * mapped to display strings at the presentation boundary via the
 * `localize*` helpers below, with unknown strings passing through
 * untouched so honesty is never replaced by a failed lookup.
 *
 * Language detection order: an explicit `?lang=ru|en` URL parameter wins and is
 * persisted to `localStorage` under LANG_STORAGE_KEY (so it also wins on later
 * loads); then a stored override; otherwise `navigator.languages` is walked in
 * order and the first entry whose primary language subtag is `ru` selects
 * Russian and `en` selects English (Meta's guidance for Quest apps: follow the
 * device language, fall back to English when it is unsupported — the in-app
 * selector stays the explicit override). Nothing known selects English.
 * Panels subscribe via onLanguageChange and re-render instantly.
 */

export type Language = 'en' | 'ru';

export const LANG_STORAGE_KEY = 'weather-room.lang';

const en = {
  badgeLive: 'LIVE',
  badgeDemo: 'DEMO',
  badgeLoading: 'LOADING',
  playheadNow: 'NOW',
  // Status lines (spatial panel + browser panel).
  statusLoading: 'Loading weather...',
  statusLocating: 'Locating...',
  statusRequestingLocation: 'Requesting device location...',
  statusStarting: 'Starting...',
  statusDemoRetained: 'Demo data — retained while reloading',
  statusDemoSynthetic: 'DEMO synthetic data',
  loadingPrefix: 'Loading: ',
  demoDataPrefix: 'Demo data: ',
  // Suffixes appended to status / playhead lines.
  staleSuffixPipe: ' | cached',
  staleSuffixParen: ' (cached)',
  beyondSuffixPipe: ' | beyond data',
  beyondSuffixDash: ' — beyond data',
  missingValue: '--',
  // Compact values row (spatial panel).
  feels: 'feels',
  rain: 'rain',
  wind: 'wind',
  cloud: 'cloud',
  humidity: 'RH',
  daylight: 'daylight',
  night: 'night',
  lightUnknown: 'light --',
  // Timeline buttons (both surfaces).
  stepBack: '-6h',
  stepForward: '+6h',
  goLive: 'NOW',
  reload: 'Reload',
  enterAr: 'Enter AR',
  exit: 'Exit',
  langName: 'RU',
  // Honest provider source rendered from dataset.source via PROVIDER_DISPLAY.
  sourceLiveFrom: 'Source:',
  sourceManualSuffix: '(manual location)',
  sourceIpPrefix: 'IP-based location',
  locationLabelPrefix: 'Location',
  locationDevice: 'device',
  locationUnsupported: 'manual entry only',
  locationPlaceholder: 'lat, lon',
  locationApply: 'Set',
  locationClear: 'Locate me',
  locationChoose: 'Choose a city',
  locationBack: 'Back',
  presetPetersburgShort: 'St Petersburg',
  locationInvalid: 'Enter as lat, lon',
  xrChecking: 'Checking XR support...',
  xrDisabled: 'XR is not enabled in this build. Timeline and reload work in the browser.',
  xrUnavailable:
    'AR is not available in this browser. Timeline and reload work here; use a WebXR browser or headset for immersion.',
  ariaPanel: 'Weather room browser controls',
  ariaTimelineGroup: 'Timeline controls',
  ariaTimeScrub: 'Weather time, hours from now',
  ariaXrGroup: 'Immersive session controls',
  ariaStepBack: 'Back 6 hours',
  ariaGoLive: 'Return to live time',
  ariaStepForward: 'Forward 6 hours',
  ariaReload: 'Reload weather data',
  ariaSwitchLanguage: 'Switch language',
  cardMore: 'More',
  cardLess: 'Less',
  hudShow: 'Weather',
  hudHide: 'Hide',
  ariaHudShow: 'Show weather controls',
  ariaHudHide: 'Hide weather controls',
  locatingShort: 'Locating...',
  // Honest location origin states (device / manual / IP / fixed) + errors.
  locationOriginDevice: 'My location',
  locationOriginManual: 'Manual location',
  locationOriginIp: 'Approximate, by IP (city precision)',
  locationOriginFallback: 'Moscow (not determined)',
  /** `{m}` is replaced with the measured accuracy in metres. */
  locationAccuracyM: '±{m} m',
  locationDetecting: 'Locating...',
  geoDenied: 'Location permission denied. Approximate place (IP) instead.',
  geoUnavailable: 'Device has no location fix (no GPS or Wi-Fi). Approximate place (IP) instead.',
  geoTimeout: 'Location request timed out. Approximate place (IP) instead.',
  geoUnsupported: 'This browser exposes no location. Pick a city or enter "lat, lon".',
  toastDeviceToIp: 'Device location unavailable: showing approximate place by IP.',
  toastDeviceToFixed: 'Device location unavailable: showing the fixed fallback (Moscow).',
  ariaDetectLocation: 'Detect my location',
  sandboxOff: 'Sandbox: OFF',
  sandboxOn: 'Sandbox: ON',
  ariaSandbox: 'Toggle gesture sandbox',
  sandboxHands: 'Clap -> thunder\nSweep one hand sideways -> gust',
  sandboxControllers: 'Strike down -> thunder\nSweep sideways -> gust',
  sandboxThunder: 'Thunder',
  sandboxGust: 'Gust',
  ariaSandboxThunder: 'Trigger thunder now',
  ariaSandboxGust: 'Trigger gust now',
  sandboxThunderDone: 'Thunder!',
  sandboxGustDone: 'Gust!',
  xrPhoneNote: 'Phone AR: touch controls stay on this screen.',
  xrEntryFailed: 'AR could not start.',
  xrTouchUnavailable: 'This runtime has no touch overlay. Continue with the browser controls.',
  // Font pipeline (flat HUD note + Enter AR gate): the note is actionable only
  // while spatial text cannot render yet; `fallback`/`failed` mean the baked
  // atlas was left and generation runs (or failed) on device.
  fontNoteLoading: 'Loading fonts…',
  fontNoteFallback: 'Fonts are being generated on device; text may take a while to appear.',
  // First-visit location ask (flat HUD card): offered while the place is
  // unknown and permission has not been denied; answered from a real gesture
  // so the browser permission prompt can actually appear.
  askTitle: 'Show the weather for your place?',
  askAllow: 'Allow access',
  askLater: 'Later',
} as const;

export type StringKey = keyof typeof en;

const ru: Record<StringKey, string> = {
  badgeLive: 'ЛАЙВ',
  badgeDemo: 'ДЕМО',
  badgeLoading: 'ЗАГРУЗКА',
  playheadNow: 'СЕЙЧАС',
  statusLoading: 'Загрузка погоды...',
  statusLocating: 'Поиск местоположения...',
  statusRequestingLocation: 'Запрос геопозиции...',
  statusStarting: 'Запуск...',
  statusDemoRetained: 'Демо-данные · идёт обновление',
  statusDemoSynthetic: 'ДЕМО · синтетические данные',
  loadingPrefix: 'Загрузка: ',
  demoDataPrefix: 'Демо-данные: ',
  staleSuffixPipe: ' | кэш',
  staleSuffixParen: ' (кэш)',
  beyondSuffixPipe: ' | вне данных',
  beyondSuffixDash: ' — вне данных',
  missingValue: '--',
  feels: 'ощущ.',
  rain: 'дождь',
  wind: 'ветер',
  cloud: 'обл.',
  humidity: 'влаж.',
  daylight: 'день',
  night: 'ночь',
  lightUnknown: 'свет --',
  stepBack: '-6 ч',
  stepForward: '+6 ч',
  goLive: 'СЕЙЧАС',
  reload: 'Обновить',
  enterAr: 'Войти в AR',
  exit: 'Выйти',
  langName: 'EN',
  sourceLiveFrom: 'Источник:',
  sourceManualSuffix: '(вручную)',
  sourceIpPrefix: 'По IP',
  locationLabelPrefix: 'Место',
  locationDevice: 'устройство',
  locationUnsupported: 'только вручную',
  locationPlaceholder: 'шир., долг.',
  locationApply: 'ОК',
  locationClear: 'Найти меня',
  locationChoose: 'Выберите город',
  locationBack: 'Назад',
  presetPetersburgShort: 'Петербург',
  locationInvalid: 'Формат: шир., долг.',
  xrChecking: 'Проверка XR...',
  xrDisabled: 'XR выключен в этой сборке. Шкала и обновление работают в браузере.',
  xrUnavailable:
    'AR недоступен в этом браузере. Шкала и обновление работают здесь; для погружения нужен WebXR-браузер или гарнитура.',
  ariaPanel: 'Панель управления погодой',
  ariaTimelineGroup: 'Управление шкалой',
  ariaTimeScrub: 'Время погоды, часы от текущего момента',
  ariaXrGroup: 'Иммерсивный режим',
  ariaStepBack: 'Назад на 6 часов',
  ariaGoLive: 'Вернуться к текущему времени',
  ariaStepForward: 'Вперёд на 6 часов',
  ariaReload: 'Обновить данные погоды',
  ariaSwitchLanguage: 'Переключить язык',
  cardMore: 'Ещё',
  cardLess: 'Свернуть',
  hudShow: 'Погода',
  hudHide: 'Скрыть',
  ariaHudShow: 'Показать управление погодой',
  ariaHudHide: 'Скрыть управление погодой',
  locatingShort: 'Поиск...',
  locationOriginDevice: 'Моё местоположение',
  locationOriginManual: 'Указано вручную',
  locationOriginIp: 'Примерно, по IP (точность города)',
  locationOriginFallback: 'Москва (не определено)',
  locationAccuracyM: '±{m} м',
  locationDetecting: 'Поиск...',
  geoDenied: 'Доступ к геолокации запрещён. Показываю примерное место (IP).',
  geoUnavailable: 'На устройстве нет определения места (нет GPS или Wi-Fi). Показываю примерное место (IP).',
  geoTimeout: 'Запрос местоположения истёк. Показываю примерное место (IP).',
  geoUnsupported: 'Браузер не даёт геопозицию. Выберите город или введите «шир., долг.».',
  toastDeviceToIp: 'Геопозиция устройства недоступна: показываю примерное место по IP.',
  toastDeviceToFixed: 'Геопозиция устройства недоступна: показываю фиксированное место (Москва).',
  ariaDetectLocation: 'Определить моё местоположение',
  sandboxOff: 'Песочница: ВЫКЛ',
  sandboxOn: 'Песочница: ВКЛ',
  ariaSandbox: 'Переключить песочницу жестов',
  sandboxHands: 'Хлопок — гром\nВзмах вбок — порыв',
  sandboxControllers: 'Взмах вниз — гром\nВзмах вбок — порыв',
  sandboxThunder: 'Гром',
  sandboxGust: 'Порыв',
  ariaSandboxThunder: 'Вызвать гром',
  ariaSandboxGust: 'Вызвать порыв',
  sandboxThunderDone: 'Гром!',
  sandboxGustDone: 'Порыв!',
  xrPhoneNote: 'AR на телефоне: управление остаётся на этом экране.',
  xrEntryFailed: 'Не удалось войти в AR.',
  xrTouchUnavailable: 'Этот XR-браузер не поддерживает экранное управление. Продолжайте в браузере.',
  fontNoteLoading: 'Загрузка шрифтов…',
  fontNoteFallback: 'Шрифты готовятся на устройстве — текст появится с задержкой.',
  askTitle: 'Показать погоду для вашего места?',
  askAllow: 'Разрешить доступ',
  askLater: 'Позже',
};

const STRINGS: Record<Language, Record<StringKey, string>> = {
  en: { ...en },
  ru,
};

/** All dictionary keys, for acceptance reporting and completeness checks. */
export const STRING_KEYS: readonly StringKey[] = Object.keys(en) as StringKey[];

/** `ru-RU`, `en`, `de-DE` → the primary language subtag, lowercased. */
function primarySubtag(tag: string): string {
  return tag.toLowerCase().split(/[-_]/u, 1)[0] ?? '';
}

function storedLanguage(): Language | null {
  try {
    const stored = globalThis.localStorage?.getItem(LANG_STORAGE_KEY);
    if (stored === 'en' || stored === 'ru') return stored;
  } catch {
    // Private-mode storage can throw; fall through to detection.
  }
  return null;
}

/** The device's language-preference list; `[]` when there is no navigator. */
function deviceLanguages(): readonly string[] {
  try {
    const nav = globalThis.navigator;
    if (nav == null) return [];
    if (Array.isArray(nav.languages) && nav.languages.length > 0) return nav.languages;
    if (typeof nav.language === 'string' && nav.language !== '') return [nav.language];
  } catch {
    // Non-browser runtimes (smoke pages without navigator) stay English.
  }
  return [];
}

function detectLanguage(): Language {
  // 1. Explicit ?lang= parameter (case-insensitive): wins on this load and,
  //    persisted, on later ones.
  try {
    const requested = new URLSearchParams(globalThis.location?.search ?? '').get('lang');
    const requestedLang = requested?.toLowerCase();
    if (requestedLang === 'ru' || requestedLang === 'en') {
      try {
        globalThis.localStorage?.setItem(LANG_STORAGE_KEY, requestedLang);
      } catch {
        // Storage may be unavailable (private mode); the load still switches.
      }
      return requestedLang;
    }
    // Unknown or missing values are ignored, so a stored choice survives.
  } catch {
    // A malformed location/search must never break boot.
  }
  // 2. A previously persisted override (e.g. from the panel's EN/RU button).
  const stored = storedLanguage();
  if (stored != null) return stored;
  // 3. The device's own preference list, first supported entry wins.
  for (const tag of deviceLanguages()) {
    const subtag = primarySubtag(tag);
    if (subtag === 'ru') return 'ru';
    if (subtag === 'en') return 'en';
  }
  return 'en';
}

/**
 * Raw device locale for diagnostics (HUD lines, bug reports): whatever
 * `navigator.language` said, empty when the runtime reports none. Independent
 * of the selected UI language.
 */
export function detectedLocale(): string {
  try {
    return globalThis.navigator?.language ?? '';
  } catch {
    return '';
  }
}

let current: Language = detectLanguage();

type LanguageListener = (lang: Language) => void;
const listeners = new Set<LanguageListener>();

export function getLanguage(): Language {
  return current;
}

/** Dictionary lookup in the active language. */
export function t(key: StringKey): string {
  return STRINGS[current][key];
}

/** Dictionary lookup in an explicit language (previews, tests). */
export function tIn(lang: Language, key: StringKey): string {
  return STRINGS[lang][key];
}

/** Persist the override and re-render every subscriber instantly. */
export function setLanguage(lang: Language): void {
  if (lang !== 'en' && lang !== 'ru') return;
  try {
    globalThis.localStorage?.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Storage may be unavailable; the in-memory language still switches.
  }
  if (current === lang) return;
  current = lang;
  for (const listener of listeners) listener(lang);
}

export function toggleLanguage(): Language {
  const next: Language = current === 'en' ? 'ru' : 'en';
  setLanguage(next);
  return next;
}

/** Panels subscribe so a toggle re-renders both surfaces in one frame. */
export function onLanguageChange(listener: LanguageListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Presentation helpers shared by both panels.
// ---------------------------------------------------------------------------

/** `-- unit` placeholder for measurements the dataset does not provide. */
export function formatMissing(unit: string): string {
  return `${STRINGS[current].missingValue} ${unit}`;
}

export function formatMissingIn(lang: Language, unit: string): string {
  return `${STRINGS[lang].missingValue} ${unit}`;
}

/** Localized WMO weather-code names (short enough for the 340 px panel). */
export function weatherCodeName(code: number, lang: Language = current): string {
  if (lang === 'ru') {
    if (code === 0) return 'Ясно';
    if (code <= 3) return 'Облака';
    if (code === 45 || code === 48) return 'Туман';
    if (code >= 51 && code <= 57) return 'Морось';
    if (code >= 61 && code <= 67) return 'Дождь';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Снег';
    if (code >= 80 && code <= 82) return 'Ливень';
    if (code >= 95) return 'Гроза';
    return 'Погода';
  }
  if (code === 0) return 'Clear';
  if (code <= 3) return 'Clouds';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Snow';
  if (code >= 80 && code <= 82) return 'Showers';
  if (code >= 95) return 'Thunder';
  return 'Weather';
}

// ---------------------------------------------------------------------------
// Data-layer phrase mapping (presentation boundary only).
// The data layer stays English; known phrases are displayed localized.
// Unknown strings pass through so new loader reasons stay honest.
// ---------------------------------------------------------------------------

/** Loader `label` values produced by weather-loader.ts / weather-data.ts. */
const LOADER_LABELS: Record<string, Record<Language, string>> = {
  'Loading weather': { en: 'Loading weather', ru: 'Загрузка погоды' },
  'Reloading weather': { en: 'Reloading weather', ru: 'Обновление погоды' },
};

/** Demo `reason` / fallback fragments produced by weather-data.ts. */
const DATA_PHRASE_BY_EN: Record<string, string> = {
  'DEMO synthetic scenario': 'ДЕМО · синтетический сценарий',
  'Moscow (fallback)': 'Москва (запасная)',
  'browser location unavailable': 'геопозиция недоступна в браузере',
  'location unavailable on this browser': 'геопозиция недоступна в этом браузере',
  // Device-specific reasons first so the generic 'permission denied' below
  // does not partially substitute inside them.
  'device location permission denied': 'геопозиция устройства: доступ запрещён',
  'device location request timed out': 'геопозиция устройства: таймаут',
  'permission denied': 'доступ запрещён',
  'device location unavailable': 'геопозиция недоступна',
  'location request timed out': 'таймаут геопозиции',
  'weather service timed out': 'сервис погоды недоступен',
};


function mapPhrases(text: string, lang: Language): string {
  if (lang === 'en') return text;
  let out = text;
  for (const source of Object.keys(DATA_PHRASE_BY_EN)) out = out.split(source).join(DATA_PHRASE_BY_EN[source]);
  return out;
}

/** Display form of a loader status label (`Loading: ...`). */
export function localizeLoadingLabel(label: string, lang: Language = current): string {
  const known = LOADER_LABELS[label];
  if (known != null) return known[lang];
  return mapPhrases(label, lang);
}

/** Display form of demo reasons and dataset labels (coordinates pass through). */
export function localizeDataPhrase(text: string, lang: Language = current): string {
  return mapPhrases(text, lang);
}
// ---------------------------------------------------------------------------
// Honest provider source + manual location display.
// `dataset.source` is `<provider>[-manual|-ip|-fallback-location]` or
// `demo`; the label already carries `PROVIDER_DISPLAY · place`, so status
// renders `${Live from} ${provider}` while the location line shows the
// place with a localized manual/IP qualifier.
// ---------------------------------------------------------------------------

/** Provider id prefix of a dataset source (`met-no-manual-location` → `met-no`). */
export function providerOf(source: string): string {
  if (source.startsWith('met-no')) return 'met-no';
  if (source.startsWith('open-meteo')) return 'open-meteo';
  if (source.startsWith('wttr')) return 'wttr';
  return source;
}

/** Localized `Live from <Provider>` status fragment for a dataset source. */
export function sourceStatus(display: string, stale: string, lang: Language = current): string {
  return `${STRINGS[lang].sourceLiveFrom} ${display}${stale}`;
}

/** Localized location line: manual/IP qualifiers translated, coords pass through. */
export function localizePlaceLabel(place: string, lang: Language = current): string {
  if (lang === 'en') return place;
  return place
    .split('(manual location)')
    .join(STRINGS.ru.sourceManualSuffix)
    .split('IP-based location')
    .join(STRINGS.ru.sourceIpPrefix);
}

/**
 * Honest origin token for the location line. Device fixes show the measured
 * accuracy (so the user knows it is a rough fix, not street precision); IP and
 * fixed fallbacks say so explicitly instead of looking like a device reading.
 */
export function locationOriginLabel(
  origin: 'device' | 'manual' | 'ip' | 'fallback',
  lang: Language = current,
  accuracyM?: number,
): string {
  if (origin === 'device') {
    const base = STRINGS[lang].locationOriginDevice;
    return accuracyM != null && Number.isFinite(accuracyM)
      ? `${base} (${STRINGS[lang].locationAccuracyM.replace('{m}', String(Math.round(accuracyM)))})`
      : base;
  }
  if (origin === 'manual') return STRINGS[lang].locationOriginManual;
  if (origin === 'ip') return STRINGS[lang].locationOriginIp;
  return STRINGS[lang].locationOriginFallback;
}

/** Localized preset names for the manual-location picker. */
export function localizePresetLabel(label: string, lang: Language = current): string {
  if (lang === 'en') return label;
  const table: Record<string, string> = {
    Moscow: 'Москва',
    'Saint Petersburg': 'Санкт-Петербург',
    London: 'Лондон',
    Berlin: 'Берлин',
    'New York': 'Нью-Йорк',
    Tokyo: 'Токио',
  };
  return table[label] ?? label;
}
