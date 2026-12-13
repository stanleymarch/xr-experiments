# QUIET//HOURS — assets, attribution and licenses

Размеры ниже перенесены из [`src/environment/asset-credits.ts`](src/environment/asset-credits.ts): это учёт доставленных файлов, не повторная проверка бинарных assets при написании документации. Текстуры и GLB загружаются из локальных public assets сборки, не с исходных CDN во время опыта. Для путей `assets/...` корень на диске — `public/`.

## Текстуры

Все доставленные карты — WebP, перекодированные из исходных JPEG (albedo 82, normal 90, roughness 80): загрузка комнаты меньше в пять раз. Normal maps — NormalGL. Для diffuse/color и данных normal/roughness различаются цветовые пространства в рендерере; displacement не поставляется.

| Набор / источник | Автор | Права | Локальные файлы и байты | Изменения |
|---|---|---|---|---|
| [Wood Floor](https://polyhaven.com/a/wood_floor) | Dimitrios Savva | [CC0-1.0](https://polyhaven.com/license) | `assets/textures/wood_floor/wood_floor_diff_1k.webp` — 129 764; `wood_floor_nor_gl_1k.webp` — 28 414; `wood_floor_rough_1k.webp` — 70 126 | Содержание карт без изменения; 1024×1024, UV tile 1,7 м |
| [White Plaster 02](https://polyhaven.com/a/white_plaster_02) | Rob Tuytel | [CC0-1.0](https://polyhaven.com/license) | `assets/textures/white_plaster_02/white_plaster_02_diff_1k.webp` — 2 604; `white_plaster_02_nor_gl_1k.webp` — 258 624; `white_plaster_02_rough_1k.webp` — 63 734 | Albedo перепечён в тёпло-нейтральный RGB 237/235/230 с ограниченной мелкой тональной деталью, без тёмных пятен. Normal/roughness без изменения; 1024×1024 |
| [Dark Wood](https://polyhaven.com/a/dark_wood) | Dario Barresi — baking; Dimitrios Savva — photography; Rico Cilliers — tiling | [CC0-1.0](https://polyhaven.com/license) | `assets/textures/dark_wood/dark_wood_diff_1k.webp` — 129 982; `dark_wood_nor_gl_1k.webp` — 25 582; `dark_wood_rough_1k.webp` — 94 094 | Albedo перепечён из исходной красной махагони в приглушённое дерево: насыщенность ×0,38, светлота поднята гаммой 0,72, тон и рисунок волокон сохранены; исходный albedo — 754 754 байт; воспроизводимая выпечка в `tools/forma/bake-textures.mjs`. Normal/roughness без изменения. 1024×1024, UV tile 2 м |
| [Fabric 001](https://ambientcg.com/a/Fabric001) | ambientCG; индивидуальный автор в учёте источника не установлен | [CC0-1.0](https://docs.ambientcg.com/license/) | `assets/textures/fabric/Fabric001_1K_Color.webp` — 9 070; `Fabric001_1K_NormalGL.webp` — 269 816; `Fabric001_1K_Roughness.webp` — 16 440 | Color перепечён в нейтральный RGB 225/224/220 с ограниченной деталью плетения, без тёмной грязи. Normal/roughness без изменения. Фактические карты **724×1024**, не квадратные |

У каждой строки краткие имена после первого пути относятся к тому же каталогу. Процесс разработки: [`tools/forma/bake-textures.mjs`](tools/forma/bake-textures.mjs). Исходный albedo штукатурки — 527 219 байт, ткани — 1 010 706; из ZIP ткани 6 297 718 байт выбраны только три карты. Скрипт обращается к сети только при явном `--download`; это development tool, не runtime-загрузка.

## Авторские hard props и Forma

| Локальный GLB | Байты | Предпочтительный исходник |
|---|---:|---|
| `public/assets/models/laptop.glb` | 10 360 | `tools/forma/laptop.forma` |
| `public/assets/models/bottle.glb` | 11 176 | `tools/forma/bottle.forma` |
| `public/assets/models/cup.glb` | 16 916 | `tools/forma/cup.forma` |
| `public/assets/models/lamp-cage.glb` | 36 268 | `tools/forma/lamp-cage.forma` |
| `public/assets/models/charger.glb` | 7 364 | `tools/forma/charger.forma` |

Авторство моделей: проект QUIET//HOURS, параметрические модели, созданные при разработке с помощью [Forma](https://github.com/wrong-nebula/forma), npm tool **`forma-3d` 0.4.5**, **GPL-3.0-or-later**. Инструмент не является npm-зависимостью приложения и не поставляется как runtime. Лицензия инструмента не обозначает автоматически лицензию всех assets или всего проекта; здесь не объявляется новая общая лицензия авторских работ.

Учёт `asset-credits.ts` отмечает export `--strict --scene`, метры, GLB Y-up и результат всех частей WT=ok, NM=0. Эти инварианты не измерялись заново при написании документации. Крышка ноутбука, клавиатура, экран и кабель собираются/артикулируются в TypeScript. Архитектура и мебель остаются параметрическими от room-layout; ткани, складки и нечеловеческие тела — авторская процедурная геометрия, не сторонние модели и не сгенерированные изображения людей.

## Небо

| Набор / источник | Автор | Права | Локальные файлы и байты | Изменения |
|---|---|---|---|---|
| [Kloppenheim 06 (Pure Sky)](https://polyhaven.com/a/kloppenheim_06_puresky) | Greg Zaal (original HDRI), Jarod Guest (sky edits) | [CC0-1.0](https://polyhaven.com/license) | `assets/hdri/kloppenheim_06_puresky_1k.hdr` — 1 173 154 | Поставляется как скачано: 1K Radiance HDR (1024×512, 32-bit RLE RGBE, значения выше 1 сохранены). Окно — единственный широкий вид комнаты, и в половинном размере его облака читаются как размытие: пасмурное вечернее небо с облаками и тёплым горизонтом. В приложении — фон сцены с интенсивностью 0,22 и environment IBL SDK с интенсивностью 0,06; оба компонента добавляются приложением после загрузки комнаты по ключу манифеста и повёрнуты на четверть оборота, чтобы окно смотрело на полосу облаков, а не на солнце. Воспроизводится [`tools/forma/bake-textures.mjs`](tools/forma/bake-textures.mjs). |

## Шрифты

**Geologica**, copyright 2020 **The Geologisk Project Authors** ([проект](https://github.com/monokromskriftforlag/geologisk)), **SIL Open Font License 1.1**. Локальная лицензия: [`public/licenses/Geologica-OFL.txt`](public/licenses/Geologica-OFL.txt).

Файлы в `public/assets/fonts/`: `geologica-latin.woff2`, `geologica-cyrillic.woff2`, `geologica-cyrillic-ext.woff2`, `Geologica-Regular.ttf`. Перенесены из локального набора проекта weather-room; upstream авторство не меняется. WOFF2 используются для DOM, TTF предназначен для XR charset/atlas. Локальное наличие файла не является доказательством безошибочной отрисовки всех символов на устройстве.

**Unbounded**, copyright 2022 **The Unbounded Project Authors** ([проект](https://github.com/googlefonts/unbounded)), **SIL Open Font License 1.1**. Локальная лицензия: [`public/licenses/Unbounded-OFL.txt`](public/licenses/Unbounded-OFL.txt).

Файлы в `public/assets/fonts/`: `unbounded-latin.woff2`, `unbounded-cyrillic.woff2`, `unbounded-cyrillic-ext.woff2` (вариативный, 200–900; перенесены из локального набора проекта weather-room) и `unbounded-bold-latin.ttf` — латинский сабсет статического Bold, сделанный для этого проекта (`pyftsubset --unicodes=U+0020-007E`, 41 768 байт): только заголовки мировых панелей, которые всегда латинские («QUIET//HOURS», «LAB»). Заголовки интерфейса на русском идут WOFF2-сабсетами. Совместимость с кириллицей проверяется не наличием файла, а отчётом Chromium о фактически использованных шрифтах для каждого текста RU и EN ([`test/ui-shots.mjs`](test/ui-shots.mjs)).

## Звук

Бытовые click/creak/rustle/step и нечеловеческие pulse/hum/rustle — авторский WebAudio-синтез проекта: осцилляторы и сформированный noise buffer в [`src/audio/recipes.ts`](src/audio/recipes.ts). Сторонние полевые записи, музыкальные треки и audio CDN не используются этим модулем. Синтетический noise — источник звука, не запись микрофона. Это не утверждение о проведённой слуховой приёмке или безопасном физическом SPL.

## Модельные веса — отдельные от искусства и кода права

Веса **не включены** в git/public/dist. В `public/models/` поставляются manifests с pinned revision, file sizes и SHA-256; лицензии — в `public/licenses/`. Браузерная загрузка весов требует явного выбора пользователя.

| Модель | Закрепление и набор | Авторство / лицензия |
|---|---|---|
| `onnx-community/LFM2.5-350M-ONNX` | Revision `7dd4999565b0342c381ba90a3d8fc467d6df19c4`, q4; полный набор **297 116 591 B**, граф + external data **293 813 394 B** | LFM2.5-350M — Liquid AI, Inc.; ONNX export — onnx-community. **LFM Open License v1.0**, [локальный текст](public/licenses/LFM-Open-License-v1.0.txt), [указанный canonical source](https://huggingface.co/LiquidAI/LFM2.5-350M/raw/main/LICENSE) |
| `onnx-community/Qwen3-0.6B-ONNX` — fallback candidate | Revision `79346d370dfae34801d26993fda9ae2372900fd0`, q4f16, enable_thinking=false; полный набор **578 918 290 B** | Qwen3-0.6B — Alibaba Cloud; ONNX export — onnx-community. **Apache License 2.0**, [локальный текст](public/licenses/Qwen3-0.6B-Apache-2.0.txt), [указанный canonical source](https://huggingface.co/Qwen/Qwen3-0.6B/raw/main/LICENSE) |

LFM — не Apache, не CC0 и не безусловное разрешение любого коммерческого использования. Section 5 локально поставленной лицензии ограничивает Commercial Use порогом годовой выручки USD 10 000 000; для Qualified Non-Profit Organizations сформулировано отдельное условие Non-Commercial or Research Purposes. Применяется полный текст лицензии, а не это краткое пояснение; это не юридическая консультация. При распространении лицензированного Work действуют требования передачи лицензии и notices.

Qwen обозначен кандидатом, не доказанной работающей подменой: его больший download требует отдельного согласия, q4f16 — shader-f16. Удалённая модель OpenRouter зависит от актуального бесплатного каталога и фактического response.model; никакой конкретный remote model не приписывается проекту без записи реального запуска.

## Демо и источники текста

`public/replays/scripted-demo.json` — авторский сценарный event stream с provenance `scripted-demo`, не сторонняя запись и не аутентичная model session. Философские тексты не встроены в модельный контекст как материалы автора: ссылки и корректные границы атрибуции приведены в [RESEARCH.md](RESEARCH.md).
