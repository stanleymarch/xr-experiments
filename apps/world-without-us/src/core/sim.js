// Планировщик, журнал событий и измерения. Планировщик только задаёт порядок ходов;
// он никогда не решает, что скажет та или иная система.
import tracery from '../vendor/tracery.js';
import { World, EMPTY, MASS, PATH } from './world.js';
import { makeRng } from './rng.js';
import { createMass } from './mass.js';
import { createPath } from './path.js';
import massGrammar from './grammars/mass.js';
import pathGrammar from './grammars/path.js';

export const DEFAULTS = {
  world: { w: 48, h: 25, d: 48 },
  // thetaNew = 0.015 калиброван по измеренному стимулу построек PATH (test/diag-threshold.mjs, 3 seed,
  // 300 циклов): замечено 61% построек и 40% проходов; при 0.035 — 44% и 18%; 1–2 случайных вокселя
  // остаются ниже порога. Контроль «слепая MASS» (0.3) — 0%.
  mass: { thetaNew: 0.015, thetaHigh: 0.5, thetaSigma: 0.05, sigmaRef: 0.3, thetaLow: 0.05, refractory: 2, refractoryAnswer: 5, retry: 3, patience: 5, thetaLoud: 0.12, scarOwn: 20, attachReach: 10, inflow: 90, stock0: 600, cap: 1500, matterCap: 12000 },
  path: { anchors: 12, anchorGap: 12, groundAnchors: 4, groundGap: 22, lowAnchors: 3, sources: 4, maxCost: 96, deltaMax: 2, margin: 0.25, linkRest: 8, settle: 24, retry: 3, carveUnit: 80, scar: 60, inflow: 5, stock0: 30, cap: 60, excessAt: 0.8, minFresh: 4, life: [90, 40] },
};

export function createSim({ seed = 1, systems = ['MASS', 'PATH'], cfg = {}, grammars = { mass: massGrammar, path: pathGrammar } } = {}) {
  const rng = makeRng(seed);
  tracery.setRng(rng); // Tracery берёт из того же seed-потока, что и всё остальное
  const C = {
    world: { ...DEFAULTS.world, ...cfg.world },
    mass: { ...DEFAULTS.mass, ...cfg.mass },
    path: { ...DEFAULTS.path, ...cfg.path },
  };
  const world = new World(C.world);
  const events = [];
  // Журнал: каждое событие знает, какие более ранние оно наблюдало (observed), а те — кто на них ответил (triggered).
  const emit = (ev) => {
    ev.id = events.length + 1;
    ev.triggered = [];
    events.push(ev);
    for (const id of ev.observed || []) {
      const p = events[id - 1];
      if (p && p.id !== ev.id) p.triggered.push(ev.id);
    }
  };
  const mass = createMass({ world, rng, grammar: tracery.createGrammar(grammars.mass), cfg: C.mass, emit, events });
  const path = createPath({ world, rng, grammar: tracery.createGrammar(grammars.path), cfg: C.path, emit, events });
  const human = { placed: 0, removed: 0 };

  let cycle = 0;
  const series = [], massAct = [], pathAct = [];
  const on = (s) => systems.includes(s);

  // Где произошло событие: центр массы изменённых вокселей (координаты вокселей).
  function locate(fromId) {
    const { w, d } = world, layer = w * d;
    for (let id = fromId; id <= events.length; id++) {
      const e = events[id - 1], n = e.changed.length;
      if (!n) {
        if (e.focus) e.at = [...e.focus];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (const i of e.changed) { x += i % w; z += Math.floor(i / w) % d; y += Math.floor(i / layer); }
      e.at = [x / n, y / n, z / n];
    }
  }

  function step() {
    cycle++;
    const from = events.length + 1;
    if (on('MASS')) mass.state.stock = Math.min(C.mass.cap, mass.state.stock + C.mass.inflow);
    if (on('PATH')) path.state.stock = Math.min(C.path.cap, path.state.stock + C.path.inflow);
    if (on('MASS')) mass.erode(cycle);
    if (on('PATH')) path.fade(cycle);
    massAct.push(on('MASS') ? mass.turn(cycle) : null);
    pathAct.push(on('PATH') ? path.turn(cycle) : null);
    locate(from);
    // Решётка всегда пересчитывается в конце цикла — и когда PATH выключена. Иначе её массив
    // остаётся в начальном состоянии (все нули), и «свободных узлов 0» будет не измерением,
    // а не запущенным расчётом. Здесь же подхватывается проход, прорубленный уже после пересчёта.
    path.rebuild();
    let massVox = 0, pathVox = 0;
    for (let i = 0; i < world.cells.length; i++) { if (world.cells[i] === MASS) massVox++; else if (world.cells[i] === PATH) pathVox++; }
    let free = 0;
    for (let n = 0; n < path.NN; n++) free += path.open[n];
    series.push({ cycle, matter: world.matter, massVox, pathVox, routeLen: path.state.totalLen, free, stockMass: mass.state.stock, stockPath: path.state.stock });
    return cycle;
  }

  // ── вмешательство человека: обычное событие мира, без команд системам ────────
  // Системы узнают о нём только через собственные сенсоры.
  function humanPlace(x, z, e = 2) {
    const from = events.length + 1;
    const n = 3, hh = Math.min(2 + 2 * Math.max(1, Math.min(4, e)), world.h - 1);
    // x, z приходят как «клетка + 0.5» (groundHit): монолит 3×3 центрируется на кликнутой клетке.
    // Math.round(23.5) даёт 24 — и постройка уезжала на клетку по диагонали от точки клика.
    const x0 = Math.floor(x + 1e-6) - 1, z0 = Math.floor(z + 1e-6) - 1;
    const ev = {
      cycle: cycle + 1, system: 'HUMAN', kind: 'place', utterance: `place:block:${e}`, cls: null, site: [x0 >> 3, 0, z0 >> 3],
      sensor: null, observed: [], status: 'applied', reason: null, note: null,
      target: { kind: 'structure', form: 'human' }, effect: { added: 0, removed: 0 }, changed: [],
    };
    emit(ev);
    const changed = world.fill(ev, x0, 1, z0, x0 + n - 1, hh, z0 + n - 1, MASS, world.nextId);
    if (!changed) { ev.status = 'rejected'; ev.reason = 'no free spot here'; return false; }
    const id = world.nextId++;
    world.structures.set(id, { id, system: 'HUMAN', type: 'human', x0, y0: 1, z0, x1: x0 + n - 1, y1: hh, z1: z0 + n - 1, born: cycle + 1, life: 600, cells: changed.length, eventId: ev.id, eroding: false });
    ev.changed.push(...changed);
    ev.effect.added = changed.length;
    ev.target.id = id;
    human.placed++;
    locate(from);
    return true;
  }

  function humanRemove(id) {
    const S = world.structures.get(id);
    if (!S) return false;
    const from = events.length + 1;
    const ev = {
      cycle: cycle + 1, system: 'HUMAN', kind: 'remove', utterance: `remove:${S.type}`, cls: null,
      site: [((S.x0 + S.x1) >> 1) >> 3, 0, ((S.z0 + S.z1) >> 1) >> 3],
      sensor: null, observed: [], status: 'applied', reason: null, note: null,
      target: { kind: 'structure', id, form: S.type }, effect: { added: 0, removed: 0 }, changed: [],
    };
    emit(ev);
    ev.effect.removed = mass.removeStruct(ev, S, cycle + 30);
    human.removed++;
    locate(from);
    return true;
  }

  // ── место посетителя: сюда нельзя строить ────────────────────────────────────
  function reserveVisitor(x, y, z, onFlag) {
    return world.setReserved(Math.floor(x) - 1, Math.max(1, Math.floor(y)), Math.floor(z) - 1, Math.floor(x) + 1, Math.max(1, Math.floor(y)) + 2, Math.floor(z) + 1, onFlag);
  }
  // Твёрдая ли материя в точке (воксельные координаты, дробные).
  function solidAt(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    return world.isMassAt(xi, yi, zi);
  }

  // Где начинает посетитель: на площадке наземного якоря входного настила, лицом к подъёму. Вход —
  // орган PATH, вокруг наземного якоря ничего не строится, поэтому место свободно, пока мир живёт.
  // Входа ещё нет — свободная точка у южного края. Координаты — метры мира; yaw —
  // поворот вокруг вертикали, при котором взгляд (−z) направлен на пандус.
  function startPose() {
    const CELL = 2;
    for (const r of path.routes.values()) {
      if (!r.entrance || r.pts.length < 2) continue;
      const a = r.pts[0], b = r.pts[1];
      const dx = b[0] - a[0], dz = b[2] - a[2], len = Math.hypot(dx, dz);
      if (len < 1e-6) continue;
      // на площадке самого якоря, лицом к подъёму: в радиусе площадки (1,67 м) нет ни поручней, ни стоек —
      // и дорога, проходящая рядом на том же уровне, не оказывается между посетителем и пандусом
      // (на seed 777 в трёх метрах перед якорем поперёк стоял настил с ограждением — измерено по кадру)
      const fx = a[0] + 0.5, fz = a[2] + 0.5;   // в вокселях
      // для посетителя препятствие — только материя MASS (линия PATH проходит выше головы)
      let free = true;
      for (let ox = -1; ox <= 1 && free; ox++) for (let oy = 1; oy <= 2 && free; oy++) for (let oz = -1; oz <= 1 && free; oz++) {
        if (world.isMassAt(Math.round(fx) + ox, oy, Math.round(fz) + oz)) free = false;
      }
      if (!free) continue;
      return { x: (fx - world.w / 2) * CELL, y: 0, z: (fz - world.d / 2) * CELL, yaw: Math.atan2(-dx, -dz), entrance: true };
    }
    const x = 0, z = 34;
    return { x, y: 0, z, yaw: Math.PI, entrance: false };
  }

  return {
    step, events, world, mass, path, series, massAct, pathAct, human, seed, systems, C, grammars,
    humanPlace, humanRemove, reserveVisitor, solidAt, startPose,
    get cycle() { return cycle; },
  };
}

// ── инварианты: что обязано выполняться после каждого цикла; проверка сама проверяется ──
export function checkInvariants(sim, { deep = false } = {}) {
  const { world, mass, path, events, C } = sim;
  const bad = [];
  for (const [name, st, cap] of [['MASS', mass.state, C.mass.cap], ['PATH', path.state, C.path.cap]]) {
    if (!Number.isFinite(st.stock)) bad.push(`${name} stock is not finite: ${st.stock}`);
    else if (st.stock < -1e-9 || st.stock > cap + 1e-9) bad.push(`${name} stock out of range: ${st.stock} (cap ${cap})`);
  }
  let solid = 0;
  for (let i = 0; i < world.cells.length; i++) {
    const y = Math.floor(i / (world.w * world.d));
    if (y >= 1 && world.cells[i] !== EMPTY) solid++;
    if (world.cells[i] === EMPTY && world.owner[i] !== 0) bad.push(`empty cell ${i} still owned by ${world.owner[i]}`);
    if (world.cells[i] !== EMPTY && world.owner[i] === 0) bad.push(`solid cell ${i} has no owner`);
    if (world.protected[i] && world.cells[i] === MASS) bad.push(`MASS built inside a protected PATH organ at cell ${i}`);
  }
  if (solid !== world.matter) bad.push(`matter counter ${world.matter} != solid cells ${solid}`);
  if (deep) {
    for (const S of world.structures.values()) {
      let n = 0;
      for (let y = S.y0; y <= S.y1; y++) for (let z = S.z0; z <= S.z1; z++) for (let x = S.x0; x <= S.x1; x++) {
        const i = world.idx(x, y, z);
        if (world.cells[i] === MASS && world.owner[i] === S.id) n++;
      }
      if (n !== S.cells) bad.push(`structure ${S.id} counts ${S.cells} cells, has ${n}`);
    }
    for (const r of path.routes.values()) for (const i of r.cells) if (world.cells[i] !== PATH) bad.push(`route ${r.id} lists cell ${i} that is not PATH`);
  }
  for (const e of events) {
    for (const id of e.observed || []) if (!(id >= 1 && id < e.id)) bad.push(`event ${e.id} observes invalid cause ${id}`);
    if (e.status === 'applied' && !Number.isFinite(e.cost || 0)) bad.push(`event ${e.id} applied with cost ${e.cost}`);
    for (const k of ['added', 'removed']) if (!Number.isFinite(e.effect[k])) bad.push(`event ${e.id} effect.${k} is not finite`);
  }
  if (bad.length) throw new Error('invariants broken:\n  ' + bad.slice(0, 12).join('\n  '));
  return true;
}

// Проверка обязана падать на заведомо испорченном состоянии, иначе зелёный прогон ничего не доказывает.
// «Поймано» считается, только если ошибка называет внедрённый дефект; чистое состояние должно проходить.
export function selfTestInvariants(sim) {
  const fresh = () => {
    const p = createSim({ seed: sim.seed, systems: sim.systems, cfg: sim.C, grammars: sim.grammars });
    for (let i = 0; i < 30; i++) { p.step(); checkInvariants(p); }
    return p;
  };
  let cleanOk = true;
  try { checkInvariants(fresh(), { deep: true }); } catch { cleanOk = false; }
  const tries = [{ name: 'clean state passes', caught: cleanOk }];
  const attempt = (name, expect, corrupt) => {
    const probe = fresh();
    corrupt(probe);
    let caught = false;
    try { checkInvariants(probe, { deep: true }); } catch (err) { caught = String(err.message).includes(expect); }
    tries.push({ name, caught });
  };
  attempt('NaN stock', 'stock is not finite', (p) => { p.mass.state.stock = NaN; });
  attempt('matter counter drift', 'matter counter', (p) => { p.world.matter++; });
  attempt('structure count drift', 'counts', (p) => { const S = [...p.world.structures.values()][0]; if (S) S.cells += 7; });
  attempt('solid cell without owner', 'no owner', (p) => { const i = p.world.cells.findIndex((c, k) => c !== EMPTY && Math.floor(k / (p.world.w * p.world.d)) >= 1); if (i >= 0) p.world.owner[i] = 0; });
  return tries;
}

// Связные куски материи MASS (по 6 соседям) и области без единого твёрдого вокселя.
function shapeOf(world) {
  const { w, h, d, cells } = world, layer = w * d, n = cells.length;
  const seen = new Uint8Array(n);
  const sizes = [];
  let emptyRegions = 0;
  const RW = w >> 3, RH = (h - 1) >> 3, RD = d >> 3;
  const regionMatter = new Uint32Array(RW * RH * RD);
  for (let i = 0; i < n; i++) {
    if (cells[i] !== MASS || seen[i]) continue;
    let size = 0;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const u = stack.pop();
      size++;
      const y = Math.floor(u / layer), z = Math.floor(u / w) % d, x = u % w;
      const push = (v) => { if (cells[v] === MASS && !seen[v]) { seen[v] = 1; stack.push(v); } };
      if (x > 0) push(u - 1);
      if (x < w - 1) push(u + 1);
      if (z > 0) push(u - w);
      if (z < d - 1) push(u + w);
      if (y > 1) push(u - layer);
      if (y + 1 < h) push(u + layer);
    }
    sizes.push(size);
  }
  for (let y = 1; y < h; y++) for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    if (cells[world.idx(x, y, z)] !== EMPTY) regionMatter[((y - 1) >> 3) * RD * RW + (z >> 3) * RW + (x >> 3)]++;
  }
  for (let r = 0; r < regionMatter.length; r++) if (!regionMatter[r]) emptyRegions++;
  const total = sizes.reduce((a, b) => a + b, 0);
  return { pieces: sizes.length, largestShare: total ? +(Math.max(...sizes) / total).toFixed(3) : 0, emptyRegions };
}

// ── измерения ─────────────────────────────────────────────────────────────────
export function summarize(sim) {
  const { events, world, path, mass, series, massAct, pathAct } = sim;
  const say = events.filter((e) => e.kind === 'say');
  const tally = (arr, f) => arr.reduce((m, x) => { const k = f(x); m[k] = (m[k] || 0) + 1; return m; }, {});
  const line = (sys) => {
    const mine = say.filter((e) => e.system === sys);
    const applied = mine.filter((e) => e.status === 'applied');
    const causedBy = (e) => (e.observed || []).some((id) => events[id - 1].system !== sys);
    return {
      said: mine.length, applied: applied.length, rejected: mine.length - applied.length,
      crossCaused: mine.filter(causedBy).length, crossCausedApplied: applied.filter(causedBy).length,
      byClass: tally(mine, (e) => e.cls), byVerb: tally(mine, (e) => e.utterance.split(':')[0]),
      reasons: tally(mine.filter((e) => e.status === 'rejected'), (e) => String(e.reason).split(':')[0]),
    };
  };
  // причинные цепочки по ссылкам «наблюдало»
  const depthAll = new Int32Array(events.length + 1), depthCross = new Int32Array(events.length + 1);
  let maxAll = 0, maxCross = 0, atCross = 0;
  for (const e of events) {
    let a = 0, c = 0;
    for (const id of e.observed || []) {
      if (depthAll[id] > a) a = depthAll[id];
      if (events[id - 1].system !== e.system && depthCross[id] > c) c = depthCross[id];
    }
    depthAll[e.id] = a + 1;
    depthCross[e.id] = c + 1;
    if (depthAll[e.id] > maxAll) maxAll = depthAll[e.id];
    if (depthCross[e.id] > maxCross) { maxCross = depthCross[e.id]; atCross = e.id; }
  }
  const half = (arr) => { const n = Math.floor(arr.length / 2); return n ? arr.slice(n).filter((v) => v === false).length / n : 0; };
  const last = series[series.length - 1] || {};
  // грамматика со ссылкой на несуществующий символ должна быть видна, но никогда не исполняться
  const malformed = say.filter((e) => e.malformed || e.utterance.includes('((')).length;
  const shape = shapeOf(world);
  let freeNodes = 0;
  for (let n = 0; n < path.NN; n++) freeNodes += path.open[n];
  const humanEvents = events.filter((e) => e.system === 'HUMAN');
  const humanIds = new Set(humanEvents.map((e) => e.id));
  const answersHuman = (sys) => say.filter((e) => e.system === sys && e.status === 'applied' && (e.observed || []).some((id) => humanIds.has(id))).length;
  return {
    cycles: sim.cycle, events: events.length, said: say.length, malformed,
    MASS: line('MASS'), PATH: line('PATH'),
    HUMAN: { placed: humanEvents.filter((e) => e.kind === 'place' && e.status === 'applied').length, removed: humanEvents.filter((e) => e.kind === 'remove').length, answeredByMass: answersHuman('MASS'), answeredByPath: answersHuman('PATH') },
    chainDepthAll: maxAll, chainDepthCross: maxCross, chainEndsAt: atCross,
    matter: world.matter, density: +(world.matter / world.capacity).toFixed(4),
    structures: world.structures.size, routes: path.routes.size, routeLen: path.state.totalLen,
    freeLattice: +(freeNodes / path.NN).toFixed(3), anchorPieces: path.networkPieces(),
    emptyRegions: +(shape.emptyRegions / (world.w / 8 * ((world.h - 1) / 8) * (world.d / 8))).toFixed(3),
    largestMassShare: shape.largestShare, massPieces: shape.pieces,
    idleSecondHalf: { MASS: +half(massAct).toFixed(3), PATH: +half(pathAct).toFixed(3) },
    created: { MASS: mass.state.created, PATH: path.state.created }, removed: { MASS: mass.state.removed, PATH: path.state.removed },
    last,
  };
}

// ── детекторы вырождения ──────────────────────────────────────────────────────
export function detect(sim) {
  const { events, world, path, series, massAct, pathAct, systems } = sim;
  const out = [];
  const W = 30;
  for (const sys of ['MASS', 'PATH']) {
    if (!systems.includes(sys)) continue;
    const mine = events.filter((e) => e.kind === 'say' && e.system === sys);
    let best = 0, bestKey = null;
    for (let i = 0; i + W <= mine.length; i++) {
      const m = new Map();
      for (let j = i; j < i + W; j++) {
        // то же действие в том же месте, с каким угодно размахом
        const k = mine[j].utterance.split(':').slice(0, 2).join(':') + ' @' + JSON.stringify(mine[j].site);
        m.set(k, (m.get(k) || 0) + 1);
      }
      for (const [k, v] of m) if (v > best) { best = v; bestKey = k; }
    }
    out.push({ name: 'repeat:' + sys, value: best, threshold: 8, fired: best >= 8, detail: bestKey });
  }
  // спорящие ячейки: шесть и больше переключений за 60 циклов. Считается их число, а не кратчайший
  // интервал: в обычном мире (10 seed, 300 циклов, после того как PATH держит свежий маршрут) — 0,
  // в мире, где маршруты бросают и они быстро гаснут, — 86–144.
  const n = world.cells.length, ring = new Int32Array(n * 6), cnt = new Uint8Array(n), hotFlag = new Uint8Array(n), who = new Uint8Array(n);
  let hot = 0, hotByMass = 0, hotByPath = 0, minSpan = Infinity;
  for (const e of events) {
    for (const i of e.changed) {
      who[i] = e.system === 'MASS' ? 1 : 2;
      ring[i * 6 + (cnt[i] % 6)] = e.cycle;
      cnt[i]++;
      if (cnt[i] >= 6) {
        const span = e.cycle - ring[i * 6 + ((cnt[i] - 6) % 6)];
        if (span <= 60 && !hotFlag[i]) {
          hotFlag[i] = 1; hot++;
          if (who[i] === 1) hotByMass++; else hotByPath++;
        }
        if (span <= 60) minSpan = Math.min(minSpan, span);
      }
    }
  }
  out.push({ name: 'churn', value: hot, threshold: 10, fired: hot >= 10, detail: `voxels last written by MASS ${hotByMass}, by PATH ${hotByPath}; shortest span ${minSpan === Infinity ? '-' : minSpan}` });
  // одно звено, где маршрут слишком часто меняется: его бросают, перекладывают, он гаснет и его выращивают
  // заново. Считается по звену, а не по ячейке: у якоря сходятся несколько звеньев и делят общие ячейки —
  // перестройка любого из них переключает их, хотя само звено перестраивается редко. Пробивание прохода
  // маршрут не меняет (настил остаётся) и считается отдельно — как «дышащий» тоннель.
  if (systems.includes('PATH')) {
    const changes = new Map(), carves = new Map();
    for (const e of events) {
      const t = e.target;
      if (e.system !== 'PATH' || e.status !== 'applied' || !t || t.kind !== 'route' || t.id == null || !e.site?.link) continue;
      const m = e.kind === 'fade' || t.form !== 'carve' ? changes : carves;
      const k = JSON.stringify(e.site.link);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(e.cycle);
    }
    // максимум событий на одном звене в любом окне из 60 циклов
    const perMinute = (m) => {
      let best = 0;
      for (const cs of m.values()) {
        for (let i = 0, j = 0; j < cs.length; j++) {
          while (cs[j] - cs[i] > 60) i++;
          best = Math.max(best, j - i + 1);
        }
      }
      return best;
    };
    const rerouted = perMinute(changes);
    out.push({ name: 'reroute', value: rerouted, threshold: 7, fired: rerouted >= 7, detail: `route changes on one link per 60 cycles ${rerouted}; passages recarved on one link per 60 cycles ${perMinute(carves)}` });
  }
  const dens = world.matter / world.capacity;
  out.push({ name: 'fill', value: +dens.toFixed(3), threshold: 0.3, fired: dens > 0.3 });
  const free = series.length ? series[series.length - 1].free / path.NN : 1;
  out.push({ name: 'free-lattice', value: +free.toFixed(3), threshold: 0.15, fired: free < 0.15 });
  // Тишина — доля циклов второй половины прогона без высказывания. Отказ мира («здесь нет места») —
  // не тишина: система говорила. Раньше отказанные высказывания считались промолчанием, и живая MASS,
  // которой тесно, выглядела замолкнувшей.
  const halfCycle = Math.floor(sim.cycle / 2);
  for (const sys of ['MASS', 'PATH']) {
    if (!systems.includes(sys)) continue;
    let silent = 0;
    for (let c = halfCycle + 1; c <= sim.cycle; c++) silent++;
    for (const e of events) if (e.kind === 'say' && e.system === sys && e.cycle > halfCycle) silent--;
    const idle = silent / Math.max(1, sim.cycle - halfCycle);
    out.push({ name: 'silence:' + sys, value: +idle.toFixed(3), threshold: 0.5, fired: idle > 0.5, detail: `no utterance in ${silent} of ${sim.cycle - halfCycle} cycles` });
  }
  if (systems.includes('PATH')) {
    const tail = series.slice(-60);
    const dead = tail.length > 0 && tail.every((s) => s.routeLen === 0);
    out.push({ name: 'path-collapse', value: dead ? 60 : tail.filter((s) => s.routeLen === 0).length, threshold: 60, fired: dead });
  }
  return out;
}

// ── текстовые виды (для проверки геометрии глазами) ────────────────────────────
export function ascii(sim, { z = 24, y = 12 } = {}) {
  const { world } = sim, { w, h, d } = world;
  const at = (x, yy, zz) => world.cells[world.idx(x, yy, zz)];
  const rows = [];
  rows.push(`section z=${z} (x →, y ↑)   # MASS  o PATH  = ground`);
  for (let yy = h - 1; yy >= 0; yy--) {
    let s = String(yy).padStart(2, ' ') + ' ';
    for (let x = 0; x < w; x++) {
      if (yy === 0) { s += '='; continue; }
      const c = at(x, yy, z);
      s += c === MASS ? '#' : c === PATH || at(x, yy, Math.max(0, z - 1)) === PATH || at(x, yy, Math.min(d - 1, z + 1)) === PATH ? 'o' : '.';
    }
    rows.push(s);
  }
  rows.push(`plan y=${y} (x →, z ↓)`);
  for (let zz = 0; zz < d; zz++) {
    let s = '   ';
    for (let x = 0; x < w; x++) {
      const c = at(x, y, zz);
      s += c === MASS ? '#' : c === PATH || at(x, Math.max(1, y - 1), zz) === PATH || at(x, Math.min(h - 1, y + 1), zz) === PATH ? 'o' : '.';
    }
    rows.push(s);
  }
  return rows.join('\n');
}
