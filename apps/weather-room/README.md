# WEATHER//ROOM

Your real room physically manifests local weather from Open-Meteo: rain,
wind, cloud, temperature, and pressure fill the space around you, with a
-24h / NOW / +24h spatial timeline you scrub with your hands.

An immersive WebXR experience (an XR session you enter from the browser),
built on the Meta Immersive Web SDK (IWSDK): an entity-component system
(ECS — small data tags on entities, systems with queries that run each
frame) plus IWER, IWSDK's browser-based XR emulator for desktop testing.
Primary target: Quest 3 mixed reality. Secondary: Android WebXR AR with
graceful degradation. IWER desktop covers development previews.

## Run it

```sh
npm install
npm run dev      # CLI-managed runtime (IWER emulator) + editor
npm run build    # production bundle
```

## Data behavior

- Hourly series is fetched as UTC unix timestamps, so location/browser
  timezone mismatches never shift the selected hour. One request covers
  at least NOW−24h..NOW+24h (`past_days=2, forecast_days=3`).
- Missing fields render as `-- unit` on the panel and fall back to neutral
  scene drivers — never fabricated measurements. Playheads past the data
  edge show `· beyond data` instead of clamped endpoint values.
- A bounded background refresh performs at most one request per 15-minute
  window; older cached data is labeled `· cached` until refreshed.
  Timeline scrubbing never fetches.

## Provider chain + equivalence

Weather loads through an ordered no-key fallback chain:
**Open-Meteo → MET Norway → wttr.in → synthetic demo.**
Open-Meteo leads as the reference source (fullest field coverage); any
failure degrades to the next provider automatically, and the panel location
line names the provider that actually answered
(e.g. `Open-Meteo · 55.75°, 37.62°`, `MET Norway · … (manual location)`).
Measured from the Quest headset network, api.open-meteo.com can be
unreachable (10 s timeout) while api.met.no answers in ~111 ms — on such
networks the chain falls through to MET Norway without user action, and the
demo scenario appears only when every provider fails.

### Provider equivalence (live responses, 55.7558, 37.6173)

Native payload shapes, per `WeatherHour` field. “Native” = what the service
sends; “normalized” = what the chain stores (missing → `null`, never `0`).
`null` renders as `-- unit` on both panels and yields neutral scene drivers
(rain/snow/wind/gust 0, cloud 0.3, warmth/pressure/humidity/daylight 0.5,
code 0 with thunder/fog derived from it — see `driversFromFrame`).

| `WeatherHour` field | Open-Meteo (reference) | MET Norway `compact` | wttr.in `?format=j1` | Normalizer behavior |
|---|---|---|---|---|
| `temperatureC` (°C, instant) | `temperature_2m`, hourly, 120/120 present | `instant.details.air_temperature` (°C), 88/88 present | `tempC`, 24/24 present (numeric string) | direct; resampled to whole UTC hours |
| `apparentTemperatureC` (°C, instant) | `apparent_temperature`, 120/120 | — absent | `FeelsLikeC`, 24/24 present | MET Norway → `null`; wttr.in direct |
| `precipitationMm` (mm/h rate) | `precipitation`, mm **per hour**, 120/120 | `next_1_hours.details.precipitation_amount`, mm **per 1 h**; else `next_6_hours`/`next_12_hours` amount ÷ 6/12; else (instant-only tail) → `null` | `precipMM`, mm **per 3 h block**, 24/24 present | MET: exact hourly, or block rate; wttr: block ÷ 3 (e.g. `0.1` → `0.03` mm/h) |
| `precipitationProbabilityPct` (%, instant) | `precipitation_probability`, 120/120 | — absent | `chanceofrain`, 24/24 present | MET Norway → `null` |
| `snowfallCm` (cm/h rate) | `snowfall`, 120/120 | — absent (only snow symbols) | — absent (only day `totalSnow_cm`) | MET Norway + wttr.in → `null` (day totals are never distributed) |
| `weatherCode` (WMO-ish) | `weather_code`, native WMO (e.g. 61 = rain) | `symbol_code` string (`lightrain`, `heavyrain`, … + `_day`/`_night` stripped) → mapped table (e.g. `lightrain`→61) | `weatherCode`, WorldWeatherOnline code (e.g. 176, 113) → mapped table (e.g. 176→61; 149 haze→4, 152 smog→4) | three different dictionaries, one WMO-ish output; unknown → `null` |
| `humidityPct` (%, instant) | `relative_humidity_2m`, 120/120 | `relative_humidity`, 88/88 present | `humidity`, 24/24 present | direct |
| `isDay` (1/0) | `is_day` flag, 120/120 | — absent | — absent | computed by `solarIsDay` (solar elevation > −0.833°) at the hour + coords |
| `windSpeedKmh` (km/h, instant) | `wind_speed_10m` (km/h, requested unit), 120/120 | `wind_speed` (**m/s**) → ×3.6 | `windspeedKmph`, 24/24 present | MET Norway converts units; others direct |
| `windDirectionDeg` (° from) | `wind_direction_10m`, 120/120 | `wind_from_direction`, 88/88 present | `winddirDegree`, 24/24 present | direct; resampling takes nearest (circular), never interpolates across 0° |
| `windGustsKmh` (km/h, instant) | `wind_gusts_10m`, 120/120 | — absent (no gust field observed live) | `WindGustKmph`, 24/24 present | MET Norway → `null` |
| `cloudCoverPct` (%, instant) | `cloud_cover`, 120/120 | `cloud_area_fraction`, 88/88 present | `cloudcover`, 24/24 present | direct |
| `pressureHpa` (hPa, instant) | `surface_pressure`, 120/120 | `air_pressure_at_sea_level`, 88/88 present | `pressure` (mbar = hPa), 24/24 present | direct; note the different physical quantities (surface vs sea-level) |
| `visibilityM` (m, instant) | `visibility`, 120/120 | — absent | `visibility` (**km**) → ×1000 | MET Norway → `null`; wttr.in converts units |
| `time` (UTC instant) | `time` unixtime seconds, hourly past_days=2 + forecast_days=3 (120 h, 50 in-window) | ISO `time`, forecast-only, 1-hourly ×~60 then 6-hourly (88 entries, 26 in-window) | `date` + `time` HHMM **location-local wall clock** (3 d × 8 = 24 entries, 35 resampled grid hours), UTC = local − offset hint (IP service) or round(lon/15) | all resampled to whole UTC hours; no extrapolation — forecast-only providers leave past hours uncovered (`· beyond data`) |

Precipitation arithmetic, proven on one live rain event (2026-10-09T15:00Z):
Open-Meteo `precipitation` is already mm/h (0.1 at 15:00Z, rising 0.3 → 0.9
through 14:00–17:00Z, code 61). MET Norway `next_1_hours.precipitation_amount`
is the exact mm for the hour starting at the entry (0.2 at 15:00Z, then 0.7 /
1.3 / 0.7), while the same entry's `next_6_hours.precipitation_amount` (5.1)
covers the 6 h window — hence ÷6 outside our window, and instant-only tail
entries (e.g. 2026-10-17T12:00Z, no `next_*` block, no symbol) yield `null`.
wttr.in `precipMM` is per 3 h block: the matching block (1800 local = 15:00Z)
reports `0.1`, stored as `0.1 / 3 ≈ 0.03` mm/h per hour.

What is lost on fallback: Open-Meteo → MET Norway loses apparent temperature,
precipitation probability, snowfall, visibility, and wind gusts (all `null` →
`--`), weather codes become symbol-table approximations, pressure switches
from surface to sea-level, `is_day` becomes computed, and past-24h hours are
uncovered. MET Norway → wttr.in regains feels-like, probability, gusts, and
visibility (with converted units) but loses 1-hour native resolution (3-hour
blocks resampled) and weather codes become WWO-table approximations.


## Languages

Every user-facing surface is bilingual (English + Russian) with a manual
switch, presentation layer only:

- Dictionaries live in `src/weather/i18n.ts` (`en` + `ru` maps, `t(key)`
  lookup, `weatherCodeName`, missing-value/`beyond data`/`cached` wording).
  The data layer (`weather-data.ts`) stays English; known loader/demo phrases
  are mapped to display strings at the presentation boundary, unknown strings
  pass through untouched.
- Detection reads `navigator.language` (`ru*` → Russian, else English); an
  explicit override persists in `localStorage` under `weather-room.lang`.
- How to switch: click the `RU`/`EN` chip in the browser DOM panel header
  (`data-testid="lang-toggle"`), or the `RU`/`EN` button in the spatial
  panel's compact utility row (`lang-button` — a real UIKit button,
  controller-ray clickable, one of four 80 px buttons). The switch
  persists in `localStorage` under `weather-room.lang` and re-renders both
  panels instantly. To reset to auto-detection (`navigator.language`,
  `ru*` → Russian), clear the `weather-room.lang` key.
- The browser AR capability hint (`xr-note`) also follows language changes
  using the cached support result, without repeating the capability probe.
  A live browser pass verified RU -> EN -> RU after the probe completed.
  The timeline label and both control-group accessible names follow the same
  switch; +6h and NOW remained functional during that browser pass.
- Manual location (headsets cannot use IP-geolocation): the DOM panel has a
  `Location` row — preset select (`LOCATION_PRESETS`) with a
  `Choose a city` placeholder, a `lat, lon` field (`parseLatLon`),
  `Set`/`My location` (clear) buttons. Setting a location calls
  `setManualLocation(...)` and reloads like `Reload`; the status line shows
  the honest provider (`Live from MET Norway` / `Open-Meteo` / `wttr.in`,
  localized) and the location line is marked `(manual location)`. The
  spatial panel opens an in-panel city chooser from its `Location` button
  (see *Showing the weather for your own place* below).


## Weather-to-scene mapping

| Variable | Source field | Scene behavior |
|---|---|---|
| Rain | `precipitation` mm/h → `drivers.rain` | Instanced, head-facing streaks tilt with wind; square-root display-density scaling keeps light rain legible. Streaks are 14 mm wide with a chromatic-fringe core and dissipate with distance (`clamp(1.2/(1+0.3d)·e^(-fog·6d), 0.3, 1.2)`), so the near/far apparent-thickness ratio measures 3.0 instead of 1.0. Splash hits are a six-ray comb lifted 3 cm along the surface normal. Puddles use the lowest measured layer in each mapped column. |
| Snow | `snowfall` cm/h → `drivers.snow` | Head-facing flakes drift under wind and settle for 1.2 s on mapped surfaces before recycling. Providers without snowfall use their snow weather code plus precipitation for visual classification only; the missing numeric snowfall still displays `--`. |
| Wind | `wind_speed_10m`, `wind_direction_10m`, `wind_gusts_10m` | 120 advected ribbon streaks with riding seeds/leaves show mean flow; torn fibre bands replace the smooth tails, and gust excess intensifies flow and rain tilt. The shared vector maps meteorological “from” to world “to”; it is not north-aligned. |
| Clouds / visibility | `cloud_cover`, `weather_code`, `relative_humidity_2m`, `visibility` | FogExp2 combines cloud, humidity and low-visibility/fog codes. One thick cloud slab ray-marches the shared 128×128 noise atlas vertically; the sample count is adaptive off a seeded frame-time EMA (4 samples only below 0.85 × 13.9 ms, 2 above 1.05 × 13.9 ms, each switch logged with the measured frame time). The dead flash branch is live again: a `WeatherEvent.Thunder` listener and the storm-hour schedule drive one Gaussian pulse that lifts sun/fill, thickens the fog and tints it. Dust motes are gated by the light shaft instead of pressure. |
| Light shaft | `daylight`-derived sun + `cloud_cover` | One additive cone (1 draw call, 64 triangles) pins its apex to the sun and drives the shared beam uniforms every frame; rain brightness, wind fibres, snow gating, dust motes and the puddle specular all read the same beam, so the room has one light source instead of per-layer colours. |
| Puddles | `rain` history + lowest mapped horizontal layers | An analytic sky mirror, not a render target: noise-built water normal, `reflect(-V, n)` graded from horizon to zenith tone, one narrow beam specular and a rim fresnel that lifts alpha. Fourteen bounded patches grow with wetness; mapping updates preserve water. Real-depth occlusion hides water behind furniture. No SSR, no full-screen pass. |

This intentionally requests the main hourly scene variables, not every
Open-Meteo variable. UV/radiation, snow depth, daily sunrise/sunset, soil
conditions, and vertical pressure-level fields are not currently fetched or
visualized.

The timeline is a tactile exhibition instrument (`timeline-control` manifest
asset, deterministic parentless Object3D): a chamfered satin blue-steel
housing with a ceramic bezel and inset dark-glass channel, a cyan light guide
whose NOW→playhead segment follows the knob, hairline 6-hour ticks with
−24 / NOW / +24 stroke-glyph signposts, and a lathed knob (metal collar,
dished ceramic crown, emissive glow ring). The knob travels ±0.45 m ⇔
−24…+24 h and supports hand/controller proximity grab and ray/distance grab;
release within ±0.75 h snaps to NOW. Hover/grab states answer through the
cloned glow-ring/crown emissive and guide-fill opacity. On XR entry it is
placed once 1.05 m from the viewer, 0.4 m below the eyes (below the panel
and its Control Bar), tilted up 16°. The panel has −6h/+6h, NOW and Reload
buttons as mouse/touch fallbacks; physical-device clicks remain unverified.

### Moving spatial controls

The panel and the timeline rail follow the Horizon OS window pattern instead
of a permanent handle: a rest-invisible 22 mm Control Bar plaque (the platform
48 dp floor) sits centred below each surface — the panel and the rail each get
one plaque and nothing else — hovering anywhere on the surface reveals it
(hover white `#FFFFFF`, press/select `#001E78`, 0.3 s / 0.08 s / 0.1 s
smooth-step transitions, enter/exit hysteresis). The visible plaque never
raycasts; two invisible collision shells per element do — one for near input
(controller squeeze or hand pinch, `useHandPinchForGrab`) and one for the
controller-ray trigger. Targets are built to hold >=3 deg of subtense out to
3 m, which is why the bars can stay thin. Hover/hold glow, audio cues and
controller haptics acknowledge the gesture, and haptics fire only into the
holding hand.

Carry is translation only, driven entirely by the SDK grab handles — exact
1:1 tracking, no physics, and no second transform controller running
alongside the grab (the former auto-facing, angular-size scaling and
thumbstick push/pull were removed with the Z-fight they caused). Release
parks the control exactly where it was left; hovering or moving a hand
afterwards never moves it, and moving the rail never scrubs time.

Moving a window stays on the documented SDK paths only: the Control Bar plaque
via ray trigger (`DistanceGrabbable`) and near squeeze/pinch
(`OneHandGrabbable`, `useHandPinchForGrab`). The former squeeze-anywhere
shortcut — built on `MultiPointer` members outside the documented public
surface — was removed on 2026-10-18, as was the late-lock squeeze-edge
routing in `ControlGrabIntentSystem`. No undocumented `MultiPointer` members
are read anywhere now; that system only suppresses one hand's touch pointer
around an explicit near-control grab via the documented
`toggleSubPointer('touch', ...)` (the SDK gives poke hover priority over grab
near panels, which could silently ignore a valid squeeze on the plaque).

Released positions persist for the current XR session, including focus
transitions. A new XR session places the panel 1.4 m forward / 0.18 m above
the viewer (scene scale 0.18) and the rail at its placement described
above; positions are not saved across sessions. Near and ray grab components
use separate entities: the SDK installs only one grab handle per entity.

The spatial `Место` / `Location` button swaps the panel to a content-sized
city chooser: six preset cities in a 2-column grid, `Найти меня` (auto:
device/IP) and `Назад` (back). Tapping a city sets the manual location,
closes the chooser, and reloads; the provenance line shows the result
(e.g. `Tokyo (вручную)`). Ready-state source/tutorial paragraphs are hidden. The browser HUD keeps the
full row — preset select with a `Choose a city` placeholder, `lat, lon`
entry, `Set`/`My location`. The location line always names the provenance:
`55.86°, -4.25° (вручную)` for manual coordinates, `По IP (Berlin)` for
IP-based lookup, and `устройство` when the device geolocation answers. Auto
lookups depend on the network: on the test headset network the IP lookup
resolves to Berlin, which the label shows honestly rather than pretending
it is the viewer's city.

Short viewports: the browser HUD switches to a compact layout below 700 px
height (the Quest Browser window is ~587 px tall): the card is a flex
column whose body scrolls while Reload / Enter AR / Exit live in a fixed
footer outside the scroll area, so actions stay reachable and scrolled
content can never sit under them. Compact tiers tighten rhythm below
700 px and 560 px of height while keeping 48 px touch targets. The spatial
panel uses two utility rows (Reload / Location, RU / Exit), 136-wide by
48-high authored buttons, and content-driven height on its existing 340-wide
surface. Timeline controls and Sandbox have separate rows with clear gutters.

## Typography

Brand typography matches staniverse.xyz: Unbounded (headings) and Geologica
(body) are vendored as OFL-1.1 files in `public/fonts/`, with license texts in
`public/licenses/`. The DOM panel loads Latin and Cyrillic WOFF2 subsets by
`unicode-range`.

The spatial panel uses four faces: Geologica 500, Geologica 600, Geologica 700
and Unbounded 700. Their full-Cyrillic MSDF atlases are pre-generated at build
time into `public/fonts/msdf/` (one glyph JSON + one 1024×1024 PNG page per
face, ~2.6 MiB total). `src/weather/font-atlas.ts` patches
`TTFLoader.loadAsync` before `World.create()`, so both the SDK's `@font-face`
preload and the explicit loaders in `src/weather/spatial-fonts.ts` receive the
baked face instead of running the WASM generator. If a baked asset is missing,
the stock loader and the runtime Cyrillic loader remain the correctness
fallback.

Regenerate the atlases after changing a TTF, the charset, or the atlas options:

```sh
npx playwright install chromium   # once per machine/CI image
npm run fonts:generate
```

The generated assets are checked in, so a normal `npm run build` does not need
Playwright or Chromium. The generator uses the same `SPATIAL_FONT_CHARSET` and
1024×1024/48 options as the runtime fallback (`src/weather/font-charset.ts`),
writes a content-hashed `font-atlas-manifest.json`, and strips the font kerning
table. The Geologica kerning table alone was ~6 MB of generated JSON; panel
labels are short and do not need it. Unused `@font-face` weights (Geologica 400
and Unbounded 500) are not declared or preloaded. Russian copy was visually
checked on both surfaces, not only in font files.

`index.html` paints a dependency-free branded boot overlay before the module
bundle loads. It shows elapsed time, offers a Reload button after 30 s, and
lifts once the world is ready or the DOM HUD / boot error appears. That covers
the remaining scene and first-frame work instead of showing an empty page.
The 3D timeline signposts are authored stroke-glyph
geometry, not font rendering, so the manifest asset stays deterministic across
editor and application realms.

## Spatial-surface limits

Room sensing rasterizes triangle interiors into a 25 cm height grid, including
the interiors of sparse four-vertex XR planes. Triangle setup and cell tests
share a 4096-work-unit frame budget; large triangles resume across frames.
Each cell keeps up to four sorted horizontal layers, accepting either triangle
winding and merging heights within 4 cm. Rain and settled snow query the highest
layer below their current height; a room ceiling no longer replaces the floor
or table. Additional levels can be discarded to keep storage/work bounded.
This is an approximation, not a rigid-body collision world.

Puddles anchor 3 cm above the lowest measured layer. This is not a semantic
floor label: an incomplete column containing only furniture can place water on
that furniture. Unmapped columns hide their patches; with no sensing at all,
the documented fallback volume supplies the preview elevation. Mapping updates
do not reset wetness. Ceiling clouds use bounds, not collisions; a floor-only
scan still leaves precipitation-source height above the viewer.

Without tracked planes/meshes, five persistent, capability-gated hit-test
probes sample nearby floor/table cells every 0.5 s. The first hit does not
disable sampling. Only measured cells supply real-surface contact; unsampled
space retains the explicit fallback. No public world-space depth API was
found in this installed SDK, so this path uses environment hit-test, not
invented camera/LiDAR geometry.

## Capability matrix + degradation policy

| Target | Enter flow | Surfaces | Hit-test | Particles | Still works without AR |
|---|---|---|---|---|---|
| Quest 3 (MR, primary) | Enter AR when `immersive-ar` is supported | planes + meshes when granted | yes when granted | full (2400 rain / 900 snow, 120 wind streaks + 150 sparks) | n/a (primary path is immersive) |
| Android Chrome WebXR AR (secondary) | Enter AR only when `navigator.xr.isSessionSupported('immersive-ar')` resolves true; otherwise the HUD keeps the Enter button disabled and says AR is unavailable | planes when granted, meshes only when granted (often absent) | only when granted | reduced (1200 rain / 400 snow, 60 wind streaks + 72 sparks) when mesh detection is not granted | flat 3D + full HTML HUD: timeline step/live/scrub, reload, location, language |
| Phones/tablets without WebXR | Enter AR disabled with an honest unavailable note | none | none | full desktop-class budget for the flat preview | flat 3D + full HTML HUD (same as above) |
| Desktop browser | Enter AR disabled unless an XR runtime reports support | none | none | full (2400 rain / 900 snow) | flat 3D + full HTML HUD; IWER covers dev previews |


### Phone-viewport verification (2026-10-08, emulator only, no physical device)

Measured in headless Chromium at exact CSS viewports against the managed runtime (`https://localhost:8081/`):

| Viewport | Panel bounds (x, y, w×h) | Touch targets (w×h) | Result |
|---|---|---|---|
| 390×844 portrait | (12, 163), 366×668.6 | lang 49.9×44, step-back 55.6×44, go-live 68.8×44, step-fwd 59.7×44, reload 96.4×44, slider 332×44, preset select 162×45, lat/lon input 207×45.2 | all ≥44px height; panel inside viewport (12+366=378 ≤ 390, 163+668.6=831.6 ≤ 844); no clipping/overlap; evidence `artifacts/mobile-portrait.png` |
| 844×390 landscape | (12, 12), 340×366 (short-height media query) | lang 49.9×44, step-back 54×44, go-live 66.4×44, step-fwd 57.9×44, reload 92×44, slider 314×44, preset select 162×45, lat/lon input 207×45.2 | all ≥44px; panel scrolls internally (`overflow-y: auto`, `max-height: 100dvh - safe areas`); evidence `artifacts/mobile-landscape.png` |
| 1280×900 desktop | (12, 271), 400×616.6 | same family, all heights 44–45.2 | panel clear of the 3D scene; evidence `artifacts/desktop-1280.png` |

ARIA: panel `aria-label` localized, info group `aria-live="polite"`, timeline/step/reload/language buttons labelled, range `-24..24` with localized label; location Set/Auto now labelled (`Set manual location` / `Clear manual location`). Enter-AR probe in this Chromium reports `immersive-ar` support available with hint text; on phones/browsers without WebXR the same probe disables Enter and shows the honest `xrUnavailable` note — that disabled state is code-verified, not screenshot-verified here.

Touch scrubbing was exercised with trusted Chromium touch events at 390×844
and 844×390: tap into future time, drag to −24 h, and return to NOW. The range
owns horizontal pointer gestures (`touch-action: none`, pointer capture);
keyboard End still reaches +24 h. These are emulated-phone checks, not
physical Android/iOS evidence.

### Current weather-render fixes: local evidence, hardware limit

An isolated run of the real RainSystem/SnowSystem/AtmosphereSystem verified
0.3 mm/h rain produced 464 streaks, nonzero compositable pixels in four view
directions, 48 splashes at a sparse table fixture's 0.7 m surface, and 31
temporarily settled snowflakes. Rendered cloud alpha rose from 0 at 0% cover
to 4,277,571 summed byte-alpha at 100% cover; wind moved the cloud deck.
Those render-target totals describe that fixture, not headset performance.
The first measured hit remained available after the probe sampler updated.

Cloud fragment work was reduced from seven layers of nine simplex-noise
evaluations per pixel to three layers sharing one RG texture sample. The
room-grid rebuild is bounded too.

### 2026-10-18 — SDK 1.1.0-rc.1 + interaction fixes (IWER evidence)

Upgraded `@iwsdk/{core,cli,reference,vite-plugin-dev}` 1.0.1 -> 1.1.0-rc.1
(`next` channel; three r185). Typecheck passes with zero API breaks in the
used surface (grab, depth-sensing, environment raycast, controllers,
plane/mesh scene understanding; `DistanceGrabHandle` `MoveAtSource` still
integrates pointer deltas onto the object's live pose).

Two user-reported interaction defects were fixed and verified in IWER:

- **Chest-level rain after turning**: `RoomModel.beginRebuild` now unions the
  fresh surface box with the retained grid snapshot and seeds the new grid
  from it, so plane-detection churn (floor plane momentarily dropping out of
  the tracked set) can no longer raise the rain volume's floor or shrink its
  footprint onto the last remaining plate. Repro: floor+table build, then a
  table-only rebuild keeps `min.y` at the measured floor and still serves
  floor heights outside the table footprint (`repro` run, PASS). Runtime:
  London +14 h, `rain: status=mesh measured=yes contacts≈16-23k/5s` before
  and after a 180 deg head turn (`artifacts/rain-after-turn.png`).
- **Window grab**: `stepGripFollow` now re-baselines `previousWorld` AFTER the
  pin, matching `MoveAtSource`'s integrate-onto-live-pose semantics. Carry is
  translation only: the competing auto-facing, angular-size and thumbstick
  push/pull transform was removed the same day because it fought the grab
  handle (the Z-fight), and the undocumented squeeze-anywhere routing plus its
  late-lock press routing in `ControlGrabIntentSystem` were removed with it.
  Runtime: ray-trigger and near-squeeze grabs both capture and release cleanly;
  the carried panel tracks the hand 1:1 with orientation and scale untouched
  (`artifacts/panel-carried-final.png`).

**Depth pipeline migration.** The 793-line app-owned `DepthOcclusionSystem` is
gone. `DepthSensingSystem` now owns the depth texture and the occlusion pass
(`enableOcclusion`, `enableDepthTexture`, `useFloat32`, `blurRadius: 20`), and
every weather entity carries `DepthOccludable`; the custom weather
`ShaderMaterial`s keep only the stock-anchor injection in
`src/weather/depth-occlusion.ts`, so they join the same SDK pass instead of
sampling a second depth texture. The panel and timeline rail remain excluded
from `DepthOccludable` (Horizon's control-availability rule). IWER grants
`depth-sensing` and the rebuilt scene renders with the stock system registered;
no visual occlusion A/B was repeated in this pass. The Quest 3 `unsigned-short`
path is **not re-verified** — the 2026-10-09 format investigation below explains
why the app used to own its decode, and a headset run is still required before
claiming device occlusion.

**Room lifecycle.** Room knowledge resets on `sessionend` and on a reference
space `reset`, and the grid lattice is world-locked across rebuilds so retained
cells stay aligned with the measured surfaces.

### 2026-10-21 — 1.1.0-rc.1 re-check (IWER)

`npm run typecheck` and `npm run build` pass. The managed runtime entered
`immersive-ar` on `sunlit_living_room`; the panel and timeline render, the
session grants `depth-sensing`, and the console is clean apart from the
expected IP-geolocation aborts (the network fallback) and the SDK's
`THREE.Clock` deprecation warning. The visual occlusion A/B and the grab/rain
repros were not repeated in this pass, so their 2026-10-18 evidence above still
stands alone.

The SDK dev plugin's process-identity probe gives `powershell.exe` 1.5 s;
PowerShell starts in 1.8–2.6 s on this workstation, so the managed server
initially refused to start. A local (uncommitted, `node_modules`) timeout
increase was used only to run this check and was reverted afterwards. The app
config still targets 8081; the check ran on 8091 because another IWSDK
workspace owns 8081 on this machine. Physical Quest 3 depth (`unsigned-short`)
and Android WebXR remain unverified.

### 2026-10-22 — production boot verification (live GitHub Pages)

The live Pages build (`7af4aa7`, `assets/index-BYXKWpBH.js`) boots in a real
browser. Playwright 1.63.0 headless Chromium loaded
`https://stanleymarch.github.io/xr-experiments/iwsdk/weather-room/` with a
granted geolocation (55.7558, 37.6173): `requestAnimationFrame` ran, the scene
JSON and all six custom TTFs were fetched, `#weather-browser-panel` mounted, and
the live Open-Meteo response rendered `LIVE`, `9.9 C · Clouds`, `rain 0.0 mm/h
(1 %) · wind 7 km/h` and `My location (±0 m) · 55.76°, 37.62°`. The console had
no boot error, only the expected headless WebGL `ReadPixels` warnings and the
cloud ray-march diagnostics.

The earlier "production hang" was a harness artifact, not an app regression. The
OpenCode browser pane reported `document.visibilityState === 'visible'` but its
`requestAnimationFrame` loop was suspended: a 3 s probe recorded 0 RAF callbacks
while `setInterval` fired 78 times. `World.create` awaits `loadLevel`, and
`LevelSystem.update` advances that promise inside the RAF loop, so the scene
never starts in that pane. Use a visible browser or Playwright for boot checks;
do not diagnose RAF-driven boot from the OpenCode pane.

Timing caveat: at that revision, in headless Chromium with software GL, the
level resolved about 52 s after navigation and the panel mounted about 66 s
after navigation. Runtime MSDF atlas generation for the six
Geologica/Unbounded faces dominated; this is not a Quest 3 or Android timing
claim. The app's `LOADING` state appears only after the panel mounts, so a slow
software renderer showed the gradient background for most of that time. The
pre-generated atlas change below supersedes this boot path.

The temporary production test of `bundle.fonts: ['inter']` was removed: the app
never requests the Inter chunk because every text style resolves through the
custom family map, and the unmodified `iwsdkDev()` production build above boots
without it.

### 2026-10-22 — pre-generated MSDF atlases + boot overlay

The spatial panel's MSDF atlases are now generated at build time, not at
runtime. Four used faces (Geologica 500/600/700, Unbounded 700) are baked into
`public/fonts/msdf/`; `src/weather/font-atlas.ts` patches `TTFLoader.loadAsync`
before `World.create()` so the SDK `@font-face` preload and
`spatial-fonts.ts` both receive the full-Cyrillic face from the static glyph
JSON + PNG. The unused Geologica 400 and Unbounded 500 blocks were removed from
`weather.uikitml`, kerning tables were stripped from the baked JSON, and the
asset names include a content hash (`741ee571` for this build). The generated
payload is 2.63 MiB across four JSON/PNG pairs. The generator is reproducible
with `npm run fonts:generate`.

`index.html` also paints a dependency-free branded boot overlay before the
module bundle loads, reports elapsed time, offers Reload after 30 s, and lifts
when the world is ready or the DOM HUD / boot error appears.

Local production-build evidence (final bundle `assets/index-DXJGVGz0.js`,
served over HTTP, not Pages): Playwright 1.63.0 headless Chromium with granted
geolocation (55.7558, 37.6173) saw the overlay present at first paint, the DOM
HUD at ~16.9 s, the overlay lifted at ~17.3 s, and `LIVE` weather at ~18.7 s.
The network log contained four `fonts/msdf/*.json` and four `fonts/msdf/*.png`
requests, no `.ttf` MSDF requests, and the panel rendered `LIVE`,
`6.9 C · Clouds`, `rain 0.0 mm/h (0 %) · wind 6 km/h`. There were no page
errors; only the expected headless WebGL `ReadPixels` performance warnings.
This is roughly a 4× HUD-mount improvement over the ~66 s measurement above,
but it is still a software-rendered desktop timing, not a Quest 3 or Android
claim.

The baked spatial face was also checked visually: in a local flat runtime the
panel was temporarily placed in front of the camera and switched to Russian.
The screenshot rendered `ЛАЙВ`, `СЕЙЧАС`, `6.9 °C · Облака`,
`дождь 0.0 mm/h (0 %) ветер 6 km/h NW`, `Песочница: ВЫКЛ`,
`Обновить`, `Место` and `Выйти` with no missing-glyph warnings. That check
proves the baked Cyrillic atlas and family map in a flat render; it does not
prove Quest-only sensing, immersive pose/comfort, or hardware frame pacing.
Physical Quest 3 (`unsigned-short` depth) and Android WebXR remain unverified.

### Physical Quest 3 check (2026-10-08, serial 2G0YC5ZG5203DD)

Rain visibility was verified on the real headset in `immersive-ar` (Rome,
`NOW`, thunderstorm, 2.9 mm/h live Open-Meteo). Three Meta Cam captures
(`artifacts/xr-rome-rain-1..3.png`, JPEG payloads) were captured ~2 s apart
and measured: 141-145 tall thin blue-bright vertical runs per frame (rain
streaks), and 1.77% / 0.81% of pixels changing between frames with the same
hot regions - animated falling streaks while the static room contributes
almost nothing. Mean luma ~76 (normal passthrough view). Device logcat
showed no render errors during the run. The earlier "no rain" report was a
data state: the stored manual location showed 0.0 mm/h at that hour, so there
was nothing to render.

Local capture notes: Android `screencap` writes empty files on this device
(VR compositor), so captures use Meta Cam through `metavr capture screenshot`
and are written as JPEG with a `.png` extension. The headset sleeps on
standby and ends the XR session; automation keeps it awake with
`svc power stayon` plus proximity broadcasts. A wedged XR daemon (session
ended by sleep) rejects session requests with "session configuration is not
supported" until the browser process is restarted.

Still unverified on hardware: disappearance of the reported cloud freezes,
frame pacing/comfort during storm conditions, and splash contact against the
user's own furniture (splashes use the sampled room grid; the capture room
was not scanned in this run).

A second device run on the published `9e39226` build re-checked the same
scenario with a 3.9 mm/h thunderstorm: 161-172 vertical streak runs per frame
and 1.29-1.42% inter-frame pixel change (denser than the 2.9 mm/h run, as the
density ramp predicts). Device captures: `artifacts/device-rain-final-1..3.png`;
the pre-fix layouts: `artifacts/device-panel-2d-new.png`,
`artifacts/device-xr-new-ui-1..2.png`.

### Real-world depth occlusion (2026-10-09, IWER only) — superseded 2026-10-18

> **Historical.** The app-owned depth system described in this section was
> replaced on 2026-10-18 by the SDK-native pipeline (see that entry above). The
> measurements and the device-format investigation remain useful, but the
> implementation notes below no longer describe the current code.

`iwsdk.config.json` requests `depthSensing` (`usage: gpu-optimized`,
`format: float32`) as an **optional** feature: a denied Spatial permission or a
runtime without depth then degrades to "no occlusion plus one console warning"
instead of failing the AR session. `src/index.ts` registers the framework
`DepthSensingSystem` (`enableOcclusion`, `enableDepthTexture`, `blurRadius: 20`)
and `DepthOcclusionSystem`, which owns the app's depth texture for the custom
weather shaders.

Scope, explicitly: **this app has no virtual room geometry.** The walls, floor,
couch and tables are real passthrough — the only virtual 3D content is the
weather volume and the two UI surfaces. What gets occluded is therefore the
weather layers (rain streaks, snow flakes, wind streaks and sparks, cloud
plates, dust), which is exactly the owner's complaint of weather passing through
furniture. What is deliberately **not** occluded is the UI: the weather panel and
the timeline rail. Horizon OS never hides its own windows and controls behind
real geometry, because a control that can be occluded stops being reachable, so
both surfaces follow the system rule. Nothing in the app carries
`DepthOccludable`; the framework `DepthSensingSystem` is registered for its
depth feature diagnostics only — `enableDepthTexture` and `enableOcclusion` are
false, so it uploads no texture of its own, and the one depth texture that is
actually sampled belongs to `DepthOcclusionSystem`.

The app carries its own depth path because the framework's `DepthOccludable`
injection is written against three's built-in material shaders and derives the
virtual depth from `modelViewMatrix * vec4(position, 1.0)` — the mesh origin for
every instance of an `InstancedMesh`, and a silent no-op on a raw
`ShaderMaterial`. `src/weather/depth-occlusion.ts` injects an equivalent but
instance-correct test through `onBeforeCompile` (interpolated `gl_Position.xyw`,
sampled per stereo view). Rain splashes and puddles use this same depth test:
their 3 cm surface lift matches its bias, keeping contact water visible on its
own sampled level while hiding it behind nearer furniture.

Measured in IWER (`metaQuest3`, `living_room`), head at (0, 1.6, 0) aimed at the
couch and table, ECS paused so both frames contain identical particles:

| Check | Result |
|---|---|
| feature granted | `enabledFeatures` includes `depth-sensing`; no `depth-sensing feature not enabled` warning |
| pipeline | `[weather-room] real-world depth occlusion active (usage=gpu-optimized format=float32 191x121 rawValueToMeters=1 depthNear=0.1 eyes=2)` |
| framework path | `DepthSensingSystem` live with `blurRadius: 20`; no entity carries `DepthOccludable` (UI exclusion above) |
| occlusion on vs off | frozen frames differ by 1687 px (0.46% of the frame), every changed pixel on a rain streak or a cloud-plate silhouette cut; the on-frame keeps only the few streaks in front of real geometry while the off-frame shows the full field (`artifacts/xr-depth-frozen-on.png`, `artifacts/xr-depth-frozen-off.png`, amplified difference `artifacts/xr-depth-diff.png`) |

The A/B frames were captured while the timeline rail still carried
`DepthOccludable` (since removed for the UI rule above). They stay valid for this
measurement: the staged view looks at the couch and table with the rail out of
frame, and the difference image contains only streak-shaped marks and cloud
silhouette cuts — no rail-shaped region.

Not measured here: `SoftOcclusion` vs `MinMaxSoftOcclusion` cost (the MinMax
preprocessing pass needs a source flip plus a full reload, which the shared
runtime window did not have), and frame cost generally. Still needs a physical
headset: the Spatial permission prompt and its denial path, real Quest depth
quality/blur, and the depth-image transform actually shipped by the device (the
shader applies the runtime's `normDepthBufferFromNormView` and only falls back to
the plain convention when the runtime hands over an identity stub), the
right-eye depth layer on a non-multiview stereo renderer, and occlusion
behaviour while grabbing.

#### Device format reality: why the first headset run showed no occlusion (2026-10-09)

The first physical run logged `active` and still drew rain over the beds. The
device session reported `usage=gpu-optimized format=unsigned-short 320x320
rawValueToMeters=1 depthNear=0.1`, and that is where the two environments part:
the WebXR Depth Sensing Module's format table gives `unsigned-short` the WebGL
format **R16UI** — an *integer* texture, "inspect Red channel and use the
value" — while `float32` is R32F and `luminance-alpha` is LUMINANCE_ALPHA with
the least significant byte in luminance. The shader sampled every format through
a float `sampler2DArray`, so on the device the sampler and the texture class did
not match, every read came back 0, and the module's own "0 means invalid depth"
rule turned the mismatch into "no occlusion at all" — silently, with the
pipeline reporting healthy.

What changed for it:
- The injected shader now declares the sampler the format needs (`usampler2DArray`
  for `unsigned-short`, `sampler2DArray` otherwise, with the 16-bit reassembly
  reading `.rg` — the CPU path's texture is packed RG/UnsignedByte, and the
  high byte lives in green while alpha is padding that reads 1), and
  `setDepthTextureKind` recompiles the effect materials
  when the session's format becomes known, because a sampler type is fixed at
  compile time. The kind is dropped back to `float` together with the depth
  texture at session exit, so a null texture can never leave an integer
  sampler asking three to bind its RGBA placeholder per draw.
- Decoding follows the spec (`raw × rawValueToMeters`, 0 = invalid) with the
  near-plane-relative variants kept as explicit, named alternatives, every
  division guarded. Which one is live is not guessed: `DepthOcclusionSystem`
  reads a spread of raw texels back from the live image (framebuffer readback on
  the GPU path, the WebXR buffer on the CPU path), scores each candidate by
  whether it yields room-sized distances, applies the winner and logs it.
- `normDepthBufferFromNormView` is now the source of truth for depth-image
  coordinates, applied to the spec's normalized view coordinates (origin
  top-left, y downward). The plain convention remains the fallback for runtimes
  that hand over an identity stub — the emulator does, and applying a no-op
  matrix to already-correct UVs would flip the image.
- Every probe logs a control value that can be read on the device without eyes:
  `[weather-room] depth probe: format=... kind=... decode=... matrix=on|off
  raw[center]=<raw> -> <m>m raw[min..max]=... plausible=<%>`.

| Environment | Depth format | What is proven |
|---|---|---|
| IWER (this workstation) | `float32` (R32F, unitless inverse depth, identity transform) | feature granted, pipeline live, occlusion A/B, and that the fallback path still works after the rewrite |
| Quest 3 (owner's session) | `unsigned-short` (R16UI, `rawValueToMeters=1`, `depthNear=0.1`, 320x320) | format + geometry facts only; the fix itself is **unverified until the next headset run** |

Unverifiable in IWER, to check on the headset with the probe line: that an R16UI
texture is accepted by the injected `usampler2DArray` in the XR context, the
texture type (TEXTURE_2D vs TEXTURE_2D_ARRAY with an `imageIndex`), which decode
the probe selects (the raw samples in the line decide it), the real
`normDepthBufferFromNormView`, the readback's colour-renderability, and whether
the per-eye layer/transform split holds on a non-multiview stereo renderer.

#### Deviations from the depth-occlusion skill (historical, 2026-10-09)

**No longer current:** the 2026-10-18 migration adopts the stock path; this
subsection records the reasoning behind the now-removed custom system. The
`required: false` request and the UI exclusion still apply.

The skill (`iwsdk-depth-occlusion`) documents the framework path: request
`"depthSensing": { "required": true, "usage": "gpu-optimized", "format":
"float32" }`, register `DepthSensingSystem` with `enableDepthTexture: true,
enableOcclusion: true, useFloat32: true, blurRadius: 20`, and put
`DepthOccludable` on the intended scene nodes. This app deviates in four places,
each for a recorded reason:

- `required: false` instead of `required: true`: IWSDK's `launchXR` has no retry
  on a rejected `requestSession`, so a denied Spatial permission would fail the
  whole AR entry instead of degrading. The ticket for this work asked for
  graceful degradation.
- `enableDepthTexture: false, enableOcclusion: false` on the framework system:
  the app owns the depth texture that is actually sampled, so the framework's
  copy would be an unused per-frame upload. It stays registered for its feature
  diagnostics (and its "depth-sensing feature not enabled" warning).
- No `DepthOccludable` anywhere: per the UI-availability rule above, the app's
  only non-UI 3D object is the timeline rail, which must not be hidden.
- A hand-written injection instead of `DepthOccludable` for the weather layers:
  the skill's own note ("The depth occlusion feature may not be compatible with
  custom shaders") plus the instancing flaw above make the framework path a
  silent no-op there.

The skill also says not to inspect framework source when the build, registered
systems, entity components and console warnings already establish the failing
layer. Those signals said the pipeline was healthy while the headset showed no
occlusion, so the failing layer had to be established from the format contract
instead; the framework's own shader was read to confirm it shares the
float-sampler assumption, which is why the framework path fails on the device
too and why this module owns its own decode.

## Verified in this workstation session

`npm run typecheck` and root `npm run build` passed. The build assembled
4 experiences into `_site/`; Vite warned about Zod annotations and bundle size.

- Managed IWSDK runtime entered IWER `immersive-ar`; `xr status` reported
  emulated hand tracking, hit-test, plane detection, and mesh detection.
- The time knob's near controller squeeze, hand pinch, and separate
  `Weather Timeline Ray Handle` trigger paths all produced `Grabbed`.
  Near and ray controller drags each set `+12h`; hand and ray drags back
  snapped to NOW. The visible knob remained on the rail after release.
  `interaction-math-smoke.html` (then `screen-input-smoke.html`)
  additionally verified exact X→hour mapping, snap-to-live and re-seat
  through the real TimelineSystem.
  (Superseded 2026-10-10: near grab needed an explicit-intent fix, below.)
- 2026-10-10 near-grab intent pass (IWER, native session events through the
  MCP runtime): IWSDK 1.0.1 gives poke (touch) hover priority over grab, so a
  squeeze with a controller 0-20 cm from a panel could be silently ignored
  while the grab sphere legitimately intersected the Control Bar shell
  (verified: squeeze at the exact shell pose produced `squeezestart` but no
  `Grabbed` until the touch sub-pointer was unregistered for that hand).
  `ControlGrabIntentSystem` now listens to native session squeeze/pinch
  starts, and only when the hand's grab sphere reaches a marked
  `WeatherControlGrip` shell (panel bar, timeline move bar, knob, pinch
  strip) suppresses that one hand's touch sub-pointer for the hold,
  restoring it on release/loss/session end. Verified: panel and rail near
  squeezes now acquire `Grabbed` through native `squeezestart`; panel
  carried behind the viewer (+2.35 m Z) parks exactly on release; held
  thumbstick push/pull accumulates 0.54 m and a centered stick stops dead
  (≤0.054 m bounded settle from the SDK handle equilibrium); the ray path
  trigger-grabs the far shell from 1.07 m, carries through a full arc behind
  the viewer and parks exactly on release; ordinary poke clicks on the UIKit
  `+6h` button still land (pointerdown→up→click, playhead 6) once the touch
  pointer is within its 2 cm down radius and inside the 800 ms click window.
  `interaction-math-smoke.html` (renamed from `screen-input-smoke.html`;
  the phone screen-ray bridge it tested was removed with the phone touch
  UI cutover) passes: control transforms, movement limits, release edges,
  held-target accumulation survives a centered stick, room surfaces and
  probe ownership.
- Both whole-control bars were moved and released through controller
  proximity grab, hand pinch, and ray grab. For example, a controller move
  `(0.20, 0.10, 0.05)` moved the panel from `(0, 1.90, -1.50)` to
  `(0.20, 2.00, -1.45)` without moving the rail; a rail move
  `(-0.18, 0.07, -0.05)` left the panel and NOW playhead unchanged.
  Later hand/ray moves also retained released positions. A real IWER
  exit/re-entry restored both initial placements.
- 2026-10-08 repair pass (all in IWER `immersive-ar`): `RainSystem` had been
  imported but never registered — registration restored (28 live systems);
  with providers blocked the demo scenario (4 mm/h) rendered visible falling
  streaks across the room (`artifacts/xr-rain-now.png`). The panel move bar
  no longer self-rotates: a static held controller leaves the panel yaw at
  exactly 0°, a deliberate wrist yaw of +50° turns it exactly +50° (pitch
  and roll 0), a ray drag across 0.4 m / 0.3 m translates 1:1 with yaw
  locked at 0°, and hover alone never moves anything. (Superseded on
  2026-10-09: the wrist-yaw coupling was replaced by the viewer-facing
  carry described under "Moving spatial controls".) Ray-dragging the time
  knob set +16 h and −5.5 h; releasing within ±0.75 h snapped to NOW. The
  spatial location chooser opened, closed (Back), and selected Tokyo through
  real ray clicks, with the live provider answering afterwards. The spatial
  language button switched EN↔RU and the browser HUD followed. Browser HUD
  rows are equal-width grids (3-column timeline and location rows); the
  utility row is a flex row with equal columns for 2 or 3 visible buttons.
- Russian glyphs rendered on the browser and spatial panels. App-only
  captures: `artifacts/browser-ru-fixed.png`,
  `artifacts/spatial-controls-ru-fixed.png`; compact two-surface evidence:
  `artifacts/ui-runtime-review.jpg`. The managed console reported no font
  or missing-glyph errors during the checks.
- 2026-10-09 card polish pass (IWER): nine measured layout defects fixed on
  both surfaces and both languages - the RU preset button no longer clips
  (short label `Петербург` on the spatial picker, 140 px buttons), secondary
  XR text is 12 px+ with >=4.5:1 contrast (`#a6bcd9` 5.6:1 on the panel),
  the picker content is vertically centered (no dead bottom), the DOM
  utility row lost its orphan button, empty error paragraphs collapsed, and
  section rhythm is 8/16/24. The picker was opened and closed through real
  MCP controller rays in EN and RU after the changes
  (`artifacts/ui-fix-picker-live-{en,ru}.png`); hover over the move grip
  still never moves the panel; the smoke page (now
  `interaction-math-smoke.html`) passed; no new
  font/glyph/parse errors in the managed console.
- 2026-10-10 browser card rebuild (phone-first): the flat card had grown
  into an 820 px wall that covered ~97% of a 390x844 phone screen, hid
  the room, and its bottom notes overflowed the scrolling body into the
  action footer (measured `xr-note` painting 34 px past the body edge).
  Location controls now live behind a native `<details>` disclosure
  (44 px field-styled summary, same testids), the dead mid-card
  "Location" label row is gone, the footer can never be overpainted
  (body scrolls, footer stays in flow), and Reload is localized.
  Verified on a 390x844 phone viewport: card height 665 px closed (~21%
  of the screen shows the room), the disclosure opens to 240 px with
  select/manual/locate rows, taps on step/NOW/sandbox/language all land
  (hero and scrub track the store), and there is no overlap or clipping
  in portrait or 1280x600 landscape (captures
  `artifacts/phone-card-final3.png`, `artifacts/desktop-landscape-card.png`).
- 2026-10-10 rain-floor pass (IWER + pixel measurement): the simulation
  was already reaching the floor — live buffers showed the lowest streak
  tip at y=0.0145 with `floorY+0.02 = 0.0127` and all 48 contact rings
  refreshing at floor level — but it *read* otherwise: the streak
  fragment shader faded its bottom tip in over the lowest 5% of the quad
  and beam-dimmed everything outside the light shaft, so a captured frame
  carried only 1,362 rain pixels (0.13%) with none near the contact zone.
  Fixes: the tip now fades in over 2% (lit to the surface), the final
  25 cm of fall brightens up to 1.6x (contact anticipation), and contact
  rings floor the beam factor at 0.6 because a physical impact does not
  dim outside the shaft. After the change the same view carries 32,424
  rain pixels (6.76%) across every row including the frame bottom, and
  the vision review confirms streaks continue into the floor mesh with
  no mid-air stop. Rain/splash materials keep the instance-correct depth
  occlusion injection (see "Real-world depth occlusion"); visual
  occlusion cannot be judged against the emulator's untextured room mesh
  and stays pending the Quest hardware check.
- 2026-10-10 palette pass (IWER + live uniform inspection): the flat white
  wash had two concrete causes. (1) `AtmosphereSystem` computed the
  sun/fill ramp (day/night, cloud dimming, hour pulse, lightning) every
  frame but never wrote it to the light entities — the room lights sat at
  their init values forever; the computed intensities now land on the
  `DirectionalLightComponent`/`AmbientLightComponent` entities. (2) The
  project environment map ran at full intensity and dominated every lit
  surface; `scene.environmentIntensity` now follows the same envelope
  (0.85..0.35 by cloud cover, 0.2..1.0 by daylight, lightning lift).
  Layer tints were deepened with it: fog/horizon ramp (was pale
  0x9fb4cc base), sky 0x46505c -> 0x3d4752, horizon cloudy -> 0x525b66,
  dust 0xaeb9c8 -> 0x8b98ab, cloud crown tint 0xb9c8dc -> 0xa7b8cf.
  Verified live: fog 5d5f64 @ 0.0292, cloud deck uSun 0.16 over a slate
  base, env intensity 0.48 at 73% cover. The emulator's own room render
  is not part of the app scene (scene-level paint probes do not appear in
  captures), so on-device contrast of the virtual layers over real
  passthrough stays part of the Quest check.
- 2026-10-10 designer audit + fixes (independent review of app-only
  stills): must-fix findings were rain volume ("10-12 thick scratches,
  reads as debug vectors"), the look-up view reading as a flat gray lid,
  and no spatial UI visible in the reviewed stills. Fixed/closed: rain
  display curve now uses a 0.35 exponent (drizzle 590 -> 890 drops at
  budget 3200, demo rain 2519), streaks are shorter/thinner (0.45 ->
  0.30 m, 14 -> 12 mm) so they read as a field rather than scratches,
  contrast raised (seed alpha 0.72+, fog attenuation softened, floor
  0.42) and the follow-up capture reads as "moderate rain, ~100-120
  streaks" instead of ~12; the cloud deck's opacity cap rose 0.55 -> 0.72
  so overcast has presence and a clear sky gets a cool zenith rift; the
  spatial panel and timeline rail do spawn in frame (verified live:
  panel visible at 1.41 m in front of the viewer — the audit stills had
  simply been posed away from them). Optional art-direction items from
  the audit (desktop right-third storm field, a warm counter-accent,
  folding helper copy behind a disclosure, warm horizon glow) are
  recorded as deferred experiments.
- 2026-10-10 gesture-sandbox pass (IWER, native session + store probes):
  the sandbox entry is now explicit instead of a bare toggle. The hint
  line states the entry action and the controller path in both languages
  ("Turn Sandbox on, then clap for thunder or sweep a hand to part the
  rain. Controllers clap too." / "Включите песочницу, затем хлопните…"),
  and while the sandbox is ON the hint switches to the armed form
  ("Sandbox on: clap for thunder, sweep a hand to part the rain."),
  verified live through `ui_inspect` on both states and in the browser
  card note. Actions verified end-to-end in one XR session: a controller
  clap (palms = grip spaces, closed to 4 cm in two steps) fired
  `WeatherEvent.Thunder {source:'clap'}` with the atmosphere flash peak
  0.59; with the sandbox OFF the identical clap fired nothing; in hand
  mode a real hand clap (metacarpal centers to 7.6 cm) fired the thunder
  and flash (peak 0.60) and the detector disarmed for hysteresis as
  designed. Rain parting rides the always-on hand push field, not the
  sandbox flag.
- 2026-10-10 verification sweep (current build): `npm run build` and
  `tsc --noEmit` clean; `interaction-math-smoke.html` passes; one XR
  session exercised near squeeze on the rail bar, far ray grab + carry
  behind the viewer with exact release persistence, ray-knob scrub
  (playhead 0 -> 7.7 h), and a poke click on the spatial `+6h` button
  (7.7 -> 13.7 h); phone touch sweep after XR exit stepped +6h, returned
  to NOW, and flipped the sandbox label both ways. Console check found a
  real bug: the rain-contact fragment used `beam` without declaring it
  (`enableBeamLighting` injects only the helpers), so the splash program
  never compiled — `useProgram: program not valid` every frame and no
  contact rings could ever draw. Declaring `float beam = rBeamFactor(...)`
  in the splash fragment fixed the program (console clean, splash adds
  its 2 draw calls again); ring legibility on the downscaled emulator
  capture is still weak and stays part of the Quest check.
- 2026-10-10 Quest hardware check (blocked by environment, no user
  participation): a Quest 3 was connected over ADB
  (`2G0YC5ZG5203DD`, model `Quest_3`) and driven without the user: device
  woken, proximity override applied, `adb reverse tcp:8081` set, and the
  Quest Browser launched with the paired bootstrap URL
  (`com.oculus.browser/.BrowserActivity`). The headset could not start a
  WebXR session: the guardian dialog "Finding position in room — your
  headset can't detect your movement right now" stayed up (dim room,
  headset unworn), so 6DOF tracking never became available and
  immersive-ar could not be entered. Proximity was restored afterwards.
  This is the hardware limitation to separate from the emulator evidence:
  Quest-only sensing (planes, meshes, depth occlusion, hand tracking,
  passthrough contrast) is verified only up to the point where a worn,
  tracked session exists; those checks still need a lit room and the
  user in the headset.
- 2026-10-10 Quest retry (same device, second attempt): re-woken, adb
  reverse confirmed (`UsbFfs tcp:8081 tcp:8081`), Quest Browser relaunched
  with the paired bootstrap URL — the guardian dialog
  (`GuardianDialogActivity`) still owned the foreground within 10 s, so
  the immersive session again could not start without a worn headset in
  a trackable room. Proximity override restored afterwards. Conclusion
  unchanged: the remaining hardware checks need the user present.
- 2026-10-10 real Quest 3 immersive session (device now lies with its
  cameras facing the room, so tracking works): paired the headset to the
  dev session (`runtime_pair_headset` -> bootstrap URL), opened it in the
  Quest Browser over `adb reverse`, tapped "Войти в AR" through
  uiautomator, granted the immersive prompt, and the app ran a real
  `immersive-ar` session (`com.oculus.browser/.WebVRActivity`): the
  spatial weather panel and the timeline rail render in the real room over
  passthrough, the panel text is legible at headset distance, and no crash
  or boot error appeared. This is the first on-device render evidence for
  the experience; controller/hand interaction on hardware still needs
  someone holding the controllers, and a fresh WebXR permission prompt
  must be tapped in the headset (the browser does not remember the grant
  for `localhost`).
- 2026-10-10 independent small-model vision check + fix: a separate
  low-capability vision model scored the app-only captures with a fixed
  rubric — UI legibility 5/5 on all three (phone card, desktop card, XR
  view; no unreadable, clipped or overlapping text) but weather-layer
  legibility only 1-2/5 ("thin sparse streaks, washed out over light
  areas"). Fix: the rain fragment's core/halo colors deepened
  (0.23/0.52/0.68 -> 0.16/0.42/0.6 core, 0.45/0.68/0.82 -> 0.3/0.55/0.72
  halo) so drops keep an edge against lit walls; the same view then
  scored 4/5 ("visible over both light and dark areas, weakest but not
  invisible on the brightest white"). UI text findings were clean.
- 2026-10-10 sandbox weather control (IWER, hand and controller anchors):
  the sandbox now lets the user drive three weather channels by hand.
  Clap = thunder (existing). Sweeping a hand through the rain parts the
  particles (existing push field). New: a fast horizontal wave whips up a
  *gust* — `sandbox-gust.ts` holds one decaying envelope (tau 0.9 s, per
  hand, 0.8 s cooldown, 1.1 m/s trigger, 2.4 m/s full) that the rain
  (wind vector x(1+1.1g)), wind streaks (strength + 0.8g), and cloud/dust
  drift (x(1+2g)) all read, so one wave bends the rain, speeds the
  streaks and hurries the deck without touching the fetched data. The
  sweep channel runs after the clap detector and is suppressed by a
  fresh closing speed or a clap within 0.35 s, so a single motion means
  one thing. Verified in one session: hand clap fired thunder with gust
  held at 0; a fast hand wave raised gust 0 -> 0.674 and the rain wind
  vector 2.105 -> 3.655; a controller wave raised 0.663; a slow
  continuous hand motion (0.2 m/s) and a sandbox-off wave raised nothing;
  the envelope decays back to 0 in ~2.5 s. Hints updated in EN/RU.
- 2026-10-10 full emulator scenario sweep (one build, one session chain):
  weather matrix verified by live drivers + meshes — heavy thunderstorm
  hour (code 95, rain 0.52, 2545 drops, cloud 0.74, puddles present),
  snowfall hour (code 71, snow 0.25, 420 flakes), dry hour (rain 0,
  drops 0, cloud 0.45), night rain (daylight 0, fog darkened 0x5e5f63 ->
  0x37322f, 1070 drops), all with wind streaks live (120) and the rain
  material's depth occlusion enabled (uWrEnabled true, calibratedMode 3).
  Found and fixed a real gap: `SnowSystem` was imported but never
  registered, so snow hours drew nothing at all — registered at priority
  32.7; snow flakes then render (draw calls +2) with a legible budget
  (size 6-14 cm, composite alpha ~0.26-0.47, cool blue-gray rim so white
  flakes read against lit walls). Hand occlusion of the UI confirmed
  live: a hand placed between the viewer and the panel cuts the panel
  content (light blob over the panel exactly at the hand pose). Desktop
  2D view: card readable (400x667), virtual layers over the dark dome.
  Phone card and touch sweep re-verified. Console: zero errors; one
  benign driver warning (`X4000 use of potentially uninitialized variable
  (f_wrDepthUv)`) on a depth-occlusion program whose guard makes the
  path unreachable — recorded, not a functional defect (the hand cut
  proves the depth path works).
- 2026-10-10 art check with a small vision model + capture limits: a
  low-capability vision model scored five app-only captures with a fixed
  rubric. Raw scores came back low (artistry 1/5, weather legibility 1-3/5)
  but the notes show the cause: every emulator capture composites the IWER
  dev chrome (toolbar, Controller L/R panels, editor gizmo, Runtime/Editor
  switcher) and the emulator's own untextured room render — neither is part
  of the app. The one frame judged on the app surface alone ("app iframe
  only") rated the scene 4/5 atmosphere ("dense rain in an enclosed grey
  shelter reads moody/immersive") with the weather card's body text the
  weak point. The emulator overlay cannot be hidden from captures (it is
  drawn inside the runtime frame, verified by hiding every shadow host in
  both frames); chrome-free art judgment therefore requires the headset.
  Recorded as a harness limitation, not an app defect. The same pass
  motivated the one deliberate warm accent now in the palette: a strong
  sun break warms the cloud rift toward sunlight (`uSun` 0.97 live at a
  clear hour, no console errors).
- 2026-10-10 independent technical review (separate agent) + fixes: six
  findings, all addressed. (1) The sweep gust measured palm motion in world
  space, so walking with still hands could fire a gust — the sweep channel
  now subtracts the head's per-frame displacement, so only hand-relative
  motion counts (same-frame deltas cancel; the emulator cannot move head and
  hands in one frame, so this is verified by construction, not by an
  emulator walk). (2) Snow ignored the gust envelope — flakes now advect
  with x(1+1.5g). (3) Dust drift did not read the gust while the comment
  claimed it did — both dustPhase axes now use the same gustFlow as the
  cloud deck. (4) A squeeze that started beside a control and slid onto it
  mid-press was never captured (the press edge had passed) — the intent
  system now re-tests while a press is held and routes the held press into
  the grab sub-pointer; verified live: touch suppressed, `Grabbed` acquired
  during the slide, and release restores both. (5) `release()` no longer
  re-enables a touch pointer that is already registered again. (6) The
  ASCII-punctuation purge finished (four remaining runtime ellipsis
  literals, stale 2400-streak header, dead import). Reviewer confirmed
  clean: session-end/loss restore paths, all weather GLSL identifiers,
  atmosphere light writes, snow registration order, hot-loop allocations.
- 2026-10-10 phone layout + flat-view sky (user feedback: the card covered
  the whole screen without entering AR, and the space around it read as one
  big dark void). Card: on viewports <= 520 px the secondary block
  (location, sandbox, notes, revision hash, source line) is hidden behind a
  new chevron toggle in the meta row — the hero readout, the timeline and
  the footer actions stay visible; measured 401 px of 844 (48%) versus the
  820 px wall the rebuild started from, and the toggle restores everything
  on demand (state follows the viewport until the user chooses). Sky: the
  framework owns the renderer's clear state, so neither `setClearColor` nor
  `scene.background` survives to the frame (both verified against the live
  app); the backdrop is now real geometry — one back-faced sky dome in the
  scene, fed by a preview palette (bright blue-slate zenith to warm
  horizon) that is deliberately brighter than the immersive night sky, and
  hidden the moment a session starts so passthrough is never blocked
  (verified live: `domeVisible` true flat / false in session, background
  in XR stays the room render). Verified on a 390x844 phone viewport and
  by build + typecheck.
- 2026-10-09 carry/rotate pass (IWER, scripted controller through the CLI):
  near squeeze on the blue plank grabs at touch range (0.045 m engages,
  0.18 m does not - near means near), then the panel follows the hand 1:1 on
  all three axes: +0.4 m X translated +0.400 m, and a walk-away carry of
  dX=-1.18/dY=+0.034/dZ=+2.015 moved the panel by exactly the same vector
  (parked at (-0.78, 1.81, 0.62), ~2 m from its start). Wrist yaw couples
  relative to the grab pose, 1:1 and reversible (wrist 0->40 deg rolled the
  panel -40->0 deg in 10 deg steps); pitch/roll do not follow. The far ray
  grip hovers then trigger-grabs at 0.55 m and ray-drags translate-only,
  1:1 (+0.35 m drag -> +0.350 m), wrist yaw while ray-held leaves the panel
  untouched. The timeline rail grip carries 1:1 as well (-0.45 m -> -0.450).
  Release parks the surfaces in place; moving the hand afterwards never
  disturbs them (`artifacts/grab-near-carried.png`, `grab-far-ray.png`,
  `timeline-carried.png`, `grab-final-state.png`, `grab-reset-state.png`).
  (Superseded on 2026-10-09 by the move-affordance rework: the surfaces no
  longer carry a permanent plank, and wrist yaw no longer turns them - the
  panel and rail face the viewer automatically. The measurements above still
  document the kinematic 1:1 carry rule, which the rework preserves.)
- The spatial panel is a world-space UIKitML surface; the browser DOM panel
  is separate native HTML. The smoke page proved (before its 2026-10-10
  rename to `interaction-math-smoke.html` and the removal of the phone
  screen-ray bridge) that a synthetic unhanded XR screen ray clicked the
  real UIKit `+6h` button, tracked-pointer selects were not double-handled,
  controls stayed room-fixed through focus transitions and recentered on a
  new session, and the DOM controls returned immediately after
  `sessionend`. Phone-mode touch was re-verified natively on 2026-10-10
  (step buttons, scrub drag to +12.5 h, NOW, sandbox and language toggles,
  spatial controls hidden outside XR). Desktop DOM controls were exercised
  headlessly (step/live/scrub to 24h). Physical Android touch remains
  unverified.
- `asset render-preview` for `timeline-control` (material + clay): 15 meshes,
  2930 triangles, all 17 named parts present; two standing warnings are
  accepted (40 degenerate triangles in the lathe dish pole; additive layers
  intentionally DoubleSide).
- The bezel occlusion finding from technical review was fixed (four-rail
  open frame) and proven by a front-facing raycast at rail heights 5–20 mm:
  first hit along the channel corridor is `SlotFloor`, never an opaque part;
  the knob reads first only at its own position. Signpost/tick hairline
  contrast was raised after design review. Design and technical reviews are
  complete; their optional art-direction experiments (panel chrome reduction,
  dominant wind gesture) are deferred.
- A direct Open-Meteo request verified the request window spans more than
  24 hours before and after NOW. The implemented hourly query requests
  temperature/apparent temperature, precipitation/probability, snowfall,
  WMO code, humidity/daylight, wind/direction/gusts, clouds, pressure and
  visibility.
- Surface reactions use a bounded, layered 25 cm sampled grid, not rigid-body
  room colliders. The supplied IWER living-room mesh now verifies floor/table
  selection and water rendering; real Quest/Android surface coverage still
  requires hardware validation.

Physical Quest 3 passthrough, Android browser behavior/permissions, surface
coverage, comfort, and standalone performance remain unverified. IWER does not
prove those device-specific behaviors.

## Move affordance (Control Bar) and draw order

The panel and the rail each expose one hover-revealed Control Bar plaque below
their surface (no permanent bar, no edge handles, no move hint): rest draws
nothing, hover draws it white, a grab turns it #001E78, and the grab moves
the control 1:1 with the hand — orientation and scale stay untouched. A
measured IWER run (2026-10-18) covers the plaque grab, the carry and the
release for both the near squeeze and the ray trigger; haptics and audio were
not felt (the emulator has no actuators).

Depth order between the panel, the rail and the plaque is only verified in
IWER: the panel's UIKit surface, the plaque and the opaque rail parts now write
depth, while the additive light guide, the endpoint glows and the knob glow
ring stay transparent with `depthWrite: false`. Whether this removes the
reported frame-to-frame flip of the rail strip over the panel's lower rows
needs a real headset pass — the sequence of device captures that showed the
defect (seq-8/seq-9/seq-10) cannot be reproduced in the emulator.

## Tracked-hand occluder

Real-world depth occlusion tests the weather against the room's depth image,
which never contains the user's hand, so rain fell straight through a tracked
hand. `hand-occluder.ts` closes that gap with geometry instead of shaders: one
`InstancedMesh` of 8x6 spheres per hand, anchored to the framework's own hand
model by joint name (17 anchors: wrist plus the four metacarpals for the palm,
four tips, four distal phalanges and three thumb joints), rendered with
`colorWrite: false`, `depthWrite: true` and `transparent: false`. It draws in
the opaque pass, so the transparent weather layers behind it fail their depth
test and are cut.

Measured: 2720 triangles and +2 draw calls with two hands, 160 triangles and
+2 draw calls in controller mode (one larger sphere on `player.gripSpaces`),
0 with neither. Proxies are created and dropped as input sources come and go —
an IWER run switching `hand` to `controller` moved the entities from
`hand-occluder-<side>-hand` to `hand-occluder-<side>-controller` without
leaking. `raycast` is disabled so the proxy never intercepts poke/ray/grab, and
it is not frustum culled because its bounds do not describe the instances.

Consequence worth knowing: because the proxy is opaque geometry, it also cuts
the panel where a hand is closer to the camera than the panel. That is the
physically correct reading in passthrough (a UI panel should not draw over your
real hand) but it is a behavioural change for the UI, and the occlusion of the
panel by a hand has not been seen on hardware yet.

## Hand interactions

Five surfaces, all sharing one input-layer read of the hand rig (systems 2.7-2.9,
before the weather visuals at 30.5-36.5):

- **Occlusion** (`hand-occluder.ts`): depth-only proxy spheres, so rain and snow
  are cut by a tracked hand (details above).
- **Push field** (`hand-field.ts` + `hand-field-system.ts`): up to four capsule
  SDFs (palm radius 0.06 m, forearm 0.05 m, controller grip 0.07 m) folded into
  the layer's own vertex shader, so a hand shoves rain streaks and dust motes
  aside instead of passing through them. Rolled out per layer through
  `HAND_FIELD_LAYERS`: rain and dust on, wind and snow implemented but off until
  the first two are seen on hardware. With no hands the uniforms stay empty and
  the shader cost is exactly zero.
- **Clap = thunder** (`gesture-sandbox.ts`): palm anchors (middle-finger
  metacarpal, wrist fallback, controller grip fallback) with a distance and a
  closing-speed threshold plus a cooldown; a clap emits the existing
  `WeatherEvent.Thunder`, which the audio rumble and the cloud flash already
  listen to. It fires only in **sandbox mode**; outside it, thunder still comes
  from the weather code (WMO >= 95). Every fire is confirmed by audio (hands
  have no haptics - Meta's hands guidance), and controller sessions also get a
  haptic pulse.
- **Poke** (`panel.ts`): `PokeInteractable` on the panel entity, so a fingertip
  touch drives the same `Hovered`/`Pressed` path as a ray, with a mode-pill tint
  on hover and a flash plus click cue on press.
- **Pinch scrub** (`timeline.ts`): an invisible 0.90 x 0.02 x 0.02 m strip over
  the rail with `OneHandGrabbable`; a pinch anywhere on the scale scrubs with the
  existing ±0.45 m ⇔ ±24 h mapping and the ±0.75 h snap-to-live. The strip rests
  at rail-local 0, so its measured X is the hand's displacement since the grab
  started; the mapping adds the playhead's rail-local X captured at grab start,
  which makes the scrub relative and keeps the playhead where it was instead of
  snapping it to NOW. It fires a detent impulse on every hour crossed, and the
  strip is pinned back to rest each held frame so a grab can never drag it out
  of place. The ray and knob paths are unchanged and stay absolute.

Sandbox mode is a store flag with a `SandboxToggle` event. Its existing
`sandbox-button` (`weather-toggle-sandbox`) changes text and colour; permanent
instruction paragraphs have been removed from the main panel. Gaze tracking
is deliberately not enabled: it is an optional descriptor, and gaze+pinch
would be an add-on to the strip rather than a required path.

### Hands wave verification (2026-10-10, managed IWER, by query)

- Registration: `ecs_list_systems` reports `HandOccluderSystem` 2.7,
  `HandFieldSystem` 2.8 and `GestureSandboxSystem` 2.9 among 33 systems, none
  paused, all running from boot through ~17.5k frames with no hands connected
  and across hand/controller switches, with no app errors and no InputSystem
  BVH warnings.
- Poke: `PokeInteractable` is on exactly one entity, `Weather Panel`. With the
  index tip ~10 cm away the panel carries `Hovered`; at ~1 cm from the surface
  (inside the 2 cm touch down-radius) it carries `Hovered` and `Pressed`, and
  the press-edge impulse entity moved to the mode-pill anchor.
- Sandbox + clap: a controller ray select on the hint row flipped its text from
  `-24H < KNOB / BUTTONS > +24H` to `CLAP = THUNDER · TAP TO TURN OFF`, copy
  that is only written while `sandbox` is true. With the ECS frozen, palms
  0.156 m apart did not fire (the false-positive guard held) and palms 0.089 m
  apart did: the clap impulse appeared at the exact midpoint of the two measured
  palm anchors. `fire()` emits `WeatherEvent.Thunder` in the same statement that
  triggers the impulse, and its synchronous listeners are the audio rumble and
  the cloud flash.
- Pinch scrub: the strip (entity `Weather Timeline Pinch Scrub`) grabs on
  squeeze and a drag to rail x = 0.4 moved the playhead from `NOW` to
  `16:41 / +16h`, which is exactly the ±0.45 m ⇔ ±24 h mapping; the strip's own
  transform stayed bit-identical to rest while held, and the knob followed to
  rail x = 0.30. Hand pinch is not drivable through the emulator API
  (`xr_set_gamepad_state` rejects hand devices), so this used the controller
  squeeze on the same grab path.
- Coexistence: after all gesture activity both `hand-occluder-*-hand` proxies
  were still alive, so the occluder and the push field share the rig without
  either tearing the other down.

Not yet seen on hardware: the real feel of the clap threshold, the poke
down-radius with a real fingertip, whether the pinch scrub detent is felt as a
detent, and how dense the occluder proxy spheres look around an actual palm.

## Atmosphere pass: measured evidence and hardware limits

Managed IWER, same location/hour and the same entry pose before and after the
pass: draw calls 102 → 100, triangles 48 092 → 48 964, points 1000 → 0,
programs 24 → 25, textures 13 → 14, shadow casters 0 → 0. Frame time on this
uncalibrated host (ANGLE over Intel UHD 620) is p50 36.1 ms, so the cloud
ray-march runs its documented 2-sample fallback and logs
`cloud ray-march 2 samples (measured frame 16.8 ms)`; four samples are only
adopted below 0.85 × 13.9 ms and were not reached here. Rain apparent thickness
(near/far median, fixed 764x485 frame) moved from a ratio of 1.0 — every streak
aliasing to a single pixel, which is what read as a screen-space overlay — to
3.0, with a 7.5 mm streak widened to 14 mm because a 1.9 mm core is sub-pixel
beyond 0.6 m.

Still emulator-only evidence: that the XR context accepts the integer-sampler
variant against the device's R16UI depth texture, which decode the probe picks
there, the device's real `normDepthBufferFromNormView`, the perceived thickness
of the new streaks on a headset, and whether the hand occluder covers a palm
without gaps wide enough to let a rain streak through. A headset run answers
the first three from the console probe line (`depth probe: format=… kind=… decode=… raw[center]=… plausible=…%`) without looking through the lenses.

### UI slice re-verification (2026-10-10, managed IWER)

The root pipeline was re-run end to end on the final tree
(`npm run build` → `npm ci` + `vite build` for the app, then assembly) and
printed `Assembled 4 experience(s) into _site/`: `8thwall/knockdown`,
`8thwall/portal`, `8thwall/sea-battle` and `iwsdk/weather-room`, all four listed
in `_site/manifest.json`. The 8th Wall experiences are still built and served by
the root build, so the migration did not disturb them. (The first attempts
failed on `EPERM` while `npm ci` tried to replace `sharp`'s native DLLs, which a
long-lived IWSDK reference MCP server had loaded; stopping that process let the
pipeline finish.)


One bounded pass on the frozen tree, driven by real XR input rather than by
looking at pictures:

- `ui assets --raw` lists `weather-panel` as the only UIKitML asset; the
  isolated preview rendered without parser or resource errors.
- The affordance graph in the live runtime contains exactly three objects per
  surface — `… Move Affordance`, `… Near`, `… Far` — i.e. the four edge bars are
  gone from the scene, not merely hidden.
- A controller ray aimed at the plaque (world position measured with
  `scene_get_object_transform`: the panel is 0.864 m tall at scale 0.18 and the
  plaque sits 0.0515 m below its bottom edge) put `Hovered` on
  `Weather Panel Move Affordance Far`; select was pressed and released with the
  state queried on both sides.
- Hand mode created `hand-occluder-left/right-hand`, and switching back to
  controllers replaced them with `hand-occluder-left/right-controller` on the
  same entities — the proxy lifecycle has no leak and no duplicate.
- The console carried the depth probe line
  (`format=float32 kind=float decode=spec-raw matrix=off raw[center]=0.9994 -> 1.00m plausible=100%`)
  and no shader compile errors in either sampler variant. The repeating
  `readPixels: buffer is not large enough for dimensions` warning from the probe
  was fixed afterwards (nine single-texel reads sized from the live depth image,
  and the read format/type now queried from the driver instead of guessed).

### Independent review round (2026-10-10)

A read-only reviewer pass over both waves found four defects; all four are
fixed and the tree rebuilt green:

- session exit now resets the depth sampler kind together with the texture
  (an integer sampler left compiled with a null texture would have three bind
  its RGBA placeholder per draw — hardware-only trigger, exercised here by an
  enter/exit/re-enter cycle with a clean console);
- the 16-bit decode reads `.rg` from the CPU path's RG-packed texture instead
  of `.ra`, where alpha is padding that reads 1 (silently dead occlusion on
  cpu-optimized 16-bit runtimes — the secondary Android path; not reachable in
  IWER or on gpu-optimized Quest);
- a second simultaneous timeline grab survives the release of the first (the
  disqualify handler re-elects instead of nulling);
- pausing `HandFieldSystem` clears the capsule uniforms, so a paused system
  cannot keep parting rain around a frozen hand pose.

### AR-defect round (2026-10-10, managed IWER + source audit)

The owner's headset report ("in AR nothing is visible except a cloud lying on
the floor") was traced to two independent, source-verified causes:

- the depth shader declared an integer sampler while the runtime hands over a
  normalized depth texture, so every occluded draw was dropped
  (`GL_INVALID_OPERATION ... GL_UNSIGNED_INT_SAMPLER_2D_ARRAY`). The float
  sampler plus the calibrated decode fixed it; IWER now logs
  `depth occlusion active (... decode=inverse-unit)` and
  `depth probe: ... raw[center]=0.959 -> 2.44m ... resolved=yes`, which matches
  the SDK's own GPU-depth formula `rawValueToMeters * depthNear / (1 - tex)`.
- the temperature haze was the only weather layer without
  `enableDepthOcclusion`, so it was the one layer that survived the broken
  depth pass and the only one that drew through real geometry. It now carries
  the same injection as every other layer, and its three strata are spread
  through a capped band (`min.y + 0.3 .. min.y + 1.25`) inside the walls
  instead of stacking in the bottom 0.3 m as one floor-level sheet.

Measured in IWER after the change: the cloud deck sits at y = 2.38 m with the
viewer head at y = 1.60 m, i.e. the deck is 0.78 m above the eyes; the source
guarantees `plateTop >= min.y + 0.9` and, with the head-anchored volume,
`>= head.y + 0.88` (`RoomModel.containAnchor` grows the volume to
`head.y + 1`). A floor-level "cloud" can therefore not come from the deck.

Also verified in the same session: grip anywhere on the panel surface moves the
window 1:1 with the controller (`Grabbed` on `Weather Panel Move Affordance
Far`, panel `(0, 1.78, -1.4) -> (0.25, 1.88, -1.4)`), the flat page shows only
the DOM panel, the dot cue above the rail is gone, and the four utility labels
measure identical centred boxes (`48x20`, relative centre `[0, 0]`).

Still hardware-only, listed so the next headset run can close it:

- `unsigned-short` GPU depth decode on Quest 3 (the probe line must read
  `resolved=yes` with plausible meters; the float32 path is the only one IWER
  can exercise);
- visible rain/haze occlusion and the haze band height against a real room;
- the cloud deck height in a room whose scan has no ceiling.

### Independent review round on the AR-defect commit (2026-10-10)

Two read-only reviewer passes over `ee3431b` produced sixteen findings; the
material ones are fixed in the follow-up commit.

Depth (device-critical, in `depth-occlusion.ts` and
`systems/depth-occlusion.ts`):

- the session's fallback decode is now published before occlusion is enabled
  instead of leaving the shader on its initial value, and a calibrated
  `SpecRaw` is no longer mistaken for "uncalibrated";
- window depth is converted to NDC before linearizing
  (`near*far/(far - d*(far-near))`) in both the shader and the calibration
  math, so a 2 m surface no longer decodes as ~4 m;
- the GPU probe reads through a color staging target: the previous
  depth-attachment read was invalid in GLES3 and left an incomplete
  framebuffer, so the calibration could never sample the Quest
  normalized-depth texture;
- a spec-encoded float32 GPU image no longer requires the Meta-only
  `depthNear`; each view publishes its own `normDepthBufferFromNormView`; CPU
  sessions stay on `SpecRaw` with the reported `rawValueToMeters` and the probe
  is diagnostic-only there; the eye index falls back to a per-draw uniform when
  multiview is unavailable; the inverse-depth denominator guard no longer
  saturates every distance beyond ~1 m; and `stop()` clears the sampler so a
  paused system cannot keep a session-owned texture bound.

Interaction and UI:

- squeeze promotion is refused while that hand already owns a grab, so a
  trigger-held scrub is no longer hijacked; the routing latch is cleared on
  source loss and session exit;
- the angular-size ratio is no longer inverted: measured in IWER, the panel
  carried from 1.4 m to 1.8 m grew from 0.18 to 0.2224, where the old ratio
  would have shrunk it toward 0.108;
- the pinch-strip scrub keeps the playhead instead of snapping it to NOW, and
  the rail is hidden on a fresh 2D load instead of only after an XR exit
  (measured: `Visibility.isVisible = false` for both the rail and the panel
  right after a reload with no session);
- the rail's bare housing is reachable by the ray through a dedicated
  invisible hit box that is a *sibling* of the knob, ray-proxy and strip
  shells. Putting `RayInteractable` on the rail root instead made the housing
  win the ray hit for its own descendants — measured: aiming at the knob
  column put `Hovered` on the housing and never on the knob. With the hit box,
  the knob column hovers the ray proxy and the bare housing hovers the box.

Verified in the same IWER session after the fixes: aiming at the bare housing
and squeezing grabs the rail's move shell (`Grabbed` + `Handle`) and moves the
rail 1:1 (`(0, 1.2, -1.05) -> (0.2, 1.32, -1.05)`); with the trigger held on
the ray proxy, a squeeze leaves the move shell ungrabbed while the proxy keeps
`Grabbed`; the panel's surface squeeze still carries it 1:1
(`(0, 1.78, -1.4) -> (0, 1.88, -1.8)`); and the depth lines return
`decode=inverse-unit` with `raw[center]=0.9436 -> 1.77m` through the new
readback.

Not verified in this session: the near-grab path (`OneHandGrabbable` on the
knob, the strip and both move shells) did not engage for any controller pose
the emulator API can set — it exposes one pose per controller, while the SDK's
grab sphere follows the grip space, so the strip's relative-scrub mapping is
covered by review and typecheck only and needs a headset or an emulator that
exposes the grip pose.

### Panel and rain-floor repair acceptance (2026-10-11)

- Removed permanent tutorial/source paragraphs from both main panels. Loading,
  demo, stale-data, out-of-coverage and XR failure notices remain contextual.
  The spatial footer is two rows, not four cramped buttons across one row;
  the city picker no longer applies horizontal padding twice.
- Actual IWER controller rays exercised back/forward/NOW, Sandbox on/off,
  EN/RU, location-picker open/back, Reload, Exit and browser re-entry. Named
  state confirmed the transitions; Russian picker/footer buttons were visible
  and unclipped at 136 x 48 authored units.
- Reproduced the missing-water failure: all 14 puddle columns previously
  returned no surface below the room top. After the layered-grid fix, 10
  columns resolve the emulated floor at approximately -0.00432 m and water
  rests at +0.02568 m; four unmapped columns stay hidden. Sampled table columns
  return ~0.795 m above the table and the lower floor below it.
- A synthetic daytime-rain scenario, explicitly labelled DEMO, produced
  2,490 streaks and 48 active contacts after 120 frames at 0.05 s. Water wetness
  reached 0.2268 and the measured patch radius was 0.2889 m. A full mapping
  rebuild preserved wetness (0.2304 -> 0.4602), rather than draining it.
  Real ray input to +12 h stopped rain and contacts while retaining wet water.
- Frozen app-only captures isolate actual render contributions: depth on/off
  changes 5,657 pixels, and hiding only puddles changes 1,055 pixels (979 in the
  lower half), using a maximum-channel difference threshold of 8/255. The
  existing rain depth path remains enabled; puddles now use it too. These
  emulated-room measurements do not prove real-headset silhouettes.
- Unframed browser checks at 390 x 844 and 384 x 500 found no horizontal
  overflow, reachable footer actions and >=48 px visible touch controls.
  Back/NOW, expand/collapse and language switching were exercised. The compact
  card measured 366 x 416.6 px on the Russian phone view and 340 x 378 px in the
  minimum English window.
- Evidence: `artifacts/ui-runtime-review.jpg`, `panel-repaired-ru.png`,
  `rain-floor-depth-on.png`, `rain-floor-depth-off.png`,
  `rain-floor-without-water.png`, `phone-390x844.png`, `phone-384x500.png` and
  `repair-smoke.json`. Original real weather was restored, temporary runtime
  state removed, depth re-enabled and ECS resumed.
- Final runtime log capture contains no error entries or missing UIKit class
  warnings. Existing emulator warnings remain: resizing while XR is presenting
  and ANGLE X4000 for `f_wrDepthUv`. The live depth probe resolves inverse-unit
  depth (center approximately 1.79 m); no warning was suppressed.
- Final `npm run typecheck && npm run build` passed. Vite retains dependency
  annotation and large-bundle warnings; this repair does not change bundling.

Physical Quest room scanning, passthrough-water contrast, furniture silhouettes
and Android hardware behavior remain unverified by this repair.

### Gesture, lightning and measured-room lifecycle round (2026-10-13)

- `npm run typecheck` clean and `npm run build` passed after the round
  (Vite keeps the dependency-annotation and large-chunk warnings).
- Managed runtime: 34 systems live, no console errors. The only entries are the
  known ANGLE `X4000 f_wrDepthUv` warning and the adaptive cloud ray-march info
  line (2 samples at 17.0 ms on this desktop GPU).
- IWER session exercised: `immersive-ar` with `local-floor`, `hand-tracking`,
  `anchors`, `hit-test`, `plane-detection`, `mesh-detection` and `depth-sensing`
  granted. Enabling the sandbox in the flat view reached the spatial panel
  (`#sandbox-label` read back `Sandbox: ON`); the DOM card hides itself in XR by
  design, so the spatial panel is the reachable UI there.
- Controller gesture paths measured with temporary per-channel counters (added
  for the measurement, removed afterwards): the palm anchor followed
  `xr set-transform` (1.25 -> 1.30 -> 1.35 m), a purely lateral 1.05 m move was
  accepted as **2 gusts**, and downward 0.7 m moves were accepted as
  **2 thunders** and never as a gust — the strike-before-sweep ordering keeps
  one motion from meaning both.
- Phone HUD at 390 x 844 with a coarse pointer (production build served over
  HTTP, iPhone-class emulation): the card starts **collapsed** (root 140 px,
  body 60 px clipped, sandbox button 0 px tall), expanding gives a 611 px card
  with a 526 px scrollable body, a 48 px sandbox button fully inside the card,
  and a footer that stays below the scroller; collapsing again reproduces the
  140 px strip. Horizontal overflow 0 px, smallest visible touch target 48 px.
  Evidence: `artifacts/phone-390x844-round.png`.
- The transient 2.5 s panel note ("Gust!" / "Thunder!") could not be captured:
  the MCP round trip is slower than its life. The events themselves are proven
  by the counters above, the note element exists and is wired to the same
  `WeatherEvent.Gust` / `WeatherEvent.Thunder` subscriptions.

### Physical-device round: chest-height puddles and the dead phone page (2026-10-13)

Two real-device reports, both traced to a concrete cause and fixed.

**Puddles at chest level on Quest.** The framework flattens *every* detected
plane into an XZ plate (`createPlaneGeometry` reads only the polygon's x/z
extents), so on a real headset the plate of a *vertical* wall plane lands at
the wall origin height with an up-facing normal. The height grid recorded it
as a horizontal "floor" layer at ~1.2-1.4 m: when the floor plane was missing
or late, `floorHeightAt` returned the wall plate and puddles, rain contact
and wind all sat at chest level. The emulated room always reported a real
floor, which is why IWER screenshots looked right.

- `src/weather/plane-admission.ts` rejects `orientation === 'vertical'`
  planes (legacy runtimes without orientation stay admitted) and horizontal
  plates above head + 0.35 m (ceilings, which would otherwise become the
  lowest layer when no floor plane exists).
- `RoomSensingSystem` skips wall planes at qualify time (their refinement
  churn no longer triggers grid rebuilds) and drops wall/ceiling plates from
  every rebuild.
- Fixtures (throwaway, bundled with esbuild, removed after the run): 9/9
  admission predicates — vertical rejected, horizontal/absent admitted,
  head+margin boundary kept, just-past-margin cut, floor and table kept — and
  6/6 over a Quest-like inventory (floor 0 m, walls 1.28/1.35 m, ceiling
  2.45 m, table 0.74 m): with the floor plane present the lowest admitted
  layer is the real floor; with the floor plane missing nothing is served as
  ground, where the unfiltered code would have served 1.31 m. The IWER
  emulator reports no detected planes at all (0 plane entities in the session),
  so this path is only exercisable on real hardware or in these fixtures.

**Dead page on phones.** Reproduced in WebKit (iOS Safari's engine): the
framework registers its always-on `AudioSystem` during `World.create`, and
that system's init constructs a three.js `AudioListener` →
`new (window.AudioContext || window.webkitAudioContext)`. Where no audio
stack exists the constructor throws, `World.create` rejects, and the boot
aborts before any UI: the page is an empty canvas with no HUD, no controls
and no weather.

- `src/weather/audio-stub.ts` installs a silent `AudioContext` stand-in only
  when the host has no (or a throwing) WebAudio constructor, before
  `World.create`. Verified in WebKit: boot proceeds past audio into
  `AudioListener.updateMatrixWorld` (which needs `listener.upX/Y/Z`, added to
  the stub) instead of dying at the constructor.
- `BrowserPanelSystem` is now registered **first**: the flat HUD is pure DOM
  and must mount even when a later spatial system stalls on font/worker/wasm
  work. Previously it was registered behind the UIKitML panel and never
  reached `init` when the MSDF font worker failed (its worker source contains
  `import.meta`, which errors when the generator builds a classic worker —
  harmless for the flat HUD once the ordering is fixed).

- Still unverified: the same gestures, room scanning, passthrough contrast and
  depth grants on a physical Quest 3 or Android device (device lists are empty
  in this environment).


### Local measured-room fixtures (2026-10-13)

`src/weather/room.ts` was driven directly: bundled with the app's own esbuild
(`--alias:@iwsdk/core=three`) and exercised from Node with synthetic origin-
centered slabs (throwaway script, removed afterwards). 19/19 checks passed:

- a measured floor at y=0 is servable — `floorHeightAt` answers the recorded
  face (0.0005 m for a 1 mm slab whose thin axis snaps to the plane) and
  `surfaceHeightAt` above it returns the same level instead of null;
- an off-center plane (the `offsetX`/`offsetZ` polygon frame) answers at the
  corrected pose, returns `null` a metre past its own extent, keeps the volume
  max on the shifted box and grows the min toward the head;
- a remap that maps nothing restores the finished snapshot (identical height
  before and after) and keeps mesh ownership;
- no sensing reads as `none` with a head-centered 3 x 2.5 x 3 m fallback;
- a sparse probe patch reports `probe` (never mesh ownership), answers its own
  column, and ground measured 6 cm below the origin stays reachable
  (`min.y` drops to -0.06, `floorHeightAt` returns -0.06);
- an unhelpful mesh remap after probing keeps the probe ring and the drifted
  ground answer;
- occupied-cell sampling returns 64 mapped cells spread across the floor
  (3.88 m span) instead of clustering on one edge, all at the measured level.


### Blank-XR-panel and geolocation round (2026-11-13)

First physical Quest 3 report since the 1.1 migration: the spatial panel came
up with roughly zero characters in XR, and the location was not determined on
entry. Three defensive fixes plus one locate-escalation fix landed; all are
verified in the production build and a managed IWER session (immersive-ar,
panel text rendering from the baked atlases), none on physical hardware yet:

- Depth occlusion is opt-in (`?occlusion=1`): the migration switched
  `enableOcclusion`/`useFloat32` on unverified, and the Quest grant delivers
  unsigned-short/gpu depth the float32 packing never saw in IWER. The default
  keeps the depth texture (samplers keep working) but never discards weather
  fragments and packs CPU depth as uint16. Occlusion rendering stays off until
  a physical Quest session proves it.
- Baked-atlas fetches now abort after 5 s and fall into the stock loader
  instead of hanging forever (UIKit text renders nothing until its face
  resolves — the exact "panel with background, zero characters" symptom), and
  the boot overlay reports the fallback instead of leaving a stuck
  "Preparing the room…".
- A floor-anchored session (granted `local-floor`) reveals the panel read-only
  after 5 s without tracked input — controllers asleep or hands declined no
  longer leave an empty room. Handheld screen AR keeps the spatial panel
  hidden: unhanded taps cannot reach it there.
- `resolveLocation` replays a remembered device fix on every load unless the
  permission has since flipped to denied (the Permissions API on Quest often
  reports `prompt`/throws, so trusting `granted` alone re-asked every entry),
  and the first flat-mode user gesture runs a short coarse locate while the
  page can still show the prompt — an immersive session cannot.

Still unverified on this round: the occlusion opt-in path on device, the
grace reveal with late controllers, and end-to-end geolocation on Quest
Wi-Fi (the silent IP chain still falls back honestly — the panel shows
"Moscow (not determined)" when everything fails, as observed).


### Russian-in-XR and auto-location round (2026-11-29)

Quest 3 report: the Russian interface did not show in the immersive session,
and the location was not determined automatically. Both reproduced locally on
the production build (HEAD 2d56726 bundle) in headless Chromium before any
change; every claim below is measured by the repo's own probes
(`D:/tmp/weather-checks/accept.mjs` against a static server, state never
forced) unless stated otherwise.

**Cause 1 — fonts, not glyphs.** The baked atlases were re-verified complete
(426 chars per face incl. all 96 Cyrillic letters, deployed files HTTP 200).
The old pipeline aborted a late baked-atlas fetch after 5 s into the stock
loader, whose default charset is ASCII-only (`@pmndrs/uikit`
`dist/loaders/ttf.js`); UIKit draws a missing glyph as a solid box
(`dist/text/font.js`). Measured on the old build with the atlas held 7 s:
all four JSONs aborted at 8.0 s, four generated **512 px ASCII** pages at
39.3 s, full pages 2 of 4 in 194 s, pipeline stuck at `fallback` — English
fine, every Cyrillic letter a box. Desktop rarely sees this; a slow headset
network does.

**Fix (fonts).** `font-pipeline.ts` (new, framework-neutral) fetches every
face's glyph JSON and PNG page itself (20 s silent-gap stall window, 3
attempts, 400 ms retry — a request that keeps producing bytes is never
abandoned), validates both, and hands UIKit the page as a `data:` URL so its
texture load never touches the network. The stock loader is never called
without the full charset; on-device fallback generation always uses
`SPATIAL_ATLAS_OPTIONS` (the generator's own recorded options). `ready` now
means "data AND page of all four faces"; `fallback` reports
`N of M baked faces unavailable`; a 180 s watchdog turns a hung MSDF worker
into the terminal `failed` state. `readFontPipeline()` gates the Enter AR
button (45 s escape while generating); the boot overlay reports the fallback.

**Cause 2 — location.** Traced: a late IP answer was cached "for the NEXT
load" only; a late device fix was cached but never applied; the sequential
IP chain burned its first 5 s on `ipapi.co` (measured: 429 plain client, 403
Quest-like UA). Measured on the old build: the HUD held "Москва (не
определено)" forever although an IP answer was available in ~1 s.

**Fix (location).** Five no-key IP services race in parallel; the first
valid answer opens a 400 ms grace window and the winner is chosen by service
priority (ipwho.is > ipinfo.io > freeipapi > geojs > bigdatacloud) because
the two fastest services disagree on this network (Amsterdam vs Moscow,
TTFB 40 ms apart — measured 2026-11-28/29). `location-flow.ts` (new) is the
one path load→store→late-apply: the first dataset is stored at once, a late
IP place replaces a `fallback` dataset (~1 s measured in acceptance), and a
late device fix is stored always; a manual place is never overwritten, and a
result that lost a race against a device/manual dataset stored mid-flight is
discarded. `reloadWithDeviceFix()` now wires the pre-XR locate and
"Locate me" through it. Language detection additionally honours `?lang=ru|en`
(persisted) and walks `navigator.languages` (Meta's guidance: follow the
device language, fall back to English, keep a selector — the panel's RU/EN
button is the selector). The flat HUD version line names the detected locale
(`rev <sha> · ru-RU`).

**Verified locally after the fixes** (production bundle, headless Chromium):
typecheck clean; 81/81 unit tests (`npm test`: font-atlas glyph coverage,
pipeline logic incl. retry/grace/stale-guard mutations, language detection,
location chain a–k); acceptance 23/23 font checks (control / atlas held 15 s
/ atlas unreachable — zero 512 px pages and zero stock-path requests in all
three; retries deliver; `fallback`→`ready` honest ordering) and 7/7 location
checks (Москва→IP place at 10.4 s with no user action; late device fix at
14.9 s; manual sacred; RU ask card → device place). Independent review:
READY, no material defects; its four minor suggestions are implemented.

**Measured behaviour change worth knowing:** the SDK asset preload gates
world creation, so the flat HUD mounts only after the faces resolve
(measured: atlas held 15 s → `ready` 31.8 s, HUD 38.7 s; atlas unreachable →
`fallback` notices 3.2–3.4 s, generated ready 26.7 s, HUD 34 s on software
Chromium). During the wait the boot overlay is the visible surface and now
says what is happening. The DOM Enter AR gate is defense-in-depth for a
future path where the panel could mount first.

**Still unverified on this round (needs the headset):** `navigator.language`
/`navigator.languages` values inside Quest Browser with a Russian device
(device-language propagation into the browser profile is inconsistent per
review — `?lang=ru` and the RU button cover it either way); end-to-end
geolocation on Quest Wi-Fi (which IP service wins there, and whether device
Wi-Fi fixes ever arrive); whether the immersive panel renders Russian on the
device's real network. `?lang=` link: `…/iwsdk/weather-room/?lang=ru`.
