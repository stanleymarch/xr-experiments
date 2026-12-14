# QUIET//HOURS — «Тихий час»

Авторская иммерсивная инсталляция о совместном обитании. В тесном трёхместном номере человек, два нечеловеческих обитателя — `RESIDENT//01` и `RESIDENT//02` — и приглашённые гости делят свет, дверь, окно, штору, ноутбук, поверхности, предметы и звук. Никто не может единолично закрепить состояние комнаты. Это не игра против соседей, не чат и не панель управления «личностями ИИ».

Стек: Meta IWSDK **1.2.0**, TypeScript и DOM, без React. Комната и поведение процедурные; языковая модель медленно пересматривает собственный профиль обитателя, а не управляет им покадрово.

## Статус

Реализованы и проверены app-local: модель мира и пространственная валидация, гибридный агентный цикл (процедурный слой поведения + медленный когнитивный слой), параметрическая комната, взаимодействия, синтез звука, агрегирование сигналов, провайдеры local/remote, хранение сессий, импорт/replay и RU/EN-интерфейсы. Протокол приёмки с командами и числами — [docs/verification.md](docs/verification.md); там же сверка с CONCEPT.md (§6b), финальный аудит механик (§10), запечённый свет с панелями (§6g) и правки по замечаниям с ПК (§6h). 2026-12-14: `npm run typecheck` — 0 ошибок; `npx vitest run test/unit test/integration` — 448/448; `npm run build` — OK; `npm run test:e2e` — 66 пройдено (включая проигрывание четырёх записей настоящих сессий), 3 пропущено по дизайну (живой тест OpenRouter без ключа и Enter-VR в мобильном проекте), 0 провалов, и 44 пройдено / 2 пропущено в `session`, `start` и `a11y-basics` на финальной панели; `npm run test:xr` (managed runtime, IWER) — XR PASS, 27 проверок и 1 не решается стендом; приёмка света — 29 PASS, 0 FAIL; приёмка интерфейса — 60/60; офлайн-рендер звука — PASS (2026-12-12, звук в этом проходе не менялся). Свет: отражённый свет запечён в объём 96 проб и перезапекается под каждое переключение лампы, окна, шторы и двери — в плоских сессиях; в XR остаётся аналитическая подсветка до замера на гарнитуре.

**NOT VERIFIED:** физический Quest 3 (гарнитура не подключалась), реальные контроллеры и руки на гарнитуре, настоящий микрофон, субъективное качество и комфорт звука, аппаратная частота кадров, совместная нагрузка WebGPU + WebXR, реальная локальная генерация (на хосте приёмки нет WebGPU-адаптера). Не заявляются 72 FPS. В XR не решено headless-стендом: видимый отказ для органа управления вне досягаемости и нажатие по цели сразу после телепорта (правило досягаемости доказано unit-тестами; на гарнитуре — по чек-листу §9 протокола). Визуальная приёмка выполнялась агентом с просмотром изображений; отдельной дизайнерской рецензии не было. Живая удалённая генерация проверена 2026-12-08 с ключом автора через бесплатный роутер OpenRouter; сделанный 2026-12-10 выбор роутера бесплатных моделей проверен заглушками e2e и unit-тестами, повторно живьём — нет. На сборке от 2026-12-13, после финального аудита, живая модель не запускалась: ключ в окружении приёмки был недоступен; как запустить живой тест — в таблице команд проверки.

В комплектном каталоге `public/replays/index.json`: **SCRIPTED//DEMO** (авторская демонстрация) и четыре записи настоящих сессий с удалённой моделью через бесплатный роутер OpenRouter (provenance `recorded-model`, 2026-12-08): композиции для себя и друг для друга, реакция на вмешательство человека, честно записанный отказ. Записи не редактировались: решения, сырые ответы модели и отказы — как они произошли.

Адрес публикации: <https://stanleymarch.github.io/xr-experiments/iwsdk/quiet-hours/> — туда существующий GitHub Pages-пайплайн выкладывает опыт из `main` (`scripts/build-all.js`, без изменений в root); проверка опубликованной сборки — `node test/production-smoke.mjs <адрес>` (5/5, 2026-12-11). Приложение app-local принято, поэтому `listed: false` из `exp.json` снято; отсутствие физической Quest-проверки этим не замалчивается (см. выше).

## Запуск

Из каталога `apps/quiet-hours` в этом worktree; используйте совместимую версию Node из `package.json` (например, Node 22.12+ в ветке 22):

```sh
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci
npm run dev
```

`dev` запускает управляемый runtime IWSDK с открытием браузера. Для управляемой автоматизации вместо него:

```sh
npx @iwsdk/cli dev up --allow-browser-automation --ai-mode agent --timeout 120000
```

Остановка: `npm run dev:down`; состояние: `npm run dev:status`. Сборка только этого приложения:

```sh
npm run build
```

`dist/` — статические файлы. Собственный сервер приложения и backend не нужны; локальный dev-сервер нужен только для разработки. Установка npm-зависимостей требует сети. Demo не требует скачивания весов или подключения OpenRouter; это не обещание работы сайта при первом посещении без сети.

### Команды проверки

| Команда | Назначение |
|---|---|
| `npm run typecheck` | Проверка TypeScript без сборки |
| `npm run test:unit` | Unit-тесты `test/unit` |
| `npm run test:integration` | Интеграционные тесты `test/integration` |
| `npm test` | Vitest |
| `npm run test:e2e` | Playwright; production-приёмка после сборки |
| `npm run test:xr` | Проверки в заранее запущенном управляемом IWSDK-браузере/IWER |
| `npm run bench:model` | Объявленная точка входа для браузерного модельного benchmark |
| `QUIET_HOURS_LIVE_KEY=… npx playwright test test/e2e/live-remote.spec.ts --project=desktop-1366` | Живая сессия на бесплатном роутере в production-сборке; без ключа в окружении тест пропускается |
| `QUIET_HOURS_LIVE_KEY=… node test/xr/live.mjs` | То же внутри XR в управляемом браузере: вмешательство человека лучом и ревизия в ответ |
| `QUIET_HOURS_LIVE_KEY=… node test/bench/remote-probe.mjs --models openrouter/free --cases all --fallbacks true --reasoning-effort none` | Проба бесплатных маршрутов по 12 кейсам через production-провайдер |
| `node tools/replays/publish-recording.mjs <export.json> --id <id> --title "<title>"` | Публикация экспорта живой сессии как записи OBSERVATION//REPLAY |
| `node test/production-smoke.mjs <адрес>` | Открыть опубликованную сборку настоящим браузером и проиграть демо: статические пути и база ассетов |
| `node test/ui-shots.mjs` | Визуальная приёмка DOM-интерфейса: шрифты, контраст, размеры целей, скриншоты → `artifacts/ui/` |
| `node test/lighting/run.mjs` | Приёмка света на запущенном dev-сервере: настоящие щелчки по выключателю, раме и шторе, кадр из канваса и числа рендера → `artifacts/lighting/` |
| `npx @iwsdk/cli browser reload && npx @iwsdk/cli browser run test/unit/environment/capture-room.mjs` | Комната без сессии в managed-браузере IWSDK: кадры 800×640 и бюджеты отрисовки → `artifacts/room-*.png` |

Это перечень scripts из `package.json`, **не отчёт об успешном выполнении**. IWER не заменяет физическую гарнитуру. Протокол измерений описан в [RESEARCH.md](RESEARCH.md), границы модулей — в [ARCHITECTURE.md](ARCHITECTURE.md).

## Режимы и источники когниции

| Режим | Участие человека |
|---|---|
| A — `PROCEDURAL//BASELINE` | Без LLM: процедурная когниция и тот же поведенческий слой |
| B — `AUTONOMOUS//OBSERVATION` | Гибридная автономия; изменения мира человеком отключены, safety доступна |
| C — `AUTONOMOUS//INTERVENTION` | Та же гибридная архитектура, человек может изменять общие ресурсы |

Сначала комната находится в фазе Alone. Явное действие Cohabitation создаёт двух обитателей. Различия между ними — тело, разрешение восприятия и доступная информация, не сценарные характеры.

- **Procedural:** воспроизводимый seeded цикл light → spatial → body → шаг по состоянию комнаты; тот же цикл может попросить гостя. Никаких модельных запросов.
- **LOCAL//INTELLIGENCE:** явная загрузка `onnx-community/LFM2.5-350M-ONNX`, revision `7dd4999565b0342c381ba90a3d8fc467d6df19c4`, q4/WebGPU. Полный закреплённый набор — **297 116 591 байт (283,3 MiB)**; граф и external data отдельно — 293 813 394 байта. Это размер файлов, не оценка памяти GPU. Веса не входят в сборку. Лицензия **LFM Open License v1.0**, не безусловное разрешение любого коммерческого использования; см. [лицензию](public/licenses/LFM-Open-License-v1.0.txt) и [кредиты](ASSET_CREDITS.md). Доступность зависит от браузера/GPU и фактического статуса провайдера.
- **Fallback-кандидат:** `onnx-community/Qwen3-0.6B-ONNX`, q4f16, Apache-2.0, **578 918 290 байт**; требует shader-f16 и отдельного согласия на более крупную загрузку. Не представляется незаметной автоматической заменой LFM.
- **REMOTE//INTELLIGENCE:** свой ключ OpenRouter, только бесплатные маршруты. По умолчанию — **роутер бесплатных моделей** `openrouter/free`: OpenRouter направляет запрос свободной бесплатной модели, поддерживающей структурированный вывод; ответившая модель видна в LAB. Конкретные бесплатные модели в списке — по желанию; список берётся из живого каталога, приложение ничего не закрепляет, а маршруты с обязательным reasoning скрывает (они не выдают ревизию в бюджете токенов). Каждый запрос несёт нулевые цены (`provider.max_price` по prompt/completion/request/image), `allow_fallbacks` действует только внутри этой нулевой цены, reasoning выключен (`reasoning.effort: none`); ответ с ненулевой стоимостью останавливает провайдер. Ключ хранится только в памяти вкладки и уходит только на openrouter.ai: у сайта нет своего сервера, на диске, в хранилище браузера и в экспорте его нет. Локальный бюджет по умолчанию 30 попыток за сессию, максимум 50; repair и неудачные отправленные запросы тоже расходуют попытку. Это не гарантия аккаунтной квоты сервиса. Ошибка или исчерпание бюджета останавливает когнитивные запросы; поведение по текущему профилю может продолжаться.
- **OBSERVATION//REPLAY:** воспроизводит валидированный журнал без inference; изменение архива возможно лишь через явный fork в новую сессию. **SCRIPTED//DEMO** — отдельно маркированный авторский пример, не fallback после ошибки модели.

## Управление

| Desktop | Действие |
|---|---|
| WASD | Перемещение на полу |
| Мышь после захвата указателя / правый drag | Осмотр |
| Click / E по наведённому объекту | Использование доступного control; E также поднимает/отпускает loose prop |
| P | Положить token в текущую допустимую зону |
| Delete по предмету | Удалить только собственный созданный предмет |
| Escape | Освободить указатель и вызвать safety |
| Кнопки интерфейса | Pause, Mute, Exit, LAB, явный выбор точки обзора и Floor return |

В VR: явный вход кнопкой VR; луч контроллера/trigger или доступное pinch-взаимодействие, выбор именованных точек перемещения и snap-turn. Свободная параболическая телепортация и continuous slide в XR отключаются взаимодействующим модулем. На верхнюю полку ведут два пути: **подъём руками по лестнице** — перекладины это захваты, тело следует за рукой, как в Meta ISDK Climbable (только XR; скорость и шаг кадра ограничены, отпускание плавно возвращает к подножию), — либо отдельная **виртуальная сидячая точка** «Верхняя полка» без физического карабканья; для возврата используйте Floor return. На койках WASD отключён. Перенос loose props — preview, затем та же пространственная проверка, что у агента; невалидный preview не меняет мир.

Пользуйтесь небольшим уровнем громкости. Тесное пространство, меняющийся свет и непредсказуемые звуки могут быть неприятны. Pause, Mute и Exit — внешние safety-действия, не ресурсы агентов. Для верхней койки предусмотрена нейтральная veil при выходе головы за безопасный виртуальный envelope; она не заменяет свободное физическое место вокруг пользователя.

## Приватность и ограничения

- **Нет серверной комнаты, аккаунтов или облачной синхронизации.** Сессии хранятся в IndexedDB браузера (`quiet-hours`), кеш модели — отдельно (`quiet-hours-model-cache`). Закрытая вкладка не продолжает опыт; скрытая приостанавливается до явного Resume.
- Недоступная IndexedDB означает memory-only, а не «сохранено». Экспорт JSON позволяет перенести сессию вручную. Очистка данных браузера может удалить локальные записи.
- Микрофон — отдельное согласие и действие. Используются относительная амплитуда, полосы спектра, активность и длительность тишины, **не запись речи, STT, эмоции или dB SPL**. Микрофон может слышать звук самой работы. Отказ не подменяется синтетическим сигналом: DEMO input выбирается явно.
- Агрегаты движения — локальные; desktop-движение помечается simulated. Отдельны согласия на микрофон/движение, отправку агрегатов remote и сохранение физической статистики. Сырые звуковые и pose-потоки не включаются в экспорт. В записанных cognitive observations физические признаки исключены.
- Remote передаёт состояние комнаты, собственные краткие notes и разрешённые агрегаты стороннему сервису. Zero retention не обещается. Ключ хранится только в памяти подключения и очищается при dispose/выходе; не вводите его в заметки или импортируемые данные.
- Не более двух постоянных обитателей, двух гостей, 12 созданных loose props и четырёх длительных звуковых источников. Память обитателя — до восьми notes по 240 символов, правила — до восьми.
- Достижимость controls проверяет препятствия и длину руки: 0,75 м от середины тела обитателя, 0,85 м от глаз посетителя — рука человека длиннее; в XR расстояние считается от контроллера в руке. С места входа выключатель у шкафа достижим. Цель срабатывает на самом нажатии, поэтому короткий щелчок не теряется на медленном кадре. Открытая дверь сама по себе не гарантирует приглашение: **тело в дверном коридоре → `BLOCKED`**; закрытая дверь → `DOOR_CLOSED`. Это общий пространственный закон, не неисправность или враждебность.
- Дверь распахивается вдоль койки и на последней части замаха задевает каркас: стук, колебание каркаса и постели — сильнее на верхней полке, — которое обитатели на койке чувствуют и слышат. Камеру не трясёт ничего; в XR колебание доходит коротким импульсом контроллеров. Дверцы шкафа и ящики тумбочек открывают и посетитель, и обитатели; открытые, они сужают проход.
- Обитатели начинают с разных предпочтений на общих осях (свет, звук, плотность, пространство, стабильность, контакт, новизна, форма) и пересматривают их сами. Если другое тело дважды вернуло общий свет или створку, обитатель меняет способ — уходит в тень, зажигает собственный свет, сдвигает предпочтение или ждёт, — а не переключает бесконечно. Тот, кто хочет нового и общества, приглашает гостя; тот, кто держит дистанцию, через 45 с просит его уйти. В процедурном режиме приглашения прекращаются после двух выставленных гостей.
- Ни одно тело не идёт через круг 25 см вокруг посетителя и не останавливается в нём. Исключение — сам дверной проём: гость проходит мимо посетителя, стоящего в дверях.
- Aperture 1 означает полностью открытые дверь/окно/штору/крышку ноутбука; ceiling light и экран — уровни 0…1. Комната приблизительная: размеры — авторские оценки, не обмеры.
- В опыте — вечер. За окном одна вечерняя панорама с облаками и тёплым горизонтом; собственный свет комнаты — лампа под потолком, одна на всех: её включение буквально меняет освещение, с верхней полки она светит в глаза сильнее. Окно впускает свет неба только при открытых раме и шторе.
- Твёрдотельная физика IWSDK (Havok) не включена: каждый контакт с предметом — записанное размещение на поверхности, что и делает сессию воспроизводимой. Основание и альтернатива — в [ARCHITECTURE.md](ARCHITECTURE.md).

## Документы

[Концепция RU/EN](CONCEPT.md) · [Архитектура](ARCHITECTURE.md) · [Исследование и границы выводов](RESEARCH.md) · [Ассеты и лицензии](ASSET_CREDITS.md) · [Использование ИИ](AI_USAGE.md).

## English summary

QUIET//HOURS is an authored immersive installation about sharing a cramped three-berth room with two non-human inhabitants and their guests. Everyone acts on the same limited resources. A procedural behaviour layer realizes preferences, rules and compositions; a slower cognitive layer revises those profiles rather than issuing frame-by-frame commands. Modes separate a no-LLM baseline, autonomous observation and human intervention.

The app uses IWSDK 1.2.0, vanilla TypeScript and DOM, with browser-local sessions and no backend. Local weights require an explicit download; remote inference uses the visitor's OpenRouter key through OpenRouter's free models router (`openrouter/free`): no specific model is pinned, every request carries zero-price guards and reasoning is switched off, and the key lives only in the visitor's tab (it goes to openrouter.ai alone; this site has no server, and nothing is stored on disk, in browser storage or in exports). The bundled replays are SCRIPTED//DEMO and recordings of live sessions with free remote models. Physical Quest 3 operation, live microphone, subjective audio comfort and hardware frame rate remain **NOT VERIFIED** here. The GitHub Pages address above is where the existing pipeline publishes this experience from `main`; what was verified, with which key and hardware, and what was not is listed in docs/verification.md.

What the inhabitants do to the room is real and shared. The door swings along the bunk and knocks its frame at the end of the swing: a wooden knock, a frame and bedding that shake (harder on the upper berth), felt and heard by whoever rests there. Nothing shakes the camera; in XR a short, capped controller pulse stands in for touch. The wardrobe leaves and both nightstand drawers open for the visitor and for the inhabitants, and an open leaf or drawer narrows the aisle. The two residents start from different preferences on the same axes and revise them themselves. When another body twice turns a shared thing back, an inhabitant changes its approach (moves into the shade, lights itself, shifts its preference or waits) instead of toggling forever; shut out of the switch for long, it lights itself. A body that wants the new and company invites a guest, who walks in through the door and may be asked to leave by the body that keeps its distance. One body moves through the aisle at a time. A body never crosses or stops within 25 cm of the visitor, except to pass through the doorway itself.
