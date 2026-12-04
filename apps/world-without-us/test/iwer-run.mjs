// iwer-run.mjs — оркестратор IWER-теста «Писем из пространства».
//
// Что делает: стейджит опыт в apps/weather-room/letters-test (только origin дев-сервера IWSDK даёт
// XR-эмуляцию — сама погода здесь ни при чём), поднимает рантайм с управляемым браузером без окна,
// прогоняет test/iwer/xr-session.mjs в живой сессии эмулятора и убирает за собой.
// По образцу apps/lantern-void/test/iwer-run.mjs.
//
// Запуск из корня репозитория:  node apps/world-without-us/test/iwer-run.mjs
import {cpSync, mkdirSync, rmSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const WS = join(ROOT, 'apps', 'weather-room')      // рабочая область рантайма IWSDK
const SRC = join(ROOT, 'apps', 'world-without-us')
const STAGE = join(WS, 'letters-test')
const SCRIPT = join(WS, 'iwer-xr-session.mjs')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// npx на Windows — это npx.cmd, поэтому запуск через shell.
const cli = (args, capture = false) =>
  spawnSync('npx', ['@iwsdk/cli', ...args], {cwd: WS, shell: true, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'})
const runtimeStatus = () => (cli(['dev', 'status'], true).stdout || '')

function stage() {
  rmSync(STAGE, {recursive: true, force: true})
  mkdirSync(STAGE, {recursive: true})
  for (const name of ['index.html', 'style.css']) cpSync(join(SRC, name), join(STAGE, name))
  cpSync(join(SRC, 'src'), join(STAGE, 'src'), {recursive: true})
  cpSync(join(SRC, 'test', 'iwer', 'xr-session.mjs'), SCRIPT)
}

// Рантайм IWER общий для всех IWSDK-приложений машины (порт 8081). Если он уже был поднят кем-то ещё —
// пользуемся им и не трогаем; погасить можно только тот, что подняли сами.
let startedRuntime = false

function cleanup() {
  rmSync(STAGE, {recursive: true, force: true})
  rmSync(SCRIPT, {force: true})
  if (startedRuntime) cli(['dev', 'down'], true)
}

async function main() {
  console.log('== стейджинг letters-test в apps/weather-room')
  stage()
  try {
    console.log('== рантайм IWER')
    if (!/"running": true/.test(runtimeStatus())) {
      startedRuntime = true
      // Управляемый браузер рантайма — единственный носитель эмулятора и автоматизации: с --no-open он не
      // запускается вовсе («Managed browser launch is disabled»), и живой сессии нет. Поэтому --headless:
      // браузер открывается без окна (погодное приложение больше не появляется на экране), и скрипт сессии
      // сразу переводит его страницу на страницу опыта.
      // До трёх попыток с паузой: под нагрузкой машины плагин рантайма не успевает за свои 1,5 с спросить
      // у PowerShell время рождения процесса и гасит сервер с кодом 1 («Cannot establish this process
      // birth identity … Retry startup»). Это не ошибка опыта; последняя ошибка печатается целиком.
      const args = ['dev', 'up', '--allow-browser-automation', '--headless', '--timeout', '120000']
      for (let attempt = 1; attempt <= 3; attempt++) {
        const up = cli(args, true)
        if (up.status === 0) break
        console.log(`   попытка ${attempt}: рантайм не поднялся (код ${up.status})`)
        if (attempt === 3) {
          console.log(((up.stdout || '') + (up.stderr || '')).slice(-1500))
          throw new Error('рантайм IWER не поднялся за три попытки')
        }
        await sleep(6000)
      }
    } else console.log('рантайм уже поднят не нами — используется и остаётся работать')
    for (let attempt = 1; attempt <= 12; attempt++) {
      await sleep(7000)
      if (/"browserCommandReady": true/.test(runtimeStatus())) {
        console.log(`готов (попытка ${attempt})`)
        break
      }
    }
    console.log('== прогон')
    const run = cli(['browser', 'run', 'iwer-xr-session.mjs', '--workspace', '.', '--timeout', '110000'])
    process.exitCode = run.status === 0 ? 0 : 1
  } finally {
    console.log('== очистка')
    cleanup()
  }
}

main().catch((err) => {
  console.error(err)
  cleanup()
  process.exit(1)
})
