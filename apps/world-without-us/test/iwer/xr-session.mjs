// xr-session.mjs — IWER-тест «Писем из пространства» в живой XR-сессии эмулятора:
// что происходит ПОСЛЕ enter-vr. Сессия входит, шлемовое меню в зоне по правилам Meta,
// мир идёт внутри сессии, субтитр высказывания Tracery перед глазами, ходьба и поворот стиками,
// луч → триггер → смена восприятия, кнопки Y/B, место посетителя. Запускается через test/iwer-run.mjs.
export default async ({page, cdp}) => {
  let failed = 0, skipped = 0
  const check = (name, cond, detail = '') => {
    console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
    if (!cond) failed++
  }
  try { await cdp.send('Network.clearBrowserCache'); await cdp.send('Network.setCacheDisabled', {cacheDisabled: true}) } catch (_) {}

  // всё, что печатает страница, — в лог прогона: ошибки входа в A-Frame глотаются молча
  const consoleLines = []
  page.on && page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleLines.push(m.type() + ': ' + m.text().slice(0, 240)) })
  page.on && page.on('pageerror', (e) => consoleLines.push('pageerror: ' + String(e.message).slice(0, 240)))
  await page.goto('https://localhost:8081/letters-test/index.html?t=' + Date.now(), {waitUntil: 'domcontentloaded'})
  await page.waitForFunction(() => !!window.wsApp, null, {timeout: 45000, polling: 300})
  await page.waitForTimeout(700)
  // журнал XR-событий сцены — чтобы провал входа был читаемым
  await page.evaluate(() => { window.__xrLog = []; const s = document.getElementById('ws-scene'); for (const n of ['enter-vr', 'exit-vr']) s.addEventListener(n, () => window.__xrLog.push(n + '@' + Math.round(performance.now()))); })
  // Состояние до нашего входа. Прежде здесь A-Frame входила в «VR» сама и без сессии: компонент xr-mode-ui
  // стоял под старым именем (vr-mode-ui), то есть был включён, и при загрузке вызывала offerSession.
  // Теперь до кнопки сцена не в «VR» вовсе (или в настоящей сессии, если браузер выдал её сам).
  const pre = await page.evaluate(() => { const s = document.getElementById('ws-scene'); return { started: window.wsApp.state().started, vrMode: s.is('vr-mode'), presenting: !!(s.renderer.xr.isPresenting), headsetAframe: AFRAME.utils.device.checkHeadsetConnected(), hasXr: !!navigator.xr } })
  console.log('  шаг: страница загружена — ' + JSON.stringify(pre))
  check('до кнопки сцена не в липовом «VR» (A-Frame не входит сама без сессии)', pre.vrMode === false || pre.presenting === true, JSON.stringify(pre))
  // Вход в шлем — своей кнопкой пролога (тот же путь, что у человека): настоящий клик даёт странице
  // пользовательское активирование, без которого браузер не открывает XR-сессию.
  let how = 'настоящий клик по кнопке пролога'
  if (pre.started) how = 'сессия началась без кнопки (браузер выдал её странице) — опыт уже идёт'
  else try { await page.click('#intro-vr-button', {timeout: 15000}) }
  catch (e) { how = 'DOM-клик (клик не удался: ' + String(e && e.message).slice(0, 90) + ')'; await page.evaluate(() => window.wsApp.start('vr')) }
  console.log('  шаг: вход в шлем —', how)
  await page.waitForFunction(() => document.getElementById('ws-scene')?.hasLoaded === true, null, {timeout: 20000})
  console.log('  шаг: сцена загружена')
  try {
    await page.waitForFunction(() => window.wsXr && window.wsXr.state().menuOpen === true, null, {timeout: 45000})
  } catch (err) {
    // не открылось: снимок состояния, чтобы провал был читаемым
    const d = await page.evaluate(() => {
      const s = document.getElementById('ws-scene'), a = window.wsApp
      return { xr: (() => { try { return window.wsXr ? window.wsXr.state() : null } catch (e) { return 'state() throws: ' + e.message } })(), inVr: a.state().inVr, started: a.state().started, frameErrors: a.frameErrors(), vrMode: s.is('vr-mode'), xrLog: window.__xrLog, headset: s.checkHeadsetConnected(), session: !!s.xrSession, rig: s.querySelector('#ws-rig').object3D.position.toArray().map((v) => +v.toFixed(2)), cycle: a.state().cycle }
    })
    let probe = null
    try {
      probe = await page.evaluate(() => new Promise((res) => {
        const out = { supported: null, request: null }
        const timer = setTimeout(() => { out.request = 'requestSession: нет ответа за 6 с'; res(out) }, 6000)
        navigator.xr.isSessionSupported('immersive-vr').then((ok) => { out.supported = ok }, (e) => { out.supported = 'ошибка: ' + e.message })
        navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] }).then((s) => { clearTimeout(timer); out.request = 'сессия получена'; s.end().catch(() => {}); res(out) }, (e) => { clearTimeout(timer); out.request = 'отклонено: ' + e.name + ' — ' + e.message; res(out) })
      }))
    } catch (e) { probe = 'проба не удалась: ' + String(e.message).slice(0, 160) }
    console.log('  проба navigator.xr: ' + JSON.stringify(probe))
    console.log('  консоль страницы: ' + JSON.stringify(consoleLines.slice(-12)))
    console.log('  меню не открылось; состояние: ' + JSON.stringify(d).slice(0, 1500))
    throw err
  }
  console.log('  шаг: меню открыто по позе гарнитуры')

  // 1. Сессия, тик, меню по чек-листу Meta (все числа — из wsXr.state().menu).
  const m1 = await page.evaluate(() => ({ ...window.wsXr.state(), cycle: window.wsApp.state().cycle, errs: window.wsXr.tickErrors() }))
  const g = m1.menu
  check('VR-сессия вошла (рендерер презентует)', m1.sessionActive && m1.presentRendering, `isPresenting=${m1.presentRendering}`)
  check('ошибок тика нет', m1.errs.length === 0, JSON.stringify(m1.errs).slice(0, 160))
  check('Meta: меню в 1.0–2.0 м, центр на 10–20° ниже глаз, без крена, перпендикулярно', g.dist >= 1 && g.dist <= 2 && g.below >= 10 && g.below <= 20 && Math.abs(g.roll) < 1 && g.perpendicular > 0.99,
    `${g.dist} м, ${g.below}°, roll ${g.roll}°, dot ${g.perpendicular}`)
  check('Meta: буквы ≥ 1.49°, панель в первичной зоне', g.letterDeg >= 1.49 && g.top <= 30 && g.bottom >= -30, `${g.letterDeg}°, от ${g.top}° до ${g.bottom}°`)
  const iwerButtons = await page.evaluate(() => window.wsXr.buttons())
  check('в меню пять кнопок с живыми подписями, пятая — выход в браузерный вид', iwerButtons.length === 5 && iwerButtons.every((b) => b.title) && iwerButtons[4].id === 'exit', JSON.stringify(iwerButtons.map((b) => b.title)))
  const iwerSeed = await page.evaluate(() => ({ title: window.wsXr.title(), seed: window.wsApp.state().seed }))
  check('в подвал меню передан сид мира', iwerSeed.title.seed === 'seed ' + iwerSeed.seed, JSON.stringify(iwerSeed))
  check('скорость ходьбы — 2,4 м/с (решение автора, без виньетки)', m1.speedLimit === 2.4, `${m1.speedLimit} м/с`)
  // Один луч из контроллера: laser-controls при подключении контроллера включает собственную линию луча —
  // в шлеме было два луча. Здесь контроллеры настоящие (подключились): cursor ставится тем же обработчиком
  // laser-controls, что и showLine: true, — по нему видно, что обработчик в этой сессии выполнялся.
  const laser = await page.evaluate(() => ['ws-left', 'ws-right'].map((id) => { const el = document.getElementById(id), rc = el.components.raycaster
    return { id, connected: !!el.components.cursor, showLine: rc ? rc.data.showLine : null, line: el.hasAttribute('line'), obj: !!el.getObject3D('line') } }))
  check('один луч из контроллера: собственная линия laser-controls погашена у обоих контроллеров настоящей сессии', laser.every((l) => l.connected && l.showLine === false && !l.line && !l.obj), JSON.stringify(laser))

  // 2. Мир идёт ВНУТРИ сессии; субтитр высказывания Tracery — перед глазами.
  await page.waitForTimeout(4500)
  const s2 = await page.evaluate(() => ({ cycle: window.wsApp.state().cycle, errs: window.wsXr.tickErrors(), frameErrors: window.wsApp.frameErrors(), caption: window.wsXr.state().caption, menuOpen: window.wsXr.state().menuOpen }))
  check('мир живёт в сессии: цикл растёт', s2.cycle > m1.cycle, `${m1.cycle} → ${s2.cycle}`)
  check('ошибок тика и кадра по-прежнему нет', s2.errs.length === 0 && s2.frameErrors.length === 0, JSON.stringify([s2.errs, s2.frameErrors]).slice(0, 160))
  // мир идёт и при открытом меню — субтитр тогда стоит ниже панели и дальше (1,46 м); буквы — те же 1,6°
  check('субтитр высказывания виден: правило Tracery, шаги разворачивания, последствие; буквы ≥ 1,49°', s2.caption.visible && /^TRACERY · (MASS|PATH) · #[a-z_]+#$/.test(s2.caption.title) && s2.caption.tokens >= 3 && s2.caption.note.length > 0 && Math.abs(s2.caption.dist - (s2.menuOpen ? 1.464 : 1.249)) < 0.03 && s2.caption.letterDeg >= 1.49, JSON.stringify({ menuOpen: s2.menuOpen, ...s2.caption }))

  // 3. Ходьба при открытом меню (стики не заперты).
  const walk = await page.evaluate(() => new Promise((res) => {
    const rig = document.getElementById('ws-rig').object3D
    const left = document.getElementById('ws-left')
    const p0 = rig.position.clone()
    left.dispatchEvent(new CustomEvent('thumbstickmoved', {detail: {x: 0, y: -1}}))
    setTimeout(() => {
      left.dispatchEvent(new CustomEvent('thumbstickmoved', {detail: {x: 0, y: 0}}))
      const p1 = rig.position
      // вход стоит на площадке входного якоря и повёрнут к подъёму: «вперёд» — это направление рига, а не центр мира
      res({moved: Math.hypot(p1.x - p0.x, p1.z - p0.z), rise: p1.y - p0.y, menuOpen: window.wsXr.state().menuOpen})
    }, 1800)
  }))
  check('ходьба при открытом меню: риг идёт вперёд (к пандусу)', walk.menuOpen && walk.moved > 0.3, `${walk.moved.toFixed(2)} м, подъём ${walk.rise.toFixed(2)} м`)

  // 3b. Прыжок — кнопка A (abuttondown) в настоящей сессии: подъём на 0,3 м и приземление туда же.
  // Опрос по таймеру: в настоящей сессии rAF страницы может не обслуживаться.
  await page.waitForTimeout(600)
  const jump = await page.evaluate(() => new Promise((res) => {
    const rig = document.getElementById('ws-rig').object3D
    const right = document.getElementById('ws-right')
    const y0 = rig.position.y, x0 = rig.position.x, z0 = rig.position.z
    let peak = -1e9
    right.dispatchEvent(new CustomEvent('abuttondown', {bubbles: true}))
    const t0 = performance.now()
    const tick = () => {
      peak = Math.max(peak, rig.position.y)
      if (performance.now() - t0 < 1500) setTimeout(tick, 12)
      else res({rise: peak - y0, back: rig.position.y - y0, drift: Math.hypot(rig.position.x - x0, rig.position.z - z0), airborne: window.wsXr.state().airborne})
    }
    setTimeout(tick, 12)
  }))
  check('кнопка A прыгает в настоящей сессии: 0,3 м вверх и приземление туда же', jump.rise >= 0.25 && jump.rise <= 0.32 && Math.abs(jump.back) < 0.03 && jump.drift < 0.03 && !jump.airborne, JSON.stringify(jump))

  // 4. Снап-поворот на 30°.
  const snap = await page.evaluate(() => new Promise((res) => {
    const rig = document.getElementById('ws-rig').object3D
    const right = document.getElementById('ws-right')
    const yaw0 = rig.rotation.y
    right.dispatchEvent(new CustomEvent('thumbstickmoved', {detail: {x: 1, y: 0}}))
    setTimeout(() => {
      right.dispatchEvent(new CustomEvent('thumbstickmoved', {detail: {x: 0, y: 0}}))
      res({deg: Math.round((rig.rotation.y - yaw0) * 180 / Math.PI)})
    }, 600)
  }))
  check('снап-поворот ровно 30°', Math.abs(Math.abs(snap.deg) - 30) < 1, `${snap.deg}°`)

  // 5. Луч → триггер → смена восприятия (тот же путь, что и на устройстве).
  // Позу контроллера тест задаёт сущности. Управляемый эмулятор рантайта перезаписывает её каждый кадр
  // своей (рука в 45° вниз — мимо меню): если поза не удержалась, наведение здесь проверить нечем, и
  // две проверки честно пропускаются с причиной — этот путь проверен на имитации настоящей сессии
  // (test/xr-scenarios.mjs, раздел 4a). Пропуск печатается с причиной и входит в итог отдельным числом:
  // пройденным он не считается.
  const aim = await page.evaluate(async () => {
    const THREE = AFRAME.THREE, s = document.getElementById('ws-scene')
    const ctrl = document.getElementById('ws-right'), rig = document.getElementById('ws-rig').object3D
    const btn = window.wsXr.buttons().find((b) => b.id === 'mode')
    const target = new THREE.Vector3(...btn.center)
    const head = s.camera.getWorldPosition(new THREE.Vector3())
    const origin = head.clone().add(new THREE.Vector3(0.22, -0.38, -0.25))
    const dir = target.clone().sub(origin).normalize()
    rig.updateMatrixWorld(true)
    const inv = rig.matrixWorld.clone().invert()
    const wantP = origin.clone().applyMatrix4(inv)
    const qInv = rig.getWorldQuaternion(new THREE.Quaternion()).invert()
    const wantQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir.applyQuaternion(qInv))
    ctrl.object3D.position.copy(wantP)
    ctrl.object3D.quaternion.copy(wantQ)
    await new Promise((r) => setTimeout(r, 1600))
    const held = ctrl.object3D.position.distanceTo(wantP) < 0.02 && Math.abs(ctrl.object3D.quaternion.dot(wantQ)) > 0.99
    return { hover: window.wsXr.hover(), held, seen: ctrl.object3D.position.toArray().map((v) => +v.toFixed(2)) }
  })
  if (aim.held) {
    check('луч наводится на кнопку восприятия', aim.hover === 0, `hover=${aim.hover}`)
    await page.evaluate(() => window.wsXr.pressButton('trigger'))
    await page.waitForTimeout(700)
    const view = await page.evaluate(() => ({ view: window.wsApp.state().view, note: window.wsXr.buttons()[0].note, fog: window.wsApp.view.scene.fog.color.getHexString() }))
    check('триггер переключает восприятие: человек → MASS', view.view === 'mass' && view.note === 'MASS' && view.fog === '1a2431', JSON.stringify(view))
  } else {
    skipped = 2
    console.log(`  [ПРОПУЩЕНО] луч → триггер → смена восприятия: эмулятор держит свою позу контроллера (${aim.seen.join(' ')} вместо заданной), наведение из теста невозможно; проверено на имитации сессии (xr-scenarios, 4a)`)
  }

  // 6. Кнопки Y и B.
  await page.evaluate(() => window.wsXr.pressButton('y'))
  await page.waitForFunction(() => window.wsXr.state().menuOpen === false, null, {timeout: 8000})
  await page.evaluate(() => window.wsXr.pressButton('y'))
  await page.waitForFunction(() => window.wsXr.state().menuOpen === true, null, {timeout: 8000})
  const g2 = await page.evaluate(() => window.wsXr.state().menu)
  check('Y закрывает и открывает меню по настоящей голове', g2.menuY > 0.6 && g2.dist >= 1 && g2.dist <= 2 && Math.abs(g2.roll) < 1, `menuY ${g2.menuY}, ${g2.dist} м`)
  await page.evaluate(() => window.wsXr.pressButton('b'))
  await page.waitForFunction(() => window.wsXr.state().menuOpen === false, null, {timeout: 8000})
  check('B закрывает меню', true)

  // 7. Место посетителя в шлеме.
  const res = await page.evaluate(() => ({ reserved: window.wsApp.state().reserved, errs: window.wsXr.tickErrors(), frameErrors: window.wsApp.frameErrors() }))
  check('место посетителя зарезервировано в сессии', Array.isArray(res.reserved), JSON.stringify(res.reserved))
  check('ошибок тика и кадра в конце нет', res.errs.length === 0 && res.frameErrors.length === 0, JSON.stringify([res.errs, res.frameErrors]).slice(0, 160))

  console.log(`  == IWER: ${failed ? failed + ' failed' : 'все проверки пройдены'}${skipped ? ` (${skipped} пропущено — см. выше)` : ''} ==`)
  return {failed, skipped}
}
