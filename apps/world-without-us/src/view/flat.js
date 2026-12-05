// ПЛОСКАЯ КАМЕРА. Опыт в браузере — прогулка от земли: WASD и мышь, столкновения, настилы дорожек.
// Обзор (медленный облёт) — второстепенный способ: в нём мир стоит, пока читается пролог, и в него
// можно вернуться. В настоящей сессии камеру не трогает: там голова — гарнитура.
import THREE from '../render/three.js';

const EYE = 1.7, RADIUS = 0.4, SPEED = 3.6, RUN = 7.5;
const OFFSETS = [[0, 0], [RADIUS, 0], [-RADIUS, 0], [0, RADIUS], [0, -RADIUS]];   // центр капсулы и четыре точки по её краю
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

export class FlatCamera {
  constructor(cameraEl, sim, { onMode } = {}) {
    this.el = cameraEl; this.obj = cameraEl.object3D; this.sim = sim; this.onMode = onMode;
    this.mode = 'orbit';
    this.start = null; this.walkStarted = false;   // где начинается первая прогулка (у входного пандуса)
    this.orbit = { yaw: -0.7, pitch: -0.16, dist: 122, target: new THREE.Vector3(0, 13, 0), shift: 0.46, drift: 0.014, idle: 0 };
    this.walk = { pos: new THREE.Vector3(0, 0, 52), yaw: Math.PI, pitch: 0, fly: false, y: 0 };
    this.keys = new Set();
    this.active = true;      // false в сессии
    this.gliding = null;     // плавный перелёт к цели
    this.landing = null;     // высадка из обзора в точку первой прогулки
    this.pointerLocked = false;
    this.look = new THREE.Vector3(); this.right = new THREE.Vector3();
    this.floorAt = () => 0;  // подставляет опыт: пол под ногами (земля или настил дорожки)
    this.deckBlocked = () => false;   // подставляет опыт: плита настила на высоте тела (настил для столкновений не материя)
    this.bind();
  }

  bind() {
    const el = this.el.sceneEl.canvas, stage = document.getElementById('stage');
    let down = null, moved = 0;
    const ndc = (e) => ({ x: (e.clientX / window.innerWidth) * 2 - 1, y: -(e.clientY / window.innerHeight) * 2 + 1 });
    this.ndc = ndc;
    stage.addEventListener('pointerdown', (e) => { if (e.button !== 0 && e.button !== 2) return; down = { x: e.clientX, y: e.clientY, button: e.button }; moved = 0; stage.setPointerCapture(e.pointerId); });
    stage.addEventListener('pointermove', (e) => {
      const dx = e.movementX || 0, dy = e.movementY || 0;
      if (this.pointerLocked) { this.lookBy(dx, dy); return; }
      if (!down) { if (this.onHover) this.onHover(ndc(e)); return; }
      moved += Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y);
      if (down.button === 2 || e.shiftKey) this.pan(dx, dy);
      else if (this.mode === 'orbit') { this.orbit.yaw -= dx * 0.0042; this.orbit.pitch = clamp(this.orbit.pitch - dy * 0.0034, -1.25, 0.12); this.orbit.idle = 0; }
      else this.lookBy(dx, dy);
    });
    const up = (e) => {
      if (!down) return;
      const wasClick = moved < 6 && down.button === 0;
      down = null;
      if (wasClick && this.onClick) this.onClick(ndc(e));
      if (wasClick && this.wantLock && this.wantLock()) this.lockPointer();
    };
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', () => { down = null; });
    stage.addEventListener('contextmenu', (e) => e.preventDefault());
    // захват мыши (как в браузерных прогулках): курсор исчезает, мышь смотрит, Esc возвращает курсор
    document.addEventListener('pointerlockchange', () => { this.pointerLocked = document.pointerLockElement === el; });
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = Math.exp(e.deltaY * 0.0012);
      if (this.mode === 'orbit') { this.orbit.dist = clamp(this.orbit.dist * k, 22, 330); this.orbit.idle = 0; }
      else this.walk.fly ? (this.walk.y = clamp(this.walk.y + e.deltaY * 0.04, 0, 70)) : null;
    }, { passive: false });
    // касания двумя пальцами: масштаб
    let pinch = 0;
    stage.addEventListener('touchmove', (e) => { if (e.touches.length === 2) { const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); if (pinch) this.orbit.dist = clamp(this.orbit.dist * (pinch / d), 22, 330); pinch = d; e.preventDefault(); } }, { passive: false });
    stage.addEventListener('touchend', () => { pinch = 0; });
    window.addEventListener('keydown', (e) => { this.keys.add(e.code); if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space'].includes(e.code)) e.preventDefault(); });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }
  // мышь → взгляд: и при перетаскивании, и при захваченном курсоре
  lookBy(dx, dy) {
    const w = this.walk;
    w.yaw -= dx * 0.0032; w.pitch = clamp(w.pitch - dy * 0.0028, -1.35, 1.35);
  }
  lockPointer() {
    const el = this.el.sceneEl.canvas;
    if (document.pointerLockElement === el) return;
    try { const p = el.requestPointerLock({ unadjustedMovement: true }); if (p && p.catch) p.catch(() => {}); }
    catch (_) { try { const p = el.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (__) { /* без захвата смотрим перетаскиванием */ } }
  }
  freePointer() { if (document.pointerLockElement) { try { document.exitPointerLock(); } catch (_) { /* уже свободен */ } } }

  // Сдвиг точки взгляда в обзоре (правая кнопка или Shift): план по земле.
  pan(dx, dy) {
    const o = this.orbit, k = o.dist * 0.0012;
    const right = new THREE.Vector3(Math.cos(o.yaw), 0, -Math.sin(o.yaw));
    const fwd = new THREE.Vector3(-Math.sin(o.yaw), 0, -Math.cos(o.yaw));
    o.target.addScaledVector(right, dx * k).addScaledVector(fwd, dy * k);
    o.target.x = clamp(o.target.x, -110, 110); o.target.z = clamp(o.target.z, -110, 110);
    o.idle = 0;
  }

  // Высадка: вход в мир — это прогулка. Камера плавно спускается из обзора пролога к подножию
  // входного пандуса (высоко над башнями, чтобы не пройти сквозь них) и отдаёт управление.
  land(duration = 2.2) {
    this.gliding = null;
    this.enterWalkStart();
    const to = new THREE.Vector3(this.walk.pos.x, this.walk.y + EYE, this.walk.pos.z);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.walk.pitch, this.walk.yaw, 0, 'YXZ'));
    const from = this.obj.position.clone();
    const ctrl = from.clone().lerp(to, 0.5);
    ctrl.y = Math.max(from.y, to.y, 78) + 24;
    this.landing = { from, ctrl, to, fq: this.obj.quaternion.clone(), q, t: 0, dur: duration };
    this.setMode('walk');
  }
  // После шлема — остаться там же, где стояли: та же точка, то же направление взгляда.
  resumeAt(x, y, z, yaw) {
    this.gliding = null; this.landing = null;
    this.walk.pos.set(x, 0, z); this.walk.y = y; this.walk.fly = false; this.walk.yaw = yaw; this.walk.pitch = 0;
    this.walkStarted = true;
    this.setMode('walk');
  }
  // первая прогулка — на площадке входного якоря, лицом к подъёму: дорожки начинаются здесь. Входа
  // с землёй нет — start.y выше нуля: точка входа лежит на площадке дорожки, и пол ищется от её высоты
  enterWalkStart() {
    this.walkStarted = true;
    const y = this.start.y || 0;
    const p = this.findFree(this.start.x, this.start.z, y);
    this.walk.yaw = this.start.yaw; this.walk.pitch = -0.04;
    this.walk.pos.set(p[0], 0, p[1]); this.walk.y = this.floorAt(p[0], p[1], y); this.walk.fly = false;
  }

  setMode(mode, fromCamera) {
    if (mode === this.mode) return;
    if (mode === 'walk') {
      const o = this.orbit;
      if (!this.walkStarted && this.start) this.enterWalkStart();
      else if (this.walkStarted) {
        // возвращаемся туда, где остановились; если место тем временем застроили — в ближайшую свободную точку
        const p = this.free(this.walk.pos.x, this.walk.pos.z, this.walk.y) ? [this.walk.pos.x, this.walk.pos.z] : this.findFree(this.walk.pos.x, this.walk.pos.z);
        this.walk.pos.set(p[0], 0, p[1]); this.walk.y = this.floorAt(p[0], p[1], 0); this.walk.fly = false;
      } else {
        // точки входа нет: спускаемся на землю там, куда смотрели
        const p = this.findFree(o.target.x, o.target.z);
        this.walk.yaw = o.yaw + Math.PI; this.walk.pitch = o.pitch * 0.4;
        this.walk.pos.set(p[0], 0, p[1]); this.walk.y = this.floorAt(p[0], p[1], 0); this.walk.fly = false;
      }
    } else {
      this.freePointer(); this.landing = null;
      const back = new THREE.Vector3(Math.sin(this.walk.yaw), 0, Math.cos(this.walk.yaw));
      const t = this.walk.pos.clone().addScaledVector(back, 70);
      this.orbit.target.copy(t).setY(10); this.orbit.dist = 130; this.orbit.pitch = -0.2; this.orbit.yaw = this.walk.yaw; this.orbit.shift = 0; this.orbit.idle = -6;
    }
    this.mode = mode;
    if (this.onMode) this.onMode(mode);
  }
  // свободная ли точка для посетителя (капсула RADIUS × EYE); плита настила на высоте тела — тоже твёрдая
  free(x, z, yFeet = 0) {
    const s = this.sim, hw = s.world.w / 2, cell = 2;
    for (const dy of [0.25, 0.95, EYE - 0.1]) for (const [ox, oz] of OFFSETS) {
      const v = { x: (x + ox) / cell + hw, y: (yFeet + dy) / cell + 1, z: (z + oz) / cell + hw };
      if (s.solidAt(v.x, v.y, v.z)) return false;
    }
    for (const [ox, oz] of OFFSETS) if (this.deckBlocked(x + ox, z + oz, yFeet)) return false;
    return true;
  }
  // ближайшая свободная точка (капсула RADIUS × EYE); yFeet — высота, на которой ищем (земля или настил)
  findFree(x, z, yFeet = 0) {
    x = clamp(x, -44, 44); z = clamp(z, -44, 44);
    if (this.free(x, z, yFeet)) return [x, z];
    for (let r = 3; r < 60; r += 3) for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
      const px = clamp(x + Math.cos(a) * r, -44, 44), pz = clamp(z + Math.sin(a) * r, -44, 44);
      if (this.free(px, pz, yFeet)) return [px, pz];
    }
    return [0, 52];
  }
  // Плавный перелёт обзора к точке (кнопка «Показать в мире»).
  glideTo(point, dist = 60, pitch = -0.12) {
    const o = this.orbit, start = { target: o.target.clone(), dist: o.dist, pitch: o.pitch, shift: o.shift };
    const end = { target: new THREE.Vector3(point.x, Math.max(6, point.y), point.z), dist: clamp(dist, 24, 200), pitch, shift: 0 };
    this.gliding = { start, end, t: 0, dur: 1.4 };
    if (this.mode === 'walk') this.setMode('orbit');
  }

  update(dt) {
    if (!this.active) return;
    if (this.gliding) {
      const g = this.gliding; g.t += dt / g.dur;
      const k = ease(g.t);
      this.orbit.target.lerpVectors(g.start.target, g.end.target, k);
      this.orbit.dist = g.start.dist + (g.end.dist - g.start.dist) * k;
      this.orbit.pitch = g.start.pitch + (g.end.pitch - g.start.pitch) * k;
      this.orbit.shift = g.start.shift + (g.end.shift - g.start.shift) * k;
      if (g.t >= 1) this.gliding = null;
    }
    if (this.landing) {
      // спуск по дуге: высокая точка над башнями, взгляд плавно разворачивается к входному пандусу
      const L = this.landing; L.t += dt / L.dur;
      const k = ease(L.t), a = 1 - k;
      this.obj.position.copy(L.from).multiplyScalar(a * a).addScaledVector(L.ctrl, 2 * a * k).addScaledVector(L.to, k * k);
      this.obj.quaternion.copy(L.fq).slerp(L.q, ease(Math.min(1, L.t * 1.2)));
      if (L.t >= 1) this.landing = null;
      return;
    }
    if (this.mode === 'orbit') {
      const o = this.orbit;
      o.idle += dt;
      if (o.idle > 5 && !this.gliding) o.yaw += o.drift * dt; // без внимания медленно обходит мир
      const cp = Math.cos(o.pitch), sp = Math.sin(o.pitch);
      this.obj.position.set(o.target.x + Math.sin(o.yaw) * cp * o.dist, o.target.y - sp * o.dist, o.target.z + Math.cos(o.yaw) * cp * o.dist);
      // в прологе мир стоит правее текста: точка взгляда уходит влево по экрану
      this.look.copy(o.target).addScaledVector(this.right.set(Math.cos(o.yaw), 0, -Math.sin(o.yaw)), -o.shift * o.dist);
      // Объект сущности A-Frame — группа, а настоящая камера (sceneEl.camera) — её ребёнок и смотрит
      // по −z. lookAt разворачивает группу к цели «лицом» (+z), и без разворота на 180° камера
      // смотрела от мира: в прологе и в обзоре был один туман (поймано диагностикой направления камеры).
      this.obj.lookAt(this.look);
      this.obj.rotateY(Math.PI);
      return;
    }
    const w = this.walk, k = this.keys, run = k.has('ShiftLeft') || k.has('ShiftRight');
    let fx = 0, fz = 0;
    if (k.has('KeyW') || k.has('ArrowUp') || k.has('Keyц')) fz -= 1;
    if (k.has('KeyS') || k.has('ArrowDown') || k.has('Keyы')) fz += 1;
    if (k.has('KeyA') || k.has('ArrowLeft') || k.has('Keyф')) fx -= 1;
    if (k.has('KeyD') || k.has('ArrowRight') || k.has('Keyв')) fx += 1;
    const lift = k.has('KeyE') || k.has('Keyу'), sink = k.has('KeyQ') || k.has('Keyй');
    if (lift || sink) w.fly = true;
    const len = Math.hypot(fx, fz) || 1;
    const sp = (run ? RUN : SPEED) * dt / len;
    const sin = Math.sin(w.yaw), cos = Math.cos(w.yaw);
    // вперёд — против оси Z, повёрнутой на yaw; W (fz = −1) идёт вперёд
    const dx = (fx * cos + fz * sin) * sp, dz = (-fx * sin + fz * cos) * sp;
    // Пол под ногами: настил дорожки не выше шага, иначе земля.
    const floor = (nx, nz) => this.floorAt(nx, nz, w.y);
    // скольжение: сначала обе оси, затем по одной. На настиле выше пояса ограждения не дают сойти;
    // в полёте (Q / E) можно всё.
    const tryMove = (nx, nz) => {
      if (Math.abs(nx) > 52 || Math.abs(nz) > 52) return false;
      const f = floor(nx, nz);
      if (!w.fly && w.y > 0.75 && f < w.y - 0.65) return false;
      return this.free(nx, nz, w.fly ? w.y : f);
    };
    if (tryMove(w.pos.x + dx, w.pos.z + dz)) { w.pos.x += dx; w.pos.z += dz; }
    else if (tryMove(w.pos.x + dx, w.pos.z)) w.pos.x += dx;
    else if (tryMove(w.pos.x, w.pos.z + dz)) w.pos.z += dz;
    const rest = floor(w.pos.x, w.pos.z);
    if (w.fly) {
      if (lift) w.y = clamp(w.y + 9 * dt, 0, 70);
      else if (sink) w.y = clamp(w.y - 9 * dt, rest, 70);
      else if (w.y > rest) w.y = Math.max(rest, w.y - 5 * dt);   // отпустил — плавно опускается
      if (!lift && w.y <= rest + 1e-3) { w.y = rest; w.fly = false; }
    } else {
      // подъём и спуск по настилу — плавно, чтобы горизонт не дёргался; исчез настил под ногами —
      // так же плавно опускаешься на то, что ниже
      const dy = rest - w.y, v = 2.4 * dt;
      w.y += Math.abs(dy) <= v ? dy : Math.sign(dy) * v;
    }
    this.obj.position.set(w.pos.x, w.y + EYE, w.pos.z);
    this.obj.rotation.set(w.pitch, w.yaw, 0, 'YXZ');
  }

  // Где стоит посетитель (для резерва места в мире).
  feet() { return this.mode === 'walk' ? { x: this.walk.pos.x, y: this.walk.y, z: this.walk.pos.z } : null; }
  eye(out = new THREE.Vector3()) { return this.obj.getWorldPosition(out); }
  forward(out = new THREE.Vector3()) { return this.obj.getWorldDirection(out); }
}
