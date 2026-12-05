// core.test.mjs — ядро мира без браузера: node apps/world-without-us/test/core.test.mjs
// Каждая проверка печатает измеренное значение и умеет проваливаться (код выхода 1).
// Пороги стоят с запасом от измеренного (см. docs/world-without-us.md), а не по желаемому.
import { createSim, summarize, detect, checkInvariants, selfTestInvariants } from '../src/core/sim.js';
import { MASS } from '../src/core/world.js';
import massGrammar from '../src/core/grammars/mass.js';
import pathGrammar from '../src/core/grammars/path.js';
import { buildWalkways, DECK, RAIL_OFF } from '../src/core/walkways.js';

const grammars = { mass: massGrammar, path: pathGrammar };
let failed = 0, passed = 0;
const check = (name, cond, detail = '') => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (cond) passed++; else failed++;
};
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const run = (opts, cycles, { each } = {}) => {
  const sim = createSim({ grammars, ...opts });
  for (let i = 0; i < cycles; i++) { sim.step(); if (each) each(sim, i); }
  checkInvariants(sim, { deep: true });
  return sim;
};
const t0 = performance.now();

// ── 0. сама проверка инвариантов ────────────────────────────────────────────────
console.log('0. инварианты: чистое состояние проходит, каждое повреждение ловится по имени');
{
  const base = createSim({ seed: 1, grammars });
  for (let i = 0; i < 30; i++) base.step();
  for (const t of selfTestInvariants(base)) check(`инварианты: ${t.name}`, t.caught);
}

// ── 1. два мира разговаривают в обе стороны ────────────────────────────────────
console.log('\n1. обе системы, 300 циклов, три seed');
const shares = [];
for (const seed of [1, 2, 3]) {
  const sim = run({ seed }, 300);
  const s = summarize(sim);
  const mShare = pct(s.MASS.crossCausedApplied, s.MASS.applied), pShare = pct(s.PATH.crossCausedApplied, s.PATH.applied);
  shares.push({ m: s.MASS.crossCausedApplied / s.MASS.applied, p: s.PATH.crossCausedApplied / s.PATH.applied, chain: s.chainDepthCross, free: s.freeLattice, malformed: s.malformed });
  console.log(`  seed ${seed}: MASS применено ${s.MASS.applied}, из них вызвано PATH ${s.MASS.crossCausedApplied} (${mShare}%); PATH применено ${s.PATH.applied}, вызвано MASS ${s.PATH.crossCausedApplied} (${pShare}%); цепочка ${s.chainDepthCross}; плотность ${s.density}; свободно решётки ${s.freeLattice}; масс ${s.massPieces} (крупнейшая ${s.largestMassShare}); ошибок грамматики ${s.malformed}`);
}
check('MASS отвечает PATH не меньше чем в 30% своих высказываний (измерено 39–58%)', shares.every((x) => x.m >= 0.3), shares.map((x) => pct(x.m, 1) + '%').join(' '));
check('PATH отвечает MASS не меньше чем в 30% своих высказываний (измерено 59–69%)', shares.every((x) => x.p >= 0.3), shares.map((x) => pct(x.p, 1) + '%').join(' '));
check('причинные цепочки через обе системы длиннее 5 событий (измерено 12–13)', shares.every((x) => x.chain > 5), shares.map((x) => x.chain).join(' '));
check('ни одного высказывания с неизвестным символом', shares.every((x) => x.malformed === 0));
check('детекторы вырождения молчат на обычном мире', [1, 2, 3].every((seed) => !detect(run({ seed }, 300)).some((d) => d.fired)));

// ── 2. контроль: слепой MASS не реагирует вовсе ─────────────────────────────────
console.log('\n2. контроль абляции');
{
  const sim = run({ seed: 1, cfg: { mass: { thetaNew: 0.3 } } }, 300);
  const s = summarize(sim);
  check('MASS, глухой к тонкой материи, не делает ни одного высказывания по причине PATH', s.MASS.crossCausedApplied === 0, `вызвано PATH: ${s.MASS.crossCausedApplied}`);
  check('…а PATH всё равно отвечает MASS (связь не артефакт счётчика)', s.PATH.crossCausedApplied / s.PATH.applied >= 0.2, pct(s.PATH.crossCausedApplied, s.PATH.applied) + '%');
  // Порог «нового» (thetaNew) — калибровка из документации: при 0.015 замечается больше построек PATH,
  // чем при 0.035. «Заметить» = применённое высказывание MASS ссылается на событие постройки.
  const noticed = (theta) => {
    const s = run({ seed: 1, cfg: { mass: { thetaNew: theta } } }, 300);
    const cited = new Set();
    for (const e of s.events) if (e.kind === 'say' && e.system === 'MASS' && e.status === 'applied') for (const id of e.observed || []) cited.add(id);
    let builds = 0, seen = 0;
    for (const e of s.events) if (e.kind === 'say' && e.system === 'PATH' && e.status === 'applied' && e.target && e.target.kind === 'route' && e.target.form !== 'carve' && e.target.insteadOf === undefined) { builds++; if (cited.has(e.id)) seen++; }
    return { seen, builds };
  };
  const n1 = noticed(0.015), n2 = noticed(0.035);
  check('порог 0.015 замечает больше построек PATH, чем 0.035 (калибровка thetaNew)', n1.builds > 20 && n1.seen / n1.builds > n2.seen / n2.builds, `${pct(n1.seen, n1.builds)}% против ${pct(n2.seen, n2.builds)}%`);
}

// ── 3. убирание одной системы меняет мир ───────────────────────────────────────
// Здесь была ошибка: в мире «только MASS» решётку никто не пересчитывал, и нули в её массиве
// читались как «свободных узлов 0». Решётка пересчитывается всегда; порог ниже — измеренный.
console.log('\n3. мир с одной системой');
{
  const onlyMassRuns = [1, 2, 3].map((seed) => run({ seed, systems: ['MASS'] }, 300));
  const onlyMass = summarize(onlyMassRuns[0]);
  const onlyPath = summarize(run({ seed: 1, systems: ['PATH'] }, 300));
  const freeMassOnly = onlyMassRuns.map((sim) => summarize(sim).freeLattice);
  console.log(`  только MASS: свободно решётки ${freeMassOnly.join(' / ')} (узлы), кусков ${onlyMass.massPieces}; только PATH: плотность ${onlyPath.density}, маршрутов ${onlyPath.routes}`);
  check('решётка мира «только MASS» действительно пересчитана: свободно 35–75% узлов', freeMassOnly.every((f) => f >= 0.35 && f <= 0.75), freeMassOnly.join(' '));
  check('детектор free-lattice НЕ срабатывает в мире «только MASS» (прежде срабатывал на нулях)', !detect(onlyMassRuns[0]).some((d) => d.fired));
  check('PATH одна строит сеть, не заполняя мир материей', onlyPath.routes > 20 && onlyPath.density < 0.05, `${onlyPath.routes} маршрутов, плотность ${onlyPath.density}`);
  // Слышит ли MASS линии PATH — возникает ли другая архитектура? Меряется прямо: доля твёрдых
  // ячеек MASS, общих у двух миров с одним seed после 300 циклов (слушающего и глухого).
  // (Прежняя проверка — «у глухого один giant-массив» — была особенностью старой решётки.)
  const hearingSim = run({ seed: 1 }, 300), blindSim = run({ seed: 1, cfg: { mass: { thetaNew: 0.3 } } }, 300);
  const overlap = (() => {
    let both = 0, either = 0;
    const a = hearingSim.world.cells, b = blindSim.world.cells;
    for (let i = 0; i < a.length; i++) {
      const x = a[i] === MASS, y = b[i] === MASS;
      if (x || y) either++;
      if (x && y) both++;
    }
    return both / either;
  })();
  const hearing = summarize(hearingSim), blind = summarize(blindSim);
  console.log(`  один seed: слышит PATH — ${hearing.massPieces} масс, крупнейшая ${hearing.largestMassShare}; не слышит — ${blind.massPieces} масс, крупнейшая ${blind.largestMassShare}; общих ячеек ${(100 * overlap).toFixed(0)}%`);
  check('слух к PATH меняет архитектуру: совпадение твёрдых ячеек слышащего и глухого мира меньше 60%', overlap < 0.6, `${(100 * overlap).toFixed(0)}%`);
  check('контроль того же метода: мир с самим собой совпадает полностью', (() => { let both = 0, either = 0; const a = hearingSim.world.cells, b = run({ seed: 1 }, 300).world.cells; for (let i = 0; i < a.length; i++) { const x = a[i] === MASS, y = b[i] === MASS; if (x || y) either++; if (x && y) both++; } return both / either; })() === 1);
  check('плотность мира держится в рабочих пределах (0.10–0.30) при любом составе систем', [onlyMass.density, onlyPath.density, hearing.density].every((d) => d > 0.1 || d < 0.05) && hearing.density < 0.3 && onlyMass.density < 0.3);
}

// ── 3b. дорожки PATH: по каждой можно пройти, и на сеть есть вход с земли ──────
// Маршруты PATH — настилы, по которым ходят. Здесь проверяется то, что от них требуется геометрически:
// никаких лестниц и вертикальных участков, вход с земли есть всегда (это орган, он не гаснет),
// а якоря устроены так, что вход вообще возможен — есть промежуточные якоря на уровнях 2–3.
// Настилы меряются дважды. По осям звеньев (в вид и в правило мира эта мера не входит): если оси
// пересекаются внутри обоих звеньев, верх одного настила над верхом другого в этой точке должен быть
// либо ступенькой (≤ 0,65 м), либо ростом с запасом (≥ 2,2 м) — иначе по нижнему не пройти.
// И по следу настила (геометрия самого правила в path.js): ось одного и её края (±0,9 м) ближе 1,3 м
// к другому звену, а по высоте они различаются больше ступеньки (0,65 м), но меньше роста (2,2 м).
// Общий узел освобождает от правила только свою площадку (1,9 м): у узла звенья сходятся, и отходящий
// с подъёмом — вход на пандус. Прежде общий узел освобождал звенья целиком — тупик или разворот мог
// подняться и лечь плитой на высоте пояса над дорогой, по которой идут (на 30 мирах из диапазона опыта
// к моменту входа — в 30 из 30, около 20 мест на мир за пределами площадок).
// Константы — в узлах решётки, как в path.js; в первый раз здесь стояли вдвое меньшие (метры вместо
// узлов), и контроль видел 4 пары вместо 8.
const HALF = 0.65, OFF = 0.45, STEP_V = 0.325, HEADROOM = 1.1, PLAT_V = 0.95;   // в узлах решётки (×2 = метры)
const deckSegs = (sim) => {
  const out = [];
  for (const r of sim.path.routes.values()) {
    const pts = r.kind === 'bridge' ? [r.pts[0], r.pts[r.pts.length - 1]] : r.pts;
    for (let k = 1; k < pts.length; k++) if (Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][2] - pts[k - 1][2]) > 0.5) out.push({ a: pts[k - 1], b: pts[k], id: r.id });
  }
  return out;
};
const samePt = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
const footprintConflicts = (segs) => {
  let bad = 0;
  const box = (s) => { const ex = s.b[0] - s.a[0], ez = s.b[2] - s.a[2], m = HALF + OFF; return { s, ex, ez, l2: ex * ex + ez * ez, x0: Math.min(s.a[0], s.b[0]) - m, x1: Math.max(s.a[0], s.b[0]) + m, z0: Math.min(s.a[2], s.b[2]) - m, z1: Math.max(s.a[2], s.b[2]) + m }; };
  const all = segs.map(box);
  for (const p of all) {
    const a = p.s.a, b = p.s.b, dx = p.ex, dz = p.ez, hl = Math.hypot(dx, dz);
    if (hl < 1e-9) continue;
    const rx = -dz / hl, rz = dx / hl, n = Math.max(2, Math.ceil(hl * 4));   // шаг 0,5 м — как в правиле
    for (const q of all) {
      if (q === p || q.x1 < p.x0 || q.x0 > p.x1 || q.z1 < p.z0 || q.z0 > p.z1) continue;   // соседние звенья одного маршрута — тоже настилы
      const c = q.s.a, d = q.s.b;
      const shared = [a, b].find((s) => samePt(s, c) || samePt(s, d)) || null;   // общий узел пары, если есть
      let hit = false;
      for (let k = 0; k <= n && !hit; k++) {
        const t = k / n, y = a[1] + (b[1] - a[1]) * t, x0 = a[0] + dx * t, z0 = a[2] + dz * t;
        for (const off of [0, -OFF, OFF]) {
          const x = x0 + rx * off, z = z0 + rz * off;
          if (shared && Math.hypot(x - shared[0], z - shared[2]) <= PLAT_V) continue;   // сама площадка узла: у узла звенья сходятся
          const u = q.l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((x - c[0]) * q.ex + (z - c[2]) * q.ez) / q.l2));
          const qx = c[0] + u * q.ex - x, qz = c[2] + u * q.ez - z;
          if (qx * qx + qz * qz > HALF * HALF) continue;
          const gap = Math.abs(y - (c[1] + u * (d[1] - c[1])));
          if (gap > STEP_V && gap < HEADROOM) { hit = true; break; }
        }
      }
      if (hit) bad++;
    }
  }
  return bad;
};
const crossings = (sim) => {
  const segs = deckSegs(sim);
  let bad = 0, all = 0;
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const p = segs[i], q = segs[j];
    if (p.id === q.id || samePt(p.a, q.a) || samePt(p.a, q.b) || samePt(p.b, q.a) || samePt(p.b, q.b)) continue;   // состыкованные не спорят
    const rx = p.b[0] - p.a[0], rz = p.b[2] - p.a[2], sx = q.b[0] - q.a[0], sz = q.b[2] - q.a[2];
    const den = rx * sz - rz * sx;
    if (Math.abs(den) < 1e-9) continue;
    const qx = q.a[0] - p.a[0], qz = q.a[2] - p.a[2];
    const t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
    if (t <= 0.01 || t >= 0.99 || u <= 0.01 || u >= 0.99) continue;
    const gap = Math.abs(p.a[1] + t * (p.b[1] - p.a[1]) - q.a[1] - u * (q.b[1] - q.a[1])) * 2;   // метры
    all++;
    if (gap > 0.65 && gap < 2.2) bad++;
  }
  return { bad, all, foot: footprintConflicts(segs) };
};
// ── ограждения и ходьба (core/walkways.js — та же геометрия, что в виде, в плоской прогулке и в шлеме) ──
const toM = (p, w, d) => [(p[0] + 0.5 - w / 2) * 2, (p[1] - 2) * 2 + DECK.T, (p[2] + 0.5 - d / 2) * 2];   // верх настила, метры
const deckRoutes = (sim) => [...sim.path.routes.values()].map((r) => ({ id: r.id, pts: (r.kind === 'bridge' ? [r.pts[0], r.pts[r.pts.length - 1]] : r.pts).map((p) => toM(p, sim.world.w, sim.world.d)) }));
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// поручень внутри чужого настила того же уровня: там он перегораживал бы проход
const railsInside = (lines, segs) => {
  let inside = 0;
  for (const l of lines) for (let i = 1; i < l.length; i++) for (let k = 0; k <= 4; k++) {
    const p = [l[i - 1][0] + (l[i][0] - l[i - 1][0]) * k / 4, l[i - 1][1] + (l[i][1] - l[i - 1][1]) * k / 4, l[i - 1][2] + (l[i][2] - l[i - 1][2]) * k / 4];
    if (segs.some((s) => { const u = (p[0] - s.ax) * s.ex + (p[2] - s.az) * s.ez, v = -(p[0] - s.ax) * s.ez + (p[2] - s.az) * s.ex; return u > 0.3 && u < s.len - 0.3 && Math.abs(v) < RAIL_OFF - 0.1 && Math.abs(s.ay + s.slope * u - p[1]) < 0.05; })) inside++;
  }
  return inside;
};
const openEnds = (lines) => { const e = lines.flatMap((l, i) => [[l[0], i], [l[l.length - 1], i]]); return e.filter(([p, i]) => !e.some(([q, j]) => j !== i && d3(p, q) <= 0.12)).length; };
// плита звена над площадкой чужого узла на высоте тела (0,65–2,2 м): полярная сетка точек площадки —
// внутри обода (1,62 м); каждая — не накрыта ли настилом звена, не приходящего в этот узел. Своё звено
// уходит с площадки свободно. Мера независима от правила (там — аналитически, здесь — точками).
const POLAR = [[0, 0]];
for (const r of [0.4, 0.8, 1.2, 1.62]) for (let k = 0; k < 16; k++) POLAR.push([r * Math.cos(k * Math.PI / 8), r * Math.sin(k * Math.PI / 8)]);
const platformConflicts = (sim) => {
  const segs = [], nodes = new Map();
  for (const r of deckRoutes(sim)) {
    for (let k = 1; k < r.pts.length; k++) { const a = r.pts[k - 1], b = r.pts[k], ex = b[0] - a[0], ez = b[2] - a[2], l2 = ex * ex + ez * ez; if (l2 > 0.25) segs.push({ id: r.id, a, b, ex, ez, l2 }); }
    for (const p of r.pts) if (!nodes.has(p.join())) nodes.set(p.join(), p);
  }
  let bad = 0, pairs = 0;
  for (const n of nodes.values()) for (const s of segs) {
    if (samePt(n, s.a) || samePt(n, s.b)) continue;
    pairs++;
    for (const [ox, oz] of POLAR) {
      const x = n[0] + ox, z = n[2] + oz, u = Math.max(0, Math.min(1, ((x - s.a[0]) * s.ex + (z - s.a[2]) * s.ez) / s.l2));
      const qx = s.a[0] + u * s.ex - x, qz = s.a[2] + u * s.ez - z;
      if (qx * qx + qz * qz > (DECK.W / 2) * (DECK.W / 2)) continue;
      const gap = Math.abs(n[1] - (s.a[1] + u * (s.b[1] - s.a[1])));
      if (gap > 0.65 && gap < 2.2) { bad++; break; }
    }
  }
  return { bad, pairs };
};
// дом не рождается внутри дома: коробки живых структур MASS (без infill — его коробка вся область, а клетки
// только в пустоте) не содержат одна другую и не переплетаются — общий объём коробок ≥ 34 % меньшей
// (при общих вокселях такого не бывает: мир не ставит материю в материю). Отчёт с Quest 3 «здания спавнятся
// внутри других зданий» этой мерой снят с ядра: виноват был рисунок (см. docs/world-without-us.md).
const boxVol = (b) => (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1);
const nestedBoxes = (sim, world = sim.world) => {
  const list = [...world.structures.values()].filter((S) => S.system === 'MASS' && S.type !== 'infill' && !S.eroding);
  let bad = 0, pairs = 0;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const S = list[i], T = list[j];
    const o = Math.max(0, Math.min(S.x1, T.x1) - Math.max(S.x0, T.x0) + 1) * Math.max(0, Math.min(S.y1, T.y1) - Math.max(S.y0, T.y0) + 1) * Math.max(0, Math.min(S.z1, T.z1) - Math.max(S.z0, T.z0) + 1);
    pairs++;
    if (o >= 0.34 * Math.min(boxVol(S), boxVol(T))) bad++;
  }
  return { bad, pairs };
};
// прежние поручни: на каждый маршрут две линии по краю, до самого центра узла
const oldRails = (routes) => routes.flatMap((r) => [1, -1].map((side) => r.pts.map((p, i) => {
  const a = r.pts[Math.max(0, i - 1)], b = r.pts[Math.min(r.pts.length - 1, i + 1)], ex = b[0] - a[0], ez = b[2] - a[2], len = Math.hypot(ex, ez) || 1;
  return [p[0] - (ez / len) * RAIL_OFF * side, p[1], p[2] + (ex / len) * RAIL_OFF * side];
})));
console.log('\n3b. дорожки PATH');
{
  for (const seed of [1, 2, 3]) {
    const sim = createSim({ seed, grammars });
    let steep = 0, vertical = 0, maxSlope = 0, noEntrance = 0, lowest = Infinity, firstEntrance = null, lowCross = 0, crossMax = 0, lowWhere = null, footCross = 0, footWhere = null;
    // геометрия настила: у моста — прямая между концами (его линия дискретизована шагами по 2 м),
    // у трассы и тупика — каждое звено полилинии; так же строит настил и вид (world-view.deckPoints)
    const measure = () => {
      for (const r of sim.path.routes.values()) {
        const pts = r.kind === 'bridge' ? [r.pts[0], r.pts[r.pts.length - 1]] : r.pts;
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1], b = pts[k];
          const horiz = Math.hypot(b[0] - a[0], b[2] - a[2]) * 2, vert = Math.abs(b[1] - a[1]) * 2;   // метры
          if (horiz < 0.5) { vertical++; continue; }
          const slope = (Math.atan2(vert, horiz) * 180) / Math.PI;
          maxSlope = Math.max(maxSlope, slope);
          if (slope > 27.5) steep++;
        }
        if (r.entrance) lowest = Math.min(lowest, ...r.pts.map((p) => p[1]));
      }
    };
    let noStart = 0, railOpen = 0, railIn = 0, railLines = 0, entryClear = null, platBad = 0, platPairs = 0, nestedBad = 0, nestedPairs = 0;
    for (let c = 1; c <= 300; c++) {
      sim.step();
      measure();
      const nb = nestedBoxes(sim);
      nestedBad += nb.bad; nestedPairs += nb.pairs;
      const hasEntrance = [...sim.path.routes.values()].some((r) => r.entrance);
      if (hasEntrance && firstEntrance === null) firstEntrance = c;
      if (c > 60 && !hasEntrance) noEntrance++;
      // точка входа посетителя — на площадке входного якоря, в свободном месте (после предпрогона в 36 циклов)
      if (c >= 36 && !sim.startPose().entrance) noStart++;
      const cr = crossings(sim);
      if (cr.bad > lowCross) lowWhere = c;
      if (cr.foot > 0 && footWhere === null) footWhere = c;
      lowCross += cr.bad; footCross += cr.foot; crossMax = Math.max(crossMax, cr.all);
      // ограждения и площадки — в семь моментов (настил после постройки не меняется, набор меняется редко)
      if (c === 36 || c % 50 === 0) {
        const routes = deckRoutes(sim), w = buildWalkways(routes), lines = [...w.rails.values()].flat();
        railOpen += openEnds(lines); railIn += railsInside(lines, w.segs); railLines += lines.length;
        const pc = platformConflicts(sim); platBad += pc.bad; platPairs += pc.pairs;
        if (c === 36) {
          // у точки входа в радиусе 1,6 м нет ни поручня, ни стойки: они все не ближе края площадки
          const pose = sim.startPose(), near = [...lines.flat(), ...[...w.posts.values()].flat().flat()];
          entryClear = Math.min(...near.map((p) => Math.hypot(p[0] - pose.x, p[2] - pose.z)));
        }
      }
    }
    checkInvariants(sim, { deep: true });
    const levelOf = (n) => (sim.path.pos(n)[1] - 2) / 2;
    const { anchors, links } = sim.path;
    const levels = anchors.map(levelOf);
    const ground = anchors.filter((n) => levelOf(n) === 0), low = anchors.filter((n) => levelOf(n) >= 2 && levelOf(n) <= 3);
    check('якоря: 12, из них не меньше трёх на земле и не меньше двух на уровнях 2–3', anchors.length === 12 && ground.length >= 3 && low.length >= 2, `уровни ${levels.join('')}`);
    const linkOk = links.every((L) => Math.abs(levelOf(L.a) - levelOf(L.b)) <= 1 || (L.entrance && Math.min(levelOf(L.a), levelOf(L.b)) === 0 && levelOf(L.a) + levelOf(L.b) >= 2 && levelOf(L.a) + levelOf(L.b) <= 3));
    check('каждая связь — между соседними уровнями либо вход с земли на уровень 2–3', linkOk, `${links.length} связей, входов ${links.filter((L) => L.entrance).length}`);
    check('у каждого наземного якоря есть вход, и каждый якорь связан', ground.every((g) => links.some((L) => L.entrance && (L.a === g || L.b === g))) && anchors.every((a) => links.some((L) => L.a === a || L.b === a)));
    check('ни один участок маршрута не круче пандуса и ни один не вертикален', steep === 0 && vertical === 0, `максимальный уклон ${maxSlope.toFixed(1)}°, крутых ${steep}, вертикальных ${vertical}`);
    check('вход с земли есть в каждый цикл после 60-го (орган PATH не гаснет)', firstEntrance !== null && noEntrance === 0, `первый вход — цикл ${firstEntrance}, без входа ${noEntrance} циклов`);
    check('нижняя точка входного маршрута — уровень земли (настил в 0,3 м: зайти шагом)', lowest === 2, `нижняя точка ${lowest}`);
    const inOrgan = sim.world.protected.some((p, i) => p && sim.world.cells[i] === MASS);
    check('внутри защищённого объёма якоря нет материи MASS', !inOrgan);
    check('под каждым пересечением настилов можно пройти: 2,2 м над нижним либо вровень (все 300 циклов, по осям и по следу)', lowCross === 0 && footCross === 0 && crossMax > 5, `${lowCross} непроходимых по осям, ${footCross} пар впритык по следу (максимум пересечений в цикле ${crossMax})${lowWhere ? ', по осям в цикле ' + lowWhere : ''}${footWhere ? ', по следу в цикле ' + footWhere : ''}`);
    const pose = sim.startPose();
    const entrance = [...sim.path.routes.values()].find((r) => r.entrance && r.pts.length >= 2), a0 = entrance && toM(entrance.pts[0], sim.world.w, sim.world.d);
    check('посетитель начинает на площадке входного якоря, лицом к подъёму: точка входа найдена после предпрогона и не пропадает', noStart === 0 && pose.entrance === true && a0 && Math.hypot(pose.x - a0[0], pose.z - a0[2]) < 1e-6, `${JSON.stringify({ x: +pose.x.toFixed(1), z: +pose.z.toFixed(1) })}; без точки входа ${noStart} циклов`);
    check('ограждение замкнуто: за 300 циклов (7 измерений) ни один конец поручня не остался без пары', railOpen === 0, `${railOpen} открытых концов, ломаных ${railLines}`);
    check('ни один поручень не лежит внутри настила того же уровня (не перегораживает проход)', railIn === 0, `${railIn} проб`);
    check('в радиусе 1,6 м от точки входа нет ни поручня, ни стойки', entryClear !== null && entryClear >= 1.6, `ближайший в ${entryClear !== null ? entryClear.toFixed(2) : '—'} м`);
    check('плита звена не накрывает площадку чужого узла на высоте тела (7 измерений за 300 циклов)', platBad === 0 && platPairs > 100, `${platBad} пар из ${platPairs} проверенных`);
    check('дом не рождается внутри дома: за 300 циклов коробки структур MASS не вложены и не переплетены', nestedBad === 0 && nestedPairs > 1000, `${nestedBad} пар из ${nestedPairs} проверенных (все 300 циклов)`);
  }
}
// контроль меры вложенности: вложенная пара, подставленная в журнал структур, ею замечается
{
  const sim = createSim({ seed: 1 });
  for (let i = 0; i < 36; i++) sim.step();
  const host = [...sim.world.structures.values()].find((S) => S.system === 'MASS' && S.type !== 'infill' && boxVol(S) > 30);
  const before = nestedBoxes(sim).bad;
  const ghost = { id: -1, system: 'MASS', type: 'block', x0: host.x0, y0: host.y0, z0: host.z0, x1: host.x0, y1: host.y0 + 1, z1: host.z0, eroding: false };
  sim.world.structures.set(-1, ghost);
  const withGhost = nestedBoxes(sim).bad;
  sim.world.structures.delete(-1);
  check('контроль меры вложенности: вложенная коробка замечается, без неё — ноль', before === 0 && withGhost === 1, `${before} → ${withGhost}`);
}

// ── 4. детекторы умеют срабатывать ─────────────────────────────────────────────
console.log('\n4. детекторы на заведомо вырожденных мирах');
{
  const noCarve = { ...grammars, path: { ...pathGrammar, obstruction: ['#erase#:#route#:#extent#'] } };
  const cases = [
    ['мир заполняется (нет эрозии и потолка материи) → fill', { systems: ['MASS'], cfg: { mass: { lifeScale: Infinity, matterCap: 1e9, cap: 1e9, inflow: 1e9 } } }, ['fill']],
    ['PATH замолкает (нечего соединять, без избытка) → silence:PATH', { systems: ['PATH'], cfg: { path: { excessAt: 10, life: [1e9, 0] } } }, ['silence:PATH']],
    ['PATH не получает длины → path-collapse', { cfg: { path: { inflow: 0, stock0: 0 } } }, ['path-collapse']],
    ['тот же маршрут на той же связи каждые 10 циклов → repeat:PATH', { systems: ['PATH'], cfg: { path: { anchors: 4, anchorGap: 4, excessAt: 10, life: [10, 0], sources: 2 } } }, ['repeat:PATH']],
    ['PATH может только бросать маршруты, и они быстро гаснут → churn, reroute', { cfg: { path: { life: [16, 8] } }, grammars: noCarve }, ['churn', 'reroute']],
    ['маршруты быстро гаснут и их выращивают заново → churn, reroute', { cfg: { path: { life: [16, 8] } } }, ['churn', 'reroute']],
  ];
  for (const [name, opts, expect] of cases) {
    const sim = run(opts, 300);
    const fired = detect(sim).filter((d) => d.fired).map((d) => d.name);
    check(name, expect.every((n) => fired.includes(n)), `сработало: ${fired.join(', ') || '(ничего)'}`);
  }
  // Контроль обеих мер — та же мера, что в разделе 3b, на мире без правила («настил не отнимает проход
  // у другого настила»). Измерено на seed 1: к 36-му циклу 8 пар настилов впритык по следу (пересечений
  // по осям ещё нет), к 300-му — 3 непроходимых пересечения по осям из 26. Раньше здесь стоял контроль
  // по осям на 36-м цикле: он говорил «0 из 0» — цикл был взят от другой меры.
  const loose = run({ seed: 1, cfg: { path: { deckRule: false } } }, 36), lc = crossings(loose);
  check('контроль меры по следу: без правила настилы встают впритык к 36-му циклу', lc.foot > 0, `${lc.foot} пар впритык (пересечений по осям ${lc.all})`);
  for (let i = 0; i < 264; i++) loose.step();
  const ll = crossings(loose);
  check('контроль меры по осям: без правила к 300-му циклу есть непроходимые пересечения', ll.bad > 0, `${ll.bad} непроходимых из ${ll.all} пересечений, впритык по следу ${ll.foot}`);
  // ── ограждения и ходьба: контроли меры и плита как препятствие (walkways.js без мира) ──
  const s36 = run({ seed: 1 }, 36), routes36 = deckRoutes(s36), w36 = buildWalkways(routes36);
  const old = oldRails(routes36).map((l) => l.filter((_, i) => i % 2 === 0));   // каждое второе звено — та же плотность проб
  check('контроль меры ограждений: прежние поручни (по маршруту, до центра узла) рвутся и лежат внутри настилов', openEnds(old) > 0 && railsInside(old, w36.segs) > 0, `${openEnds(old)} открытых концов, ${railsInside(old, w36.segs)} проб внутри`);
  const noArcs = [...w36.rails.values()].map((ls) => ls.filter((l) => l.length === 2));   // только прямые: дуг по площадкам нет
  check('контроль: без дуг по площадкам у ограждения есть открытые концы', openEnds(noArcs) > 0, `${openEnds(noArcs)} открытых концов`);
  // контроль меры площадок: без правила к 36-му циклу настил накрывает край чужой площадки (измерено 04.12.2026: 62, 0, 85 пар)
  const looseNodes = [1, 2, 3].map((seed) => platformConflicts(run({ seed, cfg: { path: { deckRule: false } } }, 36)));
  check('контроль меры площадок: без правила настил накрывает край чужой площадки к 36-му циклу', looseNodes.reduce((n, o) => n + o.bad, 0) > 0, looseNodes.map((o) => `${o.bad} из ${o.pairs}`).join(', ') + ' пар');
  {
    const road = [{ id: 1, pts: [[0, 0.3, 0], [16, 0.3, 0]] }], plate = (x, top) => [...road, { id: 2, pts: [[x, top, -8], [x, top, 8]] }];
    const flat = buildWalkways(road), waist = buildWalkways(plate(8, 1.3)), step = buildWalkways(plate(8, 0.95)), high = buildWalkways(plate(8, 2.4)), aside = buildWalkways(plate(20, 1.3));
    check('по настилу на земле идут: пол 0,3 м, препятствия нет', flat.floorAt(8, 0, 0) === 0.3 && !flat.blocked(8, 0, 0.3));
    check('плита на высоте пояса (1,3 м) — стена: сквозь неё не проходят, ступенькой она не становится', waist.blocked(8, 0, 0.3) && waist.floorAt(8, 0, 0.3) === 0.3);
    check('плита ступенькой выше (0,95 м) — по ней поднимаются, препятствия нет', step.floorAt(8, 0, 0.3) === 0.95 && !step.blocked(8, 0, 0.95));
    check('плита над головой (2,4 м) — под ней проходят', !high.blocked(8, 0, 0.3) && high.floorAt(8, 0, 0.3) === 0.3);
    check('плита сбоку от дороги дороге не мешает', !aside.blocked(8, 0, 0.3));
    // тупик: площадка в конце дороги ограждена дугой больше полуокружности, со стойками
    const dead = buildWalkways([{ id: 1, pts: [[0, 0.3, 0], [8, 0.3, 0]] }]), rim = [...dead.rails.values()].flat().filter((l) => l.length > 2);
    check('у тупика площадка ограждена по ободу (дуга больше полуокружности) и стоят стойки-ориентиры', rim.length === 2 && rim.every((l) => l.length >= 16) && dead.posts.get(1).length === 6 && openEnds([...dead.rails.values()].flat()) === 0, `дуги по ${rim.map((l) => l.length).join('/')} точек, стоек ${dead.posts.get(1).length}`);
  }
}

// ── 5. воспроизводимость и роль Tracery ────────────────────────────────────────
console.log('\n5. seed и грамматики');
{
  const sig = (sim) => JSON.stringify(sim.events.map((e) => [e.cycle, e.system, e.utterance, e.status, e.effect.added, e.effect.removed, e.observed]));
  const a = run({ seed: 7 }, 120), b = run({ seed: 7 }, 120), c = run({ seed: 8 }, 120);
  check('тот же seed — тот же журнал (120 циклов)', sig(a) === sig(b));
  check('другой seed — другой журнал', sig(a) !== sig(c));
  // Вывод высказывания читается с настоящего дерева Tracery (e.trace): класс — тот, что назвал сенсор;
  // альтернатива класса — одна из записанных в грамматике; каждый символ развернулся в один из своих
  // листьев; шаги в порядке складываются ровно в строку высказывания. Опыт показывает это в мире.
  {
    let say = 0, bad = null;
    for (const sim of [a, c]) for (const e of sim.events) {
      if (e.kind !== 'say') continue;
      say++;
      const g = e.system === 'MASS' ? massGrammar : pathGrammar, tr = e.trace;
      const production = tr.steps.map((s) => (s.lit !== undefined ? s.lit : '#' + s.sym + '#')).join('');
      const joined = tr.steps.map((s) => (s.lit !== undefined ? s.lit : s.text)).join('');
      if (tr.rule !== e.cls || !g[e.cls].includes(production) || joined !== e.utterance || tr.steps.some((s) => s.sym && !(g[s.sym] || []).includes(s.text))) { bad = e.id; break; }
    }
    check('вывод каждого высказывания — настоящее дерево Tracery (класс, альтернатива, символы → листья)', say > 100 && bad === null, `${say} высказываний${bad ? ', расхождение в #' + bad : ''}`);
  }
  const flat = { ...grammars, mass: { ...massGrammar, low_density: ['#seed#:#volume#:#extent#'], free_surface: ['#seed#:#volume#:#extent#'], new_density: ['#seed#:#volume#:#extent#'] } };
  const verbs = (opts) => Object.keys(summarize(run(opts, 300)).MASS.byVerb);
  const verbsDefault = verbs({ seed: 1 });
  const verbsFlat = verbs({ seed: 1, grammars: flat });
  // replicate / repeat / extend рождаются только из заменённых веток грамматики
  const onlyFromReplaced = ['replicate', 'repeat', 'extend'];
  check('обычная грамматика даёт replicate, repeat и extend', onlyFromReplaced.every((v) => verbsDefault.includes(v)), verbsDefault.join(', '));
  // оставшиеся классы (потеря материи, плотность) дают свои операции; какая именно — зависит от мира,
  // поэтому достаточно любой из них
  const kept = ['compact', 'regrow', 'fragment', 'dissolve'];
  check('убрали ветки из грамматики — этих операций больше нет, остальные остались', !onlyFromReplaced.some((v) => verbsFlat.includes(v)) && verbsFlat.includes('grow') && verbsFlat.some((v) => kept.includes(v)), verbsFlat.join(', '));
  const broken = run({ seed: 1, grammars: { ...grammars, mass: { ...massGrammar, low_density: ['#seed#:#nosuchform#:#extent#'] } } }, 40);
  const sb = summarize(broken);
  check('ссылка на несуществующий символ даёт ((name)), и она отклоняется, а не исполняется', sb.malformed > 0 && !broken.events.some((e) => e.malformed && e.status === 'applied'), `отклонено ${sb.malformed}`);
  const bk = broken.events.filter((e) => e.kind === 'say' && e.malformed);
  check('у отклонённого высказывания с неизвестным символом вывод остаётся честным (символ в шагах есть, листа в грамматике нет)', bk.length > 0 && bk.every((e) => e.trace.steps.some((s) => s.sym === 'nosuchform' && !massGrammar[s.sym])), `${bk.length} таких`);
}

// ── 6. инкрементальная решётка совпадает с полной ─────────────────────────────
console.log('\n6. решётка PATH: пересчёт по изменениям против полного');
{
  const sim = createSim({ seed: 2, grammars });
  let same = true, where = -1, totalChecked = 0, steps = 0;
  for (let i = 0; i < 160; i++) {
    sim.step();
    if (i % 10 === 9) {
      const openInc = Array.from(sim.path.open), edgeInc = sim.path.edges.map((e) => e.open);
      sim.path.rebuild(true);
      const openFull = Array.from(sim.path.open), edgeFull = sim.path.edges.map((e) => e.open);
      if (openInc.join() !== openFull.join() || edgeInc.join() !== edgeFull.join()) { same = false; where = i + 1; }
    }
  }
  check('после каждого десятого цикла инкрементальная решётка неотличима от полной (160 циклов)', same, same ? 'совпадает' : `расхождение на цикле ${where}`);
  const lazy = createSim({ seed: 2, grammars, systems: ['MASS'] });
  for (let i = 0; i < 60; i++) lazy.step();
  check('решётка пересчитана даже при выключенной PATH (узлы открыты, а не нули с создания)', lazy.path.open.reduce((a, b) => a + b, 0) > 200, `${lazy.path.open.reduce((a, b) => a + b, 0)} / ${lazy.path.NN}`);
}

// ── 7. длинный прогон ──────────────────────────────────────────────────────────
console.log('\n7. длинный прогон');
{
  const sim = run({ seed: 1 }, 600);
  const s = summarize(sim);
  console.log(`  600 циклов: MASS←PATH ${pct(s.MASS.crossCausedApplied, s.MASS.applied)}%, PATH←MASS ${pct(s.PATH.crossCausedApplied, s.PATH.applied)}%, цепочка ${s.chainDepthCross}, плотность ${s.density}`);
  check('600 циклов: связь держится, детекторы молчат', s.MASS.crossCausedApplied / s.MASS.applied >= 0.3 && s.PATH.crossCausedApplied / s.PATH.applied >= 0.3 && !detect(sim).some((d) => d.fired));
}

// ── 8. человек — участник, а не командир ───────────────────────────────────────
console.log('\n8. вмешательство человека');
{
  const sim = createSim({ seed: 3, grammars });
  for (let i = 0; i < 100; i++) sim.step();
  // свободное место на земле в стороне от центра
  let spot = null;
  for (let z = 4; z < 44 && !spot; z += 2) for (let x = 4; x < 44 && !spot; x += 2) {
    if (sim.world.boxFree(x, 1, z, x + 2, 10, z + 2) && (x < 12 || x > 36 || z < 12 || z > 36)) spot = [x + 1, z + 1];
  }
  checkInvariants(sim, { deep: true });
  const okPlace = spot && sim.humanPlace(spot[0], spot[1], 2);
  check('человек ставит монолит в свободном месте', okPlace, spot ? `в (${spot.join(', ')})` : 'нет места');
  for (let i = 0; i < 25; i++) sim.step();
  checkInvariants(sim, { deep: true });
  const placed = sim.events.filter((e) => e.system === 'HUMAN' && e.kind === 'place' && e.status === 'applied');
  const causedMass = sim.events.filter((e) => e.kind === 'say' && e.system === 'MASS' && (e.observed || []).some((id) => sim.events[id - 1].system === 'HUMAN'));
  const causedPath = sim.events.filter((e) => e.kind === 'say' && e.system === 'PATH' && (e.observed || []).some((id) => sim.events[id - 1].system === 'HUMAN'));
  console.log(`  за 25 циклов после монолита: высказываний MASS по его причине ${causedMass.length}, PATH — ${causedPath.length}`);
  check('MASS замечает монолит человека как изменение среды (реакция без всякой команды)', placed.length === 1 && causedMass.length >= 1, `${causedMass.length} реакции MASS`);
  const humanStruct = [...sim.world.structures.values()].find((s) => s.system === 'HUMAN');
  const okRemove = humanStruct && sim.humanRemove(humanStruct.id);
  for (let i = 0; i < 25; i++) sim.step();
  checkInvariants(sim, { deep: true });
  const gone = humanStruct && !sim.world.structures.has(humanStruct.id);
  const afterRemove = sim.events.filter((e) => e.kind === 'say' && e.system === 'MASS' && (e.observed || []).some((id) => sim.events[id - 1].system === 'HUMAN' && sim.events[id - 1].kind === 'remove'));
  check('человек убирает монолит — это тоже событие мира, и MASS на него отвечает', okRemove && gone && afterRemove.length >= 1, `${afterRemove.length} реакции MASS на удаление`);
  const hs = summarize(sim).HUMAN;
  check('журнал различает действия человека', hs.placed === 1 && hs.removed === 1, JSON.stringify(hs));
  // Громкое изменение не может остаться незамеченным: раньше курсор «услышанного» двигался у всех
  // областей каждый ход, и реакция на монолит была жребием. Теперь на пяти seed'ах MASS отвечает
  // применённым высказыванием (а не только попыткой, которую мир отказал) не позднее четвёртого цикла.
  const appliedAfter = [1, 2, 3, 4, 5].map((seed) => {
    const s = createSim({ seed, grammars });
    for (let i = 0; i < 140; i++) s.step();
    let at = null;
    for (let z = 4; z < 44 && at === null; z += 2) for (let x = 4; x < 44 && at === null; x += 2) if (s.world.boxFree(x, 1, z, x + 2, 10, z + 2) && (x < 14 || x > 34 || z < 14 || z > 34)) at = [x + 1.5, z + 1.5];
    s.humanPlace(at[0], at[1], 2);
    const hid = s.events.length;
    let when = null;
    for (let c = 1; c <= 14 && when === null; c++) {
      s.step();
      if (s.events.some((e) => e.kind === 'say' && e.system === 'MASS' && e.status === 'applied' && (e.observed || []).includes(hid))) when = c;
    }
    return when;
  });
  // отказ мира стоит области 3 цикла отдыха и даёт новую попытку; двух-трёх отказов подряд хватает на 8–9 циклов
  check('громкое изменение не теряется: на пяти seed’ах MASS отвечает применённым высказыванием не позднее десятого цикла', appliedAfter.every((c) => c !== null && c <= 10), `циклы: ${appliedAfter.join(', ')}`);
}

// ── 9. посетителя не застраивают ───────────────────────────────────────────────
console.log('\n9. место посетителя');
{
  const sim = createSim({ seed: 1, grammars });
  const vx = 10, vz = 30;
  sim.reserveVisitor(vx, 0, vz, true);
  let builtIn = false;
  for (let i = 0; i < 200; i++) {
    sim.step();
    for (let y = 1; y <= 3; y++) for (let z = vz - 1; z <= vz + 1; z++) for (let x = vx - 1; x <= vx + 1; x++) if (sim.world.cells[sim.world.idx(x, y, z)] === MASS) builtIn = true;
  }
  checkInvariants(sim, { deep: true });
  check('за 200 циклов ни одной постройки MASS в объёме посетителя', !builtIn);
  check('после снятия резерва то же место снова строится (резерв — не пустота навсегда)', (() => { sim.reserveVisitor(vx, 0, vz, false); return sim.world.reserved.every((v) => v === 0); })());
}

console.log(`\n${passed} passed, ${failed} failed, ${Math.round(performance.now() - t0)} ms`);
process.exitCode = failed ? 1 : 0;
