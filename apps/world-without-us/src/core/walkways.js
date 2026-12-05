// ГЕОМЕТРИЯ ПРОГУЛКИ ПО НАСТИЛАМ. Без THREE и без браузера: здесь настил считается как пол, как
// препятствие и как линия ограждений — одинаково для вида, плоской прогулки, шлема и проверки ядра.
// Координаты — метры; точки маршрута — верх плиты настила.

export const DECK = { W: 2.6, T: 0.3, PLAT: 1.75, RAIL_H: 1.05 };   // ширина и толщина плиты, радиус площадки узла, высота поручня
export const RAIL_OFF = DECK.W / 2 - 0.08;   // 1,22 м от оси настила до поручня
export const RIM = DECK.PLAT - 0.08;         // 1,67 м — поручень по краю площадки узла
export const STITCH = 0.7;                   // до такого разрыва по плану концы поручня сшиваются звеном
export const RISER = 2.0;                    // и до такой разницы высот (стойка-подъём между уровнями)
const POST_H = 2.0;                         // высота стойки-ориентира над настилом (глаза — 1,7)
const POST_R = 0.35;                        // радиус стойки для ходока: камера не подходит вплотную к столбу
const SIDE = RAIL_OFF - 0.05, LAND = RIM - 0.05;   // докуда доходит пол: глаза не пересекают линию поручня
const STEP = 0.65, HEAD = 1.6;              // шаг вверх и рост посетителя до макушки
const ARC = Math.PI / 16;                   // шаг дуги поручня по площадке
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function buildWalkways(routes) {
  // routes: [{ id, pts: [[x, y, z], …] }] — живые маршруты, точки — верх настила
  const segs = [], uniq = new Map(), own = [];
  const keyOf = (p) => p[0].toFixed(2) + ',' + p[1].toFixed(2) + ',' + p[2].toFixed(2);
  for (const r of routes) {
    const p = r.pts, nodes = [];
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i], dx = b[0] - a[0], dz = b[2] - a[2], len = Math.hypot(dx, dz);
      if (len < 0.5) continue;   // вертикального звена нет
      segs.push({ id: r.id, ax: a[0], ay: a[1], az: a[2], ex: dx / len, ez: dz / len, len, slope: (b[1] - a[1]) / len });
    }
    for (const q of p) {
      const key = keyOf(q);
      let n = uniq.get(key);
      if (!n) uniq.set(key, (n = { x: q[0], y: q[1], z: q[2], owner: r.id }));   // дуги площадки рисует первый маршрут, которому принадлежит узел
      nodes.push(n);
    }
    own.push({ id: r.id, nodes });
  }
  // вдоль и поперёк оси звена для точки (x, z); top — верх плиты в u метрах от начала звена
  const along = (s, x, z) => (x - s.ax) * s.ex + (z - s.az) * s.ez;
  const across = (s, x, z) => -(x - s.ax) * s.ez + (z - s.az) * s.ex;
  const top = (s, u) => s.ay + s.slope * u;
  const sameLevel = (a, b) => Math.abs(a - b) <= STEP + 0.02;   // ступенька ровно в шаг (0,65) с округлением — тот же уровень
  // поручень звена кончается там, где его линия входит в полосу чужого настила, стоящего в пределах тела
  // (до 2,2 м выше или ниже): настилы сходятся у общего узла, и оба поручня приходят в одну точку плана —
  // там их сшивает стойка-подъём. Между ними и площадкой остаётся ступенчатый проход (перепад до шага
  // у самого узла), дальше перепад больше шага — и ходок не сойдёт (проверка падения в локомоции).
  // Измерено 05.12.2026: мост и пандус у одного узла — поручень одного из них обрезался ободом площадки
  // и оставался открытым концом в 5 мирах из 30 (диапазон опыта); по одному уровню мера была тесной:
  // у места встречи перепад 0,78–0,80 м при допуске 0,67
  const joinsDeck = (a, b) => Math.abs(b - a) < 2.2;

  // ── поручень вдоль звена: прямая по краю плиты без тех частей, что лежат внутри площадки узла или
  // на чужом настиле того же уровня (там проход). Границы вычислены точно: где линия входит
  // в площадку, её подхватывает дуга обода, в развилке — поручень соседнего звена.
  const sideLines = (s, side) => {
    const L = s.len, ax = s.ax - RAIL_OFF * side * s.ez, az = s.az + RAIL_OFF * side * s.ex, cut = [];
    for (const n of uniq.values()) {
      const wx = ax - n.x, wz = az - n.z, b = wx * s.ex + wz * s.ez, d = b * b - (wx * wx + wz * wz) + RIM * RIM;
      if (d <= 0) continue;
      const r = Math.sqrt(d), lo = Math.max(0, -b - r), hi = Math.min(L, -b + r);
      if (hi - lo > 1e-6 && sameLevel(top(s, (lo + hi) / 2), n.y)) cut.push([lo, hi]);
    }
    for (const q of segs) {
      if (q === s) continue;
      const v0 = across(q, ax, az), u0 = along(q, ax, az), cross = -s.ex * q.ez + s.ez * q.ex, du = s.ex * q.ex + s.ez * q.ez;
      let lo = -Infinity, hi = Infinity;
      // вдоль одной оси — та же дорожка (мост и трасса по одному ребру), а не проход рядом: оси сравниваются
      // по началу звена, не по линии поручня (она в 1,22 м от оси — и участок оставался без ограждения)
      if (Math.abs(cross) < 1e-9) { if (Math.abs(across(q, s.ax, s.az)) < 1e-6 || Math.abs(v0) > RAIL_OFF) continue; }
      else { const t1 = (-RAIL_OFF - v0) / cross, t2 = (RAIL_OFF - v0) / cross; lo = Math.min(t1, t2); hi = Math.max(t1, t2); }
      if (Math.abs(du) < 1e-9) { if (u0 < 0 || u0 > q.len) continue; }
      else { const t1 = -u0 / du, t2 = (q.len - u0) / du; lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2)); }
      lo = Math.max(lo, 0); hi = Math.min(hi, L);
      if (hi - lo > 1e-6 && joinsDeck(top(s, (lo + hi) / 2), top(q, u0 + (lo + hi) / 2 * du))) cut.push([lo, hi]);
    }
    cut.sort((a, b) => a[0] - b[0]);
    const runs = []; let t = 0;
    for (const [lo, hi] of cut) { if (lo > t + 0.05) runs.push([t, lo]); t = Math.max(t, hi); }
    if (t < L - 0.05) runs.push([t, L]);
    return runs.map(([t0, t1]) => [t0, [[ax + s.ex * t0, top(s, t0), az + s.ez * t0], [ax + s.ex * t1, top(s, t1), az + s.ez * t1]]]);
  };

  // ── поручень по ободу площадки узла: закрыты те части обода, из которых выходит настил того же
  // уровня (своё или чужое звено); открытые — дуги. На концах дуга принимает высоту выходящего
  // звена, поэтому у пандуса поручень поднимается вместе с ним, без разрыва.
  const arcLine = (n, a0, a1, h0, h1) => {
    const k = Math.max(1, Math.ceil((a1 - a0) / ARC)), pts = [];
    for (let i = 0; i <= k; i++) { const t = i / k, a = a0 + (a1 - a0) * t; pts.push([n.x + RIM * Math.cos(a), h0 + (h1 - h0) * t, n.z + RIM * Math.sin(a)]); }
    return pts;
  };
  const arcLines = (n) => {
    // звено, приходящее в узел, закрывает обод без условия высоты: у пандуса на радиусе обода
    // настил уже на 0,84 м ниже узла (больше шага) — и дуга перегораживала вход на пандус
    const near = segs.filter((q) => { const u = along(q, n.x, n.z), v = across(q, n.x, n.z); return Math.abs(v) <= RAIL_OFF + RIM && u >= -RIM && u <= q.len + RIM; })
      .map((q) => ({ q, incident: Math.hypot(q.ax - n.x, q.ay - n.y, q.az - n.z) < 1e-3 || Math.hypot(q.ax + q.ex * q.len - n.x, q.ay + q.slope * q.len - n.y, q.az + q.ez * q.len - n.z) < 1e-3 }));
    // верх накрывающего звена в точке обода (null — обод открыт)
    const closedAt = (phi) => {
      const c = Math.cos(phi), s = Math.sin(phi);
      for (const { q, incident } of near) {
        const u = along(q, n.x, n.z) + RIM * (c * q.ex + s * q.ez), v = across(q, n.x, n.z) + RIM * (s * q.ex - c * q.ez);
        if (Math.abs(v) <= RAIL_OFF && u >= 0 && u <= q.len && (incident || sameLevel(top(q, u), n.y))) return top(q, u);
      }
      return null;
    };
    const M = 360, TWO = Math.PI * 2, step = TWO / M;
    const closed = Array.from({ length: M }, (_, i) => closedAt(i * step) !== null);
    const start = closed.indexOf(true);
    if (start < 0) return [arcLine(n, 0, TWO, n.y, n.y)];
    // точная граница между пробами с разным состоянием
    const bisect = (a, b) => { let fa = closedAt(a) !== null; for (let i = 0; i < 26; i++) { const m = (a + b) / 2, fm = closedAt(m) !== null; if (fm === fa) { a = m; fa = fm; } else b = m; } return (a + b) / 2; };
    const out = [];
    let open = -1;
    for (let k = 0; k <= M; k++) {
      const isClosed = closed[(start + k) % M];
      if (!isClosed && open < 0) open = k;
      if (isClosed && open >= 0) {
        const e0 = bisect((start + open) * step - step, (start + open) * step), e1 = bisect((start + k) * step - step, (start + k) * step);
        out.push(arcLine(n, e0, e1, closedAt(e0 - 1e-4) ?? n.y, closedAt(e1 + 1e-4) ?? n.y));
        open = -1;
      }
    }
    return out;
  };
  const arcs = new Map(), posts = new Map();   // дуги обода и стойки по ним — по одному на узел
  for (const n of uniq.values()) {
    const lines = arcLines(n), sticks = [];
    // стойка на открытой дуге (шире 50°; у тупика, шире 200°, — три): у поворота и тупика она выше
    // глаз и видна издали — поручень на 0,65 м ниже глаз и у самой площадки из взгляда прямо не виден
    // (измерено по кадру). Для ходка стойка твёрдая (blocked), камера не оказывается внутри столба
    for (const l of lines) {
      const a0 = Math.atan2(l[0][2] - n.z, l[0][0] - n.x), a1 = Math.atan2(l[l.length - 1][2] - n.z, l[l.length - 1][0] - n.x), span = a1 - a0 + (a1 < a0 ? Math.PI * 2 : 0);
      for (const f of span >= 200 * Math.PI / 180 ? [0.25, 0.5, 0.75] : span >= 50 * Math.PI / 180 ? [0.5] : []) {
        const a = a0 + span * f, y = l[0][1] + (l[l.length - 1][1] - l[0][1]) * f, x = n.x + RIM * Math.cos(a), z = n.z + RIM * Math.sin(a);
        sticks.push([[x, y, z], [x, y + POST_H, z]]);
      }
    }
    n.posts = sticks.map((s) => s[0]);
    arcs.set(n, lines); posts.set(n, sticks);
  }

  // линии поручня по маршрутам — по порядку вдоль маршрута: граница отрисовки раскрывает дорожку от начала к концу
  const rails = new Map(), all = [], postsOf = new Map();
  for (const { id, nodes } of own) {
    const mine = segs.filter((s) => s.id === id), lines = [], drawn = new Set(), sticks = [];
    let k = 0;
    for (const n of nodes) {
      if (n.owner === id && !drawn.has(n)) { drawn.add(n); lines.push(...arcs.get(n)); sticks.push(...posts.get(n)); }
      const s = mine[k];
      if (s && keyOf([s.ax, s.ay, s.az]) === keyOf([n.x, n.y, n.z])) { k++; lines.push(...[1, -1].flatMap((side) => sideLines(s, side)).sort((a, b) => a[0] - b[0]).map((run) => run[1])); }
    }
    rails.set(id, lines); postsOf.set(id, sticks);
    for (const l of lines) all.push({ id, l });
  }
  // ── сшивка: конец без точной пары соединяется звеном с ближайшим таким же (до STITCH по горизонтали).
  // Так замыкается развилка двух наклонных настилов (их поручни сходятся в одной точке плана на разных
  // высотах: у ровной дороги и пандуса — 0,61 м, между двумя пандусами у площадки — 1,14 м = 0,57 + 0,57)
  // и стык дуги с прямой у длинного моста (0,13 м). Выше RISER концы разных уровней не сшиваются.
  // Предел поднят с 1,25 до 2,0 м (05.12.2026): два пандуса, расходящиеся от одного узла в одну сторону,
  // встречаются поручнями в одной точке плана на 1,65 м друг над другом — стойка между ними выше пояса,
  // но ниже головы; открытые концы встречались в 2 мирах из 30 к 100-му циклу
  const ends = all.flatMap((L, i) => [[L.l[0], i], [L.l[L.l.length - 1], i]]);
  const lone = ends.filter(([e, i]) => !ends.some(([f, j]) => j !== i && d3(e, f) <= 0.12));
  const done = new Set();
  const join = (e, i, pool) => {
    let best = null;
    for (const [f, j] of pool) {
      if (j === i || done.has(f)) continue;
      const dh = Math.hypot(e[0] - f[0], e[2] - f[2]);
      if (dh <= STITCH && Math.abs(e[1] - f[1]) <= RISER && (!best || dh + Math.abs(e[1] - f[1]) < best.d)) best = { f, d: dh + Math.abs(e[1] - f[1]) };
    }
    if (best) { rails.get(all[i].id).push([e, best.f]); done.add(e); done.add(best.f); }
  };
  for (const [e, i] of lone) if (!done.has(e)) join(e, i, lone);
  // второй проход: у развилки встречаются три конца, и два уже спарены (мост и трасса рисуют один
  // поручень дважды) — третий соединяется с ближайшим концом вообще
  for (const [e, i] of lone) if (!done.has(e)) join(e, i, ends);

  // ── пол под ногами в точке (x, z): самый высокий настил не выше y + STEP; иначе земля (0).
  // На звене поверхность звена и есть пол: площадка узла выше неё — не «шаг вверх», а край площадки
  // на расстоянии. По пандусу поднимаются вместе с настилом, а не вспрыгивают на площадку за метр до неё.
  const floorAt = (x, z, y) => {
    let segBest = 0;
    for (const s of segs) {
      const u = along(s, x, z);
      if (u < 0 || u > s.len || Math.abs(across(s, x, z)) > SIDE) continue;
      const h = top(s, u);
      if (h <= y + STEP && h > segBest) segBest = h;
    }
    let best = segBest;
    for (const n of uniq.values()) {
      const dx = n.x - x, dz = n.z - z;
      if (dx * dx + dz * dz <= LAND * LAND && n.y <= y + STEP && n.y > best) best = n.y;
    }
    return segBest > 0 && best > segBest + 0.25 ? segBest : best;
  };
  // ── плита на высоте тела непроходима: настил выше шага, но ниже макушки — стена и потолок сразу.
  // Выше (низ плиты над головой) — под ним проходят; ступенькой и ниже — по нему идут.
  const blocked = (x, z, feet) => {
    for (const s of segs) {
      const u = along(s, x, z);
      if (u < 0 || u > s.len || Math.abs(across(s, x, z)) > DECK.W / 2) continue;
      const h = top(s, u);
      if (h > feet + STEP && h - DECK.T < feet + HEAD) return true;
    }
    for (const n of uniq.values()) {
      const dx = n.x - x, dz = n.z - z, d2 = dx * dx + dz * dz;
      if (n.y > feet + STEP && n.y - DECK.T < feet + HEAD && d2 <= DECK.PLAT * DECK.PLAT) return true;
    }
    // стойки-ориентиры: твёрдые на всей своей высоте (под площадкой выше головы не мешают)
    for (const n of uniq.values()) {
      if (n.y >= feet + HEAD || n.y + POST_H <= feet) continue;
      for (const p of n.posts) { const px = p[0] - x, pz = p[2] - z; if (px * px + pz * pz <= POST_R * POST_R) return true; }
    }
    return false;
  };
  return { segs, nodes: [...uniq.values()], rails, posts: postsOf, floorAt, blocked };
}
