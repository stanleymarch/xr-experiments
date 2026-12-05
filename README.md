# xr-experiments

Коллекция WebXR-опытов, в которых реальная комната перестаёт быть фоном и становится материалом произведения. Основная платформа — **Meta Quest 3** (mixed reality); каждый опыт остаётся осмысленным на Android WebXR и на десктопе в эмуляторе.

Общий принцип: не приносить в XR готовую 3D-сцену, а проявлять то, что уже окружает человека, но обычно невидимо — геометрию комнаты и погоду за окном. Эти данные становятся материей: по комнате можно ударить, и она ответит волной; погоду можно взять и развернуть вокруг себя во времени.

**Живой каталог:** <https://stanleymarch.github.io/xr-experiments/>  
**Автор:** <https://staniverse.xyz>

- **[`apps/`](apps/)** — все опыты, по папке на каждый: MR-опыты на Meta Immersive Web SDK (Quest 3 и Android WebXR), 8th Wall / A-Frame camera-AR со своей webpack-сборкой и статические опыты без сборки (p5.js, A-Frame + Tracery). Не все показаны на главной — см. «Каталог» и «Вне каталога».
- **[`docs/ideas/`](docs/ideas/)** — замыслы, которые не входят в текущий каталог и не имеют кода.
- Новый опыт — новая папка в `apps/`; его зависимости и жизненный цикл не смешиваются с соседними.

GitHub Actions собирает все опыты из `apps/` в единый `_site/` и публикует каталог на GitHub Pages. Исходники и служебные настройки в `_site/` не копируются.

Ниже — законченные опыты: о чём они, как играются и как устроены. Художественные принципы, устройство эффектов и границы sensing разобраны в [«Комната как материал»](docs/room-as-medium.md).

## Каталог

Здесь — опыты главной страницы: то, что подтверждено проверками, которые можно перезапустить
(наборы в `apps/<имя>/test/` и документ со статусом). Опыт без таких подтверждений публикуется
по прямому адресу, но из каталога снят — такие перечислены в разделе «Вне каталога» ниже.

- [WEATHER//ROOM](#weatherroom--погода-за-окном-как-материал-комнаты) — погода за окном как материал комнаты.
- [Knockdown, Portal, Sea Battle](#8th-wall--a-frame-камерные-ar-опыты) — камерные AR-опыты на 8th Wall / A-Frame.
- [LANTERN // VOID](#lantern--void--генеративная-экология-вычислительных-тел) — генеративная экология вычислительных тел.
- [«Письма из пространства»](#письма-из-пространства--две-системы-говорящие-через-среду) — две системы, говорящие через среду.

### WEATHER//ROOM — погода за окном как материал комнаты

**О чём.** Комната становится физическим воплощением погоды за окном. Если
с юго-запада дует ветер 8 м/с, поток частиц действительно проходит через
пространство с этого направления. Дождь падает на горизонтальные поверхности.
Облачность гасит виртуальный свет. Температура меняет цвет, плотность и
подвижность воздуха. Давление поднимает или опускает условный потолок
атмосферы.

**Как играется.** Время здесь тоже становится предметом. Шкала
**−24h ← NOW → +24h** позволяет рукой проматывать вчерашний дождь, нынешний
ветер и завтрашнее прояснение, не делая новый сетевой запрос на каждом кадре.
Панель показывает источник данных и координаты, с которыми работает опыт.

**Как устроено.** Источник — [Open-Meteo](https://open-meteo.com/): API не
требует ключа или регистрации. Один запрос при открытии приносит почасовой
ряд, после чего визуализация и перемотка работают локально. Если провайдер
недоступен, включаются MET Norway, затем wttr.in, затем явно помеченный
синтетический сценарий; геолокацию можно заменить ручной точкой.

**С чем связано.** Та же идея, что в REALITY//FIELD, но материал — не
геометрия, а состояние атмосферы. Погодные mappings, провайдеры и результаты
runtime-приёмки — в [README WEATHER//ROOM](apps/weather-room/README.md).

**Статус.** Работает как нативное IWSDK-приложение; runtime-проверка в IWER
описана в README приложения. Физический Quest 3 и Android — по той же
оговорке, что выше.

**Открыть:** <https://stanleymarch.github.io/xr-experiments/iwsdk/weather-room/>

## Вне каталога

Эти два опыта собраны и опубликованы по прямым адресам, но с главной страницы сняты: в репозитории
для них нет наборов проверок и документа со статусом, которые можно перезапустить, поэтому
работоспособность текущей сборки ничем не подтверждена. Код на месте. Чтобы опыт вернулся в каталог,
нужно пройти проверку — как у соседних опытов (тесты в `apps/<имя>/test/`, документ со статусом) —
и убрать строку `"listed": false` из его `exp.json`.

### REALITY//FIELD — комната как упругое поле

**О чём.** Ты входишь в XR, и обычная комната перестаёт быть декорацией.
Стены, стол, пол и мебель, которые headset уже измерил, становятся единой
натянутой мембраной. Ты не ставишь в комнату виртуальные предметы — ты
касаешься самой комнаты, и она отвечает.

**Как играется.** Наводишь луч на реальную поверхность — в точке контакта
появляется мягкая искра, она растёт, пока держишь pinch или курок. Отпускаешь —
импульс бьёт в это место: тонкий светящийся фронт бежит по геометрии,
продавливает её и уходит дальше по полу, стене и мебели. Две руки в pinch
растягивают поле: чем шире размах, тем сильнее и быстрее следующий удар.
Открытая ладонь раздвигает пыль в воздухе, кулак собирает её к себе.

**Два лица.** DREAM REALITY — поэтический слой: в покое комната не тронута,
её освещает только собственная волна, в воздухе висят пылинки. DEBUG REALITY —
техническая изнанка: прямоугольники найденных плоскостей, границы mesh-комнат,
луч указателя, точка контакта, нормаль и счётчики того, что комната знает.

**Как устроено.** IWSDK-сессия с plane/mesh detection собирает измеренные
поверхности в одну world-space «кожу» (до 60 000 вершин, обновление с
задержкой 0.4 с). Удар ищется аналитически: луч пересекается с
прямоугольниками плоскостей и bounds мешей, без raycast по тяжёлой геометрии.
Восемь импульсов живут в uniform-массиве: вершинный шейдер продавливает кожу,
фрагментный считает свет по пикселям, поэтому фронт остаётся тонким контуром,
а не размазанной заливкой. Симуляции на CPU нет; сеть, разрешения и микрофон
не нужны.

**С чем связано.** Это развитие идеи «комната как материал» из
[docs/room-as-medium.md](docs/room-as-medium.md): тот же принцип, что в
WEATHER//ROOM, но материалом становится не погода, а сама геометрия.
Подробности, замеры и честный список непроверенного — в
[README приложения](apps/reality-field/README.md); бриф — в
[docs/tasks/reality-field.md](docs/tasks/reality-field.md).

**Статус.** Проверено в IWER (эмуляция Quest 3, `immersive-ar`): удар
контроллером и рукой, волна по полу/столу/софе/стенам, DEBUG-слой, панель,
натяжение двумя руками, корректный выход из сессии. Физический Quest 3 и
Android пока не проверялись — `adb devices` пуст.

**Открыть:** <https://stanleymarch.github.io/xr-experiments/iwsdk/reality-field/>

### AGENT//BODY — ИИ-компаньон с телом

**О чём.** В комнату приходит не эффект, а собеседник: VRM-аватар Ава и одна
Horizon-панель (UIKitML), общая для десктопа, MR и VR. Опыт переехал в этот
каталог из отдельного репозитория `agent-body` целиком, одним деревом.

**Как играется.** Вкладки **Dialogue** (диалог, микрофон, явный взгляд в
камеру), **Character** (готовый пресет или свой VRM, промпт, масштаб, idle),
**Connections** (независимые LLM/STT/TTS + зашифрованный QR-перенос настроек),
**Memory** (заметки, факты, поиск). Голос: распознавание — Whisper на
устройстве или Web Speech; озвучка — голоса системы или VITS.

**Как устроено.** Одно IWSDK-приложение и одно общее состояние для всех
режимов; сцена, ассеты и фичи выбираются `iwsdk.config.json`. LLM работает
локально через WebGPU ([WebLLM](https://github.com/mlc-ai/web-llm)) или через
OpenRouter; «читальный зал» — процедурная комната с grabbable-физикой,
телепортом и хаптикой. Дев-сервером управляет IWSDK CLI: отдельный Vite не
запускать — см. [README приложения](apps/agent-body/README.md).

**Статус.** В сборке (`apps/agent-body`); его runtime-настройки (IWSDK rc.2,
postinstall-патч) сохранены без изменений. В каталоге главной страницы не показан
(нет перезапускаемых проверок — см. начало раздела).

**Открыть:** <https://stanleymarch.github.io/xr-experiments/iwsdk/agent-body/>

### Идеи, которые пока не в работе

Нереализованные замыслы собраны в [`docs/ideas/`](docs/ideas/) — вне каталога
и вне сборки. Они сохранены как концепции, а не как обещания.

---

## 8th Wall / A-Frame: камерные AR-опыты

- **[Knockdown](apps/knockdown/)** — физическая диорама на реальной поверхности: снарядами разбиваешь архитектурную башню.
- **[Portal](apps/portal/)** — ставишь на стену портал и смотришь сквозь него в другой объём.
- **[Sea Battle](apps/sea-battle/)** — полноценная игра по мотивам советского перископного автомата 1974 года. Флот выходит волнами (каждая быстрее, море темнеет к ночи), очки за типы корпусов, серия точных попаданий, рекорд на прилавке, 10/10 без промаха — призовая игра. Три режима, без единой user-agent-строки: immersive WebXR (Quest 3, Android — hit-test постановка, курок-пуск, 3D-приборная доска на canvas-текстуре), flat-десктоп (вахтенная сетка, мышь) и камерный 8th Wall SLAM — вынужденная мера только для iOS, где WebXR нет. Подробности — в [docs/sea-battle.md](docs/sea-battle.md).

У этой полки свой визуальный язык, но тот же принцип: AR не закрывает комнату, а аккуратно занимает найденную поверхность; HUD учитывает safe-area, узкие и горизонтальные экраны, а в иммерсивных сессиях дублируется в 3D.

## LANTERN // VOID — генеративная экология вычислительных тел

**О чём.** Практическая работа семинара «Проектирование (не)человеческих систем»: среда из 6–12 вычислительных тел (число и устройство каждого задаёт seed — 102 возможных графа из восьми операторов), которые слышат, помнят и излучают импульсы без адресата. Что читается как зов или ответ — интерпретация наблюдателя, а не свойство системы. В опыте это сказано прямо: строка «как это читается» переводит события на человеческий язык и называется правилом перевода, а рядом с миром теми же шагами идёт «мир без вас» — двойник, в который присутствие не входит.

**Как играется.** На экране — наблюдение и возмущение указателем, разбор выбранного тела с живыми показаниями его операторов, счётчик «сигналов · без вас». На Quest 3 — VR-мир с контекстным меню и ходьбой стиком, AR-размещение миниатюры на реальной поверхности; присутствие меняет условия передачи сигнала.

**Как устроено.** Три файла (p5.js 2.4 + A-Frame 1.8): одна симуляция с фиксированным шагом, два рендера — плоский на p5 и объёмный на A-Frame. Без сборки и зависимостей. Правила мира и сравнение «предсказано моделью → измерено» — в [docs/lantern-void-rules.md](docs/lantern-void-rules.md), статус проверок — в [docs/lantern-void.md](docs/lantern-void.md), концепция — в [docs/ideas/lantern-void.md](docs/ideas/lantern-void.md).

**Открыть:** <https://stanleymarch.github.io/xr-experiments/p5/lantern-void/>

## ПИСЬМА ИЗ ПРОСТРАНСТВА — две системы, говорящие через среду

**О чём.** Практическая работа № 2 семинара «Проектирование (не)человеческих систем» — «Язык нечеловеческого адресата». В мире действуют две вычислительные системы, MASS и PATH. У них нет общего словаря, нет канала и нет намерения что-либо сказать друг другу или нам. MASS воспринимает только материю: сколько твёрдого в каждом участке пространства и сколько его поверхности смотрит в пустоту. PATH воспринимает только связность: что с чем достижимо и что перекрыто. Их единственный способ общения — изменение общего пространства. MASS ставит монолит; для PATH он не препятствие и не просьба, он непредсказуемо меняет то, что доступно. PATH прорубает в нём проход или обводит маршрут; для MASS это не ответ и не упрёк, а изменение плотности, на которое она строит дальше. Адресат этой работы — не человек: это вопрос о том, каково это — проектировать систему, чей адресат не человек.

**Как играется.** Вход — сразу прогулка: посетитель оказывается на площадке входного якоря и идёт по золотым настилам PATH между серо-синими мегаструктурами (WASD + мышь, Shift — бег, E/Q — вверх и вниз); архитектура растёт по мере хода, обзор вокруг всего мира остался вторым способом (O). Дороги читаются как непрерывные: настил — плита с площадками в узлах, по краю объединения всех настилов идёт замкнутое ограждение со стойками-ориентирами; сквозь плиту на высоте тела не проходят. Над миром — процедурное небо, на мегаструктурах — окна и этажи. Три восприятия — человек, MASS (объёмы плотности), PATH (решётка связности) — переключаются клавишей V, и у каждого своё небо. Каждое высказывание двух систем показывается так, как его разворачивает Tracery: по какому правилу, какой символ в какое слово — в подписи на экране, на плашке в точке события и в субтитре в шлеме. Режим исследователя (R): журнал событий с настоящими причинами («что это заметило → что на это ответило»), пауза, шаг, ×1/×4/×16, инспектор выбранной структуры или маршрута. Можно поставить или убрать монолит — это событие среды, на которое системы отвечают по своим правилам. На Quest 3 — тот же мир в VR: вход там же, на площадке якоря (в мире, где вход с земли ещё не вырос, — на площадке дорожки), ходьба по настилам левым стиком (2,4 м/с, без виньетки — решение автора), прыжок — A / X, снап-повороты правым, меню из пяти кнопок одним лучом и триггером (пятая — «выйти»), в подвале меню — подсказка управления и сид мира. Звук — синтез на Web Audio: у каждой семьи высказываний свой голос, у отклонённых — приглушённый.

**Сид и выход.** Мир строится по сиду: `?seed=NNNN` в адресе открывает тот же мир и тот же журнал; вход из каталога — без сида в адресе, и каждый раз это новый случайный мир (1000–9999). Сид показан в прологе и в живом виде (кнопка SEED — построить по другому числу или скопировать ссылку). «← В каталог» в шапке ведёт на главную каталога; в шлеме для этого есть кнопка «выйти». В прологе одной строкой сказано, как создаётся мир: сенсор замечает → грамматика Tracery говорит → мир меняется.

**Как устроено.** Без сборки и зависимостей: A-Frame 1.8.0 с CDN, Tracery 2.8.4 лежит в репозитории одним файлом, ES-модули как есть. Ядро мира (воксели, сенсоры, грамматики, интерпретатор, экономики) не знает о браузере и проверяется в Node. Правила мира и сравнение «предложено → измерено» — в [docs/world-without-us-rules.md](docs/world-without-us-rules.md), статус проверок — в [docs/world-without-us.md](docs/world-without-us.md).

**Открыть:** <https://stanleymarch.github.io/xr-experiments/aframe/world-without-us/>

## Локальный запуск каталога

```bash
npm ci
npm run build
npx http-server _site -c-1 -p 8090
```

## Структура репозитория

```text
apps/                     все опыты, по папке на опыт:
  weather-room/           Meta IWSDK — в каталоге; reality-field/, agent-body/ — те же сборки, вне каталога
  sea-battle/             8th Wall / A-Frame с webpack-сборкой — как knockdown/, portal/
  lantern-void/           статический опыт без сборки (p5.js + A-Frame)
  world-without-us/       статический опыт без сборки (A-Frame + Tracery)
docs/room-as-medium.md    творческая и техническая механика опытов
docs/ideas/               замыслы вне текущего каталога
scripts/build-all.js      сборка всех опытов из apps/ в _site/
index.html                двуязычный каталог
_site/                    генерируемый Pages artifact
```

### Добавить новый опыт

- **IWSDK:** `apps/<name>/` с `package.json` — сборщик сам выполнит `npm ci` и `npm run build`, результат в `dist/`.
- **8th Wall / A-Frame:** `apps/<name>/` с `config/webpack.config.js`, который выпускает `dist/`; npm scripts — по образцу `sea-battle`.
- **Без сборки** (p5.js и т. п.): `apps/<name>/` с `index.html` — папка публикуется как есть. В `exp.json` укажи `"stack"`: это раздел каталога и первая часть адреса (у LANTERN — `p5/lantern-void/`, у «Писем из пространства» — `aframe/world-without-us/`).
- **Снять с главной, не снимая с публикации:** в `exp.json` опыта поставь `"listed": false` — опыт по-прежнему собирается и открывается по прямому адресу, но не попадает в `manifest.json`, а главная страница рисуется только из него. Убери строку, чтобы опыт вернулся в каталог.

Локальные `.omp/` и `.agents/` (включая копии внутри приложений) исключены из
Git: настройки моделей, сессии, промпты и генерируемые skills не являются
исходниками опыта. Они сохраняются на рабочей машине; `npm run skills:sync`
восстанавливает официальные skills для чистого клона. Удаление из текущего
дерева Git не переписывает уже опубликованную историю.

## Permanent Meta skills, MCP and Quest debugging setup

One-time (or after re-scaffolding the IWSDK app) from the repo root:

```powershell
npm run setup
```

This runs `scripts/setup-iwsdk-debug.ps1` (shared by `npm run setup` and the
full `scripts/bootstrap-iwsdk-omp.ps1`, which keeps its old behavior of also
refreshing the OMP model catalog and rewriting `.omp/config.yml` model roles
for people who invoke bootstrap explicitly). Side effects of `npm run setup`,
and nothing else:
1. full official `iwsdk-*` skill sync from the ignored local
   `apps/weather-room/.agents/skills` into `.agents/skills/` and `.omp/skills/`.
   On a clean clone, the helper first generates the matching official
   `@iwsdk/create` skills in a temporary app, without installing dependencies
   or overwriting application source; no OMP model/routing changes;
2. official CLI adapter-state inspection:
   `node node_modules/@iwsdk/cli/dist/cli.js adapter status` with cwd
   `apps/weather-room` (read-only probe, fails the script on nonzero exit);
3. official Android platform-tools install/version check: downloads
   `platform-tools-latest-windows.zip` from `dl.google.com` into the ignored
   local cache `tools/` only when `tools/platform-tools/adb.exe` is absent,
   then runs `adb --version` (fails the script on nonzero exit).

Re-sync skills alone any time with `npm run skills:sync`.

OMP loads the skills automatically: it walks up `.agents/skills` and resolves
`.omp/agents/*.md` `autoloadSkills` against the same registry; no extra OMP
skills config is needed. OMP loads the IWSDK MCP servers from `mcp.json` in the
project root when OMP starts there (`mcp.enableProjectConfig` defaults to true;
schema `https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`):

- `iwsdk-runtime` — `node apps/weather-room/node_modules/@iwsdk/cli/dist/cli.js mcp stdio`,
  cwd `apps/weather-room` (the runtime bridge; must run with the workspace as cwd
  so `findNearestIwsdkAppRoot` resolves the app);
- `iwsdk-reference` — `node apps/weather-room/node_modules/@iwsdk/reference/dist/cli.js`;
- `metavr` — `node apps/weather-room/node_modules/@meta-quest/metavr/bin.js mcp server`.
All three entries use `cwd: ./apps/weather-room`.

These are the exact stdio entries the official
`node node_modules/@iwsdk/cli/dist/cli.js adapter sync` would write, adapted to
the OMP-compatible shape. OMP stdio entries require `type` plus a bare binary or
`./`-relative `command`; `node` is on PATH here, and entrypoint paths are
passed as `apps/weather-room`-relative `args` with `cwd: ./apps/weather-room`.
Do not invent a fake MCP wrapper: the CLI stdio command above is authoritative
and sufficient.

Quest debugging needs official `adb`, absent from PATH on this machine and now
installed as an ignored local cache at `tools/platform-tools/adb.exe`
(`npm run adb -- devices -l`). One authorized Quest 3 was observed there;
re-query with `npm run adb -- devices -l` before any native session and pass
`-s <serial>` to every ADB command. Native testing itself follows the official
`iwsdk-native-xr-test` skill: `adb -s <serial> reverse`, `runtime pair-headset`
with that serial as `headsetId`, exact `runtimeTarget` copied from
`runtime targets` on every headset command, loopback only.

## Данные, лицензии и приватность

- Собственный код репозитория — MIT.
- Open-Meteo вызывается для почасовой выборки WEATHER//ROOM; ключ не нужен. Резервные источники — MET Norway и wttr.in.
- Геолокация запрашивается браузером только для погодного запроса; её можно заменить ручной точкой. Позиция не сохраняется на сервере.
- 8th Wall-опытам нужна камера; без разрешения они не запускаются.

## English summary

Adaptive WebXR art experiments, designed for Meta Quest 3 first and kept meaningful on phone AR and desktop. **WEATHER//ROOM** (Meta IWSDK) manifests local weather around you on a −24h/NOW/+24h timeline; three 8th Wall camera-AR experiments and two static no-build pieces live under `apps/` as well — **LANTERN // VOID** (p5.js + A-Frame), a generative ecology of computational bodies, and **LETTERS FROM A WORLD WITHOUT US** (A-Frame + Tracery), two systems whose only way to talk is changing a shared world. Two more IWSDK experiences, **REALITY//FIELD** and **AGENT//BODY**, are built and published at their own addresses but kept off the landing page until they have rerunnable checks (see «Вне каталога»). The room itself is the medium; unrealised concepts are archived in `docs/ideas/` rather than promised in the catalog.
