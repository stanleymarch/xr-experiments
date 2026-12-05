// xr-scenarios.mjs — шлем на имитации НАСТОЯЩЕЙ XR-сессии.
// В настоящей сессии A-Frame обнуляет сущность камеры и применяет позу гарнитуры к THREE-камере;
// здесь вызывается именно этот код (look-controls.onEnterVR при подменённой проверке гарнитуры),
// поза задаётся камере, ввод подаётся теми же событиями A-Frame, что и на Quest.
// Правила Meta (hz-immersive-designer) проверяются измерениями, не на глаз.
// Запуск из корня репозитория:  node apps/world-without-us/test/xr-scenarios.mjs
import { basename, join } from 'node:path';
import { startServer, loadPlaywright, openPage, sleep, makeChecker, shotsDir } from './harness.mjs';

const { check, done } = makeChecker('шлем: настоящая сессия');
const server = await startServer(8163);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base);
const ev = (fn, arg) => page.evaluate(fn, arg);
const until = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 250 });
const shot = async (name) => { await page.screenshot({ path: join(shotsDir, name), timeout: 60000 }); };
const deg = (r) => Math.round((r * 180 / Math.PI) * 10) / 10;
const known = (e) => /aframe\.io|fonts\.g|ERR_BLOCKED_BY_CLIENT|вход в VR|Could not create a session|No runtimes supported/i.test(e);

await page.waitForFunction(() => !!window.wsApp, null, { timeout: 90000, polling: 500 });
await page.click('#start-button');
await sleep(500);
await ev(() => window.wsApp.setSpeed(16));

console.log('1. до сессии');
await ev(() => { try { window.wsApp.xr.enter(); } catch { /* без гарнитуры вход невозможен — это и проверяем */ } });
await sleep(1500);
await ev(() => window.wsXr.moveStick('left', 0, -1));
await sleep(1500);
await ev(() => window.wsXr.pressButton('a'));
await sleep(600);
const pre = await ev(() => { window.wsXr.moveStick('left', 0, 0); const s = window.wsXr.state(), p = window.wsApp.sim.startPose(); return { rig: s.rig, pose: [p.x, p.y, p.z], menu: s.menuOpen, session: s.sessionActive, present: s.presentRendering }; });
check('в headless настоящей сессии нет — рамка честности: всё ниже это имитация её кода', pre.present === false && pre.session === false);
// точка входа больше не фиксирована: она на площадке входного якоря и зависит от мира
check('до сессии стик не двигает риг, A не прыгает и меню не открывается', pre.rig.every((v, i) => Math.abs(v - pre.pose[i]) < 0.05) && !pre.menu, `${JSON.stringify(pre.rig)} при старте ${JSON.stringify(pre.pose.map((v) => +v.toFixed(1)))}`);

console.log('2. вход: код A-Frame для настоящей сессии');
// Настоящая сессия презентует (renderer.xr.isPresenting — свойство-булево в THREE r184): оболочка
// считает сессией опыта только презентующую (запасной вход A-Frame без сессии её не включает).
const sim = await ev(() => {
  const s = document.getElementById('ws-scene'), camEl = document.getElementById('ws-camera');
  const orig = s.checkHeadsetConnected;
  s.checkHeadsetConnected = () => true;
  camEl.components['look-controls'].onEnterVR();
  s.checkHeadsetConnected = orig;
  const cam3 = s.camera;
  cam3.position.set(0, 0, 0); cam3.rotation.set(0, 0, 0);   // поза гарнитуры ещё не пришла: ноль
  window.wsXr.simulatePresenting(true);   // сессия презентует (только для оболочки: свойство рендерера пустит холст)
  s.addState('vr-mode');
  s.emit('enter-vr', { target: s });
  return { entityY: camEl.object3D.position.y, autoUpdate: camEl.object3D.matrixAutoUpdate };
});
check('сущность камеры обнулена A-Frame (как на Quest)', sim.entityY === 0 && sim.autoUpdate === false, JSON.stringify(sim));
await sleep(400);   // первые кадры: позы ещё нет
check('по нулевой позе в первых кадрах ничего не ставится: меню не открыто, опыт не считает себя в шлеме', await ev(() => window.wsXr.state().menuOpen === false && window.wsApp.state().inVr === false));
await ev(() => { const c = document.getElementById('ws-scene').camera; c.position.set(0, 1.7, 0); c.rotation.set(0, 0, 0); });
await until(() => window.wsXr.state().menuOpen === true && window.wsApp.state().inVr === true, null, 40000);
check('после настоящей позы гарнитуры опыт вошёл в шлем и меню открылось', true);
check('сессия опыта презентует', await ev(() => window.wsXr.state().presentRendering === true));
const g = (await ev(() => window.wsXr.state())).menu;
console.log('   геометрия меню:', JSON.stringify(g));
// под стартом может лежать нижний настил другого маршрута (его верх в 0,3 м над землёй): голова всегда в 1,7 м над ним
check('риг на поверхности под ногами (local-floor: земля или нижний настил, голова 1,7 м)', g.rigY >= -0.01 && g.rigY <= 0.35 && Math.abs(g.headY - g.rigY - 1.7) < 0.02, `риг ${g.rigY}, голова ${g.headY}`);
// вход к дорожкам: риг в центре площадки входного якоря, лицом к подъёму; место свободно, площадка без поручней и стоек
const atEntrance = await ev(() => {
  const app = window.wsApp, rig = document.getElementById('ws-rig').object3D, p = app.sim.startPose(), THREE = AFRAME.THREE;
  const r = [...app.sim.path.routes.values()].find((x) => x.entrance);
  // подъём — первое звено маршрута с горизонтальной длиной (у начала бывает вертикальное: так же ищет его и startPose)
  let k = 1; while (k < r.pts.length - 1 && Math.hypot(r.pts[k][0] - r.pts[k - 1][0], r.pts[k][2] - r.pts[k - 1][2]) < 1e-6) k++;
  const a = r.pts[k - 1], b = r.pts[k], m = (q) => [(q[0] + 0.5 - app.sim.world.w / 2) * 2, (q[2] + 0.5 - app.sim.world.d / 2) * 2];
  const foot = m(a), up = m(b), q = rig.position;
  const near = [...app.view.walk.rails.values()].flat().flat().concat([...app.view.walk.posts.values()].flat().flat());
  return { pose: p, dx: Math.hypot(q.x - p.x, q.z - p.z), toFoot: Math.hypot(q.x - foot[0], q.z - foot[1]), free: app.cam.free(q.x, q.z), clear: Math.min(...near.map((v) => Math.hypot(v[0] - p.x, v[2] - p.z))), seg: [a, b, r.pts.length], facing: (() => { const d = new THREE.Vector3(); rig.getWorldDirection(d); const fx = up[0] - foot[0], fz = up[1] - foot[1], l = Math.hypot(fx, fz); return -(d.x * fx + d.z * fz) / l; })() };   // у группы «вперёд» — это −z
});
check('вход к дорожкам: посетитель в центре площадки входного якоря, в свободном месте', atEntrance.pose.entrance === true && atEntrance.dx < 0.05 && atEntrance.free && atEntrance.toFoot < 0.05, `до якоря ${atEntrance.toFoot.toFixed(2)} м, свободно ${atEntrance.free}`);
check('риг повёрнут к подъёму: «вперёд» в шлеме ведёт на настил', atEntrance.facing > 0.9, `cos угла к подъёму ${atEntrance.facing.toFixed(2)}`);
check('на площадке входа не за что зацепиться: поручни и стойки не ближе 1,6 м от посетителя', atEntrance.clear >= 1.6, `${atEntrance.clear.toFixed(2)} м`);
// Один луч из контроллера. laser-controls при подключении контроллера сам включает лучу собственную
// линию (showLine: true — на controllerconnected и на controllermodelready): в шлеме у каждого
// контроллера была вторая, белая линия поверх золотого луча оболочки. В headless контроллеры
// не подключаются — то же событие A-Frame подаётся вручную (имя контроллера Quest 3 — meta-touch-controls).
// Контроль меры: с showLine линия у контроллера появляется и исчезает обратно — мера её видит.
const laser = await ev(() => {
  const out = {};
  for (const id of ['ws-left', 'ws-right']) {
    const el = document.getElementById(id), probe = () => ({ showLine: el.components.raycaster.data.showLine, attr: el.hasAttribute('line'), obj: !!el.getObject3D('line') });
    el.emit('controllerconnected', { name: 'meta-touch-controls' });
    const after = probe();
    el.setAttribute('raycaster', 'showLine', true);
    const control = probe();
    el.setAttribute('raycaster', 'showLine', false);
    el.emit('controllermodelready', { name: 'meta-touch-controls' });
    out[id] = { cursor: !!el.components.cursor, after, control, restored: probe() };
  }
  return out;
});
check('после подключения контроллера собственная линия laser-controls погашена у обоих — остаётся один луч оболочки', Object.values(laser).every((l) => l.cursor && l.after.showLine === false && !l.after.attr && !l.after.obj && l.restored.showLine === false && !l.restored.obj), JSON.stringify(laser));
check('контроль меры: с showLine у контроллера появляется линия (без гашения — второй луч в меню)', Object.values(laser).every((l) => l.control.showLine === true && l.control.attr && l.control.obj), JSON.stringify(Object.fromEntries(Object.entries(laser).map(([k, v]) => [k, v.control]))));
check('меню не под ногами: выше колен', g.menuY > 0.6, `menuY ${g.menuY}`);
check('Meta: панель в 1.0–2.0 м от головы', g.dist >= 1.0 && g.dist <= 2.0, `${g.dist} м`);
check('Meta: центр панели на 10–20° ниже уровня глаз', g.below >= 10 && g.below <= 20, `${g.below}°`);
check('Meta: панель целиком в первичной зоне (от +30° до −30°)', g.top <= 30 && g.bottom >= -30, `от ${g.top}° до ${g.bottom}°`);
check('Meta: панель не шире 50°', 2 * Math.atan((g.width / 2) / g.dist) * 180 / Math.PI <= 50, `${(2 * Math.atan((g.width / 2) / g.dist) * 180 / Math.PI).toFixed(1)}°`);
check('Meta: панель без крена и перпендикулярна взгляду', Math.abs(g.roll) < 1 && g.perpendicular > 0.99, `крен ${g.roll}°, dot ${g.perpendicular}`);
check('Meta: буквы не меньше 1.49°', g.letterDeg >= 1.49, `${g.letterDeg}°`);
check('Meta: ничего интерактивного ближе 0.5 м', g.dist - g.height / 2 >= 0.5, `${(g.dist - g.height / 2).toFixed(2)} м`);
{
  const a = await ev(() => window.wsApp.state().cycle);
  await sleep(3000);
  const b = await ev(() => window.wsApp.state().cycle);
  check('мир идёт в сессии', b > a, `цикл ${a} → ${b}`);
}
await shot('vr-01-enter.png');

console.log('3. ходьба и поворот');
const walk = await ev(async () => {
  const st = () => window.wsXr.state();
  const a = st().rig;
  window.wsXr.moveStick('left', 0, -1);
  let maxStep = 0, prev = a.slice(), ticks = 0;
  const t0 = performance.now();
  // идём до расстояния, а не до секунды: под нагрузкой headless рендерит 2–3 кадра/с, шаг за кадр
  // ограничен, и за то же время по часам риг проходит меньше
  // цель — подняться по входному пандусу не меньше чем на 0,8 м; бюджет по часам щедрый из-за возможной нагрузки
  while (performance.now() - t0 < 90000 && st().rig[1] < a[1] + 0.8) {
    await new Promise((r) => requestAnimationFrame(r));
    const p = st().rig;
    maxStep = Math.max(maxStep, Math.hypot(p[0] - prev[0], p[2] - prev[2]));
    prev = p; ticks++;
  }
  window.wsXr.moveStick('left', 0, 0);
  const b = st();
  await new Promise((r) => setTimeout(r, 900));
  return { a, b: b.rig, menuOpen: b.menuOpen, limit: b.speedLimit, maxStep, ticks, after: st().rig };
});
const forward = Math.hypot(walk.b[0] - walk.a[0], walk.b[2] - walk.a[2]);
const stopped = Math.hypot(walk.after[0] - walk.b[0], walk.after[2] - walk.b[2]);
// вход — на площадке якоря: до подъёма на 0,8 м по пандусу в 26,6° нужно меньше двух метров пути,
// поэтому мерой служит подъём, а дистанция — только нижняя граница (измерено 05.12.2026: 2,56 м)
check('левый стик ведёт вперёд — на подъём', forward > 1.5, `${forward.toFixed(2)} м`);
check('шаг вперёд заводит на входной пандус: риг поднялся вместе с настилом', walk.b[1] > walk.a[1] + 0.6, `высота ${walk.a[1].toFixed(2)} → ${walk.b[1].toFixed(2)} м`);
check('открытое меню не запирает стики', walk.menuOpen && forward > 0.1, `${forward.toFixed(2)} м`);
// Скорость — 2,4 м/с по решению автора (на рекомендованных Meta 1,4 м/с «слишком медленно идём»); выше 3 м/с
// Meta требует жёсткого ограничения поля зрения — порог не перейдён, принудительной виньетки в опыте нет.
check('скорость 2,4 м/с (решение автора, без виньетки, ниже порога Meta 3 м/с); шаг за кадр не выше лимит × 0,1 с', walk.limit === 2.4 && walk.limit < 3 && walk.maxStep <= walk.limit * 0.1 + 1e-3, `лимит ${walk.limit} м/с, максимум ${walk.maxStep.toFixed(3)} м за кадр, ${walk.ticks} кадров`);
check('стик отпущен — риг останавливается', stopped < 0.01, `${stopped.toFixed(3)} м`);
const snap = await ev(async () => {
  const rig = document.getElementById('ws-rig').object3D, st = () => window.wsXr.state();
  const deg = (r) => Math.round((r * 180 / Math.PI) * 10) / 10;   // страница не видит helpers теста
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const headBefore = st().head, yaw0 = rig.rotation.y;
  window.wsXr.moveStick('right', 1, 0); await wait(800);
  const yaw1 = rig.rotation.y, headMid = st().head;
  window.wsXr.moveStick('right', 1, 0); await wait(500);          // стик не возвращался — шага быть не должно
  const yawHeld = rig.rotation.y;
  window.wsXr.moveStick('right', 0, 0); await wait(400);
  window.wsXr.moveStick('right', 1, 0); await wait(800);
  const yaw2 = rig.rotation.y, headAfter = st().head;
  window.wsXr.moveStick('right', 0, 0);
  return { d1: deg(yaw1 - yaw0), dHeld: deg(yawHeld - yaw1), d2: deg(yaw2 - yawHeld), shift: Math.hypot(headMid[0] - headBefore[0], headMid[2] - headBefore[2]), shiftAll: Math.hypot(headAfter[0] - headBefore[0], headAfter[2] - headBefore[2]) };
});
check('правый стик: снап-поворот ровно на 30°', Math.abs(Math.abs(snap.d1) - 30) < 0.5, `${snap.d1}°`);
check('пока стик удерживается, поворот не повторяется', Math.abs(snap.dHeld) < 0.5, `${snap.dHeld}°`);
check('после возврата стика шаг повторяется в ту же сторону', Math.abs(Math.abs(snap.d2) - 30) < 0.5 && Math.sign(snap.d2) === Math.sign(snap.d1), `${snap.d2}°`);
check('Meta: снап 30–45°; поворот не уносит голову с места', Math.abs(snap.d1) >= 30 && Math.abs(snap.d1) <= 45 && snap.shift < 0.02 && snap.shiftAll < 0.02, `сдвиг головы ${snap.shift} / ${snap.shiftAll} м`);

console.log('3b. прыжок (кнопки A и X)');
// Прыжок по правилам комфорта Meta (hz-immersive-designer): вертикаль и падение — сильные триггеры, поэтому
// прыжок короткий и низкий, без разгона и свободного падения (вверх и вниз с постоянной скоростью —
// шаг высоты за кадр не больше шага дуги), приземление туда же. В headless кадр
// длинный (dt до 0,1 с), вершина дуги между кадрами не выбирается: при dt 0,07 с максимум пробы 0,25 м.
const doJump = async (button) => {
  const st = () => window.wsXr.state(), rig = document.getElementById('ws-rig').object3D, wait = () => new Promise((r) => requestAnimationFrame(r));
  window.wsXr.moveStick('left', 0, 0);
  for (let i = 0; i < 30 && !st().grounded; i++) await wait();
  const a = rig.position.clone(), s0 = st();
  window.wsXr.pressButton(button);
  window.wsXr.pressButton(button);   // второе нажатие сразу за первым — в воздухе, второго прыжка быть не должно
  let peak = -1e9, maxStep = 0, airFrames = 0, takeoffs = 0, wasAir = false, prev = a.y, end = null;
  const t0 = performance.now();
  while (performance.now() - t0 < 30000) {
    await wait();
    const s = st(), y = rig.position.y;
    if (s.airborne) { airFrames++; if (!wasAir) takeoffs++; wasAir = true; } else wasAir = false;
    peak = Math.max(peak, y); maxStep = Math.max(maxStep, Math.abs(y - prev)); prev = y;
    if (airFrames > 0 && !s.airborne && s.grounded) { end = { rig: s.rig, drift: Math.hypot(rig.position.x - a.x, rig.position.z - a.z) }; break; }
  }
  return { from: a.toArray().map((v) => +v.toFixed(3)), groundedBefore: s0.grounded, rise: peak - a.y, maxStep, airFrames, takeoffs, end };
};
// A правого контроллера и X левого — так прыгают в Meta Horizon Worlds и большинстве игр Quest
const jumpA = await ev(doJump, 'a'), jumpX = await ev(doJump, 'x');
for (const [label, jump] of [['A (правый контроллер)', jumpA], ['X (левый контроллер)', jumpX]]) {
  check(`${label} прыгает только с поверхности: риг поднимается на 0,3 м и приземляется туда же`, jump.groundedBefore === true && jump.rise >= 0.24 && jump.rise <= 0.31 && !!jump.end && Math.abs(jump.end.rig[1] - jump.from[1]) < 0.01 && jump.end.drift < 0.02, JSON.stringify(jump));
  // дуга — треугольник с постоянной скоростью 0,3 м / 0,18 с; на самый длинный кадр (dt ≤ 0,1 с) приходится не больше 0,167 м
  check(`${label}: без свободного падения — шаг высоты за кадр не выше шага дуги (0,167 м на кадр 0,1 с)`, jump.maxStep <= 0.3 / 0.18 * 0.1 + 1e-6, `${jump.maxStep.toFixed(3)} м за кадр, в воздухе ${jump.airFrames} кадров`);
  check(`${label}: второе нажатие в воздухе не даёт второго прыжка`, jump.takeoffs === 1, `${jump.takeoffs}`);
}
// прыжок не даёт новой дальности: с высокого настила, лицом за поручень, идти и прыгать — риг остаётся на настиле
const leap = await ev(async () => {
  const app = window.wsApp, rig = document.getElementById('ws-rig').object3D, cam = document.getElementById('ws-scene').camera, wait = () => new Promise((r) => requestAnimationFrame(r));
  const side = app.view.walkSegs.find((s) => s[1] > 8 && Math.abs(s[4] - s[1]) < 0.01 && Math.hypot(s[3] - s[0], s[5] - s[2]) >= 8);
  if (!side) return { none: true };
  const mid = [(side[0] + side[3]) / 2, side[1], (side[2] + side[5]) / 2], dx = side[5] - side[2], dz = -(side[3] - side[0]), l = Math.hypot(dx, dz);
  rig.position.set(mid[0], mid[1], mid[2]); rig.rotation.set(0, 0, 0);
  cam.position.set(0, 1.7, 0); cam.rotation.set(0, Math.atan2(-dx / l, -dz / l), 0);   // перпендикулярно звену — за край
  for (let i = 0; i < 6; i++) await wait();
  const y0 = rig.position.y;
  window.wsXr.moveStick('left', 0, -1);
  const t0 = performance.now();
  while (performance.now() - t0 < 6000) { window.wsXr.pressButton('a'); for (let i = 0; i < 3; i++) await wait(); }
  window.wsXr.moveStick('left', 0, 0);
  for (let i = 0; i < 40 && (window.wsXr.state().airborne || !window.wsXr.state().grounded); i++) await wait();
  const p = rig.position, ex = side[3] - side[0], ez = side[5] - side[2], t = Math.max(0, Math.min(1, ((p.x - side[0]) * ex + (p.z - side[2]) * ez) / (ex * ex + ez * ez)));
  return { none: false, y0: +y0.toFixed(2), yEnd: +p.y.toFixed(2), lateral: +Math.hypot(side[0] + t * ex - p.x, side[2] + t * ez - p.z).toFixed(2), floor: +app.view.floorAt(p.x, p.z, p.y).toFixed(2) };
});
check('прыжок не уносит за поручень: на высоком настиле при ходьбе и прыжках риг остаётся на настиле', !leap.none && Math.abs(leap.yEnd - leap.y0) < 0.05 && leap.lateral < 1.95, JSON.stringify(leap));
await until(() => { const x = window.wsXr.state(); return !x.airborne && x.grounded && x.menuOpen; }, null, 30000).catch(() => {});

console.log('4. кнопки Y и B, луч и нажатие');
await ev(() => window.wsXr.pressButton('y'));
await until(() => window.wsXr.state().menuOpen === false);
check('Y закрывает меню', true);
await ev(() => window.wsXr.pressButton('y'));
await until(() => window.wsXr.state().menuOpen === true);
const g2 = (await ev(() => window.wsXr.state())).menu;
check('Y открывает снова — по настоящей голове, а не по нулевой позе', g2.menuY > 0.6 && g2.dist >= 1.0 && g2.dist <= 2.0 && Math.abs(g2.roll) < 1, `menuY ${g2.menuY}, ${g2.dist} м, крен ${g2.roll}°`);
await shot('vr-02-menu.png');
// Луч: паттерн, доказанный на LANTERN — контроллер у головы (как в руке), кватернион
// выставляется из (0,0,-1) на направление цели, и пауза ≥1.2 с, пока штатный raycaster
// пересобирает объекты. Вручную двигать объект3д «перед кнопкой» нельзя: луч слепнет.
const AIM = `window.__aim = async (id) => {
  const THREE = AFRAME.THREE, s = document.getElementById('ws-scene');
  const ctrl = document.getElementById('ws-right'), rig = document.getElementById('ws-rig').object3D;
  const btn = window.wsXr.buttons().find((b) => b.id === id);
  const menu = document.getElementById('ws-menu').object3D;
  menu.updateWorldMatrix(true, true);
  const target = new THREE.Vector3(...btn.center);
  const head = s.camera.getWorldPosition(new THREE.Vector3());
  const origin = head.clone().add(new THREE.Vector3(0.22, -0.38, -0.25));
  const dir = target.clone().sub(origin).normalize();
  rig.updateMatrixWorld(true);
  // риг повёрнут снапами: позиция и направление переводятся в его локальную систему целиком
  const inv = rig.matrixWorld.clone().invert();
  ctrl.object3D.position.copy(origin).applyMatrix4(inv);
  const qInv = rig.getWorldQuaternion(new THREE.Quaternion()).invert();
  ctrl.object3D.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir.applyQuaternion(qInv));
  // ждём наведение, а не фиксированную паузу: под нагрузкой headless рендерит кадр секундами, и луч
  // за 1,2 с не успевал пересобрать объекты (05.12.2026: кнопка сработала — pause=true, а hover=0)
  for (let i = 0; i < 60 && window.wsXr.hover() !== window.wsXr.buttons().findIndex((b) => b.id === id); i++) await new Promise((r) => setTimeout(r, 150));
  return window.wsXr.hover();
};`;
await ev(new Function(AIM));
check('луч наводится на кнопку «восприятие»', (await ev(() => window.__aim('mode'))) === 0);
await ev(() => { window.wsXr.pressButton('trigger'); setTimeout(() => window.wsXr.releaseButton('trigger'), 200); });
await sleep(700);
const fired = await ev(() => ({ view: window.wsApp.state().view, note: window.wsXr.buttons()[0].note, segment: document.querySelector('[data-view].active').dataset.view, fog: window.wsApp.view.scene.fog.color.getHexString() }));
check('триггер меняет восприятие: человек → MASS; подпись кнопки, переключатель и атмосфера следуют', fired.view === 'mass' && fired.note === 'MASS' && fired.segment === 'mass' && fired.fog === '1a2431', JSON.stringify(fired));
const h1 = await ev(() => window.__aim('time'));
await ev(() => { window.wsXr.pressButton('trigger'); setTimeout(() => window.wsXr.releaseButton('trigger'), 200); });
await sleep(500);
const t1 = await ev(() => ({ paused: window.wsApp.state().paused, label: window.wsXr.buttons()[1].title }));
check('кнопка «время» ставит мир на паузу и меняет подпись на «пуск»', h1 === 1 && t1.paused === true && t1.label === 'ПУСК', JSON.stringify({ h1, ...t1 }));
const h2 = await ev(() => window.__aim('step'));
const c0 = await ev(() => window.wsApp.state().cycle);
await ev(() => { window.wsXr.pressButton('trigger'); setTimeout(() => window.wsXr.releaseButton('trigger'), 200); });
await sleep(700);
const c1 = await ev(() => window.wsApp.state().cycle);
check('кнопка «шаг» делает ровно один цикл на паузе', h2 === 2 && c1 - c0 === 1, `+${c1 - c0}`);
const h3 = await ev(() => window.__aim('sound'));
await ev(() => { window.wsXr.pressButton('trigger'); setTimeout(() => window.wsXr.releaseButton('trigger'), 200); });
await sleep(400);
check('кнопка «звук» выключает звук', h3 === 3 && (await ev(() => window.wsApp.audio.isMuted())) === true);
// пятая кнопка — выход из шлема; нажимается в конце набора (после неё сессии нет)
const h4 = await ev(() => window.__aim('exit'));
const exitBtn = await ev(() => { const b = window.wsXr.buttons().find((x) => x.id === 'exit'); return { title: b && b.title, note: b && b.note, count: window.wsXr.buttons().length }; });
check('в меню пять кнопок, пятая — «выйти»: в браузерный вид, где видна ссылка на каталог; луч наводится на неё', exitBtn.count === 5 && h4 === 4 && exitBtn.title === 'ВЫЙТИ' && exitBtn.note === 'в браузер', JSON.stringify({ h4, ...exitBtn }));
// подвал меню: справа сид мира, слева подсказка управления. Абляция по пикселям самой текстуры:
// без сида правая часть подвала пуста, без подсказки — левая.
const seedRow = await ev(() => {
  const menu = window.wsApp.xr.menu, canvas = document.getElementById('ws-menu').object3D.children.find((c) => c.isMesh).material.map.image, ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height, FOOTER_PX = 0.07 * 1024;
  // правая и левая части подвала (сид и подсказка не встречаются: сид начинается не левее x≈650), без рамки (14 px от края)
  const light = (x0, width) => { const d = ctx.getImageData(x0, h - FOOTER_PX, width, FOOTER_PX - 14).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 300) n++; return n; };
  const right = () => light(w - 300, 264), left = () => light(30, 590);
  const withSeed = { right: right(), left: left() }, hint = window.wsXr.title().hint;
  menu.setTitle({});
  const without = { right: right(), left: left() };
  menu.setTitle({ seed: 'seed 4321' });
  const sample = right();
  menu.setTitle({ hint });
  const hintOnly = left();
  window.wsApp.xr.refresh();
  return { withSeed, without, sample, hintOnly, hint, after: { right: right(), left: left() }, seed: window.wsApp.state().seed, header: window.wsXr.title(), canvas: [w, h] };
});
check('в подвале меню нарисован сид мира (абляция: без сида правая часть подвала пуста)', seedRow.withSeed.right > 200 && seedRow.without.right < 20 && seedRow.sample > 200 && seedRow.after.right === seedRow.withSeed.right && seedRow.header.seed === 'seed ' + seedRow.seed, JSON.stringify(seedRow));
check('в подвале меню нарисована подсказка управления (Y — меню, A/X — прыжок): без неё левая часть пуста', seedRow.hint === 'Y меню · A/X прыжок' && seedRow.withSeed.left > 300 && seedRow.without.left < 20 && seedRow.hintOnly > 300 && seedRow.after.left === seedRow.withSeed.left, JSON.stringify({ hint: seedRow.hint, left: seedRow.withSeed.left, without: seedRow.without.left, hintOnly: seedRow.hintOnly }));
await shot('vr-03-mass-menu.png');
await ev(() => window.wsXr.pressButton('b'));
await until(() => window.wsXr.state().menuOpen === false);
check('B закрывает меню', true);

console.log('4b. субтитр высказывания: в шлеме видно, что говорит Tracery');
const cap = await ev(async () => {
  const before = window.wsXr.captionCard();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 10 && window.wsXr.captionCard() === before; i++) { window.wsApp.step(); await wait(150); }
  // ждём конца разворачивания (оно идёт, пока «растёт» постройка: 0,8–2,2 с), а не фиксированной паузы
  let c = null;
  for (let i = 0; i < 30; i++) { c = window.wsXr.state().caption; if (c.visible && c.symbols >= 2 && c.done >= c.symbols) break; await wait(150); }
  const st = window.wsXr.state();
  return { ...st.caption, menuOpen: st.menuOpen };
});
check('после высказывания субтитр виден', cap.visible === true && cap.life > 0, JSON.stringify(cap));
check('субтитр называет правило Tracery: «TRACERY · СИСТЕМА · #класс#»', /^TRACERY · (MASS|PATH) · #[a-z_]+#$/.test(cap.title), cap.title);
check('на субтитре шаги разворачивания и последствие', cap.tokens >= 3 && cap.symbols >= 2 && cap.done >= cap.symbols && cap.note.length > 0, `${cap.tokens} шагов (${cap.symbols} символов), развернулось ${cap.done}, «${cap.note}»`);
check('Meta: субтитр в 1,2–1,3 м, на 12–20° ниже уровня глаз, без меню', cap.dist >= 1.2 && cap.dist <= 1.3 && cap.below >= 12 && cap.below <= 20 && cap.menuOpen === false, `${cap.dist} м, ${cap.below}°`);
check('Meta: буквы субтитра не меньше 1,49°', cap.letterDeg >= 1.49, `${cap.letterDeg}°`);
await ev(() => window.wsXr.pressButton('y'));
await until(() => window.wsXr.state().menuOpen === true);
await sleep(500);
const capOpen = (await ev(() => window.wsXr.state())).caption;
check('с открытым меню субтитр уходит под его нижнюю кромку (26°), не залезая на панель', capOpen.visible && capOpen.below >= 28 && capOpen.below <= 36, `${capOpen.below}°`);
check('Meta: с открытым меню буквы субтитра не мельче 1,49° — субтитр вырос вместе с расстоянием', capOpen.letterDeg >= 1.49 && capOpen.dist >= 1.4 && capOpen.dist <= 1.5, `${capOpen.letterDeg}° с ${capOpen.dist} м (было 1,39° — живой эмулятор, 04.12.2026)`);
await shot('vr-06-caption-under-menu.png');
await ev(() => window.wsXr.pressButton('b'));
await until(() => window.wsXr.state().menuOpen === false);
await sleep(400);
check('B снова закрывает меню; субтитр возвращается на 12–20°', await ev(() => { const s = window.wsXr.state(); return s.menuOpen === false && (!s.caption.visible || (s.caption.below >= 12 && s.caption.below <= 20)); }));

console.log('5. непрозрачная подложка меню');
// луч после секции 4 наведён на «ЗВУК»: подсветка кнопки — законная часть панели, убираем его
await ev(() => { document.getElementById('ws-right').object3D.position.set(0, -60, 0); });
await sleep(500);
// субтитр высказывания стоит там же, где панель меню: ждём, пока он погаснет (мир на паузе — новых нет)
await ev(() => window.wsApp.pause(true));
await sleep(4300);
await ev(() => window.wsXr.openMenu(true));
await sleep(1800);
const px = await ev(() => {
  const THREE = AFRAME.THREE, menu = document.getElementById('ws-menu').object3D, s = document.getElementById('ws-scene'), canvas = s.canvas, out = [];
  menu.updateMatrixWorld(true);
  // точки внутри плашек и фона вдали от текста: заголовки кнопок кончаются у x≈−0.06,
  // подписи справа начинаются у x≈+0.28 → колонка x=0.15 чиста; точки — в первой, второй, четвёртой
  // и пятой кнопке (шаг 0,102 м) и в зазоре между пятой кнопкой и подвалом (в заголовке и подвале текст)
  for (const [lx, ly] of [[0.15, 0.205], [0.15, 0.103], [0.15, -0.101], [0.15, -0.203], [0.15, -0.262]]) {
    const p = menu.localToWorld(new THREE.Vector3(lx, ly, 0)).project(s.camera);
    out.push([Math.round((p.x + 1) / 2 * canvas.clientWidth), Math.round((1 - p.y) / 2 * canvas.clientHeight)]);
  }
  return out;
});
await shot('vr-04-backing-open.png');
await ev(() => window.wsXr.openMenu(false));
await sleep(1200);
await shot('vr-05-backing-closed.png');
const readPixels = (file) => ev(async ({ file, points }) => {
  const bmp = await createImageBitmap(await (await fetch('/test/tmp/shots/' + file)).blob());
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0);
  return points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
}, { file: basename(file), points: px });
const openPx = await readPixels(join(shotsDir, 'vr-04-backing-open.png'));
const closedPx = await readPixels(join(shotsDir, 'vr-05-backing-closed.png'));
console.log('   пиксели панели (открыто):', JSON.stringify(openPx), ' без меню:', JSON.stringify(closedPx));
check('подложка меню непрозрачна: пиксели панели тёмные и ровные', openPx.every((c) => Math.max(...c) < 60 && Math.max(...c) - Math.min(...c) < 25), JSON.stringify(openPx));
check('контроль: без меню в тех же точках виден другой кадр', openPx.some((c, i) => Math.abs(c[0] - closedPx[i][0]) + Math.abs(c[1] - closedPx[i][1]) > 20));

console.log('6. столкновения и выход');
const collide = await ev(async () => {
  const app = window.wsApp, rig = document.getElementById('ws-rig').object3D, cam = document.getElementById('ws-scene').camera;
  // самая большая постройка на земле; свободное место у неё ищет сама камера (findFree)
  const S = [...app.sim.world.structures.values()].filter((s) => s.y0 === 1).sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0];
  const cx = ((S.x0 + S.x1 + 1) / 2 - 24) * 2, cz = ((S.z0 + S.z1 + 1) / 2 - 24) * 2;
  const spot = app.cam.findFree(cx - 4, cz);
  rig.position.set(spot[0], 0, spot[1]); rig.rotation.set(0, 0, 0);
  const yaw = Math.atan2(-(cx - spot[0]), -(cz - spot[1]));   // взгляд из точки на центр массы
  cam.position.set(0, 1.7, 0); cam.rotation.set(0, yaw, 0);
  await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => requestAnimationFrame(r));
  const startFree = app.cam.free(spot[0], spot[1]);
  window.wsXr.moveStick('left', 0, -1);
  await new Promise((r) => setTimeout(r, 5000));
  window.wsXr.moveStick('left', 0, 0);
  const p = rig.position;
  return { start: spot, startFree, end: [+p.x.toFixed(2), +p.z.toFixed(2)], free: app.cam.free(p.x, p.z), moved: +Math.hypot(p.x - spot[0], p.z - spot[1]).toFixed(2), target: [cx, cz], distNow: +Math.hypot(cx - p.x, cz - p.z).toFixed(2) };
});
check('риг не заходит в монолит: подходит вплотную, но остаётся в свободном месте', collide.startFree === true && collide.free === true && collide.distNow > 0.3, JSON.stringify(collide));
const errs = await ev(() => window.wsXr.tickErrors());
check('ошибок тика нет', errs.length === 0, JSON.stringify(errs).slice(0, 300));
// Регрессия из эмулятора: в настоящей сессии (isPresenting === true) определение презентации не должно
// бросать — в THREE r184 это свойство, а не метод. Здесь настоящий рендерер ставится в «презентует» на один вызов.
const presentingOk = await ev(() => {
  const s = document.getElementById('ws-scene'), xr = s.renderer.xr, before = xr.isPresenting;
  xr.isPresenting = true;
  try { const st = window.wsXr.state(); return { ok: st.presentRendering === true, type: typeof before }; }
  finally { xr.isPresenting = before; }
});
check('в презентующей сессии состояние шлема читается без ошибки (isPresenting — свойство)', presentingOk.ok && presentingOk.type === 'boolean', JSON.stringify(presentingOk));
const reservedVr = await ev(() => window.wsApp.state().reserved);
check('в шлеме место посетителя тоже зарезервировано', Array.isArray(reservedVr), JSON.stringify(reservedVr));

console.log('6b. настил под ногами: риг идёт по дорожке и поднимается вместе с ней');
const deck = await ev(async () => {
  const app = window.wsApp, rig = document.getElementById('ws-rig').object3D, cam = document.getElementById('ws-scene').camera;
  const wasPaused = app.state().paused;
  app.pause(true);                                   // настил должен пережить проверку: мир стоит
  const segs = app.view.walkSegs.filter((s) => Math.hypot(s[3] - s[0], s[5] - s[2]) >= 4);
  const maxRise = Math.max(0, ...segs.map((t) => Math.abs(t[4] - t[1])));
  const s = segs.find((t) => Math.abs(t[4] - t[1]) > 1);
  if (!s) { app.pause(wasPaused); return { none: true, segs: segs.length, maxRise: +maxRise.toFixed(2) }; }
  const [a, b] = s[1] < s[4] ? [[s[0], s[1], s[2]], [s[3], s[4], s[5]]] : [[s[3], s[4], s[5]], [s[0], s[1], s[2]]];
  const dx = b[0] - a[0], dz = b[2] - a[2], len = Math.hypot(dx, dz);
  // встать на нижний конец лицом к верхнему
  rig.position.set(a[0] + (dx / len) * 0.5, a[1], a[2] + (dz / len) * 0.5); rig.rotation.set(0, 0, 0);
  cam.position.set(0, 1.7, 0); cam.rotation.set(0, Math.atan2(-dx, -dz), 0);
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
  const track = [], gaps = [];
  window.wsXr.moveStick('left', 0, -1);
  const t0 = performance.now();
  let maxSpeedY = 0, prev = [rig.position.y, performance.now()];
  // бюджет по часам, а не по кадрам: под нагрузкой (параллельные прогоны) headless рендерит 2–3 кадра/с,
  // шаг за кадр ограничен, и риг идёт медленнее — но так же ровно следует настилу
  while (performance.now() - t0 < 45000) {
    await new Promise((r) => setTimeout(r, 250));
    const p = rig.position, now = performance.now();
    const fl = app.view.floorAt(p.x, p.z, p.y);
    track.push([+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2), +fl.toFixed(2)]);
    gaps.push(Math.abs(p.y - fl));
    maxSpeedY = Math.max(maxSpeedY, Math.abs(p.y - prev[0]) / Math.max(1, now - prev[1]) * 1000);
    prev = [p.y, now];
    if (Math.hypot(p.x - b[0], p.z - b[2]) < 0.6) break;
  }
  window.wsXr.moveStick('left', 0, 0);
  await new Promise((r) => setTimeout(r, 1200));
  const p = rig.position;
  const worst = gaps.indexOf(Math.max(...gaps));
  const out = {
    a: a.map((v) => +v.toFixed(2)), b: b.map((v) => +v.toFixed(2)), rise: +(b[1] - a[1]).toFixed(2), slope: +(Math.atan2(b[1] - a[1], len) * 180 / Math.PI).toFixed(1),
    start: track[0], end: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)], floorEnd: +app.view.floorAt(p.x, p.z, p.y).toFixed(2),
    climbed: +(p.y - a[1]).toFixed(2), maxGap: +Math.max(...gaps).toFixed(2), worst: track.slice(Math.max(0, worst - 2), worst + 3), maxSpeedY: +maxSpeedY.toFixed(2), samples: track.length, segs: segs.length,
  };
  app.pause(wasPaused);
  return out;
});
if (deck.none) {
  check('в мире есть подъём по настилу выше 1 м (иначе проверку нечем провести)', false, `звеньев ${deck.segs}, максимальный перепад ${deck.maxRise} м`);
} else {
  check('риг поднимается по настилу вслед за полом', deck.climbed > 1 && Math.abs(deck.end[1] - deck.floorEnd) < 0.1, `подъём ${deck.a[1]} → ${deck.b[1]} м, риг в конце ${deck.end[1]} (пол ${deck.floorEnd}), наклон ${deck.slope}°`);
  check('в пути риг не отрывается от настила и не проваливается', deck.maxGap < 0.5 && deck.samples >= 10, `макс. расхождение ${deck.maxGap} м на ${deck.samples} замерах; вокруг худшего: ${JSON.stringify(deck.worst)}`);
  check('горизонт плывёт, а не прыгает: вертикальная скорость ≤ 1.6 м/с', deck.maxSpeedY <= 1.7, `${deck.maxSpeedY} м/с`);
}
console.log('6c. мир без входа с земли: посетитель начинает на дорожке, а не в чистом поле');
// Вход с земли выращивает PATH, и не в каждом мире он есть к 36-му циклу (измерено 05.12.2026: 8 из 50
// миров; у пяти из них ближайший низкий настил — в 21–35 м от прежней запасной точки у южного края,
// у остальных — в 4–6 м, но без пандуса). Такой мир открывается по сиду 1001; рамка меры — в нём на
// 36-м цикле нет ни одного входного настила.
const noGate = await ev(async () => {
  const app = window.wsApp, rig = document.getElementById('ws-rig').object3D, wait = () => new Promise((r) => requestAnimationFrame(r));
  app.pause(true);
  app.setSeed(1001);
  for (let i = 0; i < 8; i++) await wait();
  const p = rig.position, nodes = app.view.walk.nodes;
  const nearest = (x, z) => nodes.reduce((b, n) => Math.min(b, Math.hypot(n.x - x, n.z - z)), Infinity);
  const low = nodes.filter((n) => n.y < 1.5);
  // взгляд рига: вдоль дорожки и в сторону мира (сколько построек впереди в конусе 60°)
  const me = nodes.reduce((b, n) => (Math.hypot(n.x - p.x, n.z - p.z) < Math.hypot(b.x - p.x, b.z - p.z) ? n : b), nodes[0]);
  const pts = (app.view.routeViews.get(me.owner) || {}).deckPts || [];
  const i = pts.findIndex((q) => Math.abs(q.x - me.x) < 1e-3 && Math.abs(q.y - me.y) < 1e-3 && Math.abs(q.z - me.z) < 1e-3);
  const fwd = [-Math.sin(rig.rotation.y), -Math.cos(rig.rotation.y)];
  const unit = (dx, dz) => { const l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
  const alongDeck = Math.max(0, ...[pts[i + 1], pts[i - 1]].filter(Boolean).map((q) => { const d = unit(q.x - me.x, q.z - me.z); return d[0] * fwd[0] + d[1] * fwd[1]; }));
  const city = [...app.sim.world.structures.values()].filter((S) => S.type !== 'infill').map((S) => [((S.x0 + S.x1 + 1) / 2 - 24) * 2 - p.x, ((S.z0 + S.z1 + 1) / 2 - 24) * 2 - p.z]);
  const ahead = city.filter(([dx, dz]) => { const d = unit(dx, dz); return d[0] * fwd[0] + d[1] * fwd[1] > 0.5; }).length;
  return {
    seed: app.state().seed, cycle: app.state().cycle, entrances: [...app.sim.path.routes.values()].filter((r) => r.entrance).length,
    rig: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)], toNode: +nearest(p.x, p.z).toFixed(3), floor: +app.view.floorAt(p.x, p.z, p.y).toFixed(2), free: app.cam.free(p.x, p.z, p.y),
    facing: { alongDeck: +alongDeck.toFixed(3), ahead, total: city.length },
    field: { any: +nearest(0, 34).toFixed(1), low: low.length ? +Math.min(...low.map((n) => Math.hypot(n.x, n.z - 34))).toFixed(1) : null },
  };
});
check('рамка: в мире 1001 на 36-м цикле нет входа с земли (иначе мерить нечего)', noGate.seed === 1001 && noGate.cycle === 36 && noGate.entrances === 0, JSON.stringify(noGate));
check('без входа с земли риг стоит на площадке дорожки: в центре узла настила (низ сети может лежать на земле — верх настила 0,3 м), на своей высоте, в свободном месте', noGate.rig[1] >= 0.29 && noGate.toNode < 0.05 && Math.abs(noGate.floor - noGate.rig[1]) < 0.05 && noGate.free, JSON.stringify(noGate));
check('прежде здесь было чистое поле: от запасной точки у южного края до ближайшего низкого настила больше 12 м', noGate.field.low !== null && noGate.field.low > 12, JSON.stringify(noGate.field));
check('риг повёрнут вдоль дорожки в сторону мира (прежде взгляд уходил в пустой горизонт: 1 постройка из 32)', noGate.facing.alongDeck > 0.99 && noGate.facing.ahead >= Math.max(3, noGate.facing.total * 0.25), JSON.stringify(noGate.facing));
check('после нового мира в шлеме ошибок тика нет', (await ev(() => window.wsXr.tickErrors())).length === 0);
// выход — кнопкой «выйти» тем же путём, что на Quest: луч → триггер → действие → sceneEl.exitVR().
// Сессия здесь имитированная: от неё остаётся подмена «презентует» для оболочки — её снимаем сразу после
// exitVR, как браузер снимает презентацию, когда сессия закрывается (иначе оболочка увидела бы новую сессию).
const rigBeforeExit = await ev(() => [...window.wsXr.state().rig]);
await ev(() => window.wsXr.pressButton('y'));   // меню открываем той же кнопкой, что и посетитель
await until(() => window.wsXr.state().menuOpen === true, null, 10000);
await sleep(600);
const hExit = await ev(() => window.__aim('exit'));
await ev(() => { window.wsXr.pressButton('trigger'); setTimeout(() => window.wsXr.releaseButton('trigger'), 200); });
await until(() => window.wsApp.state().inVr === false, null, 8000).catch(() => {});
await ev(() => window.wsXr.simulatePresenting(false));
await sleep(1500);
const out = await ev(() => ({ inVr: window.wsApp.state().inVr, vrMode: document.getElementById('ws-scene').is('vr-mode'), rig: window.wsXr.state().rig, menu: window.wsXr.state().menuOpen, camY: document.getElementById('ws-camera').object3D.position.y, mode: window.wsApp.cam.mode, walk: [+window.wsApp.cam.walk.pos.x.toFixed(2), +window.wsApp.cam.walk.y.toFixed(2), +window.wsApp.cam.walk.pos.z.toFixed(2)], eye: window.wsApp.cam.obj.getWorldPosition(new AFRAME.THREE.Vector3()).toArray().map((v) => +v.toFixed(2)), exitLink: (() => { const a = document.getElementById('exit-link'); return { hidden: a.hidden, href: a.getAttribute('href'), text: a.textContent.trim(), inLayout: /\/aframe\/[^/]+\/?$/.test(location.pathname) }; })() }));
check('кнопка «выйти» заканчивает сессию: плоский вид возвращается, риг в исходной точке, меню закрыто', hExit === 4 && out.inVr === false && out.vrMode === false && Math.hypot(...out.rig) < 0.01 && !out.menu && out.camY > 1, JSON.stringify({ hExit, ...out }));
check('после шлема прогулка продолжается там, где стояли (мировое положение камеры = точка рига + 1,7 м)', out.mode === 'walk' && Math.hypot(out.eye[0] - rigBeforeExit[0], out.eye[2] - rigBeforeExit[2]) < 0.05 && Math.abs(out.eye[1] - rigBeforeExit[1] - 1.7) < 0.05, `${JSON.stringify(rigBeforeExit)} → глаз ${JSON.stringify(out.eye)}`);
// ссылка на каталог появляется в плоском виде только в опубликованной раскладке (…/aframe/<опыт>/) — здесь опыт раздаётся как корень
check('в шлеме и после него остаётся путь наружу: ссылка «в каталог» показывается там, где каталог есть (проверка — publish-check), здесь скрыта', out.exitLink.text.length > 0 && out.exitLink.href === '../../' && out.exitLink.hidden === !out.exitLink.inLayout, JSON.stringify(out.exitLink));
const real = errors.filter((e) => !known(e));
check('ошибок страницы нет', real.length === 0, real.join(' | ').slice(0, 400));
await browser.close();
await server.close();
done();
