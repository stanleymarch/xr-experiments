// ШЛЕМ. Всё, что относится к сессии в гарнитуре: ходьба и поворот стиками, меню из пяти
// кнопок перед глазами (пятая — выход), луч с наведением и кликом. О мире оболочка не знает — только hooks.
//
// Уроки настоящих сессий (LANTERN // VOID, Quest 3), зашитые сюда:
//   • голова — это THREE-камера сцены (sceneEl.camera); сущность камеры в сессии обнулена;
//   • ничего не ставится по нулевой позе: «вход» фиксируется только после настоящего кадра позы;
//   • открытое меню не запирает стики;
//   • панель непрозрачна и рисуется поверх мира (renderOrder 1000, без проверки глубины);
//   • буквы не меньше 1.49° на дистанции панели; панель в 1,4 м, на 12° ниже уровня глаз.
import THREE from '../render/three.js';

const PANEL_W = 1.0, PANEL_H = 0.72, PANEL_DIST = 1.4, PANEL_BELOW = 12 * Math.PI / 180, MIN_Y = 0.6;
const CANVAS = 1024, PX = CANVAS / PANEL_W;         // пикселей на метр
const FONT = 64;                                     // ≈ 0.045 м высоты прописной = 1.84° на 1,4 м
const BUTTONS = 5, HEADER = 0.11, FOOTER = 0.07;   // восприятие, время, шаг, звук, выход; в подвале — подсказка управления и сид мира
// Скорость ходьбы — 2,4 м/с (решение автора, 05.12.2026: «нормальная, а не рекомендованная»; на 1,4 м/с
// «слишком медленно идём»). Рекомендация Meta без виньетки — не выше 1,4 м/с («walking pace»); выше 3 м/с
// она требует жёсткого ограничения поля зрения. Принудительной виньетки в опыте нет; 2,4 м/с — ниже
// порога 3 м/с: это быстрый шаг, доступные от края до края 104 м — за 43 с вместо 74 с.
const SPEED = 2.4;
// Прыжок — кнопка A правого контроллера и X левого: так прыгают в Meta Horizon Worlds и большинстве
// игр Quest. По правилам комфорта Meta вертикальное движение и падение — сильные триггеры: прыжок
// короткий и низкий, без разгона и свободного падения (вверх и вниз с постоянной скоростью — мгновенная
// смена скорости предпочтительнее плавной).
const JUMP_H = 0.3, JUMP_T = 0.36;                  // высота, м; время в воздухе, с → 1,67 м/с вверх и вниз
const BUTTON_H = (PANEL_H - HEADER - FOOTER - 0.03) / BUTTONS;

export function installXrShell(deps) {
  const { sceneEl, canStand, onEnter, onExit, onAction, state } = deps;
  const THREE_ = THREE;
  const rig = sceneEl.querySelector('#ws-rig');
  const cameraEl = sceneEl.querySelector('#ws-camera');
  const menuEl = sceneEl.querySelector('#ws-menu');
  const errors = [];
  const guard = (label, fn) => { try { return fn(); } catch (err) { if (errors.length < 20) errors.push(`${label}: ${err && err.message ? err.message : err}`); return null; } };

  // ── контроллеры и руки ──
  const mk = (id, hand, attrs) => {
    const e = document.createElement('a-entity');
    e.id = id;
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    rig.appendChild(e);
    return e;
  };
  const left = mk('ws-left', 'left', { 'laser-controls': 'hand: left', raycaster: 'objects: .ws-clickable; far: 5; showLine: false' });
  const right = mk('ws-right', 'right', { 'laser-controls': 'hand: right', raycaster: 'objects: .ws-clickable; far: 5; showLine: false' });
  // laser-controls при подключении контроллера сам включает лучу линию (showLine: true — и на
  // controllerconnected, и на controllermodelready): в шлеме у каждого контроллера появлялась вторая,
  // белая линия поверх нашего золотого луча. Собственная линия лазера гасится сразу после его обработчика.
  // Слушатели ставятся только после инициализации компонентов сущности (loaded): у только что созданной
  // сущности laser-controls инициализируется позже нашей записи — его обработчик оказывался в очереди
  // после нашего и включал линию уже после того, как мы её погасили (поймано синтетическим событием).
  for (const c of [left, right]) {
    const wire = () => {
      for (const name of ['controllerconnected', 'controllermodelready']) c.addEventListener(name, () => guard('laser line', () => c.setAttribute('raycaster', 'showLine', false)));
    };
    if (c.hasLoaded) wire(); else c.addEventListener('loaded', wire, { once: true });
  }
  const leftHand = mk('ws-left-hand', 'left', { 'hand-tracking-controls': 'hand: left; modelStyle: dots' });
  const rightHand = mk('ws-right-hand', 'right', { 'hand-tracking-controls': 'hand: right; modelStyle: dots' });
  // щипок руки = кнопка соответствующего контроллера
  for (const [hand, ctrl, evName] of [[rightHand, right, 'triggerdown'], [leftHand, left, 'ybuttondown']]) {
    hand.addEventListener('pinchstarted', () => ctrl.dispatchEvent(new CustomEvent(evName, { bubbles: true })));
  }

  // ── голова ──
  const headPosition = (out = new THREE_.Vector3()) => { sceneEl.camera.updateWorldMatrix(true, false); return sceneEl.camera.getWorldPosition(out); };
  const headForward = (out = new THREE_.Vector3()) => { sceneEl.camera.updateWorldMatrix(true, false); return sceneEl.camera.getWorldDirection(out); };
  let sessionActive = false, poseSeen = false, announced = false, frames = 0;
  // В THREE r184 `renderer.xr.isPresenting` — свойство-булево, не метод. Вызов `isPresenting()` бросал
  // каждый кадр, как только локальная поза головы близка к нулю (эмулятор, 3DoF): меню не открывалось.
  // Имитации сессии в headless нельзя ставить само свойство рендерера: с ним three рендерит через
  // XR-камеру, которой нет, и холст пустеет. Поэтому отладочный вход — отдельная подмена только для оболочки.
  let presentingOverride = null;
  const presenting = () => presentingOverride !== null ? presentingOverride : !!(sceneEl.renderer && sceneEl.renderer.xr && sceneEl.renderer.xr.isPresenting);
  // Сессия опыта — только настоящая, презентующая: у неё голова — гарнитура. A-Frame посылает enter-vr
  // и запасным путём (браузер сам выдал странице сессию при загрузке, а гарнитуру A-Frame не увидела):
  // там позы нет, и экранный интерфейс нельзя было бы спрятать. Если сессия началась раньше, чем
  // поставлена оболочка, её подхватывает кадр.
  function sessionStart() {
    if (sessionActive) return;
    sessionActive = true; poseSeen = false; announced = false; frames = 0;
  }
  // После «выйти» сессия закрывается не сразу: событие выхода уже пришло, а рендерер ещё презентует —
  // до события end самой сессии. Это не новая сессия: в таком окне (3 с) презентующий рендерер не подхватывается.
  let ignorePresentingUntil = 0;
  sceneEl.addEventListener('enter-vr', () => { ignorePresentingUntil = 0; if (presenting()) sessionStart(); });
  sceneEl.addEventListener('exit-vr', () => {
    if (!sessionActive) return;
    sessionActive = false; poseSeen = false; announced = false;
    ignorePresentingUntil = performance.now() + 3000;
    jumpT = -1;
    menu.close(); caption.hide(); stickLeft.active = false; stickRight.armed = true;
    guard('exit', () => onExit && onExit());
  });

  // ── меню ──
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PANEL_W * PX); canvas.height = Math.round(PANEL_H * PX);
  const ctx = canvas.getContext('2d');
  const texture = new THREE_.CanvasTexture(canvas);
  texture.colorSpace = THREE_.SRGBColorSpace;
  texture.anisotropy = 4;
  const panelMat = new THREE_.MeshBasicMaterial({ map: texture, transparent: true, opacity: 1, depthTest: false, depthWrite: false, toneMapped: false });
  const panel = new THREE_.Mesh(new THREE_.PlaneGeometry(PANEL_W, PANEL_H), panelMat);
  panel.renderOrder = 1000;
  panel.raycast = () => {};
  menuEl.object3D.add(panel);
  const buttons = [];   // { el, id, title, note, active, y0, y1 }
  for (let i = 0; i < BUTTONS; i++) {
    const y1 = PANEL_H / 2 - HEADER - i * BUTTON_H, y0 = y1 - BUTTON_H + 0.012;
    const cy = (y0 + y1) / 2;
    const el = document.createElement('a-entity');
    el.className = 'ws-clickable';
    el.setAttribute('geometry', `primitive: plane; width: ${PANEL_W - 0.06}; height: ${y1 - y0}`);
    el.setAttribute('material', 'transparent: true; opacity: 0; depthTest: false; depthWrite: false');
    el.setAttribute('data-ws-button', String(i));
    el.object3D.position.set(0, cy, 0.004);
    menuEl.appendChild(el);
    // Наведение и нажатие берём из raycaster.intersectedEls (как сам A-Frame под курсором):
    // события mouseenter/click даёт компонент cursor, который laser-controls ставит только
    // после controllerconnected — без него (headless, ранние кадры) их не будет вовсе.
    el.classList.add('ws-menu-button');
    buttons.push({ el, id: '', title: '', note: '', active: false, index: i });
  }
  let hovered = -1, open = false, lastYaw = 0, header = {};
  // setTitle({ seed }) — строка подвала справа; 56 px на 1 м с 1,4 м → прописная 1,6° (минимум Meta — 1,49°).
  // Отдельная строка, а не заголовок: название опыта (22 знака по 64 px) занимает ~0,8 м из 1,0 м — вместе не помещаются.
  const SEED_FONT = 56;
  function setTitle(note) { header = note || {}; draw(); }
  function draw() {
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b0e12';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(240,180,90,.55)'; ctx.lineWidth = 3;
    ctx.strokeRect(6, 6, w - 12, h - 12);
    ctx.fillStyle = '#f7d69e';
    ctx.font = `500 ${FONT}px Geologica, Arial, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(T().title, 36, HEADER * PX * 0.56);
    if (header.seed) {   // сид мира — в шлеме нет адресной строки; по этому числу мир открывается снова
      ctx.textAlign = 'right'; ctx.font = `500 ${SEED_FONT}px "JetBrains Mono", Consolas, monospace`; ctx.fillStyle = '#b9c2cb';
      ctx.fillText(header.seed, w - 36, h - FOOTER * PX * 0.5); ctx.textAlign = 'left';
    }
    if (header.hint) {   // управление: у опыта нет экранной подсказки — в шлеме её место здесь
      ctx.font = `500 ${SEED_FONT}px "JetBrains Mono", Consolas, monospace`; ctx.fillStyle = '#8f99a3';
      ctx.fillText(header.hint, 36, h - FOOTER * PX * 0.5, w - 420);
    }
    for (const b of buttons) {
      const top = h / 2 - y1Of(b) * PX, bh = (y1Of(b) - y0Of(b)) * PX;
      const hot = b.index === hovered;
      ctx.fillStyle = hot ? 'rgba(240,180,90,.28)' : b.active ? 'rgba(174,191,209,.13)' : 'rgba(255,255,255,.035)';
      ctx.fillRect(22, top + 4, w - 44, bh - 8);
      if (hot) { ctx.strokeStyle = '#f0b45a'; ctx.lineWidth = 3; ctx.strokeRect(22, top + 4, w - 44, bh - 8); }
      ctx.fillStyle = hot ? '#fff3dc' : '#edeff2';
      ctx.textAlign = 'left';
      ctx.fillText(b.title, 48, top + bh / 2);
      ctx.fillStyle = '#b9c2cb';
      ctx.textAlign = 'right';
      ctx.fillText(b.note, w - 48, top + bh / 2);
    }
    ctx.textAlign = 'left';
    texture.needsUpdate = true;
  }
  const y0Of = (b) => PANEL_H / 2 - HEADER - b.index * BUTTON_H - BUTTON_H + 0.012;
  const y1Of = (b) => PANEL_H / 2 - HEADER - b.index * BUTTON_H;
  const T = () => state().strings;
  function setHover(i) {
    if (i === hovered) return;
    hovered = i; draw();
    if (i >= 0) deps.audio.tick('hover');
  }
  function fire(i) {
    const b = buttons[i];
    if (!b || !b.id) return;
    deps.audio.tick('click');
    guard('action', () => onAction && onAction(b.id));
  }
  // Луч активен, только пока панель открыта: закрытым меню в воздух не нажмёшь.
  const aim = (yes) => { for (const c of [left, right]) { c.setAttribute('raycaster', 'enabled', yes); c.components.raycaster && (c.components.raycaster.enabled = yes); } };
  const menu = {
    open() { if (!sessionActive) return; open = true; menuEl.object3D.visible = true; hovered = -1; menu.refit(); draw(); aim(true); },
    close() { open = false; menuEl.object3D.visible = false; line.visible = false; aim(false); },
    toggle() { open ? menu.close() : menu.open(); },
    isOpen: () => open,
    setTitle,
    setButtons(list) {
      list.forEach((b, i) => Object.assign(buttons[i], { id: b.id, title: b.title, note: b.note, active: !!b.active }));
      if (open) draw();
    },
    // Панель ставится по настоящей голове: по горизонтали впереди, ниже уровня глаз, без крена.
    refit() {
      const head = headPosition(), f = headForward();
      let fx = f.x, fz = f.z;
      const len = Math.hypot(fx, fz);
      if (len < 1e-4) { fx = 0; fz = -1; } else { fx /= len; fz /= len; }
      const rigY = rig.object3D.position.y;
      const o = menuEl.object3D;
      o.position.set(head.x + fx * PANEL_DIST, Math.max(rigY + MIN_Y, head.y - PANEL_DIST * Math.tan(PANEL_BELOW)), head.z + fz * PANEL_DIST);
      o.lookAt(head.x, head.y, head.z);   // нормаль точно на глаза: наклон есть, крена нет
      lastYaw = Math.atan2(fx, fz);
      o.visible = open;
    },
    measure() {
      const head = headPosition(), o = menuEl.object3D;
      const c = o.getWorldPosition(new THREE_.Vector3());
      const rel = c.clone().sub(head);
      const deg = (r) => r * 180 / Math.PI;
      const angle = (p) => deg(Math.atan2(p.y - head.y, Math.hypot(p.x - head.x, p.z - head.z)));   // выше уровня глаз — положительный
      const corners = [[-PANEL_W / 2, PANEL_H / 2], [PANEL_W / 2, -PANEL_H / 2]].map(([x, y]) => o.localToWorld(new THREE_.Vector3(x, y, 0)));
      const e = new THREE_.Euler().setFromQuaternion(o.getWorldQuaternion(new THREE_.Quaternion()), 'YXZ');
      const normal = new THREE_.Vector3(0, 0, 1).applyQuaternion(o.getWorldQuaternion(new THREE_.Quaternion()));
      const capM = (FONT * 0.72) / PX;
      return {
        visible: o.visible, dist: +rel.length().toFixed(3), below: +deg(Math.atan2(-rel.y, Math.hypot(rel.x, rel.z))).toFixed(2),
        top: +angle(corners[0]).toFixed(2), bottom: +angle(corners[1]).toFixed(2), roll: +deg(e.z).toFixed(2),
        perpendicular: +Math.abs(normal.dot(head.clone().sub(c).normalize())).toFixed(4),
        menuY: +c.y.toFixed(3), headY: +head.y.toFixed(3), rigY: +rig.object3D.position.y.toFixed(3),
        letterDeg: +deg(2 * Math.atan(capM / 2 / rel.length())).toFixed(2), width: PANEL_W, height: PANEL_H,
        head: [+head.x.toFixed(3), +head.y.toFixed(3), +head.z.toFixed(3)],
      };
    },
  };
  menuEl.object3D.visible = false;
  aim(false);

  // ── луч ──
  const lineGeo = new THREE_.BufferGeometry().setFromPoints([new THREE_.Vector3(0, 0, 0), new THREE_.Vector3(0, 0, -3)]);
  const line = new THREE_.Line(lineGeo, new THREE_.LineBasicMaterial({ color: 0xf7d69e, transparent: true, opacity: 0.75, depthTest: false }));
  line.renderOrder = 1001; line.visible = false; line.raycast = () => {};
  right.object3D.add(line);

  // ── субтитры: что только что сказал мир — перед глазами, ниже линии взгляда ──
  // Та же карточка, что плашка в мире: кто говорит, по какому правилу Tracery, как #символ# становится
  // словом, что из этого вышло. В шлеме нет ни журнала, ни плашек на любом расстоянии — субтитр
  // держит угловой размер (1 м с 1,25 м) и не залезает на меню.
  const CAP_W = 1152, CAP_H = 296, CAP_DIST = 1.2, CAP_FONT = 56;   // 56 px на 1 м с 1,25 м → прописная 1,6° (минимум Meta — 1,49°)
  const CAP_DIST_0 = Math.hypot(CAP_DIST, CAP_DIST * 0.29);   // 1,25 м — расстояние до субтитра при закрытом меню
  const capCanvas = document.createElement('canvas'); capCanvas.width = CAP_W; capCanvas.height = CAP_H;
  const capCtx = capCanvas.getContext('2d');
  const capTex = new THREE_.CanvasTexture(capCanvas); capTex.colorSpace = THREE_.SRGBColorSpace; capTex.anisotropy = 4;
  const capMat = new THREE_.MeshBasicMaterial({ map: capTex, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false });
  const capMesh = new THREE_.Mesh(new THREE_.PlaneGeometry(1.0, CAP_H / CAP_W), capMat);
  capMesh.renderOrder = 999; capMesh.visible = false; capMesh.raycast = () => {};
  sceneEl.object3D.add(capMesh);
  let capCard = null, capLife = 0, capT = 0, capKey = '', capDrawn = -1;
  // сколько символов правила уже развернулось (0…n); последние 20 % времени — строка последствия
  const capDone = (t) => {
    const n = capCard ? capCard.tokens.filter((k) => k.sym).length : 0;
    return n ? Math.floor(Math.min(1, Math.max(0, (t / capCard.dur - 0.2) / 0.8)) * (n + 1)) : 1;
  };
  function capDraw() {
    const ctx = capCtx, w = CAP_W, h = CAP_H, c = capCard;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(9,12,17,0.8)';
    ctx.beginPath(); ctx.roundRect(6, 6, w - 12, h - 12, 18); ctx.fill();
    ctx.strokeStyle = c.color; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.roundRect(6, 6, w - 12, h - 12, 18); ctx.stroke();
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = `500 ${CAP_FONT}px Geologica, Arial, sans-serif`;
    ctx.fillStyle = c.color;
    ctx.fillText(c.title, 56, 60, w - 110);
    ctx.font = '500 78px "JetBrains Mono", Consolas, monospace';
    const done = capDone(capT);
    let x = 56, index = 0;
    for (const t of c.tokens) {
      const from = t.sym ? '#' + t.sym + '#' : t.text, to = t.text;
      const cw = Math.max(ctx.measureText(from).width, ctx.measureText(to).width) + (t.sym ? 56 : 0);
      const state = !t.sym ? 2 : index < done ? 2 : index === done ? 1 : 0;
      index++;
      ctx.fillStyle = state === 2 ? '#f4f6f8' : state === 1 ? '#ffd58a' : 'rgba(244,246,248,0.4)';
      ctx.fillText(state === 2 ? to : state === 1 ? from + '→' : from, x, 158, cw);
      x += cw;
    }
    if (capT >= c.dur) {
      ctx.font = `500 ${CAP_FONT}px Geologica, Arial, sans-serif`;
      ctx.fillStyle = '#c3ccd5';
      ctx.fillText(c.note, 56, 244, w - 110);
    }
    capTex.needsUpdate = true;
    capDrawn = capT;
  }
  const caption = {
    show(card) { if (!sessionActive) return; capCard = card; capT = 0; capLife = 3.8; capKey = ''; capDrawn = -1; capMesh.visible = true; },
    hide() { capLife = 0; capMesh.visible = false; },
    update(dt) {
      if (capLife <= 0 || !capCard) return;
      capLife -= dt; capT += dt;
      if (capLife <= 0) { capMesh.visible = false; return; }
      capMat.opacity = Math.min(1, capT / 0.15, capLife / 0.6);
      const head = headPosition(), f = headForward();
      let fx = f.x, fz = f.z;
      const len = Math.hypot(fx, fz) || 1; fx /= len; fz /= len;
      // по горизонтали — перед взглядом, с открытым меню — ниже его нижней кромки (26°); уходя дальше,
      // субтитр во столько же раз увеличивается: буквы держат угловой размер (в живом эмуляторе при
      // открытом меню было 1,39° — меньше минимума Meta)
      const capDrop = CAP_DIST * (open ? 0.7 : 0.29);
      capMesh.position.set(head.x + fx * CAP_DIST, head.y - capDrop, head.z + fz * CAP_DIST);
      capMesh.lookAt(head.x, head.y, head.z);
      capMesh.scale.setScalar(Math.hypot(CAP_DIST, capDrop) / CAP_DIST_0);
      const key = capDone(capT) + '|' + (capT >= capCard.dur);
      // перерисовка — это загрузка текстуры: не чаще 15 раз в секунду, иначе шаги разворачивания сливаются
      if (key !== capKey && (capT - capDrawn > 1 / 15 || capT >= capCard.dur)) { capKey = key; capDraw(); }
    },
    // для приёмки: где стоит субтитр, какого размера буквы, что на нём
    measure() {
      const head = headPosition(), c = capMesh.getWorldPosition(new THREE_.Vector3());
      const rel = c.clone().sub(head), deg = (r) => r * 180 / Math.PI;
      const capM = ((CAP_FONT * 0.72) / CAP_W) * capMesh.scale.x;   // высота прописной, м (панель 1 м = CAP_W px, умноженная на масштаб)
      return {
        visible: capMesh.visible, life: +capLife.toFixed(2), dist: +rel.length().toFixed(3), below: +deg(Math.atan2(-rel.y, Math.hypot(rel.x, rel.z))).toFixed(2),
        letterDeg: +deg(2 * Math.atan(capM / 2 / rel.length())).toFixed(2), title: capCard ? capCard.title : '', note: capCard ? capCard.note : '',
        done: capDone(capT), symbols: capCard ? capCard.tokens.filter((k) => k.sym).length : 0, tokens: capCard ? capCard.tokens.length : 0,
      };
    },
    card: () => capCard,
  };

  // ── ходьба, поворот и прыжок ──
  const stickLeft = { x: 0, y: 0, active: false }, stickRight = { x: 0, armed: true };
  let moving = false, lastSpeed = 0, yaw = 0;
  const dead = 0.15;
  left.addEventListener('thumbstickmoved', (e) => {
    stickLeft.x = e.detail.x; stickLeft.y = e.detail.y;
    stickLeft.active = Math.hypot(e.detail.x, e.detail.y) > dead;
  });
  right.addEventListener('thumbstickmoved', (e) => {
    stickRight.x = e.detail.x;
    if (!sessionActive) return;
    if (stickRight.armed && Math.abs(e.detail.x) > 0.7) {
      snapTurn(e.detail.x < 0 ? 1 : -1);
      stickRight.armed = false;
    } else if (!stickRight.armed && Math.abs(e.detail.x) < 0.35) stickRight.armed = true;
  });
  left.addEventListener('ybuttondown', () => { if (sessionActive) menu.toggle(); });
  right.addEventListener('bbuttondown', () => { if (sessionActive) { menu.close(); if (deps.onBack) deps.onBack(); } });
  // Триггер нажимает то, на что наведён луч: тот же источник, что и у наведения.
  right.addEventListener('triggerdown', () => { if (sessionActive && open && hovered >= 0) fire(hovered); });
  // Прыжок — кнопки A (правый контроллер) и X (левый); только стоя на поверхности и не в прыжке.
  let jumpT = -1, jumpY = 0, grounded = false;
  const startJump = () => { if (sessionActive && jumpT < 0 && grounded) { jumpT = 0; jumpY = rig.object3D.position.y; } };
  right.addEventListener('abuttondown', startJump);
  left.addEventListener('xbuttondown', startJump);
  // Поворот вокруг вертикали через голову: голова не смещается.
  function snapTurn(sign) {
    const head = headPosition(), rigO = rig.object3D;
    const a = sign * 30 * Math.PI / 180;
    const dx = rigO.position.x - head.x, dz = rigO.position.z - head.z;
    rigO.position.x = head.x + dx * Math.cos(a) - dz * Math.sin(a);
    rigO.position.z = head.z + dx * Math.sin(a) + dz * Math.cos(a);
    rigO.rotation.y += a;
  }
  const canGo = (x, z, y) => Math.abs(x) <= 52 && Math.abs(z) <= 52 && (canStand ? canStand(x, z, y) : true);
  // Пол под ногами в шлеме — та же функция, что в плоской прогулке: настил дорожки или земля.
  const floor = (x, z, y) => (deps.floorAt ? deps.floorAt(x, z, y) : 0);
  function locomotion(dt) {
    const p = rig.object3D.position;
    // Риг следует поверхности плавно: подъём и спуск по пандусу — без рывков горизонта;
    // исчез настил под ногами — так же плавно опускается на то, что ниже.
    // В прыжке след поверхности приостановлен: высоту ведёт дуга прыжка — треугольник, вверх и вниз
    // с постоянной скоростью (JUMP_H / (JUMP_T / 2)); приземление — в точку взлёта по высоте.
    let airborne = false;
    if (jumpT >= 0) {
      jumpT += dt;
      const k = Math.min(1, jumpT / JUMP_T);
      airborne = k < 1;
      p.y = jumpY + JUMP_H * (k < 0.5 ? 2 * k : 2 * (1 - k));
      if (!airborne) { jumpT = -1; p.y = jumpY; }
    } else {
      const rest = floor(p.x, p.z, p.y), dy = rest - p.y, v = 1.6 * dt;
      p.y += Math.abs(dy) <= v ? dy : Math.sign(dy) * v;
    }
    grounded = !airborne && Math.abs(floor(p.x, p.z, p.y) - p.y) < 0.05;
    if (!sessionActive || !stickLeft.active) { moving = false; lastSpeed = 0; return; }
    const f = headForward();
    const len = Math.hypot(f.x, f.z) || 1;
    const fx = f.x / len, fz = f.z / len, rx = -fz, rz = fx;   // вперёд и вправо по взгляду
    const speed = SPEED, mag = Math.min(1, Math.hypot(stickLeft.x, stickLeft.y));
    const mx = (fx * -stickLeft.y + rx * stickLeft.x) * speed * mag * dt, mz = (fz * -stickLeft.y + rz * stickLeft.x) * speed * mag * dt;
    // В прыжке доступность пола считается от высоты взлёта: прыжок не даёт новой дальности —
    // туда, куда нельзя сойти шагом (за поручнем, с уступа), нельзя и спрыгнуть.
    const fy = airborne ? jumpY : p.y;
    const go = (nx, nz) => {
      const fl = floor(nx, nz, fy);
      if (fy > 0.75 && fl < fy - 0.65) return false;   // настил выше пояса: ограждения не дают сойти
      return canGo(nx, nz, fl);
    };
    if (go(p.x + mx, p.z + mz)) { p.x += mx; p.z += mz; }
    else if (go(p.x + mx, p.z)) p.x += mx;
    else if (go(p.x, p.z + mz)) p.z += mz;
    moving = true; lastSpeed = Math.hypot(mx, mz) / Math.max(dt, 1e-4); yaw = Math.atan2(fx, fz);
  }

  // ── кадр ──
  function update(dt) {
    guard('tick', () => {
      if (presenting() && !sessionActive && performance.now() >= ignorePresentingUntil) sessionStart();   // сессия началась до установки оболочки
      if (!presenting() && ignorePresentingUntil) ignorePresentingUntil = 0;   // сессия закрылась — окно больше не нужно
      if (!sessionActive) return;
      frames++;
      // Позу даёт только камера сессии — её локальное положение относительно обнулённой сущности.
      // Мировая матрица на первом кадре ещё старая (плоский вид): по ней ничего не ставим.
      // Запас для 3DoF-гарнитур, где локальная поза близка к нулю: настоящая сессия и 12 кадров.
      const poseOk = sceneEl.camera.position.length() > 0.05 || (presenting() && frames > 12);
      if (!poseSeen && poseOk) {
        poseSeen = true;
        if (!announced) { announced = true; menu.open(); if (onEnter) onEnter(); }
      }
      locomotion(dt);
      // наведение: ближайшее пересечение луча — кнопка меню или ни что
      if (open) {
        const rc = right.components && right.components.raycaster;
        const els = rc && rc.intersectedEls;
        setHover(els && els.length ? buttons.findIndex((b) => b.el === els[0]) : -1);
      }
      line.visible = open;
      if (open) {
        const f = headForward();
        const away = Math.abs(((Math.atan2(f.x, f.z) - lastYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        if (away > 0.96) menu.refit();   // отвернулся больше чем на 55°
      }
      caption.update(dt);
    });
  }

  // ── отладочный доступ для тестов ──
  window.wsXr = {
    state: () => ({
      sessionActive, poseSeen, menuOpen: open, moving, speed: +lastSpeed.toFixed(3), speedLimit: SPEED, snapDeg: 30, yaw: +yaw.toFixed(3),
      head: headPosition(new THREE_.Vector3()).toArray().map((v) => +v.toFixed(3)),
      headForward: headForward(new THREE_.Vector3()).toArray().map((v) => +v.toFixed(3)),
      rig: rig.object3D.position.toArray().map((v) => +v.toFixed(3)),
      menu: menu.measure(), presentRendering: presenting(), caption: caption.measure(),
      airborne: jumpT >= 0, grounded,
    }),
    tickErrors: () => [...errors],
    captionCard: caption.card,
    // Имитация презентующей сессии для headless-проверок (настоящая читается у рендерера).
    simulatePresenting(yes) { presentingOverride = yes === null ? null : !!yes; },
    // Имена событий A-Frame: ybuttondown, bbuttondown, triggerdown… (именно их слушают контроллеры).
    // X и Y — левый контроллер, A и B — правый (как на Quest).
    pressButton(name) {
      const event = { trigger: 'triggerdown', y: 'ybuttondown', b: 'bbuttondown', grip: 'gripdown', x: 'xbuttondown', a: 'abuttondown' }[name];
      if (!event) return;
      (name === 'y' || name === 'x' ? left : right).dispatchEvent(new CustomEvent(event, { bubbles: true }));
    },
    releaseButton(name) { (name === 'y' ? left : right).dispatchEvent(new CustomEvent('triggerup', { bubbles: true })); },
    moveStick(hand, x, y) { (hand === 'left' ? left : right).dispatchEvent(new CustomEvent('thumbstickmoved', { detail: { x, y } })); },
    openMenu: (yes) => (yes ? menu.open() : menu.close()),
    refit: () => menu.refit(),
    fire: (i) => fire(i),
    buttons: () => buttons.map((b) => ({ id: b.id, title: b.title, note: b.note, active: b.active, center: b.el.object3D.getWorldPosition(new THREE_.Vector3()).toArray().map((v) => +v.toFixed(3)) })),
    title: () => ({ ...header }),   // что передано в строку подвала (сид мира)
    hover: () => hovered,
    entities: { rig, left, right, menuEl },
  };
  return { menu, caption, update, left, right };
}
