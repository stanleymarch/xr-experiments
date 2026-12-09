# QUIET//HOURS — архитектура

Документ описывает разделение ответственности в исходниках, не удостоверяет пройденную runtime-приёмку. Контракты: [`src/simulation/types.ts`](src/simulation/types.ts), [`src/runtime/contracts.ts`](src/runtime/contracts.ts), [`src/runtime/intelligence.ts`](src/runtime/intelligence.ts).

## Петля участия

```mermaid
flowchart TD
  Human[Физический звук и движение человека]
  Consent[Раздельное согласие на входы и remote signals]
  Sense[Агрегированное восприятие: относительная амплитуда, полосы, движение]
  Observation[Наблюдение конкретного обитателя и его собственный профиль]
  Cognition[Медленная когниция: декларативная CognitiveRevision]
  Validate[Строгая схема и проверка текущего мира]
  Profile[Собственные preferences, rules, composition, memory, invite intent]
  Behaviour[Процедурный behaviour: реализация намерения]
  Bus[Единая шина команд: достижимость, геометрия, лимиты]
  Scene[Общая материальная сцена: свет, тела, предметы, звук]
  Log[Упорядоченный журнал событий и checkpoints]
  Safety[Внешние Pause / Mute / Exit]
  Human --> Consent --> Sense --> Observation --> Cognition --> Validate --> Profile --> Behaviour --> Bus --> Scene
  Scene --> Observation
  Scene --> Human
  Human -->|осознанное действие в режиме C| Bus
  Bus --> Log
  Safety -.-> Behaviour
  Safety -.-> Cognition
  Safety -.-> Scene
```

«Материальная» здесь означает пространственные и акустические последствия в авторской виртуальной среде, не биологический вычислительный субстрат. Desktop-движение помечается simulated. Без согласия признаки имеют статус disabled/unavailable, а не измеренный ноль. Сырые микрофонные и tracking-потоки не являются журналом сессии.

## Карта модулей

| Путь | Ответственность |
|---|---|
| `src/simulation` | Framework-neutral state, строгие Zod-схемы, actions/revisions, маршруты/резервации, время, replay reducer, метрики |
| `src/environment` | Единый layout в метрах; архитектура, материалы, тела, ткани и props; сцена читает состояние |
| `src/interaction` | Desktop/XR ввод, reach, preview переноса, именованные anchors, точки обзора и seated envelope |
| `src/audio` | Авторский WebAudio-синтез, spatial panners, фильтрация по комнате, master mute/limiter |
| `src/agents` | Наблюдение и prompt; `behaviour/` реализует профиль, `cognition/` разбирает ревизии/правила и baseline; один scheduler |
| `src/inference` | WebGPU worker, отдельный кеш весов и manifests; OpenRouter: живой каталог бесплатных маршрутов, роутер `openrouter/free` по умолчанию, нулевые цены на каждом запросе, reasoning выключен, бюджет попыток, отмена |
| `src/sensors` | Opt-in microphone/movement, агрегаты, явный synthetic demo input |
| `src/storage` | Dexie/IndexedDB, whitelist сериализации, memory-only режим, импорт/экспорт |
| `src/replay` | Каталог и загрузка записей, источник событий, явно авторская SCRIPTED//DEMO |
| `src/ui` | DOM RU/EN, LAB, world-space XR safety; только AppBridge, не отдельное состояние мира |
| `src/runtime` | AppController, session lifecycle, clock, единственная шина/журнал SessionRuntime, адаптерные контракты |
| `src/app` | Интеграционный composition root для соединения scene/input/audio/sensors/providers/UI; не ещё один domain reducer |

`src/index.ts` — вход IWSDK с `World.create` и `virtual:iwsdk-project`. Интеграционную готовность этой связки необходимо проверять отдельно от unit-тестов отдельных модулей. Forma используется до сборки; `.forma` не исполняется в браузере.

## Layout ↔ scene

[`src/environment/room-layout.ts`](src/environment/room-layout.ts) — единственный источник геометрии, коллайдеров, зон, interaction anchors и точек обзора. Размеры — оценки автора.

Persisted координаты: X слева направо от двери, Y вверх, Z от двери к окну. Локальная геометрия комнаты пересекает границу через `toScene({x,y,z}) = {x,y,z:-z}`, обратное преобразование — `toLayout`. Для мировых tracking/ray/grab/audio координат используются **`layoutToWorld` / `worldToLayout`**, учитывающие также `ROOM_ORIGIN_SCENE`: начальная позиция человека приходится на origin игрока. Простого изменения знака Z для мировой позиции недостаточно. Yaw/направления преобразуются своими helpers; отрицательный scale всего root не используется как замена этой границе.

Состояния двери, окна, шторы и крышки ноутбука — aperture 0…1, где 1 = открыто. Ceiling light и экран ноутбука — уровни. Рендерер интерполирует визуальные изменения, но не пишет каждое промежуточное значение обратно в симуляцию.

## Два темпа агентности

`CognitiveRevision` допускает только собственные preferences, rules, composition, invite intent, memory/note и waitSec. Это ограниченный декларативный язык, не JS и не бытовая команда. Модельный текст проходит strict schema и world validation. Ревизия применяется атомарно пачкой own-context изменений с общим decisionId и provenance; чужая память не входит в observation.

Behaviour проверяет намерения с интервалом 250 мс simulation time, с паузой между командами не менее 1,5 с. Мотивы: drive, composition, rule, invite, recovery. Matching rules переопределяют preferences по порядку, последнее совпадение выигрывает. Композиция реализуется обычными MOVE/SET_LIGHT/PLAY_SOUND/PLACE_OBJECT и другими командами — без привилегированного обхода расстояния или занятости. Idle-анимация тела не является решением.

Когнитивный интервал — не менее 20 с; одновременно только один generation на всех inhabitants, timeout 45 с. Невалидный ответ получает одну repair-попытку. После двух последовательных невалидных сложных ревизий предусмотрена сокращённая схема preferences/memory/waitSec до валидного результата. Отмена и epoch защищают мир от позднего результата после pause/exit/смены сессии. В baseline та же структура профиля заполняется seeded процедурой, не LLM.

## Одна шина, одно состояние, один журнал

`SessionRuntime.submit` / `applyRevision` — граница записи. Runtime назначает actorId, seq и simulation time; модель и DOM этого не определяют. Человеческие и поведенческие действия проходят один executor с текущими preconditions: reach 0,75 м, препятствия, body bounds, capacity, ownership и safety rate limits. Старый baseRevision записывается для контекста; любое несвязанное изменение не делает всё решение автоматически недействительным.

Успехи и отказы имеют events; rejection не применяет запрошенное изменение ресурса, но оставляет результат в журнале. MOVE сохраняет уже разрешённый маршрут, длительность и резервацию. Достижение, отмена маршрута и удаление гостя — события, не невидимое исчезновение. Например, открытая дверь с телом в дверном коридоре не даёт INVITE_VISITOR: результат `BLOCKED`.

Events содержат seq/time, actor/layer/action, typed changes, status/reason и при наличии decisionId, motive, provenance. LAB показывает наблюдение, ревизии и краткие сгенерированные notes, **не доступ к внутренним вычислениям модели**. Физические признаки исключаются из сохранённых cognitive observations.

## Сессия и replay

База IndexedDB `quiet-hours`, version 1: sessions, events, checkpoints, preferences. Кеш модели — отдельная база `quiet-hours-model-cache`. Неудача storage оставляет memory-only сессию; это не подтверждение сохранения. Ключ OpenRouter не входит в state, DB или session envelope.

Envelope: `quiet-hours/session`, version 1, initialState, session metadata, events, checkpoints, optional consented survey/physicalSummary. Лимиты — 10 MiB и 10 000 событий. Импорт проверяет whitelist, порядок seq/time, layout version и согласованность typed before/after; произвольные JSON patches, asset URLs и исполняемый код не принимаются.

Checkpoint создаётся через 20 accepted operations. Seek берёт последний подходящий checkpoint либо initialState, применяет события до выбранного времени, затем продвигает детерминированное движение без derivation новых событий. `reduceRecordedEvent` не запрашивает модель и не перепланирует старое действие по текущей голове пользователя. Одинаковое время упорядочено seq. Replay не запускает live scheduler/микрофон; fork — новая сессия с provenance, не перезапись архива. Seek не должен озвучивать заново все прошлые короткие звуки.

## Safety как внешний контур

- Изменения controls в room view сглаживаются за 1 с; общий свет ограничен одним изменением за 2 simulation s. Light-композиции имеют период не менее 8 с.
- Master mute меняет gain синхронно, до async cleanup. Pause освобождает ongoing agent sounds. Цифровой compressor/waveshaper ограничивает сигнал, но не гарантирует физический SPL или субъективный комфорт.
- В XR continuous slide и свободная параболическая телепортация отключаются; deliberate именованные anchors проверяются отдельно. На bed stance locomotion не должна перезаписывать высоту; snap-turn остаётся осознанным действием.
- Верхняя точка глаз: layout (1,68; 2,05; 1,05). Она задаётся однократной трансляцией, не покадровым recenter или принудительным вращением.
- Envelope: X 1,32…2,10; Z 0,55…1,55; eyesY от 1,65 до `ceilingY(x,z) − 0,12`. При выходе нейтральная veil нарастает примерно за 1 с реального frame time; пользователь явно выбирает Floor return/Reseat. Это не гарантия отсутствия clipping при любом физическом наклоне.
- Pause/Mute/Exit не являются affordances модели. Скрытие вкладки приостанавливает clock/inference; возвращение требует Resume. System XR end должен вести к тому же остановленному lifecycle, а не оставлять скрытые вычисления.

## Инструменты верификации

Scripts перечислены в [README](README.md). Vitest проверяет домен и adapters; fake-indexeddb и test doubles не являются evidence реального устройства. Playwright предназначен для production-сборки с nested Pages prefix, локальных assets и сетевых gates demo/local/remote. XR orchestrator использует управляемый IWSDK runtime/IWER; его результат не равен физическому Quest proof. Браузерный модельный benchmark должен измерять настоящий production worker, не CPU-замену или подставные ответы.

Нужны отдельные evidence для живой генерации, microphone, аудиокомфорта, аппаратных frame times и WebGPU + XR contention. Этот документ не объявляет эти проверки пройденными; протокол и границы выводов — в [RESEARCH.md](RESEARCH.md).
