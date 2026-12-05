// СБОРКА ОПЫТА. Создаёт мир, вид, камеру, звук и интерфейс; ведёт время; раздаёт события
// журнала тем, кто их показывает и озвучивает. Здесь нет правил мира — только соединения.
import { createSim, summarize, detect } from './core/sim.js';
import { WorldView, CELL } from './render/world-view.js';
import { createUi } from './view/ui.js';
import { FlatCamera } from './view/flat.js';
import { createSoundscape } from './audio/soundscape.js';
import { installXr } from './view/xr.js';

const CYCLE_SECONDS = 4;     // такт мира при ×1
const PRE_RUN = 36;          // циклов до вашего входа: мир уже говорил, пока читается пролог
const JOURNAL_SEED = 140;    // сколько последних событий показать в журнале при входе

async function installScene() {
  // Риг — только для шлема (xr.enter() ставит его к входному пандусу). В плоском режиме он обязан
  // стоять в начале координат: камера прогулки задаётся мировыми координатами, а риг в 34 м от нуля
  // рисовал посетителя на 34 м южнее того места, где его считали столкновения и настилы.
  // xr-mode-ui — имя компонента A-Frame 1.8.0 (прежнее, vr-mode-ui, здесь никто не читает). Включённый,
  // он при загрузке и после каждого выхода из шлема сам вызывает offerSession: без обнаруженной гарнитуры
  // A-Frame входит в «VR» без сессии, а выход из этого состояния она сама же отменяет. Здесь вход в шлем —
  // только своей кнопкой пролога.
  document.getElementById('stage').innerHTML = `
    <a-scene id="ws-scene" xr-mode-ui="enabled: false" loading-screen="enabled: false"
      webxr="optionalFeatures: local-floor,hand-tracking"
      renderer="antialias: true; colorManagement: true; foveationLevel: 1">
      <a-entity id="ws-rig" position="0 0 0">
        <a-entity id="ws-camera" camera="active: true; near: 0.05; far: 1500" look-controls="pointerLockEnabled: false" position="0 1.7 0"></a-entity>
      </a-entity>
      <!-- ws-left / ws-right создаёт шлемовая оболочка: у статичной разметки их быть не должно, иначе дублируются id -->
      <a-entity id="ws-menu"></a-entity>
    </a-scene>`;
  const sceneEl = document.getElementById('ws-scene');
  if (!sceneEl.hasLoaded) await new Promise((done) => sceneEl.addEventListener('loaded', done, { once: true }));
  return sceneEl;
}

const boot = async () => {
  const THREE = window.AFRAME && window.AFRAME.THREE;
  if (!THREE) throw new Error('A-Frame не загрузился');
  const seedOf = () => {
    const m = location.search.match(/[?&]seed=(\d{1,6})/);
    return m ? +m[1] : 1000 + Math.floor(Math.random() * 8999);
  };
  const urlSpeed = +(location.search.match(/[?&]speed=(\d+)/) || [0, 1])[1];

  // ── мир ──
  let sim = createSim({ seed: seedOf() });
  for (let i = 0; i < PRE_RUN; i++) sim.step();
  const sceneEl = await installScene();
  const view = new WorldView(sim, sceneEl);
  view.sync(1, { effects: false });
  const ui = createUi();
  const audio = createSoundscape();
  const cameraEl = sceneEl.querySelector('#ws-camera');

  // ── состояние опыта ──
  const st = { speed: [1, 4, 16].includes(urlSpeed) ? urlSpeed : 1, paused: false, acc: 0, tool: 'look', view: 'human', started: false, inVr: false, lastAnomaly: 0, reserved: null };
  // темп времени общий у мира и у его рисунка: рост и угасание построек укорачиваются вместе с тактом
  const setSpeed = (s) => { st.speed = s; st.acc = 0; ui.setSpeed(s); setPaused(false); audio.setSpeed(s); xr.setSpeed(s); view.setSpeed(s); };

  // ── камера и место посетителя ──
  const cam = new FlatCamera(cameraEl, sim, { onMode: (m) => ui.setWalk(m === 'walk') });
  cam.floorAt = (x, z, y) => view.floorAt(x, z, y);   // пол под ногами: настил дорожки или земля
  cam.deckBlocked = (x, z, y) => view.deckBlocked(x, z, y);   // плита чужого настила на высоте тела — непроходима (и в шлеме: там та же cam.free)
  // Первая прогулка начинается у подножия входного пандуса. Входа с землёй нет — PATH к моменту входа
  // не вырастил ни одного входного настила (измерено 05.12.2026: 8 миров из 50 на 36-м цикле; у пяти
  // из них ближайший низкий настил в 21–35 м от запасной точки, у остальных — рядом, но без пандуса).
  // Прежний запас — свободная точка у южного края: посетитель оказывался в чистом поле и не понимал,
  // что происходит. Теперь он начинает на дорожке: на площадке самого низкого узла сети, лицом вдоль неё.
  const deckStart = () => {
    const nodes = view.walk ? view.walk.nodes : [];
    if (!nodes.length) return sim.startPose();
    const low = Math.min(...nodes.map((n) => n.y));
    const south = (n) => Math.hypot(n.x, n.z - 34);   // ближе к южному краю: туда же вела запасная точка
    const cands = nodes.filter((n) => n.y <= low + 0.7).sort((a, b) => south(a) - south(b));
    // сколько построек видно из точки (конус 60° вокруг направления)
    const city = [...sim.world.structures.values()].filter((S) => S.type !== 'infill')
      .map((S) => [((S.x0 + S.x1 + 1) / 2 - sim.world.w / 2) * CELL, ((S.z0 + S.z1 + 1) / 2 - sim.world.d / 2) * CELL]);
    const seenAhead = (x, z, d) => city.filter(([cx, cz]) => { const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1; return (dx / l) * d[0] + (dz / l) * d[1] > 0.5; }).length;
    // Узел — тот, вдоль чьей дорожки видно больше мира: наземный настил может тянуться от построек,
    // и у первого попавшегося узла обе стороны смотрят в пустой горизонт (seed 1001: 1–2 постройки из 28;
    // у северного конца того же настила — 26). Кандидаты идут от южного края: равный счёт не перебивает более южного.
    let best = null;
    for (const n of cands) {
      if (!cam.free(n.x, n.z, n.y)) continue;
      const pts = (view.routeViews.get(n.owner) || {}).deckPts || [];
      const i = pts.findIndex((p) => Math.abs(p.x - n.x) < 1e-3 && Math.abs(p.y - n.y) < 1e-3 && Math.abs(p.z - n.z) < 1e-3);
      const unit = (dx, dz) => { const l = Math.hypot(dx, dz); return l > 1e-6 ? [dx / l, dz / l] : null; };
      const ways = [pts[i + 1], pts[i - 1]].filter(Boolean).map((q) => unit(q.x - n.x, q.z - n.z)).filter(Boolean);
      const score = ways.length ? Math.max(...ways.map((d) => seenAhead(n.x, n.z, d))) : -1;
      if (!best || score > best.score) best = { n, ways, score };
    }
    if (!best) return sim.startPose();
    const n = best.n;
    const [fx, fz] = best.ways.slice().sort((a, b) => seenAhead(n.x, n.z, b) - seenAhead(n.x, n.z, a))[0] || [0, -1];
    return { x: n.x, y: n.y, z: n.z, yaw: Math.atan2(-fx, -fz), entrance: false, deck: true };
  };
  // точка входа посетителя — общая для плоской прогулки и шлема
  const entry = () => { const p = sim.startPose(); return p.entrance ? p : deckStart(); };
  cam.start = entry();
  const listener = { position: [0, 1.7, 40], forward: [0, 0, -1], up: [0, 1, 0] };
  const v3a = new THREE.Vector3(), v3b = new THREE.Vector3(), v3c = new THREE.Vector3(), v3d = new THREE.Vector3();
  // В обзоре камера стоит дальше дальности слышимости, и мир звучал бы молчанием. Поэтому
  // с обзорной точки мир слышен как макет: направление на событие сохраняется, расстояния
  // сжимаются — весь мир лежит в 14 м перед слушателем. На земле и в шлеме — как есть.
  const soundPos = (p) => {
    if (st.inVr || cam.mode !== 'orbit') return [p.x, p.y, p.z];
    v3c.set(listener.position[0], listener.position[1], listener.position[2]);
    const d = v3c.distanceTo(v3d.set(0, 12, 0));
    if (d <= 60) return [p.x, p.y, p.z];
    v3d.copy(p).sub(v3c).multiplyScalar(14 / d).add(v3c);
    return [v3d.x, v3d.y, v3d.z];
  };
  const follow = (obj) => {
    obj.getWorldPosition(v3a); obj.getWorldDirection(v3b);
    listener.position[0] = v3a.x; listener.position[1] = v3a.y; listener.position[2] = v3a.z;
    listener.forward[0] = v3b.x; listener.forward[1] = v3b.y; listener.forward[2] = v3b.z;
    audio.setListener(listener);
  };
  // Никто не строит там, где стоит посетитель; резерв переезжает вместе с ним.
  const reserve = () => {
    const feet = st.inVr ? xr.feet() : cam.feet();
    if (!feet) { if (st.reserved) { sim.reserveVisitor(st.reserved[0], st.reserved[1], st.reserved[2], false); st.reserved = null; } return; }
    const cell = { x: Math.round(feet.x / CELL + sim.world.w / 2), y: Math.max(1, Math.floor(feet.y / CELL)), z: Math.round(feet.z / CELL + sim.world.d / 2) };
    if (st.reserved && st.reserved[0] === cell.x && st.reserved[1] === cell.y && st.reserved[2] === cell.z) return;
    if (st.reserved) sim.reserveVisitor(st.reserved[0], st.reserved[1], st.reserved[2], false);
    sim.reserveVisitor(cell.x, cell.y, cell.z, true);
    st.reserved = [cell.x, cell.y, cell.z];
  };

  // ── события журнала → вид, звук, интерфейс ──
  const SAY_COLOR = { MASS: '#aebfd1', PATH: '#f0b45a', HUMAN: '#f3f5f7' };
  // Карточка высказывания — для плашки в мире и субтитра в шлеме: кто говорит, по какому правилу Tracery,
  // как его символы один за другим разворачиваются в слова, что из этого вышло. Шаги — настоящие,
  // прочитанные с дерева разворачивания Tracery (e.trace), а не пересобранные по готовой строке.
  const speechCard = (e) => {
    const T = ui.T(), human = e.system === 'HUMAN';
    const cells = (k) => T[ui.lang === 'ru' ? (k === 1 ? 'cellsOne' : k > 1 && k < 5 ? 'cellsFew' : 'cellsMany') : (k === 1 ? 'cellsOne' : 'cellsMany')];
    const tokens = !human && e.trace && e.trace.steps.length ? e.trace.steps : [{ text: e.utterance }];
    const n = e.effect.added || 0, m = e.effect.removed || 0;
    const note = e.status !== 'applied' ? `${T.rejected}: ${ui.reasonText(e.reason)}`
      : [n ? T.cellsAdded.replace('{n}', n).replace('{cells}', cells(n)) : '', m ? T.cellsRemoved.replace('{n}', m).replace('{cells}', cells(m)) : ''].filter(Boolean).join(' · ');
    return {
      title: human ? T.you : `${T.tracery} · ${e.system} · #${e.trace.rule}#`,
      tokens: tokens.map((t) => (t.sym ? { sym: t.sym, text: t.text } : { text: t.lit })),
      note, color: SAY_COLOR[e.system] || '#f3f5f7',
      dur: e.kind === 'say' && n >= 20 ? 2.2 : (n || m) ? 1.2 : 0.8,   // печатается, пока постройка растёт
    };
  };
  // live = false, когда журнал заполняется прошлым (вход, новый мир): прошлое не звучит и не вспыхивает
  const feed = (fromId, live = true) => {
    const evs = sim.events;
    if (fromId > evs.length) return;
    view.sync(fromId, { effects: live });
    ui.addEvents(evs.slice(fromId - 1));
    for (let id = live ? fromId : evs.length + 1; id <= evs.length; id++) {
      const e = evs[id - 1];
      const p = e.at ? view.cellCenter(e.at[0], e.at[1], e.at[2]) : null;
      if (p && (e.effect.added || e.effect.removed)) audio.onEvent(e, soundPos(p));
      if (e.kind !== 'say' && e.system !== 'HUMAN') continue;
      const card = speechCard(e);
      xr.caption(card);   // в шлеме субтитр перед глазами
      if (p && e.status === 'applied') view.announce(card, p);   // в мире — плашка над местом события
    }
    ui.setReadouts({ cycle: sim.cycle, seed: sim.seed, stockMass: Math.round(sim.mass.state.stock), stockPath: Math.round(sim.path.state.stock) });
  };
  const refreshMetrics = () => {
    const m = summarize(sim);
    ui.setMetrics({ matter: m.matter, routes: m.routes, massApplied: m.MASS.applied, massFromPath: m.MASS.crossCausedApplied, pathApplied: m.PATH.applied, pathFromMass: m.PATH.crossCausedApplied, chain: m.chainDepthCross });
    audio.setBed({ density: m.density, routeLen: m.routeLen, free: m.freeLattice });
    if (sim.cycle - st.lastAnomaly >= 25) { st.lastAnomaly = sim.cycle; ui.setAnomalies(detect(sim).filter((d) => d.fired).map((d) => d.name)); }
  };
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) { const from = sim.events.length + 1; sim.step(); feed(from); }
    refreshMetrics();
  };

  // ── выбор и вмешательство ──
  const select = (sel, rowId = 0) => {
    const info = view.select(sel || null);   // и сброс: рамка и связи снимаются здесь
    if (!info) { ui.inspector(null); ui.selectRow(rowId); return null; }
    const T = ui.T();
    let desc = '';
    if (sel.kind === 'structure') {
      const v = view.structs.get(sel.id), S = v && v.S;
      if (S) desc = `${T.forms[S.type] || S.type} · ${v.cells} ${T.cells} · ${T.builtAt} ${S.born}${S.system === 'HUMAN' ? ' · HUMAN' : ''}`;
    } else {
      const r = view.routeViews.get(sel.id)?.route;
      if (r) desc = `${T.forms[r.kind] || r.kind} · ${T.builtAt} ${r.born}`;
    }
    ui.inspector({ ...info, desc, events: sim.events });
    ui.selectRow(rowId || info.origin);
    return info;
  };
  const selectEvent = (e) => {
    const t = e.target, ids = t ? (Array.isArray(t) ? t.map((x) => x.id) : [t.id]) : [];
    const kind = t && !Array.isArray(t) ? t.kind : 'structure';
    const id = ids[ids.length - 1];
    const alive = id && ((kind === 'structure' && view.structs.has(id)) || (kind === 'route' && view.routeViews.has(id)));
    if (alive) select({ kind, id }, e.id);
    else { ui.inspector({ kind: 'event', id: e.id, origin: e.id, causes: e.observed || [], answers: e.triggered || [], desc: `${e.system} · ${e.utterance}`, events: sim.events }); view.select(null); ui.selectRow(e.id); }
    // в прогулке голова посетителя не поворачивается за журналом; перелёт — только из обзора
    if (e.at && cam.mode === 'orbit' && !st.inVr) cam.glideTo(view.cellCenter(e.at[0], e.at[1], e.at[2]), 72);
  };
  const click = (ndc) => {
    if (!st.started || st.inVr) return;
    if (st.tool === 'place') {
      const g = view.groundHit(ndc, sceneEl.camera);
      if (!g) return;
      const from = sim.events.length + 1;
      const ok = sim.humanPlace(g.x, g.z, 2);
      feed(from); refreshMetrics();
      ui.toast(ok ? ui.T().placed.replace('{n}', 3 * 3 * 6) : ui.T().notPlaced);
      return;
    }
    const hit = view.pick(ndc, sceneEl.camera);
    if (st.tool === 'remove') {
      if (!hit || hit.kind !== 'structure') { ui.toast(ui.T().nothingToRemove); return; }
      const from = sim.events.length + 1;
      sim.humanRemove(hit.id); feed(from); refreshMetrics(); select(null);
      ui.toast(ui.T().removed);
      return;
    }
    if (hit && (hit.kind === 'structure' || hit.kind === 'route')) select(hit);
    else select(null);
  };
  cam.onClick = click;
  // клик по миру в прогулке (инструмент «смотреть») захватывает мышь: дальше она смотрит, WASD идёт; Esc отпускает
  cam.wantLock = () => st.started && !st.inVr && st.tool === 'look' && cam.mode === 'walk' && !cam.landing;
  cam.onHover = (ndc) => {
    const hit = st.tool === 'place' ? view.groundHit(ndc, sceneEl.camera) : view.pick(ndc, sceneEl.camera);
    document.getElementById('stage').style.cursor = st.tool === 'look' ? (hit ? 'pointer' : 'grab') : hit ? 'crosshair' : 'not-allowed';
  };

  // ── новый мир ──
  // Адрес страницы получает сид: тот же seed — тот же мир; ссылку можно сохранить и открыть снова.
  const seedUrl = (seed) => { try { const u = new URL(location.href); u.searchParams.set('seed', seed); return u.pathname + u.search + u.hash; } catch (_) { return location.href; } };
  const showSeedInAddress = (seed) => { try { history.replaceState(null, '', seedUrl(seed)); } catch (_) { /* в песочнице адрес менять нельзя */ } };
  const newWorld = (seed = 1000 + Math.floor(Math.random() * 8999)) => {
    const fresh = createSim({ seed });
    for (let i = 0; i < PRE_RUN; i++) fresh.step();
    sim = fresh;
    st.reserved = null; st.lastAnomaly = 0;
    view.sim = sim; cam.sim = sim; xr.sim = sim;
    cam.walkStarted = false;
    ui.resetJournal(); ui.inspector(null); ui.setAnomalies([]);
    view.rebuildAll();
    cam.start = entry();   // после перестройки настилов: без входа с землёй точка берётся с дорожки
    showSeedInAddress(seed); xr.refresh();   // в шлеме сид показан в меню
    // новый мир — новый вход: посетитель снова стоит на площадке входного якоря
    if (st.inVr) xr.place(); else if (st.started && cam.mode === 'walk') cam.land();
    feed(Math.max(1, sim.events.length - JOURNAL_SEED + 1), false);
    ui.setReadouts({ cycle: sim.cycle, seed: sim.seed, stockMass: Math.round(sim.mass.state.stock), stockPath: Math.round(sim.path.state.stock) });
    refreshMetrics();
    return seed;
  };

  // ── шлем ──
  const xr = installXr({
    THREE, sceneEl, sim: () => sim, view, ui, audio,
    entry,   // куда поставить риг: вход с землёй или площадка дорожки
    canStand: (x, z, y) => cam.free(x, z, y),
    floorAt: (x, z, y) => view.floorAt(x, z, y),   // пол в шлеме: настил дорожки или земля
    // Сессия может начаться и без нашей кнопки: браузер сам выдаёт её странице (sessiongranted —
    // «разрешить XR и запомнить»). Тогда опыт начинается здесь, а не остаётся прологом поверх шлема.
    onEnter: () => { st.inVr = true; cam.active = false; ui.setXr(true); if (!st.started) begin('granted'); },
    // из шлема — в прогулку там же, где стояли: посетитель не переносится в другое место мира
    onExit: (at) => {
      st.inVr = false; cam.active = true; ui.setXr(false); st.reserved = null;
      if (at) cam.resumeAt(at.x, at.y, at.z, at.yaw);
      reserve();
    },
    onAction: (id) => actions[id] && actions[id](),
    state: () => ({ paused: st.paused, speed: st.speed, soundOn: !audio.isMuted(), view: st.view, seed: sim.seed }),
  });
  const actions = {
    mode: () => { const modes = ['human', 'mass', 'path'], next = modes[(modes.indexOf(st.view) + 1) % 3]; setView(next); },
    time: () => setPaused(!st.paused),
    step: () => { setPaused(true); step(); },
    sound: () => { const on = audio.isMuted(); audio.setMuted(!on); ui.setSound(on, audio.diagnostics().state !== 'unavailable'); },
    exit: () => xr.exit(),   // из шлема — в браузерный вид, где видна ссылка на каталог
  };
  const setView = (mode) => { st.view = mode; view.setView(mode); ui.setView(mode); xr.setView(mode); };
  const setPaused = (yes) => { st.paused = yes; ui.setPaused(yes); xr.setPaused(yes); };

  // ── события интерфейса ──
  // Вход в мир в браузере — прогулка: камера спускается из обзора пролога к подножию входного пандуса,
  // дальше — WASD и мышь. Обзор остаётся вторым способом (O, кнопка «Обзор»).
  const begin = (kind) => {
    if (st.started) return;
    st.started = true;
    ui.showIntro(false);
    feed(Math.max(1, sim.events.length - JOURNAL_SEED + 1), false);
    // звук запускается жестом клика; когда контекст готов, фон сразу получает состояние мира —
    // не ждёт первого такта (на медленном устройстве такт наступает через десятки кадров)
    audio.unlock().then((ok) => { ui.setSound(ok, ok); if (ok) refreshMetrics(); if (!ok) ui.toast(ui.T().soundUnavailable); });
    if (kind === 'vr') xr.enter();
    else if (kind === 'flat') cam.land();
    else if (kind === 'granted') xr.place();   // сессия уже идёт: только встать к входному пандусу
  };
  ui.on('start', (kind) => {
    if (st.started) return;
    if (kind === 'vr' && !xr.available) { ui.toast(ui.T().vrUnsupported); return; }
    begin(kind);
  });
  ui.on('view', setView);
  ui.on('research', (yes) => ui.setResearch(yes));
  ui.on('tool', (tool) => { st.tool = tool; ui.setTool(tool); });
  ui.on('walk', (mode) => cam.setMode(mode || (cam.mode === 'orbit' ? 'walk' : 'orbit')));
  ui.on('pause', setPaused);
  ui.on('step', () => { setPaused(true); step(); });
  ui.on('speed', setSpeed);
  ui.on('sound', (yes) => { audio.setMuted(!yes); ui.setSound(yes, audio.diagnostics().state !== 'unavailable'); });
  ui.on('quiet', (yes) => ui.setQuiet(yes));
  ui.on('select', (sel) => select(sel));
  ui.on('select-event', selectEvent);
  ui.on('focus', () => { if (view.selected) cam.glideTo(view.centerOf(view.selected), 58); });
  ui.on('export', () => {
    const data = { seed: sim.seed, cycle: sim.cycle, world: { w: sim.world.w, h: sim.world.h, d: sim.world.d }, events: sim.events.map((e) => ({ ...e, changed: undefined })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `letters-from-space-${sim.seed}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    ui.toast(ui.T().saved);
  });
  ui.on('newWorld', () => ui.toast(ui.T().newWorldMade.replace('{seed}', newWorld())));
  // сид из поля: тот же seed — тот же мир
  const setSeed = (value) => {
    const n = Math.floor(Number(value));
    if (!(n >= 1 && n <= 999999)) { ui.toast(ui.T().seedBad); return null; }
    newWorld(n);
    return n;
  };
  ui.on('seed', (value) => { const n = setSeed(value); if (n !== null) ui.toast(ui.T().seedMade.replace('{seed}', n)); });
  ui.on('copySeed', async () => {
    const url = location.origin + location.pathname + '?seed=' + sim.seed;
    try { await navigator.clipboard.writeText(url); ui.toast(ui.T().seedCopied); }
    catch (_) { ui.toast(ui.T().seedCopyFail.replace('{url}', url)); }
  });
  ui.on('exit-vr', () => xr.exit());
  ui.on('lang', () => xr.retranslate());
  ui.on('escape', () => select(null));   // Esc только снимает выбор: из прогулки выходят кнопкой O или «Обзор»

  // ── стартовые показания ──
  showSeedInAddress(sim.seed);   // обновление страницы открывает тот же мир
  ui.setSpeed(st.speed); ui.setPaused(false); ui.setTool('look'); ui.setView('human'); ui.setSound(true, true);
  view.setSpeed(st.speed);   // ?speed=4 или 16 в адресе: анимации сразу в темпе мира
  ui.setReadouts({ cycle: sim.cycle, seed: sim.seed, stockMass: Math.round(sim.mass.state.stock), stockPath: Math.round(sim.path.state.stock) });
  refreshMetrics();

  // ── цикл ──
  // Кадр опыта идёт тиком A-Frame (setAnimationLoop рендерера), а не requestAnimationFrame документа:
  // в настоящей XR-сессии браузер не обслуживает rAF страницы — в эмуляторе меню из-за этого не
  // открывалось, а имитация сессии этого не показывала (там rAF продолжается). Тик A-Frame идёт
  // и в сессии, и вне её.
  // Часы опыта — одни: время тика A-Frame. A-Frame ведёт его от своей точки отсчёта, не от performance.now()
  // (измерено 05.12.2026: на 3,84 с позади). Прежде «последний кадр» брался из performance.now(), и первый
  // кадр уходил на эти секунды в прошлое: время рисунка становилось отрицательным, и мир — постройки,
  // дорожки — стоял невидимым (у всех маршрутов drawRange = 0), пока время не возвращалось к нулю.
  // Вошедший сразу после загрузки посетитель несколько секунд оказывался «в чистом поле».
  let last = null;
  const frameErrors = [], seenErrors = new Set();
  // Исключение в кадре не должно останавливать мир: цикл рендера three.js не заказывает следующий кадр,
  // если колбэк бросил, — одна ошибка вида замораживала сцену (поймано в дымовом прогоне: небо и
  // восприятия застыли на последнем кадре, DOM при этом жил). Ошибка пишется в журнал кадра и в консоль.
  const frame = (now) => {
    const raw = last === null ? 0 : Math.max(0, (now - last) / 1000);   // первый кадр — без шага; назад часы не идут
    last = now;
    try { tick(raw); }
    catch (err) {
      const msg = String(err && err.message ? err.message : err);
      if (frameErrors.length < 20) frameErrors.push(msg + ' @' + Math.round(now));
      if (!seenErrors.has(msg)) { seenErrors.add(msg); console.error('[letters] ошибка кадра', err); }
    }
  };
  const tick = (raw) => {
    const dt = Math.min(0.1, raw);
    reserve();
    cam.update(Math.min(0.3, raw));   // перелёты камеры считаются по настоящему времени и на медленном устройстве
    follow(st.inVr ? sceneEl.camera : cam.obj);
    view.update(dt);
    xr.update(dt);
    if (st.started && !st.paused) {
      st.acc += dt * st.speed;
      const due = Math.floor(st.acc / CYCLE_SECONDS);
      if (due > 0) { st.acc -= due * CYCLE_SECONDS; step(Math.min(due, 8)); }
    }
  };
  AFRAME.registerComponent('ws-loop', { tick: (time) => frame(time) });
  sceneEl.setAttribute('ws-loop', '');

  // ── отладочный интерфейс: тесты и консоль ──
  window.wsApp = {
    get sim() { return sim; }, view, ui, audio, cam, st, xr,
    step: (n = 1) => step(n),
    setSpeed,
    pause: (yes = true) => setPaused(yes),
    setView,
    start: (kind = 'flat') => document.getElementById(kind === 'vr' ? 'intro-vr-button' : 'start-button').click(),
    state: () => ({
      started: st.started, paused: st.paused, speed: st.speed, view: st.view, cycle: sim.cycle, seed: sim.seed, inVr: st.inVr,
      events: sim.events.length, structures: sim.world.structures.size, routes: sim.path.routes.size, reserved: st.reserved ? [...st.reserved] : null,
      meshes: view.structs.size, routeMeshes: view.routeViews.size, tool: st.tool, lang: ui.lang,
      audio: audio.diagnostics(), anomalies: [...document.querySelectorAll('.anomaly b')].map((b) => b.textContent),
      journalRows: document.querySelectorAll('.journal-row').length, frameErrors: frameErrors.length,
    }),
    select: (kind, id) => select(kind ? { kind, id } : null),
    selectEvent: (id) => selectEvent(sim.events[id - 1]),
    place: (x, z, e) => { const from = sim.events.length + 1; const ok = sim.humanPlace(x, z, e || 2); feed(from); refreshMetrics(); return ok; },
    remove: (id) => { const from = sim.events.length + 1; const ok = sim.humanRemove(id); feed(from); refreshMetrics(); return ok; },
    newWorld,
    setSeed,
    seedUrl: () => location.origin + location.pathname + '?seed=' + sim.seed,
    camera: () => ({ mode: cam.mode, pos: cam.obj.position.toArray().map((v) => +v.toFixed(2)), walk: { x: +cam.walk.pos.x.toFixed(2), y: +cam.walk.y.toFixed(2), z: +cam.walk.pos.z.toFixed(2) } }),
    clickAt: (nx, ny) => click({ x: nx, y: ny }),
    transparencies: () => view.transparencyInventory(),
    frameErrors: () => [...frameErrors],
  };
  window.dispatchEvent(new CustomEvent('ws-ready'));
};

boot().catch((err) => {
  console.error('[letters] не удалось запустить пространство', err);
  const box = document.getElementById('boot-error');
  box.classList.remove('is-hidden');
  box.textContent = `${box.textContent} ${err && err.message ? err.message : ''}`;
});
