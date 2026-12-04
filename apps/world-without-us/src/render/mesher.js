// СЛИЯНИЕ ВОКСЕЛЕЙ. Структура превращается в несколько крупных плоскостей: сетка не видна,
// видны грани объёма. В вершины запекается затенение (углы, высота над землёй, сторона света).
import THREE from './three.js';
import { MASS } from '../core/world.js';

// шесть направлений граней: ось и знак
const DIRS = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]];
// сторона света: верх светлее, низ темнее
const FACE_SHADE = { '1,1': 1.08, '1,-1': 0.76, '0,1': 0.98, '0,-1': 0.95, '2,1': 0.9, '2,-1': 0.92 };
const aoBright = (s1, s2, c) => 0.56 + 0.146 * ((s1 && s2) ? 0 : 3 - (s1 + s2 + c));

// Возвращает { geometry, bounds } в метрах относительно угла коробки структуры, или null, если клеток нет.
export function buildStructureGeometry(S, world, { cell = 2, tint = [1, 1, 1], texScale = 11, uvSeed = 0 } = {}) {
  const sx = S.x1 - S.x0 + 1, sy = S.y1 - S.y0 + 1, sz = S.z1 - S.z0 + 1;
  const size = [sx, sy, sz];
  const solid = new Uint8Array(sx * sy * sz);
  let count = 0;
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    const i = world.idx(S.x0 + x, S.y0 + y, S.z0 + z);
    if (world.cells[i] === MASS && world.owner[i] === S.id) { solid[x + z * sx + y * sx * sz] = 1; count++; }
  }
  if (!count) return null;
  // внутри коробки — своя маска, вне — мир: соседняя масса закрывает грань, и спаявшиеся куски не имеют шва
  const occ = (x, y, z) => {
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return world.isMassAt(S.x0 + x, S.y0 + y, S.z0 + z) ? 1 : 0;
    return solid[x + z * sx + y * sx * sz];
  };
  const pos = [], nrm = [], col = [], uv = [];
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    if (!solid[x + z * sx + y * sx * sz]) continue;
    bounds.min[0] = Math.min(bounds.min[0], x); bounds.min[1] = Math.min(bounds.min[1], y); bounds.min[2] = Math.min(bounds.min[2], z);
    bounds.max[0] = Math.max(bounds.max[0], x); bounds.max[1] = Math.max(bounds.max[1], y); bounds.max[2] = Math.max(bounds.max[2], z);
  }
  const ou = (uvSeed * 0.37) % 1, ov = (uvSeed * 0.83) % 1;

  for (const [a, sign] of DIRS) {
    const u = (a + 1) % 3, v = (a + 2) % 3;
    const U = size[u], V = size[v], A = size[a];
    const mask = new Uint8Array(U * V);
    const shade = FACE_SHADE[a + ',' + sign];
    for (let la = 0; la < A; la++) {
      for (let iv = 0; iv < V; iv++) for (let iu = 0; iu < U; iu++) {
        const c = [0, 0, 0]; c[a] = la; c[u] = iu; c[v] = iv;
        const n = [...c]; n[a] += sign;
        mask[iu + iv * U] = occ(c[0], c[1], c[2]) && !occ(n[0], n[1], n[2]) ? 1 : 0;
      }
      // жадные прямоугольники
      for (let iv = 0; iv < V; iv++) for (let iu = 0; iu < U;) {
        if (!mask[iu + iv * U]) { iu++; continue; }
        let w = 1;
        while (iu + w < U && mask[iu + w + iv * U]) w++;
        let h = 1;
        outer: while (iv + h < V) {
          for (let k = 0; k < w; k++) if (!mask[iu + k + (iv + h) * U]) break outer;
          h++;
        }
        for (let hh = 0; hh < h; hh++) for (let ww = 0; ww < w; ww++) mask[iu + ww + (iv + hh) * U] = 0;
        // четыре угла, затенение углов и сторона света
        const pa = la + (sign > 0 ? 1 : 0);
        const corners = [[iu, iv], [iu + w, iv], [iu + w, iv + h], [iu, iv + h]];
        const pts = [], cols = [], aos = [];
        for (const [cu, cv] of corners) {
          const p = [0, 0, 0]; p[a] = pa; p[u] = cu; p[v] = cv;
          pts.push(p);
          // соседняя клетка грани и её окружение снаружи
          const adj = [0, 0, 0]; adj[a] = la + sign; adj[u] = cu === iu ? iu : iu + w - 1; adj[v] = cv === iv ? iv : iv + h - 1;
          const du = cu === iu ? -1 : 1, dv = cv === iv ? -1 : 1;
          const s1c = [...adj]; s1c[u] += du;
          const s2c = [...adj]; s2c[v] += dv;
          const cc = [...adj]; cc[u] += du; cc[v] += dv;
          const ao = aoBright(occ(s1c[0], s1c[1], s1c[2]), occ(s2c[0], s2c[1], s2c[2]), occ(cc[0], cc[1], cc[2]));
          aos.push(ao);
          // темнее у земли, светлее к вершине
          const yWorld = (S.y0 + p[1] - 1) * cell;
          const height = 0.76 + 0.24 * Math.min(1, Math.max(0, yWorld / 16));
          const k = shade * ao * height;
          cols.push([tint[0] * k, tint[1] * k, tint[2] * k]);
        }
        const tu = (p) => (p[u] * cell) / texScale + ou, tv = (p) => (p[v] * cell) / texScale + ov;
        const n = [0, 0, 0]; n[a] = sign;
        // порядок обхода так, чтобы нормаль смотрела наружу
        const e1 = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]];
        const e2 = [pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], pts[2][2] - pts[0][2]];
        const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        let order = [0, 1, 2, 0, 2, 3];
        if (cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0) order = [0, 2, 1, 0, 3, 2];
        // перегиб по затенению углов, чтобы градиент не шел «лесенкой»
        const outward = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] >= 0;
        if (aos[0] + aos[2] > aos[1] + aos[3]) order = outward ? [1, 2, 3, 1, 3, 0] : [1, 3, 2, 1, 0, 3];
        for (const o of order) {
          const p = pts[o], c = cols[o];
          pos.push(p[0] * cell, p[1] * cell, p[2] * cell);
          nrm.push(n[0], n[1], n[2]);
          col.push(c[0], c[1], c[2]);
          uv.push(tu(p), tv(p));
        }
        iu += w;
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return { geometry: g, bounds, cells: count };
}

// Угол клетки структуры в мировых метрах (для выделения).
export function cornerWorld(x, y, z, toWorld) { return toWorld(x, y, z); }
