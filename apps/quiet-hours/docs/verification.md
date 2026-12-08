# Верификация QUIET//HOURS — фактический протокол

Дата приёмки: 2026-12-05 — 2026-12-08. Все команды — из `apps/quiet-hours` (ветка `feat/quiet-hours`, worktree `xr-experiments-quiet-hours`).

Хост: Linux x64 **без GPU** (виртуальный VGA Cirrus Logic GD 5446, нет Vulkan ICD), Node 24.22.0, Chromium for Testing 159 (headless, программный WebGL), **гарнитура не подключалась** (`metavr device list` → `No devices connected`). Числа ниже получены на этом хосте и не переносятся на аппаратную частоту кадров Quest.

## 1. Сводка

| Команда | Результат |
|---|---|
| `npm run typecheck` | **0 ошибок** |
| `npx vitest run` (unit + integration) | **23 файла, 355 тестов, все пройдены** |
| `npm run build` | **OK**; `dist/` ≈ 38 МБ: worker модели, ORT WASM 26.9 МБ, текстуры ≈ 6.5 МБ, HDRI 0.86 МБ, шрифты, replays, UIKitML; относительные URL |
| `npm run test:e2e` | **57 passed, 2 skipped, 0 failed, 0 flaky** (12.4 мин); статический сервер `test/serve-dist.mjs` под префиксом `/xr-experiments/iwsdk/quiet-hours/` |
| `npm run test:xr` (managed runtime IWSDK, IWER) | **XR PASS (10/10)** |
| `npm run bench:model -- --model lfm --cases 12 --max-new-tokens 192` | **NOT VERIFIED** — на хосте нет WebGPU-адаптера (см. §5) |

Приёмка e2e выполнялась на одном свежем `npm run build`; порт задавался через `QUIET_HOURS_E2E_PORT=4187`, чтобы не конфликтовать с параллельными прогонами. Два пропущенных теста — Enter-VR в мобильном проекте (по дизайну там проверяется только стартовый экран).

## 2. Юнит- и интеграционные тесты (355)

| Файл | Тестов | Что покрывает (строки поведенческой матрицы) |
|---|---:|---|
| `test/unit/simulation/core.test.ts` | 42 | Протокол (все действия, malformed/NaN/unknown → rejection без изменений), Геометрия (путь, capacity, resize блокирует лестницу), shared light (reach, rate limit), Гости/объекты (лимиты), lifecycle звуков |
| `test/integration/simulation-session.test.ts` | 9 | Импорт/Replay (replay = live, seek, tamper → отказ), Сохранение (checkpoint), метрики конфликта |
| `test/unit/contracts.test.ts` | 7 | Граница layout↔scene (`toScene`/`toLayout`/yaw), потолок со скосами, схема CognitiveRevision |
| `test/unit/agents/cognition.test.ts` | 22 | Контексты (чужая память не попадает в observation), правила, композиции, процедурная когниция |
| `test/integration/agents-runtime.test.ts` | 22 | Shared light feedback (сначала MOVE к выключателю), Отмена/пауза (stop/timeout, поздний результат игнорируется), WAIT задерживает ход, одна генерация в полёте, ремонт |
| `test/unit/interaction/logic.test.ts` | 11 | Конверт верхней полки, veil, reach, цели телепорта, таблица команд |
| `test/unit/audio/audio-engine.test.ts` | 23 | Телесность/звук: mute синхронно, лимитер ≤ 0.89, STOP реально отключает узлы |
| `test/unit/sensors/sensors.test.ts` | 19 | Реальные физические входы (агрегаты, consent-gating, синтетический DEMO-источник) |
| `test/unit/storage/store.test.ts` + `test/integration/storage-envelope.test.ts` | 25 | Сохранение, Импорт (oversize/truncated/unsupported/non-monotonic → отказ), quota → memory-only |
| `test/unit/replay/*.test.ts` | 13 | SCRIPTED//DEMO детерминирован, replay provider |
| `test/unit/remote/provider.test.ts` | 46 | Ошибки inference (429/401/402/403/5xx/offline), guard'ы нулевой цены, бюджет, Privатность ключа, Web Locks (заглушка повторяет запрет `signal`+`ifAvailable`) |
| `test/unit/inference/*.test.ts` | 31 | Кеш модели (полные тела, SHA-256, temp-записи), статусы, протокол воркера |
| `test/unit/ui/ui.test.ts` | 11 | RU/EN словари, notice-коды, атлас кириллицы |
| `test/unit/environment/*.test.ts` | 74 | Геометрия комнаты, освещение (`lampOutput`, glare), посадка матрасов, тела/ткани/предметы |

Офлайн-рендер звука (Chromium `OfflineAudioContext`, 48 кГц, 2 с на звук): все 7 синтезов незаглушены; пик/СКЗ: click 0.0096/0.0003, creak 0.0160/0.0026, rustle 0.0556/0.0037, step 0.0839/0.0103; при 100-кратной перегрузке лимитер держит пик 0.890.

## 3. E2E на production-сборке (57 passed)

| Файл | desktop 1366×768 | desktop 1024×768 | mobile 390×844 |
|---|---|---|---|
| `start.spec.ts` | 6/6 | 6/6 | 5/5 (+2 skipped) |
| `session.spec.ts` | 9/9 | 9/9 | — |
| `replay.spec.ts` | 6/6 | — | — |
| `privacy.spec.ts` | 2/2 | — | — |
| `network-gates.spec.ts` | 7/7 | — | — |
| `a11y-basics.spec.ts` | 4/4 | 4/4 | — |

Проверено реально: RU↔EN, `#enter-vr` отключён до старта сессии, отсутствие overflow на 1024 и 390; **Gate A** — в SCRIPTED//DEMO ноль запросов к `openrouter.ai`/`huggingface.co`, все ассеты same-origin 200 с корректным MIME (неожиданный 404/HTML-вместо-WASM валит тест); **Gate B** — при выборе REMOTE только публичный каталог, `/api/v1/key` без ключа не вызывается, ошибки каталога показываются; **Gate C** — с заглушенным ключом и заглушенными completions запрос содержит ровно guard'ы (`provider.allow_fallbacks=false`, нулевые `max_price`, без `models[]`), не раньше срока первого хода, ≤ 1 генерация / 6 с. **Заглушки Gate C — не доказательство live inference.** Приватность: до opt-in `getUserMedia` не вызывается; sentinel-ключ отсутствует в IndexedDB (`quiet-hours`, `quiet-hours-model-cache`), экспорте и консоли; автономия после Cohabitation без подсказок; Pause замораживает время, Mute, Exit; replay 0.25×/1×/4×, seek, fork; клавиатура доводит до Start/Pause/Mute/Exit, Esc → пауза; уведомления в live-регионах.

Адаптации среды отмечены в конфиге: кадры анимации батчатся по 800 мс и `deviceScaleFactor: 0.5` — на хосте программный WebGL (1–2 с/кадр в полной плотности).

### Дефекты, найденные наборами в чужом коде и исправленные

1. `session.paused` не обновлялся в снимке (кнопка не переключалась на Resume).
2. Согласие на микрофон не передавалось в sensor hub (0 вызовов `getUserMedia`).
3. Дублирующийся дискриминатор `response` в Zod-протоколе воркера модели.
4. Два конкурирующих обработчика Esc (interaction открывал LAB, UI ставил паузу; один нажатие → закрыть→открыть). Теперь владелец один — DOM UI (capture-фаза).
5. `OpenRouterProvider.initialize()` никто не вызывал — провайдер оставался в `idle`.
6. `navigator.locks.request` вызывался с `signal` + `ifAvailable` вместе — Chrome `NotSupportedError`, remote-когниция никогда не достигала `ready`. Юнит-тест пропускал это (заглушка без `locks`); заглушка теперь повторяет запрет спецификации.

## 4. XR в managed runtime (IWER) — XR PASS (10/10)

`npm run test:xr`: браузер готов → XR-сессии нет → reload → **SCRIPTED//DEMO стартует через настоящие элементы управления** (`select` + кнопка «Начать на компьютере») → `#enter-vr` → `immersive-vr` активна → скриншот → состояние устройств читается → мировая кнопка `exit-button` на панели безопасности → ray select → сессии нет. `world.xr.offer: none`: вход только явной кнопкой; в XR DOM-оверлей недоступен, поэтому выход — через мировую панель (`xr look-at` + `xr select`).

Не проверено в IWER и вынесено в NOT VERIFIED: контроллеры/руки на реальной гарнитуре, seated-режим на физической голове,72 FPS.

## 5. Комната: программные измерения (финальная сборка, 2026-12-08 02:24)

`npx @iwsdk/cli browser run test/unit/environment/capture-room.mjs` (без сессии — комната в фазе Alone):

| Вид | calls / triangles | Стена (sRGB) | Кадр (sRGB) | Glare | Теневой источник |
|---|---:|---:|---:|---:|---|
| entrance-day-high (лампа 0, день) | 64 / 8 460 | 0.696 | 0.403 | 0 | окно (daylight) |
| entrance-day-low | 63 / 7 268 | 0.696 | 0.404 | 0 | окно, shadow map 512 |
| window-door-high | 63 / 7 212 | 0.768 | 0.506 | 0 | окно |
| upper-berth-high | 38 / 5 468 | 0.750 | 0.484 | 0 | окно |
| lower-berth-high | 37 / 5 244 | 0.340 | 0.406 | 0 | окно |
| **upper-berth-lamp-high** | 39 / 5 470 | 0.930 | 0.573 | **0.688** | лампа |
| entrance-night-high (лампа 1) | 65 / 8 462 | 0.780 | 0.469 | 0.235 | лампа |
| entrance-night-low | 64 / 7 270 | 0.762 | 0.466 | 0.235 | лампа, shadow map 512 |
| **entrance-dark-high (лампа 0, ночь)** | 57 / 7 788 | **0.116** | **0.096** | 0 | нет |

Включение/выключение лампы буквально меняет освещение: стена 0.78 ↔ 0.12, кадр 0.47 ↔ 0.10. С верхней полки (глаза 1.68/2.05/1.05) лампа слепит (glare 0.69), от входа — 0.24, при выключенной лампе — 0. Небо (Kloppenheim 01 Pure Sky, вечернее пасмурное, CC0) присутствует как фон и видно через проём. Бюджеты выдержаны (цель: high ≤ 140 calls / ≤ 250k треугольников, low ≤ 80 calls). Управления отвечают (дверь, окно, штора, крышка ноутбука), veil включается, все 6 interaction-anchors на месте.

**Визуальная приёмка изображений не выполнялась агентом-оркестратором: в этой сессии модель не получала содержимое картинок.** Оценка «как выглядит» опирается на числа выше и на просмотр скриншотов автором; более раннее сообщение о «визуальном обзоре» шести кадров было ошибкой и не считается доказательством. Отдельная дизайнерская рецензия не проводилась. Скриншоты: `artifacts/room-*.png`, `artifacts/xr-session.png`, `artifacts/start-screen.png`.

## 6. NOT VERIFIED (честный список)

1. **Физический Quest 3** — гарнитура не подключалась. Не проверены: вход через offer `none`, контроллеры и руки, seated на верхней полке на реальной голове, safety/system exit, пространственный звук и разрешение микрофона, совместная нагрузка WebGPU + WebXR, фактический frame time. 72 FPS — цель, не результат.
2. **Реальная локальная модель** — `requestAdapter()` вернул `null` без форсируемых флагов; отчёты: `artifacts/bench/lfm-192-2026-12-07T04-00-23-064Z.json` (0 запросов к Hub, ничего не скачано) и `lfm-cache-only-2026-12-07T04-00-48-663Z.json` (кеш-цикл: 5 малых файлов + граф скачаны, сверены по SHA-256, пережили рестарт воркера — 3 486 639 Б; внешний файл 293 МБ прерван на ~83 % квотой хранилища, диск хоста заполнен на 93 %). Числа валидности/latency, 192 vs 384 токенов и время компиляции не измерены; резерв Qwen не запускался (критерий не достигнут).
3. **Live OpenRouter** — ключ не вводился. Реально проверено без ключа: `GET /api/v1/models` из браузера — HTTP 200, CORS читается, 12 text-моделей `:free` с нулевой ценой. Gate C — заглушки.
4. **Настоящий микрофон** — цепочка проверена unit-тестами и e2e с фейковым `getUserMedia`.
5. **Подлинные записи автономии** — в `public/replays/` только SCRIPTED//DEMO; записей live модели нет. Сопоставление режимов A/B/C с настоящей моделью не проводилось.
6. **Субъективное качество и комфорт звука, аппаратная частота кадров.**

## 7. Инструкция для проверки на физическом Quest 3

1. Подключить гарнитуру по USB, включить отладку: `metavr device list` — выбрать реальный serial.
2. Открыть HTTPS-адрес Pages (после публикации) или доверенный dev URL на гарнитуре (`adb -s <serial> reverse tcp:8095 tcp:8095`, затем URL из `npx @iwsdk/cli dev status` → `runtimeUrls.local`).
3. На стартовом экране: «Проверить поддержку устройства» → `immersive-vr: true`; выбрать режим и intelligence; Start.
4. «Войти в VR»: контроллеры, затем руки (`xr set-input-mode`); ray selection на выключателе, двери, окне, шторe, ноутбуке, предметах.
5. Телепорт на именованные якоря, snap turn; «Верхняя полка» — только явным действием; выйти за seated-envelope → veil; возврат на пол.
6. Pause/Mute/Exit на мировой панели; системный выход из сессии → paused-состояние на плоской странице.
7. Профилирование и device-команды брать из `metavr --help` текущей версии; в этом протоколе они не выдумываются.
