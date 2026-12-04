// ОБЪЁМНОЕ ПОЛЕ МИРА — одна 3D-текстура, которую читают материалы монолитов.
// R — близость линий PATH (тёплый свет на бетоне, светящиеся проходы);
// G — вспышка только что изменившихся ячеек MASS (где строили, где прорубали);
// B — не занят. Координата текселя = центр вокселя.
import THREE from './three.js';

export class WorldField {
  constructor(world) {
    this.world = world;
    const { w, h, d } = world;
    this.data = new Uint8Array(w * h * d * 4);
    this.texture = new THREE.Data3DTexture(this.data, w, h, d);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
    this.dirty = false;
    this.flashCells = [];
  }

  // индекс в объёмной текстуре: x быстрее всего, затем y, затем z
  texel(x, y, z) { return (x + y * this.world.w + z * this.world.w * this.world.h) * 4; }

  // Тепло вокруг каждой ячейки PATH: ядро радиуса 3 вокселя с квадратичным спадом.
  setWarm(pathCellIndices) {
    const { w, h, d } = this.world, data = this.data, R = 3;
    for (let i = 3; i < data.length; i += 4) data[i] = 0;
    for (const i of pathCellIndices) {
      const x = i % w, z = Math.floor(i / w) % d, y = Math.floor(i / (w * d));
      for (let dy = -R; dy <= R; dy++) for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
        const dd = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dd > R) continue;
        const xx = x + dx, yy = y + dy, zz = z + dz;
        if (xx < 0 || yy < 0 || zz < 0 || xx >= w || yy >= h || zz >= d) continue;
        const t = this.texel(xx, yy, zz) + 3;
        const v = Math.round(255 * (1 - dd / R) * (1 - dd / R));
        if (v > data[t]) data[t] = v;
      }
    }
    this.dirty = true;
  }

  // Вспышка в точке (воксельные координаты): запоминается и гаснет в decay().
  flash(x, y, z, radius = 2, strength = 210) {
    const { w, h, d } = this.world, data = this.data, R = Math.ceil(radius);
    for (let dy = -R; dy <= R; dy++) for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      const dd = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dd > radius) continue;
      const xx = Math.round(x) + dx, yy = Math.round(y) + dy, zz = Math.round(z) + dz;
      if (xx < 0 || yy < 0 || zz < 0 || xx >= w || yy >= h || zz >= d) continue;
      const t = this.texel(xx, yy, zz) + 2;
      const v = Math.round(strength * (1 - dd / radius));
      if (v > data[t]) { data[t] = v; this.flashCells.push(t); }
    }
    this.dirty = true;
  }

  // Гашение вспышек: вызывается каждый кадр, трогает только засвеченные тексели.
  decay(perFrame) {
    if (!this.flashCells.length) return;
    const data = this.data, keep = [];
    const k = Math.round(perFrame * 256);
    for (const t of this.flashCells) {
      const v = (data[t] * k) >> 8;
      data[t] = v;
      if (v > 3) keep.push(t);
    }
    this.flashCells = keep;
    this.dirty = true;
  }

  upload() {
    if (!this.dirty) return;
    this.texture.needsUpdate = true;
    this.dirty = false;
  }
}

// Бетон: процедурная текстура на canvas — зерно, крупные пятна, вертикальные потёки.
// Никаких внешних файлов: опыт целиком собирается из кода.
export function makeConcreteTexture(THREE, size = 512, seed = 7) {
  let a = seed >>> 0 || 1;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#8b929a';
  ctx.fillRect(0, 0, size, size);
  // крупные пятна: несколько слоёв мягких кругов
  ctx.globalCompositeOperation = 'multiply';
  for (let i = 0; i < 150; i++) {
    const r = 18 + rnd() * 90, g = 150 + Math.floor(rnd() * 90);
    const x = rnd() * size, y = rnd() * size;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${g},${g + 4},${g + 10},0.15)`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // потёки
  for (let i = 0; i < 46; i++) {
    const x = rnd() * size, wdt = 1 + rnd() * 5, len = 90 + rnd() * 400, y = rnd() * size;
    const g = ctx.createLinearGradient(0, y, 0, y + len);
    g.addColorStop(0, `rgba(70,76,84,${0.05 + rnd() * 0.11})`);
    g.addColorStop(1, 'rgba(70,76,84,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, wdt, len);
    if (y + len > size) ctx.fillRect(x, y - size, wdt, len);
  }
  // зерно
  const img = ctx.getImageData(0, 0, size, size), px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const n = (rnd() - 0.5) * 26;
    px[i] = Math.max(0, Math.min(255, px[i] + n));
    px[i + 1] = Math.max(0, Math.min(255, px[i + 1] + n));
    px[i + 2] = Math.max(0, Math.min(255, px[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Мягкая круглая точка для пыли.
export function makeDotTexture(THREE, size = 64) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}
