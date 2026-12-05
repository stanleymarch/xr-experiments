// ШЛЕМ В ОПЫТЕ. Соединяет оболочку (xr-shell.js) с миром: точка входа, подписи кнопок,
// субтитры высказываний, синхронизация восприятия и времени, выход обратно в плоскую прогулку.
import THREE from '../render/three.js';
import { installXrShell } from './xr-shell.js';
import { dicts } from './strings.js';

const START = { x: 0, y: 0, z: 34, yaw: Math.PI };   // запасная точка, если входа в сеть ещё нет
const MODES = ['human', 'mass', 'path'];
const presenting = (sceneEl) => !!(sceneEl.renderer && sceneEl.renderer.xr && sceneEl.renderer.xr.isPresenting);

export function installXr(deps) {
  const { sceneEl } = deps;
  const rig = sceneEl.querySelector('#ws-rig');
  const cameraEl = sceneEl.querySelector('#ws-camera');
  let lang = 'ru';
  const V = () => dicts[lang].vr;

  const shell = installXrShell({
    ...deps,
    state: () => ({ ...deps.state(), strings: { title: V().title } }),
    onEnter: () => { rigReady = true; deps.onEnter && deps.onEnter(); },
    onExit: () => {
      // обратно в плоский вид: риг в исходную точку, камеру снова ведёт плоский контроллер;
      // опыт получает точку, где стояли в шлеме, — прогулка продолжается там же
      const at = { x: rig.object3D.position.x, y: rig.object3D.position.y, z: rig.object3D.position.z, yaw: rig.object3D.rotation.y };
      rig.object3D.position.set(0, 0, 0); rig.object3D.rotation.set(0, 0, 0);
      cameraEl.object3D.position.set(0, 1.7, 0); cameraEl.object3D.rotation.set(0, 0, 0);
      deps.onExit && deps.onExit(at);
    },
  });
  let rigReady = false;

  // Пять кнопок перед глазами: их подписи всегда отражают текущее состояние опыта. Последняя — выход
  // из шлема в браузерный вид, где видна ссылка на каталог: прежде из опыта в шлеме выхода не было.
  const refresh = () => {
    const s = deps.state();
    shell.menu.setButtons([
      { id: 'mode', title: V().mode, note: V().modes[Math.max(0, MODES.indexOf(s.view))], active: true },
      { id: 'time', title: s.paused ? V().play : V().pause, note: V().speed.replace('{s}', s.speed) },
      { id: 'step', title: V().step, note: V().oneCycle },
      { id: 'sound', title: V().sound, note: s.soundOn ? V().on : V().off },
      { id: 'exit', title: V().exit, note: V().exitNote },
    ]);
    shell.menu.setTitle({ seed: V().seed.replace('{n}', s.seed), hint: V().controls });   // подвал: подсказка управления слева, сид справа
  };
  refresh();

  let supported = !!navigator.xr;
  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => { supported = ok; }, () => {});
  }

  const v = new THREE.Vector3();
  // вход — на площадку входного якоря, лицом к подъёму: в шлеме сразу видно, куда идти; входа с землёй
  // нет — опыт ставит на площадку дорожки (deps.entry); запасная точка — только без опыта под рукой
  const startPose = () => {
    const p = deps.entry && deps.entry();
    if (p) return p;
    // мир берём через геттер: до первого «нового мира» свойство api.sim ещё не присвоено
    const world = api.sim || (deps.sim && deps.sim());
    return world && world.startPose ? world.startPose() : START;
  };
  const api = {
    sim: null,
    menu: shell.menu,
    get available() { return supported || sceneEl.is('vr-mode'); },
    place() {
      const p = startPose();
      rig.object3D.position.set(p.x, p.y, p.z); rig.object3D.rotation.set(0, p.yaw, 0);
      cameraEl.object3D.position.set(0, 1.7, 0); cameraEl.object3D.rotation.set(0, 0, 0);
    },
    enter() {
      api.place();
      refresh();
      const s = sceneEl, warn = (err) => console.warn('[letters] вход в VR не удался', err);
      // Сцена уже «в VR» без настоящей сессии: браузер сам выдал странице сессию при загрузке
      // (sessiongranted), а A-Frame на тот момент не увидела гарнитуру и вошла запасным путём —
      // без настоящей сессии. Выходим из этого состояния и входим по-настоящему.
      if (s.is('vr-mode') && !presenting(s)) { try { s.exitVR(); } catch (_) { /* уже вышли */ } }
      const go = () => { try { const p = s.enterVR(); if (p && p.catch) p.catch(warn); } catch (err) { warn(err); } };
      // Способность проверяется на момент входа, а не запоминается при загрузке страницы: A-Frame
      // один раз спрашивает isSessionSupported при старте; если гарнитура (или эмулятор) объявилась
      // позже, вход пошёл бы мимо сессии. На настоящей гарнитуре проверка при загрузке уже истинна.
      if (!s.checkHeadsetConnected || s.checkHeadsetConnected()) { go(); return; }
      if (!navigator.xr || !navigator.xr.isSessionSupported) { warn(new Error('WebXR недоступен')); return; }
      navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
        if (!ok) { warn(new Error('гарнитура не подключена: immersive-vr не поддерживается')); return; }
        s.checkHeadsetConnected = () => true;   // тот же ответ, что A-Frame запомнила бы, увидев гарнитуру при загрузке
        go();
      }, warn);
    },
    exit() {
      const s = sceneEl;
      try { const p = s.exitVR(); if (p && p.catch) p.catch(() => {}); } catch (_) { /* сцена в «VR» без настоящей сессии — ниже */ }
      // Сцена может стоять в «vr-mode» без сессии (браузер выдал страницу, а гарнитуру A-Frame не увидела).
      // Тогда её выход бросает — у A-Frame нет сессии, у которой снять слушатель, — и выход отменялся
      // (так же ломался выход при старом имени компонента). Такой выход завершаем сами: состояние снято,
      // событие пришло — как при закрытии настоящей сессии. С настоящей сессией A-Frame успевает сама,
      // и здесь «vr-mode» уже нет.
      const session = s.xrSession || (s.renderer && s.renderer.xr && s.renderer.xr.getSession ? s.renderer.xr.getSession() : null);
      if (s.is('vr-mode') && !session) { s.removeState('vr-mode'); s.emit('exit-vr', { target: s }); }
    },
    setView() { refresh(); },
    setPaused() { refresh(); },
    setSpeed() { refresh(); },
    retranslate() { lang = deps.ui.lang; refresh(); },
    refresh,
    caption(card) { shell.caption.show(card); },
    update: (dt) => shell.update(dt),
    feet() { rig.object3D.getWorldPosition(v); return { x: v.x, y: v.y, z: v.z }; },
    state: () => ({ available: api.available, ...(window.wsXr ? window.wsXr.state() : {}), tickErrors: window.wsXr ? window.wsXr.tickErrors() : [] }),
  };
  return api;
}
