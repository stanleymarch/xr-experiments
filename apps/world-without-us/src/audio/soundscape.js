// ЗВУК. Способ наблюдения, а не музыка: каждое событие мира получает короткий голос в той
// точке, где оно произошло. MASS звучит тёмно, тяжело и зернисто; PATH — звонко, металлически
// и воздушно; человек — чистым стуком. Всё синтезируется на месте, без файлов и запросов.
//
// Семейства (по постановке автора): формирование материи — низкие резонансы; соединение
// областей — протяжный гармонический сигнал; ветвление — последовательность импульсов;
// растворение — постепенное спектральное рассеивание; изменение плотности — смена тембра;
// нарушение связности — смена ритма.

const MAX_VOICES = 24, QUIET_PER_SECOND = 4, MAX_DISTANCE = 90;
const FORM_PITCH = { column: 58, pylon: 44, wall: 70, block: 76, membrane: 64, ridge: 88, stack: 66, infill: 72, wing: 74, human: 52 };
const AHEAD = [0, 1.7, -8];

export function createSoundscape() {
  let ctx = null, master = null, dry = null, convolver = null, noise = null, muted = false, speed = 1;
  let bed = null, voices = 0, state = 'unavailable';
  const played = { MASS: 0, PATH: 0, HUMAN: 0, erode: 0, fade: 0, rejected: 0 };
  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  const quietTimes = { erode: [], fade: [] };
  const listener = { position: [0, 1.7, 0], forward: [0, 0, -1], up: [0, 1, 0] };

  const dist = (p) => Math.hypot(p[0] - listener.position[0], p[1] - listener.position[1], p[2] - listener.position[2]);
  const noiseBuffer = (c) => {
    if (noise && noise.sampleRate === c.sampleRate) return noise;
    const b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noise = b;
    return b;
  };
  // Импульс для лёгкой синтетической реверберации: шум с экспоненциальным спадом.
  const impulse = (c, seconds, decay) => {
    const len = Math.floor(c.sampleRate * seconds), b = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
    return b;
  };
  const place = (node, p) => {
    if (node.positionX) { node.positionX.value = p[0]; node.positionY.value = p[1]; node.positionZ.value = p[2]; }
    else node.setPosition(p[0], p[1], p[2]);
  };

  // ── примитивы: работают и в живом, и в офлайн-контексте ──────────────────────
  const tone = (c, out, t, { type = 'sine', f0 = 120, f1 = null, dur = 0.6, gain = 0.2, attack = 0.01, track = null }) => {
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.03);
    if (track) track(o);
    return dur;
  };
  // Колокольный удар: модуляция частоты с затухающим индексом — металл и воздух PATH.
  const bell = (c, out, t, { f0 = 440, dur = 2, gain = 0.18, index = 2.4, ratio = 2.01, track = null, tremolo = 0 }) => {
    const car = c.createOscillator(); car.frequency.value = f0;
    const mod = c.createOscillator(); mod.frequency.value = f0 * ratio;
    const mg = c.createGain(); mg.gain.setValueAtTime(f0 * index, t); mg.gain.exponentialRampToValueAtTime(f0 * 0.02, t + dur);
    mod.connect(mg); mg.connect(car.frequency);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    car.connect(g); g.connect(out);
    if (tremolo) {
      const l = c.createOscillator(); l.frequency.value = tremolo;
      const lg = c.createGain(); lg.gain.value = gain * 0.3; l.connect(lg); lg.connect(g.gain);
      l.start(t); l.stop(t + dur); if (track) track(l);
    }
    car.start(t); mod.start(t); car.stop(t + dur + 0.05); mod.stop(t + dur + 0.05);
    if (track) { track(car); track(mod); }
    return dur;
  };
  const hiss = (c, out, t, { dur = 0.5, gain = 0.2, type = 'bandpass', f0 = 800, f1 = null, q = 0.9, track = null, attack = 0.005 }) => {
    const s = c.createBufferSource(); s.buffer = noiseBuffer(c);
    const f = c.createBiquadFilter(); f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t);
    if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.9);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + dur + 0.03);
    if (track) track(s);
    return dur;
  };
  // Последовательность коротких щелчков: зерно, импульсы, трель.
  const grains = (c, out, t, { n = 8, interval = 0.08, gain = 0.12, f = 1600, spread = 0.5, q = 4, dur = 0.03, track = null, jitter = 0.4 }) => {
    for (let i = 0; i < n; i++) {
      hiss(c, out, t + i * interval * (1 + (Math.random() - 0.5) * jitter), { dur, gain: gain * (0.6 + Math.random() * 0.6), type: 'bandpass', f0: f * (1 + (Math.random() - 0.5) * spread), q, track, attack: 0.002 });
    }
    return n * interval * 1.2 + dur;
  };

  // ── голос одного события ─────────────────────────────────────────────────────
  // Возвращает длину в секундах. dl — расстояние до слушателя.
  const speak = (c, bus, t, ev, dl, track) => {
    const [verb, form, ext = '2'] = (ev.utterance || '').split(':');
    const e = Math.max(1, Math.min(4, +ext || 2));
    const cells = Math.sqrt((ev.effect && (ev.effect.added || ev.effect.removed)) || 8);
    const far = Math.min(1, dl / MAX_DISTANCE);
    const w = 0.5 + Math.min(1, cells / 12) * 0.5;      // вес события: больше клеток — весомее
    const verbKey = ['erode', 'fade', 'place', 'remove'].includes(ev.kind) ? ev.kind : verb;
    const base = FORM_PITCH[form] || 60;
    let dur = 1;
    if (ev.system !== 'PATH') {
      switch (verbKey) {
        case 'grow': case 'stack': case 'replicate': case 'repeat': case 'extend': case 'regrow': {
          // формирование материи: низкий резонанс с падением высоты и тяжёлый шум
          const f = base * (1.25 - e * 0.09);
          dur = 1.5 + e * 0.25;
          tone(c, bus, t, { type: 'sine', f0: f * 1.7, f1: f, dur: dur * 0.7, gain: 0.42 * w, attack: 0.02, track });
          tone(c, bus, t, { type: 'triangle', f0: f * 2.02, f1: f * 1.5, dur: dur * 0.45, gain: 0.1 * w, attack: 0.03, track });
          hiss(c, bus, t, { dur: 0.55, gain: 0.2 * w, type: 'lowpass', f0: 520 - far * 300, track });
          hiss(c, bus, t + 0.05, { dur, gain: 0.16 * w, type: 'lowpass', f0: 170, attack: 0.08, track });
          break;
        }
        case 'compact': {
          // изменение плотности: тембр меняется — треск зерна и нарастающая яркость
          dur = 1.3;
          grains(c, bus, t, { n: 10 + e * 3, interval: 0.055, gain: 0.13 * w, f: 2100, spread: 0.7, track });
          const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = base * 0.9;
          const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(180, t); f.frequency.exponentialRampToValueAtTime(1500 + e * 300, t + dur);
          const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.14 * w, t + 0.12); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
          o.connect(f); f.connect(g); g.connect(bus); o.start(t); o.stop(t + dur + 0.03); track(o);
          break;
        }
        case 'fragment': {
          // ритм ударов резца
          dur = 0.25 * (3 + e);
          for (let i = 0; i < 3 + e; i++) {
            const tt = t + i * 0.22;
            hiss(c, bus, tt, { dur: 0.05, gain: 0.26 * w, type: 'bandpass', f0: 900 + Math.random() * 500, q: 5, track, attack: 0.002 });
            tone(c, bus, tt, { type: 'sine', f0: 150, f1: 90, dur: 0.18, gain: 0.12 * w, attack: 0.004, track });
          }
          break;
        }
        case 'dissolve': {
          // постепенное спектральное рассеивание
          dur = 2.6;
          hiss(c, bus, t, { dur, gain: 0.2 * w, type: 'bandpass', f0: 260, f1: 5200, q: 0.7, attack: 0.3, track });
          grains(c, bus, t + 0.1, { n: 18, interval: 0.11, gain: 0.07 * w, f: 900, spread: 1.4, q: 2, dur: 0.08, track, jitter: 0.9 });
          tone(c, bus, t, { type: 'sine', f0: 96, f1: 40, dur: 1.8, gain: 0.24 * w, attack: 0.05, track });
          break;
        }
        case 'erode': {
          dur = 0.7;   // слой осыпается: тихая россыпь — но одиночный слой слышен
          grains(c, bus, t, { n: 6, interval: 0.05, gain: 0.16, f: 700, spread: 0.6, q: 1.4, dur: 0.05, track });
          hiss(c, bus, t, { dur: 0.6, gain: 0.16, type: 'lowpass', f0: 420, attack: 0.05, track });
          break;
        }
        case 'place': {
          dur = 0.9;   // чистый стук человека
          tone(c, bus, t, { type: 'sine', f0: 1180, f1: 920, dur: 0.09, gain: 0.3, attack: 0.003, track });
          tone(c, bus, t + 0.09, { type: 'sine', f0: 980, f1: 800, dur: 0.1, gain: 0.2, attack: 0.003, track });
          tone(c, bus, t, { type: 'sine', f0: 82, f1: 52, dur: 0.7, gain: 0.3, attack: 0.01, track });
          break;
        }
        case 'remove': {
          dur = 1.1;
          tone(c, bus, t, { type: 'sine', f0: 300, f1: 120, dur: 0.25, gain: 0.24, attack: 0.004, track });
          hiss(c, bus, t, { dur: 0.9, gain: 0.18, type: 'lowpass', f0: 380, attack: 0.02, track });
          break;
        }
        default: dur = 0.6;
      }
    } else {
      const f0 = 392 * Math.pow(2, ((ev.id * 5) % 7) / 12);   // высота зависит от события, не от слушателя
      switch (verbKey) {
        case 'trace': case 'connect': {
          // соединение: протяжный гармонический сигнал
          dur = ev.cls === 'obstruction' ? 1.5 : 2.4 + e * 0.25;
          bell(c, bus, t, { f0, dur, gain: 0.2 * w, index: 1.6, ratio: 2.01, track, tremolo: 3.1 + e * 0.4 });
          bell(c, bus, t + 0.06, { f0: f0 * 1.5, dur: dur * 0.8, gain: 0.09 * w, index: 1.1, ratio: 3.01, track });
          hiss(c, bus, t, { dur: dur * 0.7, gain: 0.045 * w, type: 'bandpass', f0: 4200, f1: 6200, q: 1.4, attack: 0.25, track });
          break;
        }
        case 'branch': {
          // ветвление: последовательность импульсов
          const n = 5 + e;
          dur = n * 0.12 + 0.4;
          for (let i = 0; i < n; i++) bell(c, bus, t + i * 0.12, { f0: f0 * (1 + ((i * 7 + ev.id) % 5) * 0.12), dur: 0.34, gain: 0.13 * w, index: 2.8, ratio: 3.98, track });
          break;
        }
        case 'carve': {
          // нарушение связности: сбитый ритм ударов и низкий ломоть материи
          const steps = [0, 0.11, 0.19, 0.42, 0.5, 0.78, 0.84];
          dur = 1.3;
          for (let i = 0; i < 3 + e; i++) {
            const tt = t + steps[i];
            hiss(c, bus, tt, { dur: 0.045, gain: 0.3 * w, type: 'bandpass', f0: 2300 + Math.random() * 900, q: 6, track, attack: 0.002 });
            bell(c, bus, tt, { f0: f0 * 2.4, dur: 0.22, gain: 0.08 * w, index: 3, ratio: 1.41, track });
          }
          tone(c, bus, t, { type: 'sine', f0: 120, f1: 48, dur: 0.6, gain: 0.34 * w, attack: 0.006, track });
          break;
        }
        case 'erase': case 'redirect': {
          // отказ и перестановка: нисходящие тона, глухо и коротко
          dur = 1.0;
          for (let i = 0; i < 3; i++) bell(c, bus, t + i * 0.13, { f0: f0 * Math.pow(0.84, i), dur: 0.5, gain: 0.12 * w, index: 0.9, ratio: 1.5, track });
          break;
        }
        case 'fade': {
          dur = 1.6;   // маршрут гаснет: воздушное рассеивание
          hiss(c, bus, t, { dur, gain: 0.1, type: 'highpass', f0: 3200, attack: 0.3, track });
          bell(c, bus, t, { f0: f0 * 2, dur: 1.2, gain: 0.07, index: 0.4, ratio: 1.0, track });
          break;
        }
        default: dur = 1; bell(c, bus, t, { f0, dur: 1.2, gain: 0.12 * w, track });
      }
    }
    return dur;
  };

  // Сборка голоса: панорама, фильтр расстояния; отклонённое высказывание звучит приглушённо.
  // c — AudioContext или OfflineAudioContext; в живом выход идёт в dry и реверберацию,
  // в офлайн — в c.__out.
  const voice = (c, ev, pos, dl, { hrtf = true } = {}) => {
    const t = c.currentTime + 0.012;
    const live = c === ctx;
    const track = () => {};   // голоса считаются на событие целиком (ниже), не на узел
    const pan = c.createPanner();
    pan.panningModel = hrtf ? 'HRTF' : 'equalpower';
    pan.distanceModel = 'inverse'; pan.refDistance = 12; pan.rolloffFactor = 1.15;
    place(pan, pos);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 9500 - Math.min(1, dl / MAX_DISTANCE) * 8600;
    lp.connect(pan);
    if (live) { pan.connect(dry); pan.connect(convolver); }
    else pan.connect(c.__out);
    const bus = c.createGain(); bus.gain.value = 1;
    if (ev.status === 'rejected') {   // высказывание прозвучало, мир отказал: глухо и короче
      const m = c.createBiquadFilter(); m.type = 'lowpass'; m.frequency.value = 240; m.Q.value = 0.5;
      const g = c.createGain(); g.gain.value = 0.5;
      bus.connect(m); m.connect(g); g.connect(lp);
      tone(c, bus, t, { type: 'sine', f0: 90, f1: 60, dur: 0.5, gain: 0.22, attack: 0.01, track });
    } else bus.connect(lp);
    const dur = speak(c, bus, t, ev, dl, track);
    // голос — это событие целиком: один слот занят, пока звучит самое длинное в нём
    if (live) { voices++; setTimeout(() => { voices = Math.max(0, voices - 1); }, (dur + 0.2) * 1000); }
    return dur;
  };

  // Фон строится одними и теми же узлами в любом контексте: live — в master, offline — в __out.
  const buildBedInto = (c, out) => {
    const g = c.createGain(); g.gain.value = 0; g.connect(out);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160; lp.Q.value = 0.8; lp.connect(g);
    const o1 = c.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 55;
    const o2 = c.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = 55.35;
    const og = c.createGain(); og.gain.value = 0.22; o1.connect(og); o2.connect(og); og.connect(lp);
    const air = c.createBufferSource(); air.buffer = noiseBuffer(c); air.loop = true;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 0.6;
    const ag = c.createGain(); ag.gain.value = 0;
    air.connect(bp); bp.connect(ag); ag.connect(g);
    const lfo = c.createOscillator(); lfo.frequency.value = 0.21;
    const lg = c.createGain(); lg.gain.value = 0.004; lfo.connect(lg); lg.connect(ag.gain);
    o1.start(); o2.start(); air.start(); lfo.start();
    return { g, lp, ag, lfo, level: 0 };
  };

  const rateOk = (kind) => {
    const list = quietTimes[kind], t = performance.now();
    while (list.length && t - list[0] > 1000) list.shift();
    if (list.length >= QUIET_PER_SECOND) return false;
    list.push(t);
    return true;
  };

  const api = {
    async unlock() {
      try {
        if (!ctx) {
          const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
          if (!AC) { state = 'unavailable'; return false; }
          ctx = new AC({ latencyHint: 'interactive' });
          master = ctx.createGain(); master.gain.value = muted ? 0 : 0.85; master.connect(ctx.destination);
          dry = ctx.createGain(); dry.gain.value = 0.78; dry.connect(master);
          convolver = ctx.createConvolver(); convolver.buffer = impulse(ctx, 2.2, 2.6);
          const wet = ctx.createGain(); wet.gain.value = 0.3; convolver.connect(wet); wet.connect(master);
          bed = buildBedInto(ctx, master);
          api.setListener(listener);
        }
        if (ctx.state === 'suspended') await ctx.resume();
        state = ctx.state;
        return ctx.state === 'running';
      } catch { state = 'unavailable'; return false; }
    },
    setListener(l) {
      listener.position = l.position; listener.forward = l.forward; listener.up = l.up;
      if (!ctx) return;
      const lr = ctx.listener, t = ctx.currentTime;
      try {
        if (lr.positionX) {
          const set = (p, v) => p.setTargetAtTime(v, t, 0.02);
          set(lr.positionX, l.position[0]); set(lr.positionY, l.position[1]); set(lr.positionZ, l.position[2]);
          set(lr.forwardX, l.forward[0]); set(lr.forwardY, l.forward[1]); set(lr.forwardZ, l.forward[2]);
          set(lr.upX, l.up[0]); set(lr.upY, l.up[1]); set(lr.upZ, l.up[2]);
        } else { lr.setPosition(...l.position); lr.setOrientation(...l.forward, ...l.up); }
      } catch { /* движок без параметров слушателя */ }
    },
    setBed({ density = 0.2, routeLen = 100, free = 0.55 } = {}) {
      if (!bed || !ctx) return;
      const t = ctx.currentTime;
      // плотность утолщает и темнит фон, сеть добавляет воздуха
      bed.g.gain.setTargetAtTime(0.016 + density * 0.05, t, 1.6);
      bed.lp.frequency.setTargetAtTime(120 + density * 900, t, 1.6);
      bed.ag.gain.setTargetAtTime(Math.min(0.02, (routeLen / 500) * 0.02), t, 1.6);
      bed.lfo.frequency.setTargetAtTime(0.12 + (1 - free) * 0.3, t, 1.6);
      bed.level = density;
    },
    setMuted(yes) {
      muted = !!yes;
      if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.85, ctx.currentTime, 0.08);
    },
    isMuted: () => muted,
    setSpeed(m) { speed = m || 1; },
    // Короткий отклик интерфейса (наведение и нажатие в шлеме): без пространства, тихо.
    tick(kind) {
      if (!ctx || state !== 'running' || muted) return;
      const t = ctx.currentTime + 0.005;
      if (kind === 'hover') tone(ctx, dry, t, { type: 'sine', f0: 1560, dur: 0.045, gain: 0.05, attack: 0.002 });
      else { tone(ctx, dry, t, { type: 'sine', f0: 1320, dur: 0.06, gain: 0.09, attack: 0.002 }); tone(ctx, dry, t + 0.07, { type: 'sine', f0: 1760, dur: 0.09, gain: 0.08, attack: 0.002 }); }
    },
    onEvent(ev, pos) {
      // played считает только то, что действительно прозвучало; пропущенное — с причиной
      if (!ctx || state !== 'running' || !pos) { skip('off'); return; }
      const quiet = ev.kind === 'erode' || ev.kind === 'fade';
      const key = ev.status === 'rejected' ? 'rejected' : quiet ? ev.kind : ev.system;
      if (muted) { skip('muted'); return; }
      if (quiet && (speed >= 4 || !rateOk(ev.kind))) { skip('rate'); return; }   // россыпь слоёв не должна стать стеной шума
      if (speed >= 16 && !quiet && ev.status === 'applied' && ev.effect.added + ev.effect.removed < 6) { skip('speed'); return; }
      if (voices >= MAX_VOICES) { skip('full'); return; }
      const dl = dist(pos);
      if (dl > MAX_DISTANCE) { skip('far'); return; }
      played[key] = (played[key] || 0) + 1;
      voice(ctx, ev, pos, dl);
    },
    diagnostics() {
      return { state: ctx ? ctx.state : state, muted, voices, played: { ...played }, skipped: { ...skipped }, bed: bed ? +bed.level.toFixed(3) : null };
    },
    // Каждое семейство через OfflineAudioContext: слушатель в нуле, источник в 8 м прямо впереди.
    async renderSelfTest() {
      const samples = {
        'mass-grow': { system: 'MASS', kind: 'say', utterance: 'grow:column:3', status: 'applied', effect: { added: 108, removed: 0 }, id: 1 },
        'mass-compact': { system: 'MASS', kind: 'say', utterance: 'compact:cluster:2', status: 'applied', effect: { added: 120, removed: 0 }, id: 2 },
        'mass-fragment': { system: 'MASS', kind: 'say', utterance: 'fragment:wall:3', status: 'applied', effect: { added: 0, removed: 60 }, id: 3 },
        'mass-dissolve': { system: 'MASS', kind: 'say', utterance: 'dissolve:cluster:2', status: 'applied', effect: { added: 0, removed: 400 }, id: 4 },
        'mass-erode': { system: 'MASS', kind: 'erode', utterance: 'erode:wall', status: 'applied', effect: { added: 0, removed: 22 }, id: 5 },
        'path-trace': { system: 'PATH', kind: 'say', utterance: 'trace:network:2', status: 'applied', effect: { added: 14, removed: 0 }, id: 6 },
        'path-connect': { system: 'PATH', kind: 'say', utterance: 'connect:bridge:2', status: 'applied', effect: { added: 20, removed: 0 }, id: 7 },
        'path-branch': { system: 'PATH', kind: 'say', utterance: 'branch:spur:3', status: 'applied', effect: { added: 24, removed: 0 }, id: 8 },
        'path-carve': { system: 'PATH', kind: 'say', utterance: 'carve:passage:3', status: 'applied', effect: { added: 0, removed: 24 }, id: 9 },
        'path-obstruction': { system: 'PATH', kind: 'say', utterance: 'trace:bypass:2', cls: 'obstruction', status: 'applied', effect: { added: 16, removed: 12 }, id: 10 },
        'path-erase': { system: 'PATH', kind: 'say', utterance: 'erase:route:2', status: 'applied', effect: { added: 0, removed: 18 }, id: 11 },
        'path-fade': { system: 'PATH', kind: 'fade', utterance: 'fade:spur', status: 'applied', effect: { added: 0, removed: 14 }, id: 12 },
        'human-place': { system: 'HUMAN', kind: 'place', utterance: 'place:block:2', status: 'applied', effect: { added: 81, removed: 0 }, id: 13 },
        rejected: { system: 'MASS', kind: 'say', utterance: 'grow:column:3', status: 'rejected', effect: { added: 0, removed: 0 }, id: 14 },
      };
      const measure = (buf) => {
        let sum = 0, peak = 0, n = 0;
        const d = buf.getChannelData(0);
        // спектральный центроид по 48 логарифмическим полосам 40 Гц–12 кГц (фильтры Гёрцеля):
        // им проверяется, что MASS и PATH различимы не только на слух
        let num = 0, den = 0;
        for (let k = 0; k < 48; k++) {
          const f = 40 * Math.pow(300, k / 47), w = (2 * Math.PI * f) / buf.sampleRate, c = 2 * Math.cos(w);
          let s0 = 0, s1 = 0, s2 = 0;
          for (let i = 0; i < d.length; i += 2) { s0 = d[i] + c * s1 - s2; s2 = s1; s1 = s0; }
          const power = (s1 * s1 + s2 * s2 - c * s1 * s2) / (d.length / 2);
          num += f * power; den += power;
        }
        for (let ch = 0; ch < buf.numberOfChannels; ch++) {
          const dd = buf.getChannelData(ch);
          n += dd.length;
          for (let i = 0; i < dd.length; i++) { sum += dd[i] * dd[i]; peak = Math.max(peak, Math.abs(dd[i])); }
        }
        return { rms: +Math.sqrt(sum / n).toFixed(4), peak: +peak.toFixed(4), seconds: buf.duration, centroid: den > 0 ? Math.round(num / den) : 0 };
      };
      const render = async (build) => {
        const c = new OfflineAudioContext(2, 44100 * 3.2, 44100);
        c.__out = c.createGain(); c.__out.gain.value = 0.85; c.__out.connect(c.destination);
        const l = c.listener;
        if (l.positionX) { l.positionX.value = 0; l.positionY.value = 1.7; l.positionZ.value = 0; l.forwardX.value = 0; l.forwardY.value = 0; l.forwardZ.value = -1; l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0; }
        else { l.setPosition(0, 1.7, 0); l.setOrientation(0, 0, -1, 0, 1, 0); }
        build(c);
        return measure(await c.startRendering());
      };
      const out = {};
      for (const [key, ev] of Object.entries(samples)) out[key] = await render((c) => { voice(c, ev, AHEAD, 8, { hrtf: false }); });
      out.bed = await render((c) => {
        const b = buildBedInto(c, c.__out), t = c.currentTime;
        b.g.gain.setValueAtTime(0.016 + 0.2 * 0.05, t); b.lp.frequency.setValueAtTime(120 + 0.2 * 900, t);
        b.ag.gain.setValueAtTime((100 / 500) * 0.02, t);
      });
      return out;
    },
  };
  return api;
}
