// rails-range.test.mjs — ограждения настилов в диапазоне опыта: «новый мир» берёт seed из 1000–9999,
// а набор ядра смотрит только seed 1–3. 05.12.2026 в 5 мирах из 30 к моменту входа (36-й цикл) поручень
// оставался открытым концом — мост и пандус у одного узла. Меры те же, что в core.test.mjs (раздел 3b):
// у каждого конца каждой ломаной есть пара в 0,12 м; ни одна точка поручня не лежит внутри настила того же
// уровня; плита звена не накрывает площадку чужого узла на высоте тела.
// Запуск из корня репозитория:  node apps/world-without-us/test/rails-range.test.mjs
import { createSim } from '../src/core/sim.js';
import { buildWalkways, DECK, RAIL_OFF } from '../src/core/walkways.js';
import massGrammar from '../src/core/grammars/mass.js';
import pathGrammar from '../src/core/grammars/path.js';
import { makeChecker } from './harness.mjs';

const { check, done } = makeChecker('ограждения в диапазоне опыта');
const grammars = { mass: massGrammar, path: pathGrammar };
const toM = (p) => [(p[0] + 0.5 - 24) * 2, (p[1] - 2) * 2 + DECK.T, (p[2] + 0.5 - 24) * 2];
const deckRoutes = (sim) => [...sim.path.routes.values()].map((r) => ({ id: r.id, pts: (r.kind === 'bridge' ? [r.pts[0], r.pts[r.pts.length - 1]] : r.pts).map(toM) }));
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const openEnds = (lines) => { const e = lines.flatMap((l, i) => [[l[0], i], [l[l.length - 1], i]]); return e.filter(([p, i]) => !e.some(([q, j]) => j !== i && d3(p, q) <= 0.12)).length; };
const railsInside = (lines, segs) => {
  let inside = 0;
  for (const l of lines) for (let i = 1; i < l.length; i++) for (let k = 0; k <= 4; k++) {
    const p = [l[i - 1][0] + (l[i][0] - l[i - 1][0]) * k / 4, l[i - 1][1] + (l[i][1] - l[i - 1][1]) * k / 4, l[i - 1][2] + (l[i][2] - l[i - 1][2]) * k / 4];
    if (segs.some((s) => { const u = (p[0] - s.ax) * s.ex + (p[2] - s.az) * s.ez, v = -(p[0] - s.ax) * s.ez + (p[2] - s.az) * s.ex; return u > 0.3 && u < s.len - 0.3 && Math.abs(v) < RAIL_OFF - 0.1 && Math.abs(s.ay + s.slope * u - p[1]) < 0.05; })) inside++;
  }
  return inside;
};
// плита звена над площадкой чужого узла (внутри обода 1,62 м) на высоте тела — аналитически, как в правиле
const platformSlabs = (routes) => {
  const nodes = new Map();
  for (const r of routes) for (const p of r.pts) if (!nodes.has(p.join())) nodes.set(p.join(), p);
  const same = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
  let bad = 0;
  for (const r of routes) for (let k = 1; k < r.pts.length; k++) {
    const a = r.pts[k - 1], b = r.pts[k], ex = b[0] - a[0], ez = b[2] - a[2], len = Math.hypot(ex, ez);
    if (len < 0.5) continue;
    for (const n of nodes.values()) {
      if (same(n, a) || same(n, b)) continue;
      const px = n[0] - a[0], pz = n[2] - a[2], un = px * ex / len + pz * ez / len, av = Math.abs(-px * ez / len + pz * ex / len);
      if (av > 1.3 + 1.62) continue;
      const c = av <= 1.3 ? 1.62 : Math.sqrt(1.62 * 1.62 - (av - 1.3) * (av - 1.3));
      const lo = Math.max(0, un - c), hi = Math.min(len, un + c);
      if (hi < lo) continue;
      for (const u of hi - lo < 1e-9 ? [lo] : [lo, hi]) { const gap = Math.abs(a[1] + (b[1] - a[1]) * (u / len) - n[1]); if (gap > 0.65 && gap < 2.2) { bad++; break; } }
    }
  }
  return bad;
};

const t0 = performance.now();
let worlds = 0, open = 0, inside = 0, slabs = 0, lines = 0; const notes = [];
// 30 миров к моменту входа (36-й цикл — предпрогон опыта) и четыре из них позже (100-й цикл)
const plan = [];
for (let seed = 1000; seed <= 1029; seed++) plan.push([seed, 36]);
for (const seed of [1006, 1019, 1021, 1025]) plan.push([seed, 100]);
for (const [seed, cyc] of plan) {
  const sim = createSim({ seed, grammars });
  for (let i = 0; i < cyc; i++) sim.step();
  const routes = deckRoutes(sim), w = buildWalkways(routes), linesOf = [...w.rails.values()].flat();
  worlds++; lines += linesOf.length;
  const o = openEnds(linesOf), i = railsInside(linesOf, w.segs), s = platformSlabs(routes);
  open += o; inside += i; slabs += s;
  if (o || i || s) notes.push(`seed ${seed}, цикл ${cyc}: открытых концов ${o}, внутри ${i}, плит над площадками ${s}`);
}
console.log(`  ${worlds} измерений (seeds 1000–1029 в 36-м цикле и четыре из них в 100-м), ломаных ${lines}, ${((performance.now() - t0) / 1000).toFixed(0)} с`);
check('ограждение замкнуто во всём диапазоне опыта: ни один конец поручня не остался без пары', open === 0 && worlds === 34, `${open} открытых концов${notes.length ? '; ' + notes.join('; ') : ''}`);
check('ни один поручень не лежит внутри настила того же уровня', inside === 0, `${inside} проб`);
check('плита звена не накрывает площадку чужого узла на высоте тела', slabs === 0, `${slabs} пар`);
// самопроверка мер: на мире без правила ограждения рвутся, а плиты ложатся на площадки (иначе меры слепы)
{
  const sim = createSim({ seed: 1006, grammars, cfg: { path: { deckRule: false } } });
  for (let i = 0; i < 36; i++) sim.step();
  const routes = deckRoutes(sim), w = buildWalkways(routes), linesOf = [...w.rails.values()].flat();
  const o = openEnds(linesOf), s = platformSlabs(routes);
  // без правила плита может лечь и на площадку, и на дорогу; открытым конец бывает только там, где его
  // сшивка ушла под плиту, — поэтому контроль требует хотя бы одного из двух дефектов
  check('контроль мер: в мире без правила есть дефект дорог (открытый конец или плита над площадкой)', o + s > 0, `открытых концов ${o}, плит над площадками ${s}`);
}
done();
