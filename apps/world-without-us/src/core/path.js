// PATH — система, которая воспринимает связность. Она не видит материю как материал:
// твёрдые воксели для неё только препятствия, которые перекрывают или удлиняют пути
// между её якорями. Возможность (свободный путь в пространстве) ощущается; соединением
// для PATH обладает только то, что выращено её собственной сетью.
import { MASS, PATH } from './world.js';
import { speak, derivation } from './tracery-trace.js';

const S = 4;   // шаг решётки по горизонтали в вокселях (8 м)
const SV = 2;  // шаг по вертикали (4 м): подъём между уровнями — пандус с уклоном не круче 27°,
               // по нему человек может идти; нижний уровень лежит на земле
const HALF = [];
for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) for (let di = -1; di <= 1; di++) {
  if (dj > 0 || (dj === 0 && (dk > 0 || (dk === 0 && di > 0)))) HALF.push([di, dj, dk]); // 13 из 26: каждая пара один раз
}
const dist3 = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const clean = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : v === Infinity ? 'inf' : +v.toFixed(3));

export function createPath({ world, rng, grammar, cfg, emit, events }) {
  const { w, h, d } = world;
  const nw = w / S, nh = Math.floor((h - 4) / SV) + 1, nd = d / S, NN = nw * nh * nd;
  const nx = (n) => (n % nw) * S + 2;
  const ny = (n) => Math.floor(n / (nw * nd)) * SV + 2;
  const nz = (n) => Math.floor(n / nw) % nd * S + 2;
  const pos = (n) => [nx(n), ny(n), nz(n)];
  const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
  const snap = (p) => (((clamp(Math.round((p[1] - 2) / SV), nh - 1)) * nd + clamp(Math.round((p[2] - 2) / S), nd - 1)) * nw) + clamp(Math.round((p[0] - 2) / S), nw - 1);

  // ── решётка: узлы и кандидаты-рёбра заданы заранее; открытость ощущается заново ──
  const open = new Uint8Array(NN);
  const edges = [];
  const adj = Array.from({ length: NN }, () => []);
  const incident = Array.from({ length: NN }, () => []);
  for (let n = 0; n < NN; n++) {
    const i = n % nw, j = Math.floor(n / (nw * nd)), k = Math.floor(n / nw) % nd;
    for (const [di, dj, dk] of HALF) {
      const ti = i + di, tj = j + dj, tk = k + dk;
      if (ti < 0 || tj < 0 || tk < 0 || ti >= nw || tj >= nh || tk >= nd) continue;
      // Вертикальных рёбер в решётке нет: маршрут — настил, по нему ходят, а подъём на 4 м без
      // горизонтального смещения — разрыв в дорожке. Вверх ведёт только диагональ 8 × 4 м (пандус 26,6°).
      if (di === 0 && dk === 0) continue;
      const m = (tj * nd + tk) * nw + ti;
      const e = { a: n, b: m, cost: Math.sqrt((S * di) ** 2 + (SV * dj) ** 2 + (S * dk) ** 2), open: 0 };
      incident[n].push(edges.length); incident[m].push(edges.length);
      edges.push(e);
      adj[n].push({ to: m, e });
      adj[m].push({ to: n, e });
    }
  }
  // небольшая постоянная добавка к каждому узлу, чтобы равные пути не разрешались одинаково
  const jitter = Float32Array.from({ length: NN }, () => 1 + 0.08 * rng());

  function blockClear(x, y, z) {
    for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
      if (world.isMassAt(x + ox, y + oy, z + oz)) return false;
    }
    return true;
  }
  function blockMassCells(x, y, z, out) {
    for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
      const cx = x + ox, cy = y + oy, cz = z + oz;
      if (cy < 1 || cx < 0 || cz < 0 || cx >= w || cz >= d || cy >= h) continue;
      const i = world.idx(cx, cy, cz);
      if (world.cells[i] === MASS) out.add(i);
    }
  }
  const lerp = (p, q, f) => [Math.round(p[0] + (q[0] - p[0]) * f), Math.round(p[1] + (q[1] - p[1]) * f), Math.round(p[2] + (q[2] - p[2]) * f)];
  const stepsOf = (p, q) => Math.max(1, Math.ceil(dist3(p, q)));
  function segClear(p, q) {
    const steps = stepsOf(p, q);
    for (let t = 0; t <= steps; t++) {
      const [x, y, z] = lerp(p, q, t / steps);
      if (!blockClear(x, y, z)) return false;
    }
    return true;
  }
  function segMassCells(p, q, out = new Set()) {
    const steps = stepsOf(p, q);
    for (let t = 0; t <= steps; t++) { const [x, y, z] = lerp(p, q, t / steps); blockMassCells(x, y, z, out); }
    return out;
  }
  function segCells(p, q, out = new Set()) {
    const steps = Math.max(1, Math.round(dist3(p, q)));
    for (let t = 0; t <= steps; t++) { const [x, y, z] = lerp(p, q, t / steps); out.add(world.idx(x, y, z)); }
    return out;
  }

  // Пересчёт решётки. Полный — один раз и по требованию; дальше проверяются только узлы и
  // рёбра, до которых достаёт изменившаяся материя (зазор 1 + шаг 4 => в пределах 5 вокселей).
  const dirty = new Uint8Array(NN);
  const stamp = new Uint32Array(edges.length);
  let stampCounter = 0, fullRebuild = true;
  function touch(x, y, z) {
    const i0 = Math.max(0, Math.ceil((x - 7) / S)), i1 = Math.min(nw - 1, Math.floor((x + 3) / S));
    const j0 = Math.max(0, Math.ceil((y - 7) / SV)), j1 = Math.min(nh - 1, Math.floor((y + 3) / SV));
    const k0 = Math.max(0, Math.ceil((z - 7) / S)), k1 = Math.min(nd - 1, Math.floor((z + 3) / S));
    for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) dirty[(j * nd + k) * nw + i] = 1;
  }
  const stats = { checked: 0 };
  function rebuild(force = false) {
    if (force || fullRebuild) { dirty.fill(1); fullRebuild = false; }
    else for (const i of world.touched) touch(i % w, Math.floor(i / (w * d)), Math.floor(i / w) % d);
    world.touched.clear();
    stampCounter = (stampCounter + 1) >>> 0;
    let checked = 0;
    for (let n = 0; n < NN; n++) {
      if (!dirty[n]) continue;
      const p = pos(n);
      open[n] = blockClear(p[0], p[1], p[2]) ? 1 : 0;
    }
    for (let n = 0; n < NN; n++) {
      if (!dirty[n]) continue;
      for (const ei of incident[n]) {
        if (stamp[ei] === stampCounter) continue;
        stamp[ei] = stampCounter;
        const e = edges[ei];
        e.open = open[e.a] && open[e.b] && segClear(pos(e.a), pos(e.b)) ? 1 : 0;
        checked++;
      }
      dirty[n] = 0;
    }
    stats.checked = checked;
  }

  // ── ощущение: наименее дорогие свободные пути от сменяемой части якорей ───────
  const dist = new Float32Array(NN), prevNode = new Int32Array(NN), done = new Uint8Array(NN);
  function dijkstra(src, maxCost) {
    dist.fill(Infinity); prevNode.fill(-1); done.fill(0);
    dist[src] = 0;
    for (;;) {
      let u = -1, best = Infinity;
      for (let n = 0; n < NN; n++) if (!done[n] && dist[n] < best) { best = dist[n]; u = n; }
      if (u < 0 || best > maxCost) break;
      done[u] = 1;
      for (const { to, e } of adj[u]) {
        if (!e.open || !open[to]) continue;
        const nd = best + e.cost * jitter[to];
        if (nd < dist[to]) { dist[to] = nd; prevNode[to] = u; }
      }
    }
    return { dist: Float32Array.from(dist), prev: Int32Array.from(prevNode) };
  }
  const chain = (prev, dst) => { const out = []; for (let n = dst; n >= 0; n = prev[n]) out.push(n); return out.reverse(); };
  const nodesToPts = (nodes) => nodes.map(pos);
  const polylineLen = (pts) => { let L = 0; for (let k = 1; k < pts.length; k++) L += dist3(pts[k - 1], pts[k]); return L; };
  const linePts = (a, b) => {
    const n = Math.max(1, Math.ceil(dist3(a, b) / 2)), out = [];
    for (let t = 0; t <= n; t++) out.push(lerp(a, b, t / n));
    return out;
  };

  // ── якоря и связи между ними: тело PATH ─────────────────────────────────────
  // Часть якорей стоит на земле — это входы: с них дорожки пандусами поднимаются в сеть.
  // Связи заводятся только между соседними уровнями, чтобы любую связь можно было пройти
  // (пандус или мост не круче пандуса); объём каждого якоря защищён — MASS не строит внутри органа.
  const level = (n) => Math.floor(n / (nw * nd));
  const anchors = [];
  {
    const ground = [], low = [], high = [];
    for (let n = 0; n < NN; n++) {
      const j = level(n), i = n % nw, k = Math.floor(n / nw) % nd;
      if (i < 1 || i > nw - 2 || k < 1 || k > nd - 2) continue;
      if (j === 0) ground.push(n);
      else if (j >= 2 && j <= 3) low.push(n);
      else if (j >= 4 && j <= nh - 2) high.push(n);
    }
    rng.shuffle(ground); rng.shuffle(low); rng.shuffle(high);
    const nGround = Math.min(cfg.groundAnchors, cfg.anchors - cfg.lowAnchors - 1);
    for (const n of ground) {
      if (anchors.filter((a) => level(a) === 0).length >= nGround) break;
      if (anchors.every((a) => dist3(pos(a), pos(n)) >= cfg.groundGap)) anchors.push(n);
    }
    // промежуточные якоря (уровни 2–3) обязательны: с земли в сеть ведёт только вход на такой якорь,
    // иначе в мире без одного из них настилы начинаются высоко и зайти на них шагом нельзя
    for (const n of low) {
      if (anchors.filter((a) => level(a) >= 2 && level(a) <= 3).length >= cfg.lowAnchors) break;
      if (anchors.every((a) => dist3(pos(a), pos(n)) >= cfg.anchorGap)) anchors.push(n);
    }
    for (const n of high) {
      if (anchors.length >= cfg.anchors) break;
      if (anchors.every((a) => dist3(pos(a), pos(n)) >= cfg.anchorGap)) anchors.push(n);
    }
    for (const a of anchors) { const p = pos(a); world.protect(p[0] - 1, p[1] - 1, p[2] - 1, p[0] + 1, p[1] + 1, p[2] + 1); }
    // площадка у входа: вокруг наземного якоря (10 × 10 м) MASS не строит. Посетитель начинает
    // у подножия входного пандуса — и подход к дорожкам не может зарасти, пока мир живёт
    for (const a of anchors.filter((n) => level(n) === 0)) { const p = pos(a); world.protect(p[0] - 2, 1, p[2] - 2, p[0] + 2, 4, p[2] + 2); }
  }
  const links = [], linkByKey = new Map();
  const addLink = (a, b, entrance = false) => {
    const key = Math.min(a, b) + ':' + Math.max(a, b);
    if (linkByKey.has(key)) return;
    const L = { key, a: Math.min(a, b), b: Math.max(a, b), straight: dist3(pos(a), pos(b)), delta: NaN, deltaPrev: NaN, routeId: 0, seenId: 0, rest: 0, entrance };
    linkByKey.set(key, L); links.push(L);
  };
  const byDistance = (a) => (p, q) => dist3(pos(p), pos(a)) - dist3(pos(q), pos(a));
  for (const a of anchors) {
    for (const b of anchors.filter((x) => x !== a && Math.abs(level(x) - level(a)) <= 1).sort(byDistance(a)).slice(0, 2)) addLink(a, b);
  }
  // вход: каждый наземный якорь связан с ближайшим якорём сети (уровни 2–3, чтобы подъём был возможен)
  for (const g of anchors.filter((n) => level(n) === 0)) {
    const near = anchors.filter((b) => level(b) >= 2 && level(b) <= 3).sort(byDistance(g))[0];
    if (near !== undefined) addLink(g, near, true);
  }

  // ── маршруты: выращенная сеть ───────────────────────────────────────────────
  const routes = new Map();
  const st = { stock: cfg.stock0, turns: 0, idle: 0, rejected: 0, created: 0, removed: 0, totalLen: 0, emptyBuilt: 0 };
  let turnCount = 0;
  const costOf = (pts, discount) => Math.max(1, Math.round((polylineLen(pts) / S) * discount));

  // ── проходимость сети: настил не отнимает проход у другого настила ──────────
  // Маршруты пересекаются. Там, где footprints двух настилов накрывают одну и ту же точку (ширина
  // настила 2,6 м), верхний обязан стоять не ниже чем в 2,2 м над нижним — рост человека, толщина
  // плиты и запас; иначе по нижнему не пройти: голова в плите. Вровень или ступенькой (до 0,65 м) —
  // можно. Мир отказывает такой маршрут. Измерено до правила: на seed 1 уже в 25-м цикле (опыт
  // стартует после 36-го) тупик нависал над входным пандусом — просветы 0,72–1,67 м; на seed 2 и 3 —
  // в 260-м и 63-м циклах. С правилом такого места нет ни в одном из 300 циклов на трёх seed
  // (core.test.mjs, раздел 3b). Общий узел освобождает от правила только саму площадку узла (1,9 м —
  // радиус, на который опираются ноги): у узла звенья сходятся, и подъём, отходящий от площадки, рядом
  // с ней выше соседа на ступеньку — это вход на пандус, а не нависание. Дальше площадки правило действует
  // и для общего узла, и для соседних звеньев одного маршрута, и в обе стороны: зона нового настила —
  // над чужим звеном и зона чужого — над новым (мост в 1,6 м от площадки начала тупика и на 0,68 м выше
  // неё проходил меру с одним направлением: один мир из 30). Прежде общий узел освобождал звенья целиком:
  // тупик или разворот вокруг препятствия мог подняться и лечь плитой на высоте пояса над дорогой, по
  // которой идут (измерено на 30 мирах из диапазона опыта к моменту входа — 36-й цикл: в 30 из 30,
  // около 20 мест на мир за пределами площадок; посетитель проходит сквозь плиту, а где она ниже —
  // оказывается на ней).
  // Площадка узла — тоже настил. Полосы настилов правило меряет по парам звеньев, а площадка шире
  // полосы (радиус 1,75 м против полуширины 1,3 м): настил, прошедший в 1,3–1,8 м от центра чужого
  // узла, накрывал край площадки плитой на 0,7–1,1 м выше неё — меру не встречал (seed 1: пандус
  // рядом с площадкой в 36-м цикле, мост над тупиком в 250-м; поручень обода уходил под плиту).
  // Поэтому плита звена не должна накрывать ни одну точку площадки, где стоят (внутри обода, 1,62 м),
  // на высоте тела — и своего узла тоже, кроме концов самого звена.
  // Координаты здесь в вокселях (2 м): 0,65 — полуширина настила, 1,1 — 2,2 м, 0,325 — 0,65 м, 0,95 — 1,9 м,
  // 0,81 — 1,62 м (обод площадки).
  const DECK_HALF = 0.65, HEADROOM = 1.1, STEP_V = 0.325, PLAT_V = 0.95, PLAT_W = 0.81;
  const deckLine = (r, kind) => (kind === 'bridge' ? [r[0], r[r.length - 1]] : r);
  const sameNode = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
  const deckLog = [];   // последние отказы по проходимости: для разбора и тестов
  // Ложится ли зона настила (ось и края ±0,9 м, шаг 0,5 м вдоль) на высоте тела над каким-либо звеном
  // из axes? Общий узел: точка на самой его площадке спором не считается (звено с собой — просвет 0).
  // quiet — без записи в журнал: так PATH чувствует направление тупика до того, как высказывание сказано.
  function zoneOver(line, axes, cycle, quiet, kind, reverse) {
    // отбор по габаритам: звено, до которого проба не достаёт (полуширина настила + край зоны), не считается
    const M = DECK_HALF + 0.45 + 0.05, boxes = axes.map(([c, d]) => ({ c, d, x0: Math.min(c[0], d[0]) - M, x1: Math.max(c[0], d[0]) + M, z0: Math.min(c[2], d[2]) - M, z1: Math.max(c[2], d[2]) + M }));
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const dx = b[0] - a[0], dz = b[2] - a[2], hl = Math.hypot(dx, dz);
      if (hl < 1e-9) continue;
      const rx = -dz / hl, rz = dx / hl;             // поперёк настила
      const n = Math.max(2, Math.ceil(hl * 4));      // вдоль — шаг 0,5 м
      for (let s = 0; s <= n; s++) {
        const t = s / n, y = a[1] + (b[1] - a[1]) * t, px = a[0] + dx * t, pz = a[2] + dz * t;
        for (const off of [0, -0.45, 0.45]) {        // ось и края зоны, где может стоять посетитель (±0,9 м)
          const x = px + rx * off, z = pz + rz * off;
          for (const { c, d, x0, x1, z0, z1 } of boxes) {
            if (x < x0 || x > x1 || z < z0 || z > z1) continue;
            const shared = sameNode(c, a) || sameNode(d, a) ? a : sameNode(c, b) || sameNode(d, b) ? b : null;
            if (shared && Math.hypot(x - shared[0], z - shared[2]) <= PLAT_V) continue;
            const ex = d[0] - c[0], ez = d[2] - c[2], l2 = ex * ex + ez * ez;
            const u = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((x - c[0]) * ex + (z - c[2]) * ez) / l2));
            const qx = c[0] + u * ex - x, qz = c[2] + u * ez - z;
            if (qx * qx + qz * qz > DECK_HALF * DECK_HALF) continue;   // эта точка не накрыта тем настилом
            const h = c[1] + u * (d[1] - c[1]), gap = Math.abs(y - h);
            if (gap > STEP_V && gap < HEADROOM) {
              if (!quiet) {
                deckLog.push({ cycle, kind, new: reverse ? [c, d] : [a, b], other: reverse ? [a, b] : [c, d], gap: +gap.toFixed(2), at: [+x.toFixed(2), +z.toFixed(2)], above: reverse ? h > y : y > h });
                if (deckLog.length > 400) deckLog.shift();
              }
              return true;
            }
          }
        }
      }
    }
    return false;
  }
  // Накрывает ли плита звена [a, b] точку площадки узла n, где можно стоять, на высоте тела?
  // Пол площадки достаёт до плиты на отрезке оси звена длиной 2c вокруг ближайшей точки (c — насколько
  // площадка заходит за край плиты); просвет линейно меняется вдоль звена, поэтому меряются концы.
  // Возвращает { u, gap } или null. n — не конец этого звена (свою площадку звено покидает свободно).
  function slabOverPlatform(a, b, n) {
    const M = DECK_HALF + PLAT_W;
    if (n[0] < Math.min(a[0], b[0]) - M || n[0] > Math.max(a[0], b[0]) + M || n[2] < Math.min(a[2], b[2]) - M || n[2] > Math.max(a[2], b[2]) + M) return null;
    const ex = b[0] - a[0], ez = b[2] - a[2], len = Math.hypot(ex, ez);
    if (len < 1e-9) return null;
    const ux = ex / len, uz = ez / len, px = n[0] - a[0], pz = n[2] - a[2];
    const un = px * ux + pz * uz, av = Math.abs(-px * uz + pz * ux);
    if (av > M) return null;
    const c = av <= DECK_HALF ? PLAT_W : Math.sqrt(PLAT_W * PLAT_W - (av - DECK_HALF) * (av - DECK_HALF));
    const lo = Math.max(0, un - c), hi = Math.min(len, un + c);
    if (hi < lo) return null;
    for (const u of hi - lo < 1e-9 ? [lo] : [lo, hi]) {
      const gap = Math.abs(a[1] + (b[1] - a[1]) * (u / len) - n[1]);
      if (gap > STEP_V && gap < HEADROOM) return { u, gap };
    }
    return null;
  }
  // Не встаёт ли новый настил слишком близко над каким-либо живым настилом (или под ним)?
  // skip — маршрут, который заменяем (он при замене исчезает).
  function deckClear(pts, kind, skip, cycle = 0, quiet = false) {
    const line = deckLine(pts, kind), others = [], mine = [], theirNodes = [];
    for (const r of routes.values()) {
      if (r === skip) continue;
      const dl = deckLine(r.pts, r.kind);
      for (let k = 1; k < dl.length; k++) others.push([dl[k - 1], dl[k]]);
      for (const p of dl) theirNodes.push(p);
    }
    for (let k = 1; k < line.length; k++) mine.push([line[k - 1], line[k]]);
    // соседние звенья самого маршрута — тоже настилы: разворот назад с подъёмом не должен лечь на них
    if (zoneOver(line, [...others, ...mine], cycle, quiet, kind, false)) return false;
    // и наоборот: зона живого настила — над новым или под ним. Считаются только близкие звенья:
    // у PATH это правило работает на каждое направление тупика, и без отбора по габаритам
    // один прогон ядра удлинился с 6 до больше 10 минут
    const box = (pts, m) => ({ x0: Math.min(pts[0][0], pts[pts.length - 1][0]) - m, x1: Math.max(pts[0][0], pts[pts.length - 1][0]) + m, z0: Math.min(pts[0][2], pts[pts.length - 1][2]) - m, z1: Math.max(pts[0][2], pts[pts.length - 1][2]) + m });
    const R = 1.2, near = box(line, R);
    for (const seg of others) {
      const b = box(seg, R);
      if (b.x1 < near.x0 || b.x0 > near.x1 || b.z1 < near.z0 || b.z0 > near.z1) continue;
      if (zoneOver(seg, mine, cycle, quiet, kind, true)) return false;
    }
    // площадки: плита нового звена — над площадками живых маршрутов и своими (кроме концов звена) …
    const refuse = (seg, n, hit) => {
      if (!quiet) {
        const t = hit.u / Math.hypot(seg[1][0] - seg[0][0], seg[1][2] - seg[0][2]);
        deckLog.push({ cycle, kind, platform: true, deck: seg, node: n, gap: +hit.gap.toFixed(2), at: [+(seg[0][0] + (seg[1][0] - seg[0][0]) * t).toFixed(2), +(seg[0][2] + (seg[1][2] - seg[0][2]) * t).toFixed(2)], above: seg[0][1] + (seg[1][1] - seg[0][1]) * t > n[1] });
        if (deckLog.length > 400) deckLog.shift();
      }
      return false;
    };
    const RN = DECK_HALF + PLAT_W + 0.05, nearN = box(line, RN);
    for (const seg of mine) {
      const b = box(seg, RN);
      for (const n of [...theirNodes, ...line]) {
        if (sameNode(n, seg[0]) || sameNode(n, seg[1]) || n[0] < b.x0 || n[0] > b.x1 || n[2] < b.z0 || n[2] > b.z1) continue;
        const hit = slabOverPlatform(seg[0], seg[1], n);
        if (hit) return refuse(seg, n, hit);
      }
    }
    // … и плиты живых звеньев — над узлами нового маршрута
    for (const seg of others) {
      const b = box(seg, RN);
      if (b.x1 < nearN.x0 || b.x0 > nearN.x1 || b.z1 < nearN.z0 || b.z0 > nearN.z1) continue;
      for (const n of line) {
        if (sameNode(n, seg[0]) || sameNode(n, seg[1]) || n[0] < b.x0 || n[0] > b.x1 || n[2] < b.z0 || n[2] > b.z1) continue;
        const hit = slabOverPlatform(seg[0], seg[1], n);
        if (hit) return refuse(seg, n, hit);
      }
    }
    return true;
  }

  function buildRoute(ev, pts, kind, linkKey, discount = 1) {
    const cost = costOf(pts, discount);
    if (st.stock < cost) { ev.reason = `not enough length: need ${cost}, have ${st.stock}`; return null; }
    if (cfg.deckRule !== false && !deckClear(pts, kind, null, ev.cycle)) {
      ev.reason = 'deck clearance: the deck would close the way along another deck';
      if (linkKey !== null) linkByKey.get(linkKey).rest = ev.cycle + cfg.linkRest;   // звено отдыхает: не твердить одно и то же
      return null;
    }
    const id = world.nextId++;
    // вход с земли — орган PATH, как и сам якорь: его маршрут не гаснет от времени (с земли всегда можно зайти)
    const entrance = linkKey !== null && linkByKey.get(linkKey).entrance;
    const route = { id, kind, pts, linkKey, entrance, born: ev.cycle, eventId: ev.id, settle: ev.cycle + cfg.settle, life: entrance ? Infinity : cfg.life[0] + rng.int(cfg.life[1]) - (cfg.life[1] >> 1), lenVox: polylineLen(pts), cost, blocked: [], blockFlags: null, cells: [] };
    const cells = new Set();
    for (let k = 1; k < pts.length; k++) segCells(pts[k - 1], pts[k], cells);
    let fresh = 0;
    for (const i of cells) {
      if (world.setPathCell(ev, i, id)) { ev.changed.push(i); ev.effect.added++; fresh++; }
      route.cells.push(i);
    }
    if (fresh < cfg.minFresh) { // вырастить нечего: откат, это не высказывание
      for (const i of route.cells) world.rollbackPathCell(i, id);
      ev.changed.length = 0; ev.effect.added = 0;
      st.emptyBuilt++;
      ev.reason = `nothing new to grow here: ${fresh} new voxels`;
      return null;
    }
    routes.set(id, route);
    if (linkKey !== null) linkByKey.get(linkKey).routeId = id;
    st.stock -= cost; st.created++; st.totalLen += cost;
    ev.cost = (ev.cost || 0) + cost;
    return route;
  }
  function eraseRoute(ev, route) {
    for (const i of route.cells) if (world.clearPathCell(ev, i)) { ev.changed.push(i); ev.effect.removed++; }
    routes.delete(route.id);
    if (route.linkKey !== null) { const L = linkByKey.get(route.linkKey); if (L && L.routeId === route.id) L.routeId = 0; }
    st.removed++; st.totalLen -= route.cost;
  }
  function checkBlocked(route) {
    route.blocked = [];
    const flags = new Uint8Array(Math.max(1, route.pts.length - 1));
    for (let k = 1; k < route.pts.length; k++) if (!segClear(route.pts[k - 1], route.pts[k])) { route.blocked.push(k - 1); flags[k - 1] = 1; }
    route.blockFlags = flags;
  }
  function blockedCells(route) {
    const cells = new Set();
    for (const k of route.blocked) segMassCells(route.pts[k], route.pts[k + 1], cells);
    return cells;
  }

  // Какие якоря соединены выращенной сетью (перекрытые отрезки не соединяют).
  const parent = new Int32Array(NN);
  function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
  function networkComponents(exclude = null) {
    for (let n = 0; n < NN; n++) parent[n] = n;
    for (const r of routes.values()) {
      if (r === exclude) continue;
      for (let k = 1; k < r.pts.length; k++) {
        if (r.blockFlags && r.blockFlags[k - 1]) continue;
        const a = snap(r.pts[k - 1]), b = snap(r.pts[k]);
        if (a !== b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; }
      }
    }
  }
  const joined = (a, b) => find(a) === find(b);
  function networkPieces() {
    networkComponents();
    return new Set(anchors.map(find)).size;
  }

  // Какие более ранние события меняли материю в коридоре между двумя якорями
  function corridorEvents(L, sinceId) {
    const a = pos(L.a), b = pos(L.b);
    const lo = [Math.min(a[0], b[0]) - 6, Math.min(a[1], b[1]) - 6, Math.min(a[2], b[2]) - 6];
    const hi = [Math.max(a[0], b[0]) + 6, Math.max(a[1], b[1]) + 6, Math.max(a[2], b[2]) + 6];
    const out = [];
    for (let id = sinceId + 1; id <= events.length; id++) {
      const e = events[id - 1];
      if (e.system === 'PATH' || !e.changed.length) continue;
      const hit = e.changed.some((i) => {
        const x = i % w, z = Math.floor(i / w) % d, y = Math.floor(i / (w * d));
        return x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1] && z >= lo[2] && z <= hi[2];
      });
      if (hit) out.push(id);
    }
    return out;
  }
  const pathNodes = (a, b) => { const f = dijkstra(a, cfg.maxCost); return f.dist[b] === Infinity ? null : chain(f.prev, b); };

  // ── операции ────────────────────────────────────────────────────────────────
  function opCarve(ev, e, site, cycle) {
    const route = site.route || [...routes.values()].find((r) => r.blocked.length);
    if (!route || !route.blocked.length) { ev.reason = 'no blocked route'; return false; }
    const cells = blockedCells(route);
    const cost = Math.ceil(cells.size / 24);
    if (cells.size > e * cfg.carveUnit) { ev.reason = `too thick: ${cells.size} cells > ${e * cfg.carveUnit}`; return false; }
    if (st.stock < cost) { ev.reason = `not enough strength: need ${cost}, have ${st.stock}`; return false; }
    let removed = 0;
    const touched = [];
    for (const i of cells) {
      const S_ = world.structures.get(world.owner[i]);
      if (world.clearMassCell(ev, i, cycle + cfg.scar)) { removed++; ev.changed.push(i); if (S_) { S_.cells--; if (!touched.includes(S_.id)) touched.push(S_.id); } }
    }
    ev.structures = touched; // какие структуры ранены — для перестройки и журнала
    st.stock -= cost; ev.cost = cost;
    ev.effect.removed += removed;
    ev.target = { kind: 'route', id: route.id, form: 'carve' };
    route.blocked = []; route.blockFlags.fill(0);
    return removed > 0;
  }

  function replaceRoute(ev, route, L, discount, kind) {
    const nodes = pathNodes(L.a, L.b);
    if (!nodes) { ev.reason = 'no free path left between the anchors'; return false; }
    const pts = nodesToPts(nodes), cost = costOf(pts, discount);
    if (st.stock + route.cost < cost) { ev.reason = `not enough length: need ${cost}, have ${st.stock}`; return false; }
    // новый настил не должен закрыть проход под другим: проверяем до того, как снимать старый
    if (cfg.deckRule !== false && !deckClear(pts, kind, route, ev.cycle)) { ev.reason = 'deck clearance: the new deck would close the way along another deck'; L.rest = ev.cycle + cfg.linkRest; return false; }
    eraseRoute(ev, route);
    const fresh = buildRoute(ev, pts, kind, L.key, discount);
    if (fresh) ev.target = { kind: 'route', id: fresh.id, form: kind, insteadOf: route.id };
    L.rest = ev.cycle + cfg.linkRest;
    return !!fresh;
  }

  function opBypass(ev, e, site) {
    const route = site.route;
    if (!route || !route.blocked.length) { ev.reason = 'no blocked route'; return false; }
    if (route.linkKey === null) { ev.note = 'a spur has no far end to reconnect -> abandoned'; eraseRoute(ev, route); ev.target = { kind: 'route', id: route.id, form: 'abandon' }; return true; }
    return replaceRoute(ev, route, linkByKey.get(route.linkKey), 1, 'trace');
  }

  function opTrace(ev, e, site) {
    const L = site.L;
    if (!L) { ev.reason = 'no link to connect'; return false; }
    const nodes = pathNodes(L.a, L.b);
    if (!nodes) { ev.reason = 'no free path between the anchors'; return false; }
    const route = buildRoute(ev, nodesToPts(nodes), 'trace', L.key);
    if (route) ev.target = { kind: 'route', id: route.id, form: 'trace' };
    return !!route;
  }

  function opBridge(ev, e, site) {
    const L = site.L;
    if (!L) { ev.reason = 'no link to span'; return false; }
    const a = pos(L.a), b = pos(L.b);
    // мост — прямой пролёт; круче пандуса он не строится (по нему не пройти), путь пойдёт пандусами
    if (Math.abs(b[1] - a[1]) > 0.5 * Math.hypot(b[0] - a[0], b[2] - a[2])) { ev.reason = 'the straight span is steeper than a ramp'; return false; }
    if (!segClear(a, b)) { ev.reason = 'the straight span is blocked'; return false; }
    const route = buildRoute(ev, linePts(a, b), 'bridge', L.key, 0.75);
    if (route) ev.target = { kind: 'route', id: route.id, form: 'bridge' };
    return !!route;
  }

  // Тупик: от точки сети несколько шагов решётки через свободное пространство.
  // Он ни к чему не ведёт; это длина, потраченная потому, что её есть на что тратить.
  // PATH чувствует и проходимость: тупик отходит только туда, где его настил не ложится плитой на высоте
  // тела над чужой дорожкой, — то же правило просвета, что отказало бы маршруту, но проверенное до того,
  // как высказывание сказано (и до четырёх точек ответвления). Прежде общий узел освобождал звенья целиком:
  // тупик с подъёмом, отходящий от дороги, нависал над ней — в 30 мирах из 30 к моменту входа. А если такие
  // тупики просто отказывать, PATH теряет четыре из пяти тупиков и мир пустеет (измерено: 61–84 → 8–15
  // применённых тупиков за 300 циклов; ответы MASS на PATH — с 52–70% до 24–31%).
  function opSpur(ev, e, site, cycle) {
    const parent = site.route;
    if (!parent || parent.pts.length < 2) { ev.reason = 'no network to branch from'; return false; }
    const dir = rng.pick(HALF), sign = rng() < 0.5 ? 1 : -1, steps = 2 + e;
    let pts = null;
    for (let attempt = 0; attempt < 4 && !pts; attempt++) {
      const start = parent.pts[1 + rng.int(Math.max(1, parent.pts.length - 1))];
      if (!start) break;
      let n = snap(start);
      if (!open[n]) continue;
      const line = [pos(n)];
      for (let k = 0; k < steps; k++) {
        const options = [];
        for (const { to, e: ed } of adj[n]) {
          if (!ed.open || !open[to]) continue;
          const same = (nx(to) - nx(n)) * dir[0] * sign + (ny(to) - ny(n)) * dir[1] * sign + (nz(to) - nz(n)) * dir[2] * sign > 0;
          if (cfg.deckRule !== false && !deckClear([...line, pos(to)], 'spur', null, cycle, true)) continue;   // этот шаг положил бы плиту на дорогу
          options.push({ to, w: same ? 3 : 1 });
        }
        if (!options.length) break;
        const next = rng.weighted(options, (o) => o.w).to;
        line.push(pos(next));
        n = next;
      }
      if (line.length >= 2) pts = line;
    }
    if (!pts) { ev.reason = 'no free direction from here'; return false; }
    const route = buildRoute(ev, pts, 'spur', null);
    if (route) ev.target = { kind: 'route', id: route.id, form: 'spur', from: site.route.id };
    return !!route;
  }

  function opRedirect(ev, e, site) {
    const L = site.L, route = L ? routes.get(L.routeId) : null;
    if (!route) { ev.reason = 'no route to redirect'; return false; }
    return replaceRoute(ev, route, L, 0.6, 'trace');
  }

  function opErase(ev, e, site) {
    const route = site.route || (site.L ? routes.get(site.L.routeId) : null);
    if (!route) { ev.reason = 'no route to erase'; return false; }
    eraseRoute(ev, route);
    ev.target = { kind: 'route', id: route.id, form: 'erase' };
    if (route.linkKey !== null) linkByKey.get(route.linkKey).rest = ev.cycle + cfg.linkRest;
    return true;
  }

  function interpret(ev, e, site, cycle) {
    if (ev.utterance.includes('((')) { ev.malformed = true; ev.reason = 'malformed utterance: ' + ev.utterance; return false; } // неизвестный символ Tracery
    const [verb, form] = ev.utterance.split(':');
    // свежий маршрут PATH держит: на препятствие отвечает только проходом, а перестроить или стереть
    // его можно, когда он устоится. Иначе за каждым обходом MASS пристраивает массу к новой линии,
    // PATH обходит снова — и настил на оспорённом звене исчезает каждые несколько циклов.
    const reroutes = (verb === 'trace' && form === 'bypass') || verb === 'erase' || verb === 'redirect';
    if (reroutes && site.route && cycle < site.route.settle) { ev.reason = 'holds: the route was laid recently'; return false; }
    switch (verb) {
      case 'carve': return opCarve(ev, e, site, cycle);
      case 'trace': return form === 'bypass' ? opBypass(ev, e, site) : opTrace(ev, e, site);
      case 'connect': return opBridge(ev, e, site);
      case 'branch': return opSpur(ev, e, site, cycle);
      case 'redirect': return opRedirect(ev, e, site);
      case 'erase': return opErase(ev, e, site);
      default: ev.reason = 'unknown verb ' + verb; return false;
    }
  }

  // ── ход ─────────────────────────────────────────────────────────────────────
  function turn(cycle) {
    st.turns++; turnCount++;
    rebuild();
    for (const r of routes.values()) checkBlocked(r);
    networkComponents();

    const cands = [];
    const nSrc = Math.min(cfg.sources, anchors.length);
    const fields = new Map();
    for (let k = 0; k < nSrc; k++) { const a = anchors[(turnCount * nSrc + k) % anchors.length]; fields.set(a, dijkstra(a, cfg.maxCost)); }
    for (const L of links) {
      const route = routes.get(L.routeId);
      // маршрут, о котором мир только что отказал, несколько циклов остаётся без новых попыток
      if (route && route.blocked.length && cycle >= (route.cool || 0)) {
        const observed = new Set();
        for (const i of blockedCells(route)) if (world.lastFill[i]) observed.add(world.lastFill[i]);
        cands.push({ cls: 'obstruction', mag: 0.3 + route.blocked.length / route.pts.length, L, route, delta: NaN, observed: [...observed] });
      }
      const f = fields.get(L.a);
      if (!f) continue;
      const dv = f.dist[L.b];
      const delta = dv === Infinity ? Infinity : dv / L.straight;
      const observed = corridorEvents(L, L.seenId);
      const live = routes.get(L.routeId);
      const rested = cycle >= L.rest;   // после перестройки звено отдыхает: дорожка не мигает
      if (rested && !joined(L.a, L.b) && delta <= cfg.deltaMax) cands.push({ cls: 'new_connection', mag: 0.1 + (cfg.deltaMax - delta) / cfg.deltaMax, L, route: null, delta, observed });
      else if (rested && live && !live.blocked.length && cycle >= (live.cool || 0) && delta * L.straight < live.lenVox * (1 - cfg.margin)) cands.push({ cls: 'redundancy', mag: 1 - (delta * L.straight) / live.lenVox, L, route: live, delta, observed });
      L.deltaPrev = L.delta; L.delta = delta; L.seenId = events.length;
    }
    for (const r of routes.values()) {
      if (r.linkKey !== null || !r.blocked.length || cycle < (r.cool || 0)) continue; // перекрытые тупики
      const observed = new Set();
      for (const i of blockedCells(r)) if (world.lastFill[i]) observed.add(world.lastFill[i]);
      cands.push({ cls: 'obstruction', mag: 0.3 + r.blocked.length / r.pts.length, L: null, route: r, delta: NaN, observed: [...observed] });
    }
    // избыток: отвечать нечего, запас тратится на тупики
    if (!cands.length && routes.size && st.stock >= cfg.excessAt * cfg.cap) {
      cands.push({ cls: 'excess', mag: 1, L: null, route: rng.pick([...routes.values()]), delta: NaN, observed: [] });
    }

    let applied = false, site = null, utterance = null, said = null;
    const buried = anchors.reduce((n, a) => n + (open[a] ? 0 : 1), 0);
    // свежий маршрут PATH держит: пока он не устоился, препятствие на нём отвечается только проходом.
    // Переложить или стереть его грамматика может предложить — такая фраза не произносится, и ход
    // тут же выбирает другую возможность (повторять отказанное PATH не будет: см. route.cool).
    for (let tries = 0; tries < 4 && !site; tries++) {
      const pick = rng.weighted(cands, (c) => c.mag);
      if (!pick) break;
      const spoken = speak(grammar, pick.cls);
      const [verb, form] = spoken.text.split(':');
      const reroutes = (verb === 'trace' && form === 'bypass') || verb === 'erase' || verb === 'redirect';
      // орган не стирается: вход с земли можно перестроить или пробить, но не бросить
      if ((reroutes && pick.route && cycle < pick.route.settle) || (verb === 'erase' && pick.L && pick.L.entrance)) { cands.splice(cands.indexOf(pick), 1); continue; }
      site = pick; utterance = spoken.text; said = spoken;
    }
    if (site) {
      const L = site.L;
      const ev = {
        cycle, system: 'PATH', kind: 'say', utterance, trace: derivation(said, site.cls), cls: site.cls,
        site: L ? { link: [L.a, L.b], route: site.route ? site.route.id : 0 } : { route: site.route.id },
        sensor: {
          deltaPrev: L ? clean(L.deltaPrev) : null, delta: clean(site.delta),
          blocked: site.route ? site.route.blocked.length : 0, routeLen: site.route ? +site.route.lenVox.toFixed(1) : 0,
          buriedAnchors: buried, anchorPieces: networkPieces(), stock: st.stock,
        },
        observed: site.observed, status: 'rejected', reason: null, note: null, target: null,
        effect: { added: 0, removed: 0 }, changed: [],
      };
      emit(ev);
      const e = Math.max(1, Math.min(4, +(utterance.split(':')[2]) || 1));
      if (interpret(ev, e, site, cycle)) { ev.status = 'applied'; applied = true; } else { st.rejected++; if (site.route) site.route.cool = cycle + cfg.retry; }
    }
    if (!applied) st.idle++;
    return applied;
  }

  // Время тратит выращенное: истёкший маршрут гаснет, его материал исчезает.
  function fade(cycle) {
    for (const route of [...routes.values()]) {
      if (cycle - route.born < route.life) continue;
      const L = route.linkKey !== null ? linkByKey.get(route.linkKey) : null;
      const ev = {
        cycle, system: 'PATH', kind: 'fade', utterance: 'fade:' + route.kind, cls: null,
        site: L ? { link: [L.a, L.b], route: route.id } : { route: route.id }, sensor: null, observed: [], stock: st.stock,
        status: 'applied', reason: null, target: { kind: 'route', id: route.id, form: route.kind },
        effect: { added: 0, removed: 0 }, changed: [],
      };
      emit(ev);
      eraseRoute(ev, route);
    }
  }

  return { turn, fade, state: st, links, routes, anchors, pos, rebuild, open, edges, adj, NN, networkPieces, find, stats, touch, deckClear, deckLog };
}
