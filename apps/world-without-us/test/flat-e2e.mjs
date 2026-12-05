// flat-e2e.mjs — плоский режим на настоящей странице в headless-браузере: запуск, время,
// три восприятия, журнал и разбор, вмешательство человека (включая клики инструментами),
// прогулка и место посетителя, новый мир, язык, окно правил и манифест, экспорт.
// Запуск из корня репозитория:  node apps/world-without-us/test/flat-e2e.mjs
import { join } from 'node:path';
import { startServer, loadPlaywright, openPage, sleep, makeChecker, shotsDir } from './harness.mjs';

const { check, done } = makeChecker('плоский режим');
const server = await startServer(8161);
const browser = await loadPlaywright().chromium.launch();
const { page, errors } = await openPage(browser, server.base);
const ev = (fn, arg) => page.evaluate(fn, arg);
const known = (e) => /aframe\.io|fonts\.g|ERR_BLOCKED_BY_CLIENT/.test(e);

await page.waitForFunction(() => !!window.wsApp, null, { timeout: 90000, polling: 500 });
await sleep(1500);

// Часы опыта — одни: время тика A-Frame. Прежде «последний кадр» брался из performance.now(), а A-Frame
// ведёт время от другой точки отсчёта (на 3,84 с позади): первый кадр уходил в прошлое, время рисунка
// становилось отрицательным, и мир — постройки и дорожки — стоял невидимым (у всех маршрутов drawRange = 0),
// пока оно не возвращалось к нулю. Измерено 05.12.2026 на живом Pages: −3,5 с через полторы секунды.
const clock0 = await ev(() => +window.wsApp.view.time.toFixed(3));
await sleep(1200);
const clock1 = await ev(() => +window.wsApp.view.time.toFixed(3));
check('время рисунка не уходит в прошлое: начинается с нуля и идёт вперёд — мир виден сразу, а не через несколько секунд', clock0 >= 0 && clock1 > clock0 && clock1 < clock0 + 2.5, `${clock0} → ${clock1} с`);

console.log('1. запуск');
const intro = await ev(() => {
  const r = (id) => document.getElementById(id).getBoundingClientRect();
  // штатной кнопки VR A-Frame нет вовсе (xr-mode-ui выключен); если она появилась — обязана быть скрыта
  const aframe = document.querySelector('.a-enter-vr');
  return { wsApp: !!window.wsApp, title: document.querySelector('#intro-heading').textContent, aframeButton: aframe ? getComputedStyle(aframe).display : 'absent',
    actions: { bottom: Math.round(r('start-button').bottom), top: Math.round(r('start-button').top) }, vh: window.innerHeight, eyebrowTop: Math.round(document.querySelector('.eyebrow').getBoundingClientRect().top),
    manifestWords: [...document.querySelectorAll('#manifest p')].map((p) => p.textContent).join(' ').trim().split(/\s+/).length, manifestCount: document.getElementById('manifest-count').textContent, state: window.wsApp.state() };
});
check('заголовок опыта на месте', intro.title.replace(/\s+/g, '').includes('ПИСЬМАИЗПРОСТРАНСТВА'), intro.title);
check('кнопки входа целиком во вьюпорте', intro.actions.bottom <= intro.vh && intro.actions.top > 0, `кнопка ${intro.actions.top}–${intro.actions.bottom} из ${intro.vh}`);
check('пролог не наезжает на шапку (строка курса ниже 100 px)', intro.eyebrowTop >= 100, `верх ${intro.eyebrowTop}`);
check('штатной кнопки VR A-Frame нет (xr-mode-ui выключен) либо она скрыта', intro.aframeButton === 'none' || intro.aframeButton === 'absent', intro.aframeButton);
check('манифест 300–500 слов', intro.manifestWords >= 300 && intro.manifestWords <= 500, `${intro.manifestWords} слов (${intro.manifestCount})`);
const s0 = intro.state;
check('мир жил до входа: 36 циклов, есть структуры и маршруты', s0.cycle === 36 && s0.structures > 10 && s0.routes > 5, `цикл ${s0.cycle}, структур ${s0.structures}, маршрутов ${s0.routes}`);
check('фигур в сцене ровно столько, сколько в симуляции', s0.meshes === s0.structures && s0.routeMeshes === s0.routes, `${s0.meshes}/${s0.structures}, ${s0.routeMeshes}/${s0.routes}`);
check('в человеческом виде решётка, якоря и поля плотности скрыты', await ev(() => { const g = window.wsApp.view.g; return !g.lattice.visible && !g.anchors.visible && !g.volumes.visible && !g.grid.visible && g.structures.visible && g.routes.visible; }));
check('VR-вход предлагается при поддержке XR', await ev(() => window.wsApp.xr.available === true));

console.log('2. вход и время');
await page.click('#start-button');
await sleep(600);
const after = await ev(() => ({ ...window.wsApp.state(), introHidden: document.getElementById('intro').classList.contains('is-hidden'), live: !document.getElementById('live-ui').classList.contains('is-hidden'), rows: document.querySelectorAll('.journal-row').length }));
check('вход: пролог скрыт, живой вид показан', after.introHidden && after.live);
check('звук запущен', after.audio.state === 'running', after.audio.state);
check('журнал заполнен прошлыми событиями', after.rows === Math.min(after.events, 140), `${after.rows} строк из ${after.events} событий`);
await ev(() => window.wsApp.setSpeed(16));
await page.waitForFunction(() => window.wsApp.state().cycle >= 40, null, { timeout: 60000, polling: 500 });
check('время идёт: мир дошёл до 40-го цикла', true, `цикл ${await ev(() => window.wsApp.state().cycle)}`);
await ev(() => window.wsApp.pause(true));
const c1 = await ev(() => window.wsApp.state().cycle);
await sleep(2500);
const c2 = await ev(() => window.wsApp.state().cycle);
check('пауза останавливает мир', c1 === c2, `${c1} → ${c2}`);
await page.click('#step-button');
const c3 = await ev(() => window.wsApp.state().cycle);
check('кнопка «шаг» делает ровно один цикл', c3 === c2 + 1, `${c2} → ${c3}`);
const sync = await ev(() => { const s = window.wsApp.state(); return { meshes: s.meshes, structures: s.structures, routeMeshes: s.routeMeshes, routes: s.routes, seen: window.wsApp.view.seenEvent, events: s.events }; });
check('после шагов фигуры по-прежнему совпадают с симуляцией', sync.meshes === sync.structures && sync.seen === sync.events, JSON.stringify(sync));
check('аудио получило события мира', await ev(() => { const p = window.wsApp.audio.diagnostics().played; return p.MASS + p.PATH + p.erode + p.fade > 0; }), JSON.stringify(await ev(() => window.wsApp.audio.diagnostics().played)));

console.log('2b. вход в мир — прогулка');
// Регрессия: риг шлема стоял в 34 м от начала координат и в плоском режиме, а камера прогулки
// задаётся мировыми координатами — посетителя рисовало на 34 м южнее той точки, где его считали
// столкновения и настилы. Проверяется мировое положение нарисованной камеры против расчётной точки.
await page.waitForFunction(() => !window.wsApp.cam.landing, null, { timeout: 25000, polling: 200 });
const landed = await ev(() => {
  const app = window.wsApp, cam = app.cam, p = app.sim.startPose();
  const w = cam.obj.getWorldPosition(new AFRAME.THREE.Vector3());
  return { mode: cam.mode, rig: document.getElementById('ws-rig').object3D.position.toArray(), eye: w.toArray().map((v) => +v.toFixed(2)), walk: [+cam.walk.pos.x.toFixed(2), +cam.walk.y.toFixed(2), +cam.walk.pos.z.toFixed(2)], pose: [+p.x.toFixed(2), +p.z.toFixed(2), +p.yaw.toFixed(3)], yaw: +cam.walk.yaw.toFixed(3), label: document.getElementById('walk-label').textContent, hint: document.getElementById('touch-hint').textContent };
});
check('вход в мир — прогулка: камера в режиме прогулки, кнопка предлагает «Обзор», подсказка про WASD', landed.mode === 'walk' && landed.label === 'ОБЗОР' && /WASD/.test(landed.hint), `${landed.mode}, «${landed.label}»`);
check('посетитель стоит на площадке входного якоря и смотрит на подъём', Math.hypot(landed.walk[0] - landed.pose[0], landed.walk[2] - landed.pose[1]) < 0.05 && Math.abs(landed.yaw - landed.pose[2]) < 1e-3, JSON.stringify(landed));
check('нарисованная камера стоит там, где её считает логика: мировое положение = точка прогулки + 1,7 м (риг в нуле)', Math.hypot(...landed.rig) < 1e-6 && Math.hypot(landed.eye[0] - landed.walk[0], landed.eye[2] - landed.walk[2]) < 0.01 && Math.abs(landed.eye[1] - landed.walk[1] - 1.7) < 0.01, JSON.stringify(landed));
await page.keyboard.press('o');
await sleep(300);
const orb = await ev(() => {
  const app = window.wsApp, c = app.cam, THREE = AFRAME.THREE, s = app.view.sceneEl;
  s.object3D.updateMatrixWorld(true);
  const cam3 = s.camera, eye = cam3.getWorldPosition(new THREE.Vector3()), d = cam3.getWorldDirection(new THREE.Vector3());
  const want = c.look.clone().sub(eye).normalize();
  const center = new THREE.Vector3(0, 13, 0).project(cam3);
  return { mode: c.mode, label: document.getElementById('walk-label').textContent, facing: d.dot(want), center: [+center.x.toFixed(2), +center.y.toFixed(2), +center.z.toFixed(2)] };
});
await page.keyboard.press('o');
await sleep(300);
const back = await ev(() => { const c = window.wsApp.cam; return { mode: c.mode, eye: c.obj.getWorldPosition(new AFRAME.THREE.Vector3()).toArray().map((v) => +v.toFixed(2)) }; });
check('O переводит в обзор и обратно — в ту же точку, где остановились', orb.mode === 'orbit' && orb.label === 'ПРОГУЛКА' && back.mode === 'walk' && Math.hypot(back.eye[0] - landed.eye[0], back.eye[2] - landed.eye[2]) < 0.02, JSON.stringify({ orb, back }));
check('камера обзора смотрит на точку взгляда, и центр мира — в кадре (объект сущности — группа: lookAt без разворота смотрел от мира)', orb.facing > 0.999 && Math.abs(orb.center[0]) < 1 && Math.abs(orb.center[1]) < 1, `cos ${orb.facing.toFixed(4)}, центр мира в NDC ${JSON.stringify(orb.center)}`);
await page.keyboard.press('Escape');
check('Esc не выкидывает из прогулки (только снимает выбор; из прогулки выходят кнопкой O или «Обзор»)', await ev(() => window.wsApp.cam.mode === 'walk'));

console.log('3. восприятия');
const views = await ev(() => {
  const v = window.wsApp.view, out = {};
  for (const m of ['mass', 'path', 'human']) {
    window.wsApp.setView(m);
    out[m] = { structures: v.g.structures.visible, volumes: v.g.volumes.visible, grid: v.g.grid.visible, lattice: v.g.lattice.visible, anchors: v.g.anchors.visible, fog: v.scene.fog.color.getHexString(),
      seg: document.querySelector('[data-view].active').dataset.view, legend: document.getElementById('legend-note').textContent.slice(0, 18) };
  }
  return out;
});
check('человек: массы и линии, без решётки и полей', views.human.structures && !views.human.volumes && !views.human.lattice && !views.human.anchors, JSON.stringify(views.human));
check('MASS: поля плотности и сетка, без монолитов', views.mass.volumes && views.mass.grid && !views.mass.structures && !views.mass.lattice, JSON.stringify(views.mass));
check('PATH: решётка и якоря, монолиты — тёмные препятствия', views.path.lattice && views.path.anchors && views.path.structures && !views.path.volumes, JSON.stringify(views.path));
check('у каждого восприятия своя атмосфера', views.human.fog !== views.mass.fog && views.mass.fog !== views.path.fog, `${views.human.fog} / ${views.mass.fog} / ${views.path.fog}`);
check('переключатель и легенда следуют восприятию', views.mass.seg === 'mass' && views.path.seg === 'path' && views.mass.legend !== views.human.legend);
// исчезающий маршрут (анимация схлопывания) в этом восприятии невидим — его материалы не проверяем
check('в режиме MASS линии PATH показаны без свечения', await ev(() => { window.wsApp.setView('mass'); const live = [...window.wsApp.view.routeViews.values()].filter((r) => !r.dying); return live.length > 0 && live.every((r) => r.glow.material.opacity === 0 && r.core.material === window.wsApp.view.matRouteDull); }));
await ev(() => window.wsApp.setView('human'));

console.log('4. исследователь: журнал, показания, разбор');
await page.click('#research-toggle');
await sleep(300);
const jrn = await ev(() => {
  const rows = [...document.querySelectorAll('.journal-row')].map((r) => +r.dataset.id);
  const tile = (id) => document.getElementById(id).textContent;
  return { journal: !document.getElementById('journal').classList.contains('is-hidden'), metrics: !document.getElementById('metrics').classList.contains('is-hidden'),
    rows, descending: rows.every((v, i) => i === 0 || rows[i - 1] > v), quietHidden: ![...document.querySelectorAll('.journal-row')].some((r) => r.classList.contains('is-quiet')),
    cycle: tile('stat-cycle'), chain: tile('stat-chain'), massPath: tile('stat-mass-path') };
});
check('журнал и показания открыты', jrn.journal && jrn.metrics);
check('строки журнала идут от нового к старому', jrn.rows.length > 10 && jrn.descending, `${jrn.rows.length} строк`);
// эрозия начинается после срока жизни первых построек (~70 циклов): доводим мир до 140 циклов
await ev(() => window.wsApp.step(140 - window.wsApp.state().cycle));
const quietTotal = await ev(() => ({ erode: window.wsApp.sim.events.filter((e) => e.kind === 'erode').length, fade: window.wsApp.sim.events.filter((e) => e.kind === 'fade').length, rows: document.querySelectorAll('.journal-row').length }));
check('после 140 циклов в журнале есть эрозия', quietTotal.erode > 0, `эрозии ${quietTotal.erode}, гашений ${quietTotal.fade}, строк ${quietTotal.rows}`);
check('эрозия и гашение по умолчанию скрыты', await ev(() => ![...document.querySelectorAll('.journal-row')].some((r) => r.classList.contains('is-quiet'))));
await page.check('#journal-erode');
const quietShown = await ev(() => [...document.querySelectorAll('.journal-row.is-quiet')].length);
check('флажок показывает эрозию и гашение', quietShown > 0, `${quietShown} строк`);
await page.uncheck('#journal-erode');
check('показания считаются: цикл и цепочка — числа', +jrn.cycle >= 40 && +jrn.chain >= 1 && /\d+ \/ \d+/.test(jrn.massPath), `${jrn.cycle}, цепочка ${jrn.chain}, MASS←PATH ${jrn.massPath}`);
await page.click('.journal-row');
await sleep(300);
const picked = await ev(() => ({ inspector: !document.getElementById('inspector').classList.contains('is-hidden'), name: document.getElementById('inspector-name').textContent, chain: document.getElementById('inspector-chain').children.length, selected: document.querySelectorAll('.journal-row.is-selected').length }));
check('клик по строке открывает разбор и подсвечивает строку', picked.inspector && picked.chain > 0 && picked.selected === 1, `${picked.name}, связей ${picked.chain}`);
const sel = await ev(() => {
  const app = window.wsApp, id = [...app.sim.world.structures.keys()].find((k) => app.view.structs.has(k));
  const info = app.select('structure', id);
  return { id, info: !!info, box: app.view.selBox.visible, name: document.getElementById('inspector-name').textContent, causes: info ? info.causes.length : -1, answers: info ? info.answers.length : -1 };
});
check('выбор монолита: рамка в мире и разбор', sel.info && sel.box && sel.name.includes('#' + sel.id), `${sel.name}, причин ${sel.causes}, ответов ${sel.answers}`);
check('разбор не выдумывает причин: каждая указывает на более раннее событие', await ev((id) => { const info = window.wsApp.view.selInfo; return info.causes.every((c) => c < info.origin) && info.answers.every((a) => a > info.origin); }, sel.id));
check('сброс выбора убирает рамку', await ev(() => { window.wsApp.select(null); return !window.wsApp.view.selBox.visible && document.getElementById('inspector').classList.contains('is-hidden'); }));

console.log('5. человек — участник');
// инструменты проверяются из обзора: оттуда видна вся площадка, и клик по любой её точке доходит;
// из прогулки луч строится той же функцией камеры (проверка 8b)
await ev(() => window.wsApp.cam.setMode('orbit'));
await sleep(300);
const placed = await ev(() => {
  const app = window.wsApp, w = app.sim.world;
  let spot = null;
  for (let z = 4; z < 44 && !spot; z += 2) for (let x = 4; x < 44 && !spot; x += 2) if (w.boxFree(x, 1, z, x + 2, 10, z + 2) && app.cam.free((x - 24 + 0.5) * 2, (z - 24 + 0.5) * 2) && (x < 14 || x > 34 || z < 14 || z > 34)) spot = [x + 1, z + 1];
  const before = app.state().structures, hid = app.sim.events.length + 1;
  document.querySelector('[data-tool="place"]').click();
  // точка на земле (высота 0) в центре свободной клетки — иначе луч с высокой камеры сойдёт мимо
  const ground = new AFRAME.THREE.Vector3((spot[0] - 24) * 2 + 1, 0, (spot[1] - 24) * 2 + 1).project(app.view.sceneEl.camera);
  app.clickAt(ground.x, ground.y);
  const after = app.state().structures;
  return { spot, before, after, hid, human: [...app.sim.world.structures.values()].filter((s) => s.system === 'HUMAN').length, tool: document.querySelector('[data-tool].active').dataset.tool };
});
check('инструмент «поставить»: клик по земле ставит монолит человека', placed.after === placed.before + 1 && placed.human === 1 && placed.tool === 'place', JSON.stringify(placed));
const reacted = await ev((hid) => {
  const app = window.wsApp;
  app.step(14);
  const evs = app.sim.events;
  return { mass: evs.filter((e) => e.kind === 'say' && e.system === 'MASS' && e.status === 'applied' && (e.observed || []).includes(hid)).length, path: evs.filter((e) => e.kind === 'say' && e.system === 'PATH' && (e.observed || []).includes(hid)).length, meshes: app.state().meshes === app.state().structures };
}, placed.hid);
check('MASS отвечает монолиту человека как изменению среды — без всякой команды', reacted.mass >= 1, `${reacted.mass} реакций MASS, ${reacted.path} PATH`);
check('фигуры совпадают с симуляцией и после вмешательства', reacted.meshes);
const removed = await ev(() => {
  const app = window.wsApp, h = [...app.sim.world.structures.values()].find((s) => s.system === 'HUMAN');
  const before = app.state().structures;
  document.querySelector('[data-tool="remove"]').click();
  // Клик идёт туда, куда показывает луч: если путь к монолиту закрыт другой массой или дорожкой,
  // снимается то, что стоит перед лучом. Проверяем сам путь: клик → событие → минус одна структура,
  // и снята именно та структура, что была под лучом.
  const V = app.view, cam3 = V.sceneEl.camera;
  const cx = (h.x0 + h.x1 + 1) / 2, cz = (h.z0 + h.z1 + 1) / 2;
  const n = V.cellCenter(cx, h.y1, cz).project(cam3);
  const got = V.pick({ x: n.x, y: n.y }, cam3);
  let via = 'клик';
  if (got && got.kind === 'structure') app.clickAt(n.x, n.y);
  else { app.remove(h.id); via = 'отладочный вызов: под лучом нет структуры'; }
  const last = app.sim.events[app.sim.events.length - 1];
  return {
    before, after: app.state().structures, via,
    humanLeft: [...app.sim.world.structures.values()].filter((s) => s.system === 'HUMAN').length,
    last: last.system + ' ' + last.kind, removedId: last.target ? last.target.id : null,
    aimed: got && got.kind === 'structure' ? got.id : null, humanId: h.id,
  };
});
check('инструмент «убрать»: клик снимает структуру под лучом и пишет событие человека', removed.after === removed.before - 1 && removed.last === 'HUMAN remove' && removed.via === 'клик' && removed.removedId === removed.aimed, JSON.stringify(removed));
check('…если луч попал в сам монолит человека — снят он', removed.aimed !== removed.humanId || removed.humanLeft === 0, `под лучом #${removed.aimed}, монолит #${removed.humanId}`);
await ev(() => document.querySelector('[data-tool="look"]').click());

console.log('6. прогулка и место посетителя');
const walk = await ev(async () => {
  const app = window.wsApp, cam = app.cam;
  cam.setMode('walk');
  await new Promise((r) => setTimeout(r, 1200));
  const a = { ...cam.walk.pos }, y = cam.obj.position.y, under = app.view.floorAt(a.x, a.z, cam.walk.y);
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
  await new Promise((r) => setTimeout(r, 900));
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
  const moved = Math.hypot(cam.walk.pos.x - a.x, cam.walk.pos.z - a.z);
  const S = [...app.sim.world.structures.values()][0];
  const cx = (S.x0 + S.x1 + 1) / 2 - 24, cz = (S.z0 + S.z1 + 1) / 2 - 24;
  const solid = !cam.free(cx * 2, cz * 2);
  const snapshot = (st) => { const w = app.sim.world, out = []; for (let yy = 1; yy <= 3; yy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) out.push(w.cells[w.idx(st[0] + dx, yy, st[2] + dz)]); return out; };
  // Что изменилось в объёме посетителя за шаги. Тонкая линия PATH (2) над головой — не постройка;
  // вот материя MASS (1), появившаяся там, где её не было, — застройка.
  const before = app.state().reserved, was = before ? snapshot(before) : null;
  app.step(25);
  const st = app.state();
  const now = st.reserved ? snapshot(st.reserved) : null;
  const becameMass = was && now ? was.filter((v, i) => v !== 1 && now[i] === 1).length : -1;
  const changes = was && now ? was.map((v, i) => (v !== now[i] ? `${v}→${now[i]}` : null)).filter(Boolean) : [];
  cam.setMode('orbit');
  return { eye: y, under, moved, solid, reserved: before, builtIn: becameMass !== 0, changes };
});
// у входа может лежать настил (его верх на 0.3 м над землёй): глаза считаются от поверхности под ногами
check('прогулка: глаза на 1,7 м над поверхностью под ногами (земля или настил)', Math.abs(walk.eye - walk.under - 1.7) < 0.01, `${walk.eye.toFixed(2)} м над землёй, пол ${walk.under.toFixed(2)} м`);
check('прогулка: W ведёт вперёд', walk.moved > 0.2, `${walk.moved.toFixed(2)} м`);
check('столкновения: внутри монолита стоять нельзя', walk.solid);
check('место посетителя зарезервировано, и за 25 циклов в нём не появилось материи MASS', Array.isArray(walk.reserved) && walk.builtIn === false, `${JSON.stringify(walk.reserved)}; изменения в объёме: ${walk.changes.length ? walk.changes.join(', ') + ' (0→2 — линия PATH над головой)' : 'нет'}`);

console.log('6b. прогулочные настилы PATH: по ним можно ходить');
// Шаги камеры вызываются прямо (фиксированный dt), чтобы проверка не зависела от скорости рендера.
const deck = await ev(async () => {
  const app = window.wsApp, cam = app.cam, v = app.view, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { segs: v.walkSegs.length };
  cam.setMode('walk');   // шаги камеры ниже вызываются прямо, но ходить она должна в режиме прогулки
  const segs = v.walkSegs;
  out.maxSlopeDeg = Math.max(...segs.map((s) => Math.atan2(Math.abs(s[4] - s[1]), Math.hypot(s[3] - s[0], s[5] - s[2])) * 180 / Math.PI));
  out.lowest = Math.min(...segs.map((s) => Math.min(s[1], s[4])));
  out.highest = Math.max(...segs.map((s) => Math.max(s[1], s[4])));
  // (1) пол: над настилом — его высота; снизу его не достать (выше шага)
  const high = segs.find((s) => s[1] > 6 && s[4] > 6);
  out.floorOn = +v.floorAt(high[0], high[2], high[1] + 0.1).toFixed(2);
  out.floorUnder = v.floorAt(high[0], high[2], high[1] - 3);
  // (2) подъём по пандусу: встаём на нижний узел наклонного звена и идём вдоль него
  const rampSeg = segs.find((s) => Math.abs(s[4] - s[1]) > 3 && Math.min(s[1], s[4]) > 3);
  const ramp = rampSeg[1] <= rampSeg[4] ? rampSeg : [rampSeg[3], rampSeg[4], rampSeg[5], rampSeg[0], rampSeg[1], rampSeg[2]];   // идём снизу вверх
  const yawTo = (a, b) => Math.atan2(-(b[0] - a[0]), -(b[2] - a[2]));
  const drive = (code, frames) => {
    if (code) window.dispatchEvent(new KeyboardEvent('keydown', { code }));
    let maxY = -1e9, maxStepUp = 0, prevY = cam.walk.y;
    for (let i = 0; i < frames; i++) { cam.update(1 / 60); maxY = Math.max(maxY, cam.walk.y); maxStepUp = Math.max(maxStepUp, Math.abs(cam.walk.y - prevY)); prevY = cam.walk.y; }
    if (code) window.dispatchEvent(new KeyboardEvent('keyup', { code }));
    return { maxY, maxStepUp };
  };
  const at = [ramp[0], ramp[1], ramp[2]];
  cam.walk.pos.set(at[0], 0, at[2]); cam.walk.y = at[1]; cam.walk.fly = false; cam.walk.yaw = yawTo(at, [ramp[3], ramp[4], ramp[5]]);
  drive(null, 3);
  const y0 = cam.walk.y;
  // 150 кадров по 1/60 с — 2,5 с ходу: длиннее любого звена (наклонное — 8,9 м), доходи даже со скольжением
  const up = drive('KeyW', 150);
  out.ramp = { from: +y0.toFixed(2), to: +cam.walk.y.toFixed(2), top: ramp[4], maxY: +up.maxY.toFixed(2), maxStepUp: +up.maxStepUp.toFixed(3) };
  // (3) ограждение: на высоком настиле вбок не уйти и не упасть
  const side = segs.find((s) => s[1] > 8 && Math.abs(s[4] - s[1]) < 0.01);
  const mid = [(side[0] + side[3]) / 2, side[1], (side[2] + side[5]) / 2];
  cam.walk.pos.set(mid[0], 0, mid[2]); cam.walk.y = mid[1]; cam.walk.fly = false;
  cam.walk.yaw = yawTo(mid, [mid[0] + (side[5] - side[2]), mid[1], mid[2] - (side[3] - side[0])]);   // перпендикулярно звену
  drive(null, 2);
  const before = [cam.walk.pos.x, cam.walk.pos.z, cam.walk.y];
  drive('KeyW', 90);
  const lateral = (() => { const dx = side[3] - side[0], dz = side[5] - side[2], l2 = dx * dx + dz * dz; const t = Math.max(0, Math.min(1, ((cam.walk.pos.x - side[0]) * dx + (cam.walk.pos.z - side[2]) * dz) / l2)); return Math.hypot(side[0] + t * dx - cam.walk.pos.x, side[2] + t * dz - cam.walk.pos.z); })();
  out.rail = { yBefore: +before[2].toFixed(2), yAfter: +cam.walk.y.toFixed(2), lateral: +lateral.toFixed(2), moved: +Math.hypot(cam.walk.pos.x - before[0], cam.walk.pos.z - before[1]).toFixed(2) };
  // (4) настил исчез под ногами: плавно опускаемся на то, что ниже (гаснем маршрут(ы) прямо под ногами)
  const under = v.walkSegs.filter((s) => { const dx = s[3] - s[0], dz = s[5] - s[2], l2 = dx * dx + dz * dz; const t = Math.max(0, Math.min(1, ((cam.walk.pos.x - s[0]) * dx + (cam.walk.pos.z - s[2]) * dz) / l2)); return Math.hypot(s[0] + t * dx - cam.walk.pos.x, s[2] + t * dz - cam.walk.pos.z) <= 1.45; });
  const onIt = under.length > 0;
  for (const id of new Set(under.map((s) => s[6]))) v.fadeRoute(id);
  v.rebuildWalkable();
  const down = drive(null, 200);
  out.fade = { onIt, routes: new Set(under.map((s) => s[6])).size, yAfter: +cam.walk.y.toFixed(2), maxStepDown: +down.maxStepUp.toFixed(3) };
  cam.setMode('orbit');
  await wait(100);
  return out;
});
check('настилы есть, и наклон любого звена не круче пандуса 27°', deck.segs > 10 && deck.maxSlopeDeg <= 27.5, `${deck.segs} звеньев, максимальный уклон ${deck.maxSlopeDeg.toFixed(1)}°`);
check('нижний уровень настила — у земли (на него можно зайти шагом)', deck.lowest > 0.2 && deck.lowest < 0.4, `${deck.lowest}`);
check('подъём по пандусу: нога следует настилу от низа до верха звена', deck.ramp.from > 3 && deck.ramp.to > deck.ramp.from + 2.5 && deck.ramp.maxY <= deck.ramp.top + 0.05, JSON.stringify(deck.ramp));
check('горизонт при подъёме не дёргается: шаг высоты за кадр ≤ 4 см', deck.ramp.maxStepUp <= 0.04, `${deck.ramp.maxStepUp} м`);
check('ограждение: с высокого настила вбок не уйти и не упасть', deck.rail.yBefore > 8 && Math.abs(deck.rail.yAfter - deck.rail.yBefore) < 0.05 && deck.rail.lateral < 1.95, JSON.stringify(deck.rail));
check('настил исчез под ногами — плавный спуск на то, что ниже', deck.fade.onIt && deck.fade.yAfter < deck.rail.yBefore - 1 && deck.fade.maxStepDown <= 0.041, JSON.stringify(deck.fade));
check('этажи настилов поднимаются высоко — с них есть на что смотреть', deck.highest > 20, `верхний настил ${deck.highest} м`);

console.log('7. новый мир, язык, правила, экспорт');
await page.click('#new-world-button');
await sleep(800);
const nw = await ev(() => ({ ...window.wsApp.state(), rows: document.querySelectorAll('.journal-row').length, seedShown: document.getElementById('seed-readout').textContent }));
check('новый мир: другой seed, 36 циклов, журнал построен заново', nw.seed !== 1 && nw.cycle === 36 && nw.rows === nw.events && String(nw.seed).padStart(4, '0') === nw.seedShown, `seed ${nw.seed}, цикл ${nw.cycle}, строк ${nw.rows}`);
check('в новом мире фигуры совпадают с симуляцией', nw.meshes === nw.structures && nw.routeMeshes === nw.routes);

// 7a. сид: адрес страницы, поле в живом виде; тот же сид — тот же мир
const seedA = await ev(() => ({ url: location.search, seed: window.wsApp.state().seed, link: window.wsApp.seedUrl() }));
check('после нового мира сид — в адресе страницы и в ссылке на мир', seedA.url === '?seed=' + seedA.seed && seedA.link.endsWith('?seed=' + seedA.seed), JSON.stringify(seedA));
await page.click('#seed-button');
await sleep(200);
const pop = await ev(() => ({ open: !document.getElementById('seed-pop').classList.contains('is-hidden'), value: document.getElementById('seed-input').value }));
check('кнопка SEED открывает поле с сидом текущего мира', pop.open && pop.value === String(seedA.seed), JSON.stringify(pop));
// подпись мира — первые события журнала: у одного сида она та же
const sign = () => ev(() => { const es = window.wsApp.sim.events; return es.length + ':' + es.slice(0, 80).map((e) => e.id + e.kind + e.cls + (e.status || '')).join('|'); });
// Enter — настоящий клавиатурный ввод в сфокусированное поле (тот же путь, что у человека: keydown → submit).
// Фокус ставится явно: press по локатору ждёт «стабильности» элемента, а под нагрузкой headless рендерит
// кадр секундами — и на 30 с не успел (04.12.2026, параллельный расчёт ядра)
const enterSeed = async (value) => { await page.fill('#seed-input', value); await ev(() => document.getElementById('seed-input').focus()); await page.keyboard.press('Enter'); };
await enterSeed('777');
await sleep(1500);
const s777 = await ev(() => ({ seed: window.wsApp.state().seed, cycle: window.wsApp.state().cycle, url: location.search, pop: document.getElementById('seed-pop').classList.contains('is-hidden'), toast: document.getElementById('toast').textContent, toastVisible: document.getElementById('toast').classList.contains('visible') }));
const sign777 = await sign();
check('поле строит мир по заданному сиду: 777 → мир 777 с 36 циклами, адрес обновлён, поле закрыто, всплыла подсказка', s777.seed === 777 && s777.cycle === 36 && s777.url === '?seed=777' && s777.pop && s777.toastVisible && /777/.test(s777.toast), JSON.stringify(s777));
await page.click('#seed-button');
await enterSeed('777');
await sleep(1500);
const signAgain = await sign();
check('тот же сид — тот же мир: журнал событий повторяется', signAgain === sign777, `${sign777.length} знаков подписи, событий ${sign777.split(':')[0]}`);
await page.click('#seed-button');
await enterSeed('abc');
await sleep(400);
const bad = await ev(() => ({ seed: window.wsApp.state().seed, toast: document.getElementById('toast').textContent, cycle: window.wsApp.state().cycle, mode: window.wsApp.cam.mode }));
check('не число или вне 1–999999 — мир не меняется, объяснение всплывает', bad.seed === 777 && bad.cycle === 36 && bad.toast.length > 0 && !/777/.test(bad.toast), JSON.stringify(bad));
await page.keyboard.press('Escape');
await sleep(200);
// Esc не меняет режим (в этом месте набора — обзор) и не выбрасывает из опыта
check('Esc закрывает поле сида и не меняет режим', await ev((mode) => document.getElementById('seed-pop').classList.contains('is-hidden') && window.wsApp.state().started && window.wsApp.cam.mode === mode, bad.mode), `режим ${bad.mode}`);

// 7b. мир без входа с земли: прогулка начинается на дорожке, а не в чистом поле.
// Вход с земли выращивает PATH, и не в каждом мире он есть к 36-му циклу (измерено 05.12.2026: 8 миров
// из 50; у пяти из них ближайший низкий настил — в 21–35 м от запасной точки у южного края, где прежде
// начинал посетитель: чистое поле и непонятно, что происходит). Сид 1001 — такой мир; это рамка меры.
await page.click('#seed-button');
await enterSeed('1001');
await ev(() => { window.wsApp.cam.setMode('orbit'); window.wsApp.cam.land(0.8); });
await page.waitForFunction(() => { const c = window.wsApp.cam; return c.mode === 'walk' && !c.landing; }, null, { timeout: 40000, polling: 200 });
const fieldStart = await ev(() => {
  const app = window.wsApp, cam = app.cam, w = cam.walk, nodes = app.view.walk.nodes;
  const nearest = (x, z) => nodes.reduce((b, n) => Math.min(b, Math.hypot(n.x - x, n.z - z)), Infinity);
  const low = nodes.filter((n) => n.y < 1.5);
  // взгляд: вдоль дорожки (на соседнюю точку своего маршрута) и в сторону мира — сколько построек впереди
  const me = nodes.reduce((b, n) => (Math.hypot(n.x - w.pos.x, n.z - w.pos.z) < Math.hypot(b.x - w.pos.x, b.z - w.pos.z) ? n : b), nodes[0]);
  const pts = (app.view.routeViews.get(me.owner) || {}).deckPts || [];
  const i = pts.findIndex((p) => Math.abs(p.x - me.x) < 1e-3 && Math.abs(p.y - me.y) < 1e-3 && Math.abs(p.z - me.z) < 1e-3);
  const fwd = [-Math.sin(w.yaw), -Math.cos(w.yaw)];
  const unit = (dx, dz) => { const l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
  const alongDeck = Math.max(0, ...[pts[i + 1], pts[i - 1]].filter(Boolean).map((p) => { const d = unit(p.x - me.x, p.z - me.z); return d[0] * fwd[0] + d[1] * fwd[1]; }));
  const city = [...app.sim.world.structures.values()].filter((S) => S.type !== 'infill').map((S) => [((S.x0 + S.x1 + 1) / 2 - 24) * 2 - w.pos.x, ((S.z0 + S.z1 + 1) / 2 - 24) * 2 - w.pos.z]);
  const ahead = city.filter(([dx, dz]) => { const d = unit(dx, dz); return d[0] * fwd[0] + d[1] * fwd[1] > 0.5; }).length;
  return {
    seed: app.state().seed, entrances: [...app.sim.path.routes.values()].filter((r) => r.entrance).length,
    walk: [+w.pos.x.toFixed(2), +w.y.toFixed(2), +w.pos.z.toFixed(2)], toNode: +nearest(w.pos.x, w.pos.z).toFixed(3), floor: +app.view.floorAt(w.pos.x, w.pos.z, w.y).toFixed(2), free: cam.free(w.pos.x, w.pos.z, w.y),
    facing: { alongDeck: +alongDeck.toFixed(3), ahead, total: city.length },
    field: { any: +nearest(0, 34).toFixed(1), low: low.length ? +Math.min(...low.map((n) => Math.hypot(n.x, n.z - 34))).toFixed(1) : null },
  };
});
check('рамка: в мире 1001 на 36-м цикле нет входа с земли', fieldStart.seed === 1001 && fieldStart.entrances === 0, JSON.stringify(fieldStart));
check('без входа с земли прогулка начинается на площадке дорожки: в центре узла настила (низ сети может лежать на земле — верх настила 0,3 м), на своей высоте, в свободном месте', fieldStart.walk[1] >= 0.29 && fieldStart.toNode < 0.05 && Math.abs(fieldStart.floor - fieldStart.walk[1]) < 0.05 && fieldStart.free, JSON.stringify(fieldStart));
check('прежде здесь было чистое поле: от запасной точки у южного края до ближайшего низкого настила больше 12 м', fieldStart.field.low !== null && fieldStart.field.low > 12, JSON.stringify(fieldStart.field));
check('взгляд — вдоль дорожки и в сторону мира (прежний выбор направления уводил в пустой горизонт: 1 постройка из 32)', fieldStart.facing.alongDeck > 0.99 && fieldStart.facing.ahead >= Math.max(3, fieldStart.facing.total * 0.25), JSON.stringify(fieldStart.facing));
await page.keyboard.down('KeyW');
await sleep(1400);
await page.keyboard.up('KeyW');
const along = await ev((from) => { const w = window.wsApp.cam.walk; return { y: +w.y.toFixed(2), moved: +Math.hypot(w.pos.x - from[0], w.pos.z - from[2]).toFixed(2), floor: +window.wsApp.view.floorAt(w.pos.x, w.pos.z, w.y).toFixed(2) }; }, fieldStart.walk);
check('по дорожке можно идти: после шага вперёд посетитель ушёл с места и по-прежнему на настиле', along.moved > 0.3 && along.y >= 0.29 && Math.abs(along.floor - along.y) < 0.1, JSON.stringify(along));
check('подсказка по-прежнему объясняет управление', await ev(() => /WASD/.test(document.getElementById('touch-hint').textContent)));
// обратно в мир 777 — остальные проверки идут в том же мире, что и до этого
await page.click('#seed-button');
await enterSeed('777');
await sleep(1500);
check('возврат в мир 777', await ev(() => window.wsApp.state().seed === 777));
await page.click('.lang-button[data-lang="en"]');
await sleep(200);
const en = await ev(() => ({ title: document.querySelector('#intro-heading').innerHTML.includes('LETTERS'), legend: document.getElementById('legend-note').textContent.slice(0, 12), manifest: document.getElementById('manifest-count').textContent, lang: document.documentElement.lang }));
check('английский: заголовок, легенда, манифест', en.title && /^[A-Z]/.test(en.legend) && /\d+ words/.test(en.manifest) && en.lang === 'en', JSON.stringify(en));
await page.click('.lang-button[data-lang="ru"]');
await page.click('#rules-button');
await sleep(300);
const modal = await ev(() => ({ open: !document.getElementById('rules-modal').classList.contains('is-hidden'), cards: document.querySelectorAll('.concept-card').length, rules: document.querySelectorAll('.rule-card-grid > div').length, manifestPar: document.querySelectorAll('#manifest p').length }));
check('окно «как это устроено»: шесть оснований, шесть правил, манифест', modal.open && modal.cards === 6 && modal.rules === 6 && modal.manifestPar >= 6, JSON.stringify(modal));
await page.keyboard.press('Escape');
await sleep(200);
check('окно закрывается клавишей Esc (и Esc больше не выкидывает из прогулки)', await ev(() => document.getElementById('rules-modal').classList.contains('is-hidden')));
await page.click('#rules-button');
await sleep(200);
await page.click('#modal-close');
check('окно закрывается кнопкой ×', await ev(() => document.getElementById('rules-modal').classList.contains('is-hidden')));
const download = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
await page.click('#export-button');
const dl = await download;
check('журнал выгружается файлом JSON', !!dl && /letters-from-space-\d+\.json/.test(dl.suggestedFilename()), dl ? dl.suggestedFilename() : 'загрузки не было');
await page.click('#sound-button');
check('звук выключается и включается кнопкой', await ev(() => window.wsApp.audio.isMuted() === true && document.getElementById('sound-button').classList.contains('is-off')));
await page.click('#sound-button');

console.log('8. видно, как говорит Tracery; небо и фасады — разницей кадров');
await ev(() => { const a = window.wsApp; a.pause(true); a.cam.setMode('walk'); });
await sleep(900);
const said = await ev(async () => {
  const app = window.wsApp;
  let last = null;
  for (let i = 0; i < 12; i++) {
    app.step();
    last = app.sim.events[app.sim.events.length - 1];
    if (last.kind === 'say' && last.status === 'applied' && last.effect.added > 0 && last.trace) break;
  }
  await new Promise((r) => setTimeout(r, 900));   // символы разворачиваются один за другим
  const el = document.getElementById('caption-steps');
  const shown = [...el.children].map((c) => (c.classList.contains('sym') ? c.querySelector('b').textContent : c.textContent)).join('');
  const card = app.view.announcePool.find((s) => s.life > 0 && s.card.title.includes('#' + last.cls + '#'));
  // последствие на подписи — ровно числа из журнала события: и добавленные, и снятые ячейки
  const added = last.effect.added, removed = last.effect.removed;
  const expect = [added ? '+' + added : '', removed ? '−' + removed : ''].filter(Boolean).join(' ');
  return { id: last.id, system: last.system, cls: last.cls, utterance: last.utterance, added, expect, steps: last.trace.steps.map((t) => (t.lit !== undefined ? t.lit : t.text)).join(''),
    chip: document.getElementById('caption-system').textContent, engine: document.getElementById('caption-engine').textContent, rule: document.getElementById('caption-rule').textContent,
    effect: document.getElementById('caption-effect').textContent, syms: el.querySelectorAll('.sym').length, shown,
    placard: card ? { title: card.card.title, note: card.card.note, tokens: card.card.tokens.map((t) => t.text), scale: +card.mesh.scale.x.toFixed(2), visible: card.mesh.visible } : null };
});
check('подпись называет Tracery, систему и правило класса — те самые, что в журнале', said.engine === 'TRACERY' && said.chip === said.system && said.rule === '#' + said.cls + '#', `${said.engine} · ${said.chip} · ${said.rule}`);
check('строка подписи собрана из шагов разворачивания настоящего дерева Tracery и равна высказыванию журнала', said.syms >= 2 && said.shown === said.utterance && said.steps === said.utterance, `${said.syms} символов: «${said.shown}» (событие #${said.id})`);
check('у подписи — последствие из журнала (добавленные и снятые ячейки — как в событии)', said.effect.length > 0 && said.effect === said.expect, `«${said.effect}» при +${said.added}`);
check('плашка над местом события: правило Tracery, шаги без пустышек, последствие; видна и держит угловой размер', !!said.placard && said.placard.title === `TRACERY · ${said.system} · #${said.cls}#` && said.placard.tokens.every((t) => typeof t === 'string' && t.length > 0) && said.placard.note.startsWith('+' + said.added) && said.placard.visible && said.placard.scale >= 0.42, JSON.stringify(said.placard));
// 8b. рисунок — в темпе мира; уплотнение появляется на месте.
// Ядро не ставит дом внутрь чужого (мера ядра: 0 вложенных коробок в 1496 рождениях на 20 мирах × 100 циклов),
// но рисунок мог показать такое: уплотление — клетки по всей области рядом с материей — росло «от земли»,
// и клетки ехали вверх от базы области сквозь соседние постройки; при ×4/×16 такт короче роста (2,4 с)
// и угасания (0,55 с): новая постройка вставала внутри ещё не выросшей или не рассыпавшейся.
const anim = await ev(() => {
  const app = window.wsApp, view = app.view;
  const paceRun = (speed) => {
    app.setSpeed(speed); app.pause(true);
    let fresh = null;
    for (let i = 0; i < 40 && !fresh; i++) {
      const from = app.sim.events.length;
      app.step();
      const f = [...view.structs.values()].filter((v) => v.S.eventId > from && v.born >= 0 && v.S.y0 === 1);
      if (f.length) fresh = f;
    }
    if (!fresh) return { none: true };
    const before = fresh.map((v) => v.mesh.scale.y);
    for (let i = 0; i < 5; i++) view.update(0.05);   // 0,25 с времени рисунка, без ожидания кадров
    return { none: false, pace: view.pace, before, after: fresh.map((v) => v.mesh.scale.y), types: fresh.map((v) => v.S.type) };
  };
  const fast = paceRun(16), slow = paceRun(1);
  // уплотнение, родившееся на этом шаге: фигура стоит на месте сразу, без роста от земли
  let infill = null;
  for (let i = 0; i < 80 && !infill; i++) {
    const from = app.sim.events.length;
    app.step();
    const v = [...view.structs.values()].find((x) => x.S.type === 'infill' && x.S.eventId > from);
    if (v) infill = { born: v.born, scale: v.mesh.scale.y, cells: v.cells, boxY0: v.S.y0 };
  }
  app.setSpeed(1); app.pause(true);
  return { fast, slow, infill };
});
check('при ×16 постройка растёт в темпе такта: не мелькает во всю высоту и за четверть такта дорастает до конца', !anim.fast.none && anim.fast.pace === 16 && anim.fast.before.every((s) => s < 0.01) && anim.fast.after.every((s) => s === 1), JSON.stringify(anim.fast));
check('контроль: при ×1 за те же 0,25 с постройка ещё растёт', !anim.slow.none && anim.slow.pace === 1 && anim.slow.after.some((s) => s > 0.01 && s < 0.9), JSON.stringify(anim.slow));
check('уплотнение появляется на месте сразу — его клетки не едут вверх сквозь соседние постройки', !!anim.infill && anim.infill.born < 0 && anim.infill.scale === 1 && anim.infill.cells > 0, JSON.stringify(anim.infill));
// Абляция: тот же кадр с выключенной разметкой фасадов / без облаков и звёзд отличается; контроль —
// два кадра одного и того же состояния (мир на паузе; меняется только медленный ветер в облаках).
const shotFile = async (name) => { await page.screenshot({ path: join(shotsDir, name), timeout: 60000 }); return name; };
// exclude — пара кадров «небо вкл / небо выкл»: пиксели, где небо заметно (разница > 8), пропускаются.
const diff = (a, b, exclude) => ev(async ({ a, b, exclude }) => {
  const load = async (f) => { const bmp = await createImageBitmap(await (await fetch('/test/tmp/shots/' + f + '?t=' + Date.now())).blob()); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const x = c.getContext('2d'); x.drawImage(bmp, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
  const A = await load(a), B = await load(b), X = exclude ? await load(exclude[0]) : null, Y = exclude ? await load(exclude[1]) : null;
  let sum = 0, n = 0, changed = 0;
  const dlt = (P, Q, i) => (Math.abs(P[i] - Q[i]) + Math.abs(P[i + 1] - Q[i + 1]) + Math.abs(P[i + 2] - Q[i + 2])) / 3;
  for (let i = 0; i < A.length; i += 4) {
    if (X && dlt(X, Y, i) > 8) continue;
    const d = dlt(A, B, i); sum += d; n++; if (d > 8) changed++;
  }
  return { mean: +(sum / Math.max(1, n)).toFixed(3), changed: +(changed / Math.max(1, n)).toFixed(3), share: +(n / (A.length / 4)).toFixed(3) };
}, exclude ? { a, b, exclude } : { a, b });
// Мера — разница кадров «вкл → выкл» — зависит от того, сколько фасада в кадре, а мир здесь каждый
// прогон новый (новый seed). Поэтому взгляд ставится на ближайшую мегаструктуру, журнал закрывается
// (он закрывал почти половину кадра), а эффекты последних событий — плашки и пыль — убираются из
// кадра напрямую. Ждать их угасания по часам нельзя: в headless кадр идёт секунду, шаг анимации
// ограничен 50 мс, и последние пылинки гаснут дольше минуты; пока они живы, контроль «вкл → вкл» меряет
// их, а не облака (04.12.2026: 0,576 против 0,08 у первого контроля). Для этой меры они посторонние:
// мир на паузе, новых событий нет.
const prep = await ev(() => {
  const app = window.wsApp, cam = app.cam, w = cam.walk, view = app.view, THREE = AFRAME.THREE;
  const eye = cam.eye(new THREE.Vector3());
  let best = null;
  for (const [id, v] of view.structs) {
    const c = new THREE.Box3().setFromObject(v.mesh).getCenter(new THREE.Vector3()), d = c.distanceTo(eye);
    if (!best || d < best.d) best = { id, d, c };
  }
  if (best) { const d = best.c.clone().sub(eye), len = d.length(); w.yaw = Math.atan2(-d.x, -d.z); w.pitch = Math.asin(d.y / len); }
  view.announcePool.forEach((s) => { s.life = 0; });
  view.pCount = 0;
  return { paused: app.state().paused, mode: cam.mode, structure: best && best.id, dist: best && +best.d.toFixed(1) };
});
check('перед абляцией мир на паузе, прогулка, взгляд на ближайшую мегаструктуру', prep.paused === true && prep.mode === 'walk' && prep.structure !== null, JSON.stringify(prep));
if (await ev(() => document.getElementById('research-toggle').getAttribute('aria-pressed') === 'true')) await page.click('#research-toggle');
await sleep(1800);
const A = await shotFile('ab-a-on.png');
await ev(() => window.wsApp.view.setFacades(false)); await sleep(700);
const B = await shotFile('ab-b-facades-off.png');
await ev(() => window.wsApp.view.setFacades(true)); await sleep(700);
const C = await shotFile('ab-c-on.png');
await ev(() => window.wsApp.view.setSkyDetail(false)); await sleep(700);
const D = await shotFile('ab-d-sky-off.png');
await ev(() => window.wsApp.view.setSkyDetail(true)); await sleep(700);
const E = await shotFile('ab-e-on.png');
// Меру фасадов берём на пикселях без неба (пара «небо вкл / выкл» — маска): облака идут по времени рендера,
// и на взгляде вверх контроль «вкл → вкл» по всему кадру меряет их дрейф (0,4), а не статичность зданий.
const ctl1 = await diff(A, C, [C, D]), facade = await diff(A, B, [C, D]), sky = await diff(C, D), ctl2 = await diff(C, E);
console.log('   разница кадров (средняя по каналам, доля пикселей > 8; фасады — без пикселей неба):', JSON.stringify({ 'контроль вкл→вкл': ctl1, 'фасады вкл→выкл': facade, 'небо вкл→выкл': sky, 'контроль вкл→вкл 2': ctl2 }));
check('фасады видно в кадре прогулки: без разметки кадр иной, контроль «вкл → вкл» почти не меняется', facade.mean > 0.8 && facade.changed > 0.02 && facade.mean > 6 * ctl1.mean + 0.1, JSON.stringify({ facade, ctl1 }));
check('небо видно в кадре: без облаков кадр иной, контроль тот же', sky.mean > 0.8 && sky.changed > 0.02 && sky.mean > 6 * ctl2.mean + 0.1, JSON.stringify({ sky, ctl2 }));
check('ошибок кадра нет (исключение в кадре не должно молча замораживать мир)', await ev(() => window.wsApp.state().frameErrors === 0), JSON.stringify(await ev(() => window.wsApp.frameErrors())));

const inv = await ev(() => window.wsApp.transparencies().reduce((m, o) => (m[o] = (m[o] || 0) + 1, m), {}));
const owners = Object.keys(inv);
check('прозрачные материалы — только из известного списка (лишних прозрачностей нет)', owners.every((o) => ['рамка площадки', 'рёбра монолитов', 'выделение', 'поля плотности MASS', 'сетка областей MASS', 'узлы решётки PATH', 'рёбра решётки PATH', 'перекрытые отрезки PATH', 'ореолы якорей PATH', 'пыль событий', 'свечение маршрутов PATH', 'исчезающий маршрут', 'связи происхождения', 'подписи высказываний'].includes(o)), owners.join(', '));
check('в мире видна речь: у последнего события есть живая плашка, и она гаснет', await (async () => {
  const c0 = await ev(() => window.wsApp.view.announcePool.filter((s) => s.life > 0).length);
  await ev(() => window.wsApp.step());
  const c1 = await ev(() => window.wsApp.view.announcePool.filter((s) => s.life > 0).length);
  return c1 > c0;
}), `${await ev(() => window.wsApp.view.announcePool.filter((s) => s.life > 0).length)} плашек живо`);
check('ничего не утекло: гаснущих маршрутов не больше живых', (inv['исчезающий маршрут'] || 0) <= (await ev(() => window.wsApp.state().routes)), `${inv['исчезающий маршрут'] || 0}`);
check('аномалий в обычном мире нет', (await ev(() => window.wsApp.state().anomalies.length === 0)));
const real = errors.filter((e) => !known(e));
check('ошибок страницы нет', real.length === 0, real.join(' | ').slice(0, 400));

await browser.close();
await server.close();
done();
