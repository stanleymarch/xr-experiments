// Мир — единственное изменяемое состояние, на которое действуют обе системы и человек.
// Ничего из того, что здесь есть, не знает о сенсорах, грамматиках или рисовании.
export const EMPTY = 0, MASS = 1, PATH = 2;

export class World {
  constructor({ w = 48, h = 25, d = 48 } = {}) {
    this.w = w; this.h = h; this.d = d;
    const n = w * h * d;
    this.cells = new Uint8Array(n);      // материал вокселя: пусто, MASS, PATH
    this.owner = new Int32Array(n);      // id структуры или маршрута, которым принадлежит воксель
    this.lastFill = new Int32Array(n);   // событие, последним сделавшее воксель твёрдым
    this.lastClear = new Int32Array(n);  // событие, последним опустошившее воксель
    this.prevMat = new Uint8Array(n);    // материал вокселя до опустошения
    this.scarUntil = new Int32Array(n);  // до какого цикла MASS не зарастает здесь (история поля)
    this.useCount = new Uint8Array(n);   // сколько маршрутов делят воксель PATH
    this.reserved = new Uint8Array(n);   // место посетителя: строить нельзя
    this.protected = new Uint8Array(n);  // органы PATH (объёмы якорей): MASS здесь не строит
    this.touched = new Set();            // воксели MASS, изменившиеся с последнего ощущения PATH
    this.structures = new Map();
    this.routes = new Map();
    this.nextId = 1;
    this.matter = 0;                     // твёрдых вокселей над землёй
    this.capacity = w * (h - 1) * d;
  }

  idx(x, y, z) { return (y * this.d + z) * this.w + x; }

  // Земля (y = 0) для всякого наблюдателя — тоже материя.
  isMassAt(x, y, z) { return y <= 0 || this.cells[(y * this.d + z) * this.w + x] === MASS; }

  boxFree(x0, y0, z0, x1, y1, z1) {
    if (y0 < 1 || x0 < 0 || z0 < 0 || x1 >= this.w || y1 >= this.h || z1 >= this.d) return false;
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const base = (y * this.d + z) * this.w;
      for (let x = x0; x <= x1; x++) if (this.cells[base + x] !== EMPTY || this.reserved[base + x] || this.protected[base + x]) return false;
    }
    return true;
  }

  fill(ev, x0, y0, z0, x1, y1, z1, mat, ownerId) {
    if (!this.boxFree(x0, y0, z0, x1, y1, z1)) return null;
    const changed = [];
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const base = (y * this.d + z) * this.w;
      for (let x = x0; x <= x1; x++) {
        const i = base + x;
        this.cells[i] = mat; this.owner[i] = ownerId; this.lastFill[i] = ev.id; this.matter++;
        if (mat === MASS) this.touched.add(i);
        changed.push(i);
      }
    }
    return changed;
  }

  // Ставит один воксель MASS (уплотнение): вызывается только для проверенной пустой ячейки.
  fillMassCell(ev, i, ownerId) {
    this.cells[i] = MASS; this.owner[i] = ownerId; this.lastFill[i] = ev.id; this.matter++;
    this.touched.add(i);
  }

  clearMassCell(ev, i, scarUntil) {
    if (this.cells[i] !== MASS) return false;
    this.cells[i] = EMPTY; this.owner[i] = 0; this.lastClear[i] = ev.id; this.prevMat[i] = MASS;
    this.scarUntil[i] = scarUntil; this.matter--;
    this.touched.add(i);
    return true;
  }

  setPathCell(ev, i, routeId) {
    if (this.cells[i] === EMPTY) {
      this.cells[i] = PATH; this.owner[i] = routeId; this.lastFill[i] = ev.id;
      this.useCount[i] = 1; this.matter++;
      return true;
    }
    if (this.cells[i] === PATH) { this.useCount[i]++; return false; } // общий луч
    return false; // здесь материя MASS
  }

  // Отменяет воксель, который маршрут поставил или занял при постройке, откатываемой назад.
  rollbackPathCell(i, routeId) {
    if (this.cells[i] !== PATH || this.useCount[i] === 0) return;
    if (this.useCount[i] === 1 && this.owner[i] === routeId) {
      this.cells[i] = EMPTY; this.owner[i] = 0; this.useCount[i] = 0; this.matter--;
    } else {
      this.useCount[i]--;
    }
  }

  clearPathCell(ev, i) {
    if (this.cells[i] !== PATH) return false;
    if (--this.useCount[i] > 0) return false;
    this.cells[i] = EMPTY; this.owner[i] = 0; this.lastClear[i] = ev.id; this.prevMat[i] = PATH; this.matter--;
    return true;
  }

  // Защитить объём навсегда (орган PATH): MASS не строит и не уплотняет внутри.
  protect(x0, y0, z0, x1, y1, z1) {
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (x < 0 || y < 1 || z < 0 || x >= this.w || y >= this.h || z >= this.d) continue;
      this.protected[this.idx(x, y, z)] = 1;
    }
  }

  // Место, где стоит посетитель: вернуть true, если резерв реально изменился и там не материя.
  setReserved(x0, y0, z0, x1, y1, z1, on) {
    let solid = false;
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (x < 0 || y < 1 || z < 0 || x >= this.w || y >= this.h || z >= this.d) continue;
      const i = this.idx(x, y, z);
      if (on && this.cells[i] === MASS) solid = true;
      this.reserved[i] = on ? 1 : 0;
    }
    return { blocked: solid };
  }
}
