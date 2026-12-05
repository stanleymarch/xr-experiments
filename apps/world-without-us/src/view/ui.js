// ЭКРАННЫЙ ИНТЕРФЕЙС. Слушает страницу, показывает журнал и показания, ничего не решая о мире.
// Все события страницы уходят наружу через on(name, fn); сюда приходят только готовые данные.
import { dicts, manifestHtml, manifestWordCount } from './strings.js';

const $ = (id) => document.getElementById(id);
const QUIET = { erode: true, fade: true };
const SYSTEM_CLASS = { MASS: 'is-mass', PATH: 'is-path', HUMAN: 'is-human' };
const SITE = (s) => (Array.isArray(s) ? `(${s.join(',')})` : s && s.link ? `якоря ${s.link.join('–')}` : s && s.route !== undefined ? `маршрут ${s.route}` : '');

export function createUi() {
  const handlers = {};
  let lang = 'ru';
  const S = () => dicts[lang];
  const ruDom = {};
  const on = (name, fn) => { (handlers[name] || (handlers[name] = [])).push(fn); };
  const emit = (name, data) => { for (const fn of handlers[name] || []) fn(data); };
  const retranslate = [];

  const applyLang = (l) => {
    lang = dicts[l] ? l : 'ru';
    document.documentElement.lang = lang;
    for (const el of document.querySelectorAll('[data-i18n]')) {
      const key = el.dataset.i18n;
      if (!(key in ruDom)) ruDom[key] = el.innerHTML;
      el.innerHTML = dicts[lang][key] ?? (lang === 'ru' ? ruDom[key] : dicts.ru[key]) ?? el.innerHTML;
    }
    $('manifest').innerHTML = manifestHtml(lang);
    $('manifest-count').textContent = `${manifestWordCount(lang)} ${lang === 'ru' ? 'слов' : 'words'}`;
    for (const el of document.querySelectorAll('.lang-button')) el.setAttribute('aria-pressed', String(el.dataset.lang === lang));
    for (const fn of retranslate) fn();
  };

  // ── язык ──
  for (const el of document.querySelectorAll('.lang-button')) el.addEventListener('click', () => { applyLang(el.dataset.lang); emit('lang', lang); });

  // ── пролог и окно правил ──
  $('start-button').addEventListener('click', () => emit('start', 'flat'));
  $('intro-vr-button').addEventListener('click', () => emit('start', 'vr'));
  $('read-rules-button').addEventListener('click', () => openRules(true));
  $('rules-button').addEventListener('click', () => openRules(true));
  $('modal-close').addEventListener('click', () => openRules(false));
  $('modal-done').addEventListener('click', () => openRules(false));
  document.querySelector('[data-close-modal]').addEventListener('click', () => openRules(false));
  const openRules = (yes) => { $('rules-modal').classList.toggle('is-hidden', !yes); if (yes) $('rules-modal').querySelector('.modal-panel').scrollTop = 0; };

  // ── восприятие ──
  const setLegend = (mode) => { $('legend-note').textContent = S().legendNotes[mode] || ''; };
  for (const el of document.querySelectorAll('[data-view]')) el.addEventListener('click', () => emit('view', el.dataset.view));
  $('research-toggle').addEventListener('click', () => emit('research', $('research-toggle').getAttribute('aria-pressed') !== 'true'));
  $('journal-close').addEventListener('click', () => emit('research', false));
  $('inspector-close').addEventListener('click', () => emit('select', null));
  $('inspector-focus').addEventListener('click', () => emit('focus'));
  $('journal-erode').addEventListener('change', () => emit('quiet', $('journal-erode').checked));

  // ── время ──
  $('play-button').addEventListener('click', () => emit('pause', !$('play-button').classList.contains('is-paused')));
  $('step-button').addEventListener('click', () => emit('step'));
  for (const el of document.querySelectorAll('[data-speed]')) el.addEventListener('click', () => emit('speed', +el.dataset.speed));

  // ── вы ──
  for (const el of document.querySelectorAll('[data-tool]')) el.addEventListener('click', () => emit('tool', el.dataset.tool));
  $('walk-button').addEventListener('click', () => emit('walk'));

  // ── инструменты ──
  $('sound-button').addEventListener('click', () => emit('sound', $('sound-button').classList.contains('is-off')));
  $('export-button').addEventListener('click', () => emit('export'));
  $('new-world-button').addEventListener('click', () => emit('newWorld'));
  $('vr-button').addEventListener('click', () => emit('start', 'vr'));
  $('xr-back-button').addEventListener('click', () => emit('exit-vr'));

  // ── выход и сид ──
  // Опыт публикуется по адресу …/aframe/<имя>/: двумя уровнями выше — каталог главной страницы.
  // В локальной раздаче (папка опыта как корень) каталога нет — ссылки нет.
  if (/\/aframe\/[^/]+\/?$/.test(location.pathname)) $('exit-link').hidden = false;
  $('intro-seed-form').addEventListener('submit', (e) => { e.preventDefault(); emit('seed', $('intro-seed-input').value); });
  $('intro-copy-button').addEventListener('click', () => emit('copySeed'));
  $('seed-button').addEventListener('click', () => {
    const pop = $('seed-pop'); pop.classList.toggle('is-hidden');
    if (!pop.classList.contains('is-hidden')) { $('seed-input').value = String(currentSeed); $('seed-input').select(); }
  });
  $('seed-pop').addEventListener('submit', (e) => { e.preventDefault(); emit('seed', $('seed-input').value); $('seed-pop').classList.add('is-hidden'); });
  $('seed-copy').addEventListener('click', () => emit('copySeed'));
  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.code === 'Space') { emit('pause', !$('play-button').classList.contains('is-paused')); e.preventDefault(); }
    else if (e.code === 'Period') emit('step');
    else if (e.key === '1' || e.key === '2' || e.key === '3') emit('speed', [1, 4, 16][+e.key - 1]);
    else if (e.key === 'v' || e.key === 'м') emit('view', { human: 'mass', mass: 'path', path: 'human' }[currentView]);
    else if (e.key === 'r' || e.key === 'к') emit('research', $('research-toggle').getAttribute('aria-pressed') !== 'true');
    else if (e.key === 'm' || e.key === 'ь') emit('sound', $('sound-button').classList.contains('is-off'));
    else if (e.key === 'o' || e.key === 'щ') emit('walk');   // прогулка ↔ обзор
    else if (e.key === 'Escape') { if (!$('rules-modal').classList.contains('is-hidden')) openRules(false); $('seed-pop').classList.add('is-hidden'); emit('escape'); }
  });

  // ── журнал ──
  const rows = new Map();
  let showQuiet = false, selectedId = 0, lastCaption = 0;
  const rowFor = (e) => {
    const row = document.createElement('div');
    row.className = 'journal-row' + (e.status === 'rejected' ? ' is-rejected' : '') + (QUIET[e.kind] ? ' is-quiet' : '');
    row.dataset.id = e.id;
    const why = (e.observed || []).slice(-2).map((id) => `←${id}`).join(' ');
    row.innerHTML = `<span class="j-id">${String(e.id).padStart(4, '0')}</span><span class="j-who ${SYSTEM_CLASS[e.system] || ''}">${e.system}</span>` +
      `<span class="j-what"><code>${e.utterance}</code><small>${e.cls || e.kind}${e.effect.added ? ` +${e.effect.added}` : ''}${e.effect.removed ? ` −${e.effect.removed}` : ''}${e.status === 'rejected' ? ' · ' + reasonText(e.reason) : ''}</small></span>` +
      `<span class="j-why ${why ? 'is-answer' : ''}">${why || ''}</span>`;
    row.addEventListener('click', () => emit('select-event', e));
    return row;
  };
  const reasonText = (reason) => {
    if (!reason) return '';
    const table = S().reasons;
    const key = Object.keys(table).find((k) => reason.startsWith(k));
    return key ? table[key] : reason.split(':')[0];
  };
  let lastId = 0;   // события уже добавленные в журнал повторно не добавляются
  const addEvents = (events) => {
    const list = $('journal-list');
    const frag = document.createDocumentFragment();
    const fresh = [];
    for (const e of events) {
      if (rows.has(e.id) || e.id <= lastId) continue;
      lastId = e.id;
      const row = rowFor(e);
      rows.set(e.id, row);
      if (e.id === selectedId) row.classList.add('is-selected');
      fresh.push(e);
    }
    // сверху — самое новое: в список попадают в обратном порядке
    for (const e of fresh.slice().reverse()) if (!QUIET[e.kind] || showQuiet) frag.appendChild(rows.get(e.id));
    list.prepend(frag);
    while (list.children.length > 220) list.removeChild(list.lastChild);
    // подпись — последнему высказыванию
    const top = fresh.filter((e) => !QUIET[e.kind]).pop();
    if (top && top.id > lastCaption) { lastCaption = top.id; caption(top); }
  };

  // ── последнее высказывание: правило Tracery, его разворачивание и последствие ──
  // Разворачивание показано настоящими шагами из дерева Tracery (e.trace): каждый #символ# правила
  // через долю секунды становится словом — так видно, что строка получена, а не взята готовой.
  const caption = (e) => {
    const T = S(), tr = e.trace;
    let text = T.captions[e.cls] || T.captions[e.kind] || '';
    if (e.status === 'rejected') text += ` — ${T.rejected}: ${reasonText(e.reason)}`;
    const chip = $('caption-system');
    chip.textContent = e.system; chip.className = 'chip ' + (e.system === 'PATH' ? 'is-path' : e.system === 'HUMAN' ? 'is-human' : '');
    $('caption-engine').textContent = e.system === 'HUMAN' ? T.you : T.tracery;
    $('caption-rule').textContent = tr && tr.rule ? '#' + tr.rule + '#' : '';
    $('caption-steps').innerHTML = tr && tr.steps.length
      ? tr.steps.map((t, i) => (t.sym ? `<span class="sym" style="--i:${i}"><i>#${t.sym}#</i><b>${t.text}</b></span>` : `<span class="lit">${t.lit}</span>`)).join('')
      : `<span class="lit">${e.utterance}</span>`;
    const why = (e.observed || []).length ? `← #${String(e.observed[e.observed.length - 1]).padStart(4, '0')}` : '';
    $('caption-cause').textContent = why + (e.site && (e.kind === 'say') ? ` · ${SITE(e.site)}` : '');
    const n = e.effect.added || 0, m = e.effect.removed || 0;
    $('caption-effect').textContent = e.status === 'applied' ? [n ? `+${n}` : '', m ? `−${m}` : ''].filter(Boolean).join(' ') : '';
    $('caption-text').textContent = text;
  };

  // ── разбор выбранного ──
  const inspector = (info) => {
    const box = $('inspector');
    if (!info) { box.classList.add('is-hidden'); return; }
    box.classList.remove('is-hidden');
    const T = S();
    const name = info.kind === 'structure' ? `${T.structure} #${info.id}` : info.kind === 'route' ? `${T.route} #${info.id}` : info.kind === 'event' ? `${T.event} #${info.id}` : '';
    $('inspector-name').textContent = name;
    $('inspector-desc').textContent = info.desc || '';
    const chain = $('inspector-chain');
    const link = (id, dir) => {
      const e = info.events[id - 1]; if (!e) return '';
      return `<a href="#" data-event="${id}" class="c-${dir}"><span class="c-id">#${String(id).padStart(4, '0')}</span><span class="c-who ${SYSTEM_CLASS[e.system] || ''}">${e.system}</span><code>${e.utterance}</code></a>`;
    };
    const causes = info.causes.map((id) => link(id, 'cause')).join('');
    const answers = info.answers.map((id) => link(id, 'answer')).join('');
    chain.innerHTML =
      (causes ? `<div class="c-dir">${T.causes}</div>${causes}` : `<div class="c-dir">${T.nothing}</div>`) +
      (answers ? `<div class="c-dir">${T.answers}</div>${answers}` : '');
    for (const a of chain.querySelectorAll('[data-event]')) a.addEventListener('click', (ev) => { ev.preventDefault(); const id = +a.dataset.event; emit('select-event', info.events[id - 1]); });
  };

  // ── тосты ──
  let toastTimer = 0;
  const toast = (text) => {
    const t = $('toast'); t.textContent = text; t.classList.add('visible');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('visible'), 2600);
  };

  // ── состояния ──
  let currentView = 'human', currentSeed = 0;
  const setView = (mode) => {
    currentView = mode;
    for (const el of document.querySelectorAll('[data-view]')) el.classList.toggle('active', el.dataset.view === mode);
    setLegend(mode);
  };
  const setResearch = (yes) => {
    $('research-toggle').setAttribute('aria-pressed', String(yes));
    $('journal').classList.toggle('is-hidden', !yes);
    $('metrics').classList.toggle('is-hidden', !yes);
  };
  const setTool = (tool) => { for (const el of document.querySelectorAll('[data-tool]')) el.classList.toggle('active', el.dataset.tool === tool); };
  const setSpeed = (speed) => { for (const el of document.querySelectorAll('[data-speed]')) el.classList.toggle('active', +el.dataset.speed === speed); };
  const setPaused = (paused) => {
    $('play-button').classList.toggle('is-paused', paused);
    $('play-icon').textContent = paused ? '▶' : 'Ⅱ';
    $('play-label').textContent = paused ? S().play : S().pause;
  };
  const setSound = (onFlag, available = true) => {
    $('sound-button').classList.toggle('is-off', !onFlag);
    $('sound-icon').textContent = onFlag ? '♪' : '×';
    $('sound-label').textContent = !available ? '—' : onFlag ? S().soundOn : S().soundOff;
  };
  const setWalk = (walking) => { $('walk-button').classList.toggle('active', walking); $('walk-label').textContent = walking ? S().orbit : S().walk; $('touch-hint').textContent = walking ? S().walkHint : S().touchHint; };
  const setXr = (inXr) => {
    $('xr-overlay').classList.toggle('is-hidden', !inXr);
    $('vr-button').style.display = '';
  };
  const setReadouts = ({ cycle, seed, stockMass, stockPath }) => {
    const c = String(cycle).padStart(3, '0');
    currentSeed = seed;
    $('time-readout').textContent = `${S().cycle} ${c}`;
    $('intro-cycle').textContent = `${S().cycleOne} ${c}`;
    $('seed-readout').textContent = String(seed).padStart(4, '0');
    $('intro-seed').textContent = String(seed);
    $('stock-readout').textContent = S().stock.replace('{m}', stockMass).replace('{p}', stockPath);
    $('stat-cycle').textContent = cycle;
  };
  const setMetrics = (m) => {
    $('stat-matter').textContent = m.matter;
    $('stat-routes').textContent = m.routes;
    $('stat-mass-path').textContent = `${m.massFromPath} / ${m.massApplied}`;
    $('stat-path-mass').textContent = `${m.pathFromMass} / ${m.pathApplied}`;
    $('stat-chain').textContent = m.chain;
  };
  const setAnomalies = (names) => {
    const box = $('anomalies');
    box.innerHTML = names.map((n) => `<div class="anomaly"><b>${n}</b>${S().anomalies[n] || n}</div>`).join('');
    box.classList.toggle('is-hidden', !names.length);
  };
  const showIntro = (yes) => { $('intro').classList.toggle('is-hidden', !yes); $('live-ui').classList.toggle('is-hidden', yes); };

  retranslate.push(() => { setLegend(currentView); setPaused($('play-button').classList.contains('is-paused')); setSound(!$('sound-button').classList.contains('is-off')); setWalk($('walk-button').classList.contains('active')); $('seed-button').title = S().seedTitle; });
  applyLang('ru');   // манифест и счётчик слов заполняются с первого кадра, а не после смены языка

  return {
    get lang() { return lang; }, T: () => S(), t: (key) => S()[key], on, toast, applyLang, inspector, addEvents, setView, setResearch, setTool, setSpeed, setPaused, setSound, setWalk, setXr, setReadouts, setMetrics, setAnomalies, showIntro,
    reasonText,
    selectRow(id) {
      const prev = rows.get(selectedId); if (prev) prev.classList.remove('is-selected');
      selectedId = id;
      const row = rows.get(id); if (row) { row.classList.add('is-selected'); row.scrollIntoView({ block: 'nearest' }); }
    },
    // журнал строится заново: номера событий нового мира начинаются с единицы
    resetJournal() {
      rows.clear(); lastCaption = 0; selectedId = 0; lastId = 0;
      $('journal-list').textContent = '';
    },
    setQuiet(yes) {
      showQuiet = yes;
      const list = $('journal-list');
      list.textContent = '';
      const ordered = [...rows.values()].sort((a, b) => +b.dataset.id - +a.dataset.id).slice(0, 220);
      for (const row of ordered) if (!row.classList.contains('is-quiet') || yes) list.appendChild(row);
    },
  };
}
