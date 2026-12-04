// MASS — система, которая воспринимает материю. Она не видит ни маршрутов, ни графа, ни PATH:
// только сколько твёрдого где находится, сколько его поверхности смотрит в пустоту
// и что в мире изменилось без её участия.
import { EMPTY, MASS, PATH } from './world.js';
import { speak, derivation } from './tracery-trace.js';

const KAPPA = 0.25; // одна открытая грань стоит четверть вокселя материи
// срок жизни в циклах: [среднее, разброс]
const LIFE = {
  column: [150, 40], pylon: [170, 40], wall: [110, 30], block: [190, 40], membrane: [90, 30],
  ridge: [70, 20], stack: [120, 30], infill: [90, 30], wing: [100, 30], human: [600, 0],
};
const GROUND_FORM = { slab: 'block', cluster: 'block' };
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function sizeOf(form, e) {
  switch (form) {
    case 'column': return { fw: 3, fd: 3, h: 6 + 3 * e };
    case 'pylon': return { fw: 2, fd: 2, h: 12 + 3 * e };
    case 'wall': return { fw: 6 + 4 * e, fd: 2, h: 5 + 2 * e, long: true };
    case 'membrane': return { fw: 6 + 4 * e, fd: 1, h: 8 + 4 * e, long: true };
    case 'ridge': return { fw: 8 + 4 * e, fd: 2, h: 2 + (e >> 1), long: true };
    default: return { fw: 2 + e, fd: 2 + e, h: 3 + 2 * e }; // блок и всё, что к нему сводится
  }
}

const dist2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
const box = (x0, y0, z0, x1, y1, z1) => ({ x0, y0, z0, x1, y1, z1 });
const vol = (b) => (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * (b.z1 - b.z0 + 1);
const topCenter = (b) => [(b.x0 + b.x1) / 2, b.y1, (b.z0 + b.z1) / 2];

export function createMass({ world, rng, grammar, cfg, emit, events }) {
  const { w, h, d } = world;
  const RW = w >> 3, RH = (h - 1) >> 3, RD = d >> 3, NR = RW * RH * RD;
  const prev = new Float32Array(NR);
  const refr = new Int32Array(NR);
  // до какого цикла область помнит изменение, на которое мир отказал ей ответить (0 — не помнит)
  const wait = new Int32Array(NR);
  // события с id > seenR[r] область r ещё не восприняла; отдыхающая область помнит услышанное
  // до конца отдыха — иначе за циклы восстановления она бы оглохла к тому, что рядом построили
  const seenR = new Int32Array(NR);
  const st = {
    stock: cfg.stock0, turns: 0, idle: 0, rejected: 0, created: 0, removed: 0,
    // последний снимок сенсора — для режима восприятия MASS и журнала
    view: { rho: new Float32Array(NR), sigma: new Float32Array(NR), fresh: new Uint8Array(NR) },
  };
  const eroding = new Set();

  const regionOf = (x, y, z) => (((y - 1) >> 3) * RD + (z >> 3)) * RW + (x >> 3);
  function regionBox(r) {
    const rx = r % RW, rz = Math.floor(r / RW) % RD, ry = Math.floor(r / (RW * RD));
    return { x0: rx * 8, x1: rx * 8 + 7, y0: ry * 8 + 1, y1: Math.min(ry * 8 + 8, h - 1), z0: rz * 8, z1: rz * 8 + 7 };
  }
  const centerOf = (r) => { const b = regionBox(r); return [b.x0 + 4, b.y0 + 4, b.z0 + 4]; };
  const cellOf = (r) => [r % RW, Math.floor(r / (RW * RD)), Math.floor(r / RW) % RD];

  // ── сенсор ──────────────────────────────────────────────────────────────────
  // Два рода показаний. Изменения: воксели, записанные событиями, которые MASS не совершала
  // (собственное тело для неё не новость); сила считается только по этим вокселям, чтобы
  // собственную эрозию нельзя было принять за чужое действие. Состояния: плотность, доля
  // материи, граничащей с пустотой (куда расти), и сама пустота.
  function sense(cycle) {
    const matter = new Uint32Array(NR), surf = new Uint32Array(NR);
    const foreign = new Array(NR);
    const fx = new Float64Array(NR), fy = new Float64Array(NR), fz = new Float64Array(NR), fn = new Uint32Array(NR);
    const nFill = new Uint16Array(NR), nClear = new Uint16Array(NR), stim = new Float64Array(NR);
    const cells = world.cells, lf = world.lastFill, lc = world.lastClear, layer = w * d;
    // окружение вокселя: открытые грани (к не-MASS), соседи MASS, соседи PATH
    const around = (i, x, y, z) => {
      let k = 0, p = 0, n = 0;
      const take = (j) => { n++; if (cells[j] === MASS) k++; else if (cells[j] === PATH) p++; };
      if (y + 1 < h) take(i + layer);
      if (y > 1) take(i - layer);
      if (x > 0) take(i - 1);
      if (x + 1 < w) take(i + 1);
      if (z > 0) take(i - w);
      if (z + 1 < d) take(i + w);
      return [n - k, k, p, n];
    };
    const note = (r, id, x, y, z) => {
      (foreign[r] || (foreign[r] = new Set())).add(id);
      fx[r] += x; fy[r] += y; fz[r] += z; fn[r]++;
    };
    for (let y = 1; y < h; y++) for (let z = 0; z < d; z++) {
      const row = (y * d + z) * w;
      const rbase = (((y - 1) >> 3) * RD + (z >> 3)) * RW;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        if (cells[i] !== EMPTY) {
          const r = rbase + (x >> 3);
          matter[r]++;
          const f = lf[i];
          if (f > seenR[r] && events[f - 1].system !== 'MASS') {
            note(r, f, x, y, z);
            nFill[r]++;
            stim[r] += 1 + KAPPA * around(i, x, y, z)[0];
          }
          if (cells[i] === MASS) surf[r] += around(i, x, y, z)[0];
        } else {
          // Потеря чувствуется, только когда забирают материю MASS; исчезнувшая линия — просто исчезла.
          // Считается ровно объём: у пустоты, оставшейся внутри массива, много граней, и если
          // прибавлять их по формуле «объём + поверхность», снятый целый блок ощущался бы как прибавление.
          const c = lc[i];
          if (c > seenR[rbase + (x >> 3)] && world.prevMat[i] === MASS && events[c - 1].system !== 'MASS') {
            const r = rbase + (x >> 3);
            note(r, c, x, y, z);
            nClear[r]++;
            stim[r] -= 1;
          }
        }
      }
    }
    const out = [];
    for (let r = 0; r < NR; r++) {
      const rho = matter[r] / 512, sigma = surf[r] / 512;
      const m = rho + KAPPA * sigma, dm = m - prev[r];
      prev[r] = m;
      st.view.rho[r] = rho; st.view.sigma[r] = sigma;
      st.view.fresh[r] = nFill[r] + nClear[r] ? 1 : 0;
      const change = !!foreign[r], dmF = stim[r] / 512;
      // Курсор услышанного двигается у всех областей каждый ход, кроме двух случаев: область отдыхает
      // (иначе за циклы восстановления она оглохла бы к тому, что рядом построили) или мир только что
      // отказал ей в ответе на изменение — стимул никуда не делся, область помнит его до wait[r].
      // Громкое изменение — больше thetaLoud области — не может остаться незамеченным: область помнит его,
      // пока не ответит или оно не устареет. Тонкая линия PATH в одной области занимает 2–4 % и остаётся
      // мимолётной: на неё MASS отвечает, только если она оказалась самым заметным в тот ход.
      const loud = change && Math.abs(dmF) >= cfg.thetaLoud;
      if (loud && !wait[r]) wait[r] = cycle + cfg.patience;
      const since = seenR[r];   // что область уже видела до этого хода: вернётся сюда, если мир откажет в ответе
      if (cycle >= refr[r] && !(wait[r] && cycle <= wait[r])) { seenR[r] = events.length; wait[r] = 0; }
      let cls = null, mag = 0;
      if (change && dmF >= cfg.thetaNew) { cls = 'new_density'; mag = Math.max(1, dmF / cfg.thetaNew); }
      else if (change && dmF <= -cfg.thetaNew) { cls = 'lost_density'; mag = Math.max(1, -dmF / cfg.thetaNew); }
      else if (rho > cfg.thetaHigh) { cls = 'high_density'; mag = (rho - cfg.thetaHigh) / (1 - cfg.thetaHigh); }
      else if (sigma >= cfg.thetaSigma) { cls = 'free_surface'; mag = sigma / cfg.sigmaRef; }
      else if (rho < cfg.thetaLow) { cls = 'low_density'; mag = 0.2 * (1 - rho / cfg.thetaLow); }
      if (!cls) continue;
      // причина записывается только у реакции на изменение; высказывание о состоянии
      // единой причины не имеет, что бы ни случалось в области
      const answered = cls === 'new_density' || cls === 'lost_density';
      if (cycle < refr[r]) continue; // область, только что высказавшаяся, отдыхает — но услышанное помнит
      const focus = change && fn[r] ? [Math.round(fx[r] / fn[r]), Math.round(fy[r] / fn[r]), Math.round(fz[r] / fn[r])] : centerOf(r);
      out.push({
        r, since, cls, mag, change: answered, focus, rho: +rho.toFixed(4), sigma: +sigma.toFixed(4), dmAll: +dm.toFixed(4),
        foreign: { filled: nFill[r], cleared: nClear[r], dmForeign: +dmF.toFixed(4) },
        observed: answered ? [...foreign[r]] : [],
      });
    }
    return out;
  }

  // ── общие части интерпретатора ──────────────────────────────────────────────
  function hitsEroding(b) {
    for (const s of eroding) {
      if (b.x0 <= s.x1 && b.x1 >= s.x0 && b.y0 <= s.y1 && b.y1 >= s.y0 && b.z0 <= s.z1 && b.z1 >= s.z0) return true;
    }
    return false;
  }
  const inErodingBox = (x, y, z) => hitsEroding(box(x, y, z, x, y, z));
  // что осталось после частей того же высказывания, которые уже построены
  const canBuild = (ev, n) => st.stock - (ev.cost || 0) >= n && world.matter + n <= cfg.matterCap;

  function lifeOf(type) {
    const l = LIFE[type] || LIFE.block;
    const base = l[0] + rng.int(l[1]) - (l[1] >> 1);
    return Math.round(base * (cfg.lifeScale ?? 1));
  }

  function place(ev, b, type) {
    const changed = world.fill(ev, b.x0, b.y0, b.z0, b.x1, b.y1, b.z1, MASS, world.nextId);
    if (!changed) return null;
    const id = world.nextId++;
    world.structures.set(id, { id, system: 'MASS', type, ...b, born: ev.cycle, life: lifeOf(type), cells: changed.length, eventId: ev.id, eroding: false });
    ev.changed.push(...changed);
    ev.effect.added += changed.length;
    ev.cost = (ev.cost || 0) + changed.length;
    st.created++;
    return world.structures.get(id);
  }

  // структуры внутри области и те, чья вершина лежит прямо под ней
  function neighborsIn(site) {
    const b = regionBox(site.r), list = [];
    for (const s of world.structures.values()) {
      if (s.eroding) continue;
      if (s.x1 < b.x0 - 2 || s.x0 > b.x1 + 2 || s.z1 < b.z0 - 2 || s.z0 > b.z1 + 2) continue;
      const inside = s.y1 >= b.y0 - 1 && s.y0 <= b.y1 + 1;
      const under = s.y1 >= b.y0 - 4 && s.y1 < b.y0;
      if (!inside && !under) continue;
      list.push(s);
    }
    return list.sort((p, q) => dist2(topCenter(p), site.focus) - dist2(topCenter(q), site.focus));
  }

  // Отвечая на изменение, MASS пристраивается к ближайшей структуре на стороне, обращённой
  // к изменению, — ответ присоединяется к массе, а не сеется в чистом поле.
  function attachSpot(form, e, site) {
    const [fx, , fz] = site.focus;
    let S = null, bestD = cfg.attachReach;
    for (const s of world.structures.values()) {
      if (s.eroding) continue;
      const dd = Math.hypot(Math.max(s.x0 - fx, 0, fx - s.x1), Math.max(s.z0 - fz, 0, fz - s.z1));
      if (dd < bestD) { bestD = dd; S = s; }
    }
    if (!S) return null;
    const s = sizeOf(form, e);
    let fw = s.fw, fd = s.fd;
    if (s.long && rng() < 0.5) [fw, fd] = [fd, fw];
    const y1 = Math.min(s.h, h - 1);
    const zAt = Math.max(0, Math.min(d - fd, fz - (fd >> 1))), xAt = Math.max(0, Math.min(w - fw, fx - (fw >> 1)));
    const toward = (near, far) => (near ? 4 : far ? 1 : 2);
    const sides = [
      { b: box(S.x1 + 1, 1, zAt, S.x1 + fw, y1, zAt + fd - 1), w: toward(fx > S.x1, fx < S.x0) },
      { b: box(S.x0 - fw, 1, zAt, S.x0 - 1, y1, zAt + fd - 1), w: toward(fx < S.x0, fx > S.x1) },
      { b: box(xAt, 1, S.z1 + 1, xAt + fw - 1, y1, S.z1 + fd), w: toward(fz > S.z1, fz < S.z0) },
      { b: box(xAt, 1, S.z0 - fd, xAt + fw - 1, y1, S.z0 - 1), w: toward(fz < S.z0, fz > S.z1) },
    ].filter(({ b }) => b.x0 >= 0 && b.z0 >= 0 && b.x1 < w && b.z1 < d && !hitsEroding(b) && world.boxFree(b.x0, b.y0, b.z0, b.x1, b.y1, b.z1));
    const pick = rng.weighted(sides, (s) => s.w);
    return pick ? pick.b : null;
  }

  function findSpot(form, e, [cx, , cz]) {
    const s = sizeOf(form, e);
    let fw = s.fw, fd = s.fd;
    if (s.long && rng() < 0.5) [fw, fd] = [fd, fw];
    for (let attempt = 0; attempt < 5; attempt++) {
      const jx = attempt ? rng.int(7) - 3 : 0, jz = attempt ? rng.int(7) - 3 : 0;
      const b = box(cx - (fw >> 1) + jx, 1, cz - (fd >> 1) + jz, cx - (fw >> 1) + jx + fw - 1, Math.min(s.h, h - 1), cz - (fd >> 1) + jz + fd - 1);
      if (!hitsEroding(b) && world.boxFree(b.x0, b.y0, b.z0, b.x1, b.y1, b.z1)) return b;
    }
    return null;
  }

  // ── операции ────────────────────────────────────────────────────────────────
  function opGrow(ev, form, e, site) {
    for (let ee = e; ee >= 1; ee--) {
      const b = (site.change && ee === e ? attachSpot(form, ee, site) : null) || findSpot(form, ee, site.focus);
      if (!b) continue;
      if (!canBuild(ev, vol(b))) { ev.reason = st.stock - (ev.cost || 0) < vol(b) ? 'not enough matter' : 'world is full'; continue; }
      const s = place(ev, b, form);
      if (s) { ev.target = { kind: 'structure', id: s.id, form }; return true; }
    }
    if (!ev.reason) ev.reason = 'no free spot here';
    return false;
  }

  function opStack(ev, e, site) {
    for (const S of neighborsIn(site)) {
      const ix = S.x1 - S.x0 >= 3 ? 1 : 0, iz = S.z1 - S.z0 >= 3 ? 1 : 0;
      const y0 = S.y1 + 1, hh = Math.min(2 + 2 * e, h - y0);
      if (hh < 2) continue;
      const b = box(S.x0 + ix, y0, S.z0 + iz, S.x1 - ix, y0 + hh - 1, S.z1 - iz);
      if (hitsEroding(b) || !canBuild(ev, vol(b))) continue;
      let supported = true;
      for (let z = b.z0; z <= b.z1 && supported; z++) for (let x = b.x0; x <= b.x1; x++) {
        if (!world.isMassAt(x, y0 - 1, z)) { supported = false; break; }
      }
      if (!supported) continue;
      const s = place(ev, b, 'stack');
      if (s) { ev.target = { kind: 'structure', id: s.id, form: 'stack', on: S.id }; return true; }
    }
    ev.note = 'nothing to stack on -> grown from the ground';
    return opGrow(ev, 'column', e, site);
  }

  function opReplicate(ev, copies, site) {
    const list = neighborsIn(site).filter((s) => s.y0 === 1);
    if (!list.length) { ev.note = 'nothing to replicate -> grown from the ground'; return opGrow(ev, 'column', Math.min(4, copies + 1), site); }
    const S = list[0];
    const type = S.type === 'human' ? 'block' : S.type;
    const alongX = S.x1 - S.x0 >= S.z1 - S.z0;
    const size = alongX ? S.x1 - S.x0 + 1 : S.z1 - S.z0 + 1;
    const dir = rng() < 0.5 ? -1 : 1;
    let placed = 0;
    // копии встают вплотную: ряд срастается в одну массу
    for (let k = 1; k <= copies; k++) {
      const off = dir * size * k;
      const b = alongX
        ? box(S.x0 + off, 1, S.z0, S.x1 + off, S.y1, S.z1)
        : box(S.x0, 1, S.z0 + off, S.x1, S.y1, S.z1 + off);
      if (hitsEroding(b) || !world.boxFree(b.x0, 1, b.z0, b.x1, b.y1, b.z1) || !canBuild(ev, vol(b))) break;
      const s = place(ev, b, type);
      if (s) { placed++; ev.target = ev.target || { kind: 'structure', id: s.id, form: type, copyOf: S.id }; }
    }
    if (placed) return true;
    ev.note = 'no room to replicate -> grown from the ground';
    return opGrow(ev, 'column', Math.min(4, copies + 1), site);
  }

  function opExtend(ev, e, site) {
    const list = neighborsIn(site).filter((s) => s.y0 === 1);
    if (!list.length) { ev.note = 'nothing to extend -> grown from the ground'; return opGrow(ev, 'wall', e, site); }
    const L = 2 + 2 * e;
    for (const S of list.slice(0, 2)) {
      for (const [dx, dz] of rng.shuffle([[1, 0], [-1, 0], [0, 1], [0, -1]])) {
        const b = dx
          ? box(dx > 0 ? S.x1 + 1 : S.x0 - L, 1, S.z0, dx > 0 ? S.x1 + L : S.x0 - 1, S.y1, S.z1)
          : box(S.x0, 1, dz > 0 ? S.z1 + 1 : S.z0 - L, S.x1, S.y1, dz > 0 ? S.z1 + L : S.z0 - 1);
        if (hitsEroding(b) || !world.boxFree(b.x0, 1, b.z0, b.x1, b.y1, b.z1) || !canBuild(ev, vol(b))) continue;
        const s = place(ev, b, 'wing');
        if (s) { ev.target = { kind: 'structure', id: s.id, form: 'wing', of: S.id }; return true; }
      }
    }
    ev.note = 'no room to extend -> grown from the ground';
    return opGrow(ev, 'wall', e, site);
  }

  // заполнить пустоту рядом с материей, начиная с ближайшей
  function opCompact(ev, e, site, cycle) {
    const b = regionBox(site.r);
    const left = st.stock - (ev.cost || 0);
    const budget = Math.min(e * 80, left, cfg.matterCap - world.matter);
    if (budget <= 0) { ev.reason = left <= 0 ? 'not enough matter' : 'world is full'; return false; }
    const seen = new Uint8Array(w * h * d);
    const queue = [];
    for (let y = b.y0; y <= b.y1; y++) for (let z = b.z0; z <= b.z1; z++) for (let x = b.x0; x <= b.x1; x++) {
      const i = world.idx(x, y, z);
      if (world.cells[i] === MASS) { queue.push(i); seen[i] = 1; }
    }
    const got = [];
    for (let qi = 0; qi < queue.length && got.length < budget; qi++) {
      const i = queue[qi], x = i % w, z = Math.floor(i / w) % d, y = Math.floor(i / (w * d));
      for (const [dx, dy, dz] of N6) {
        if (got.length >= budget) break;
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (nx < b.x0 || nx > b.x1 || ny < b.y0 || ny > b.y1 || nz < b.z0 || nz > b.z1) continue;
        const j = world.idx(nx, ny, nz);
        if (seen[j]) continue;
        seen[j] = 1;
        if (world.cells[j] !== EMPTY || world.reserved[j] || world.protected[j] || world.scarUntil[j] > cycle || inErodingBox(nx, ny, nz)) continue;
        got.push(j); queue.push(j);
      }
    }
    if (!got.length) { ev.note = 'nothing to compact here -> grown nearby'; return opGrow(ev, 'block', e, site); }
    const id = world.nextId++;
    world.structures.set(id, { id, system: 'MASS', type: 'infill', ...b, born: cycle, life: lifeOf('infill'), cells: got.length, eventId: ev.id, eroding: false });
    for (const i of got) world.fillMassCell(ev, i, id);
    ev.changed.push(...got);
    ev.effect.added += got.length;
    ev.cost = (ev.cost || 0) + got.length;
    ev.target = { kind: 'structure', id, form: 'infill' };
    st.created++;
    return true;
  }

  function opFragment(ev, e, site, cycle) {
    const S = neighborsIn(site).filter((s) => s.y1 - s.y0 >= 4 && Math.max(s.x1 - s.x0, s.z1 - s.z0) >= 6)
      .sort((p, q) => vol(q) - vol(p))[0];
    if (!S) { ev.reason = 'nothing to fragment here'; return false; }
    const alongX = S.x1 - S.x0 >= S.z1 - S.z0;
    const start = alongX ? S.x0 : S.z0, end = alongX ? S.x1 : S.z1;
    let removed = 0;
    for (let y = S.y0 + 1; y <= S.y1 - 1; y++) for (let z = S.z0; z <= S.z1; z++) for (let x = S.x0; x <= S.x1; x++) {
      const p = alongX ? x : z;
      if (p <= start || p >= end || (p - start) % 5 >= e) continue;
      const i = world.idx(x, y, z);
      if (world.cells[i] === MASS && world.owner[i] === S.id) {
        world.clearMassCell(ev, i, cycle + cfg.scarOwn);
        removed++; ev.changed.push(i);
      }
    }
    S.cells -= removed;
    ev.effect.removed += removed;
    ev.target = { kind: 'structure', id: S.id, form: S.type };
    if (!removed) { ev.reason = 'nothing to cut'; return false; }
    return true;
  }

  function removeStruct(ev, S, scarUntil) {
    let removed = 0;
    for (let y = S.y0; y <= S.y1; y++) for (let z = S.z0; z <= S.z1; z++) for (let x = S.x0; x <= S.x1; x++) {
      const i = world.idx(x, y, z);
      if (world.cells[i] === MASS && world.owner[i] === S.id) {
        world.clearMassCell(ev, i, scarUntil);
        removed++; ev.changed.push(i);
      }
    }
    world.structures.delete(S.id);
    eroding.delete(S);
    st.removed++;
    return removed;
  }

  function opDissolve(ev, e, site, cycle) {
    // сначала собственные старые, затем чужие (в том числе поставленные человеком)
    const list = neighborsIn(site)
      .sort((p, q) => (p.system === 'MASS' ? 0 : 1) - (q.system === 'MASS' ? 0 : 1) || p.born - q.born)
      .slice(0, e);
    if (!list.length) { ev.reason = 'nothing to dissolve here'; return false; }
    ev.target = list.map((s) => ({ kind: 'structure', id: s.id, form: s.type }));
    for (const S of list) ev.effect.removed += removeStruct(ev, S, cycle + cfg.scarOwn);
    return true;
  }

  function interpret(ev, site, cycle) {
    // Tracery помечает неизвестный символ как ((name)); такой текст никогда не исполняется
    if (ev.utterance.includes('((')) { ev.malformed = true; ev.reason = 'malformed utterance: ' + ev.utterance; return; }
    let any = false;
    for (const part of ev.utterance.split(' and ')) {
      let [verb, form, e0] = part.split(':');
      const e = Math.max(1, Math.min(4, +e0 || 1));
      if (verb === 'regrow') verb = 'grow';
      if (verb === 'grow' && GROUND_FORM[form]) form = GROUND_FORM[form];
      let ok = false;
      switch (verb) {
        case 'grow': ok = opGrow(ev, form, e, site); break;
        case 'stack': ok = opStack(ev, e, site); break;
        case 'replicate': ok = opReplicate(ev, 1, site); break;
        case 'repeat': ok = opReplicate(ev, e, site); break;
        case 'extend': ok = opExtend(ev, e, site); break;
        case 'compact': ok = opCompact(ev, e, site, cycle); break;
        case 'fragment': ok = opFragment(ev, e, site, cycle); break;
        case 'dissolve': ok = opDissolve(ev, e, site, cycle); break;
        default: ev.reason = 'unknown verb ' + verb;
      }
      if (ok) any = true;
    }
    if (any) { ev.status = 'applied'; ev.reason = null; }
  }

  // ── ход ─────────────────────────────────────────────────────────────────────
  // Изменение обслуживается раньше состояния; одно высказывание отвечает на одно изменение.
  function turn(cycle) {
    st.turns++;
    const cands = sense(cycle);
    const change = cands.filter((c) => c.change);
    const site = rng.weighted(change.length ? change : cands, (c) => c.mag);
    let applied = false;
    if (site) {
      const said = speak(grammar, site.cls);
      const ev = {
        cycle, system: 'MASS', kind: 'say', utterance: said.text, trace: derivation(said, site.cls), cls: site.cls, site: cellOf(site.r),
        sensor: { rho: site.rho, sigma: site.sigma, dmAll: site.dmAll, foreign: site.foreign },
        observed: site.observed, focus: site.focus, stock: st.stock,
        status: 'rejected', reason: null, note: null, target: null,
        effect: { added: 0, removed: 0 }, changed: [],
      };
      emit(ev);
      interpret(ev, site, cycle);
      // после ответа на изменение область дольше приходит в себя: иначе за каждой новой линией
      // MASS тут же пристраивает массу, PATH обходит, и оспоренное место мигает каждый цикл
      if (ev.status === 'applied') {
        refr[site.r] = cycle + (site.change ? cfg.refractoryAnswer : cfg.refractory);
        if (site.change) { seenR[site.r] = events.length; wait[site.r] = 0; }   // на изменение отвечено
        st.stock -= ev.cost || 0; applied = true;
      } else {
        st.rejected++;
        // мир отказал в ответе на изменение: стимул никуда не делся — область коротко отдыхает
        // и попробует другой формой, пока изменение не устареет
        if (site.change) { seenR[site.r] = site.since; refr[site.r] = cycle + cfg.retry; wait[site.r] = cycle + cfg.patience; }
      }
    }
    if (!applied) st.idle++;
    return applied;
  }

  // Время тратит построенное: истёкшая срок структура теряет по слою за цикл.
  function erode(cycle) {
    for (const S of [...world.structures.values()]) {
      if (cycle - S.born < S.life) continue;
      if (!S.eroding) { S.eroding = true; eroding.add(S); }
      const ev = {
        cycle, system: S.system, kind: 'erode', utterance: 'erode:' + S.type, cls: null,
        site: cellOf(regionOf((S.x0 + S.x1) >> 1, S.y0, (S.z0 + S.z1) >> 1)),
        sensor: null, observed: [], stock: st.stock,
        status: 'applied', reason: null, target: { kind: 'structure', id: S.id, form: S.type },
        effect: { added: 0, removed: 0 }, changed: [],
      };
      emit(ev);
      let removed = 0;
      for (let y = S.y1; y >= S.y0 && !removed; y--) for (let z = S.z0; z <= S.z1; z++) for (let x = S.x0; x <= S.x1; x++) {
        const i = world.idx(x, y, z);
        if (world.cells[i] === MASS && world.owner[i] === S.id) {
          world.clearMassCell(ev, i, cycle + 25);
          removed++; ev.changed.push(i);
        }
      }
      ev.effect.removed = removed;
      S.cells -= removed;
      if (S.cells <= 0) { world.structures.delete(S.id); eroding.delete(S); st.removed++; }
    }
  }

  // probe — для проверок и диагностики: что область r уже видела, до чего помнит и до чего отдыхает
  return { turn, erode, state: st, sense, regionBox, regionOf, removeStruct, NR, RW, RH, RD, probe: (r) => ({ seen: seenR[r], wait: wait[r], refr: refr[r] }) };
}
