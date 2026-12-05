// ВИД МИРА. Единственное место, где симуляция становится видимостью: монолиты, линии,
// решётка, поля плотности, пыли и связи происхождения. Ничего не решает о мире — только
// читает журнал и состояние, поэтому число фигур всегда можно сверить с симуляцией.
import THREE from './three.js';
import { WorldField, makeConcreteTexture, makeDotTexture } from './field.js';
import { buildStructureGeometry } from './mesher.js';
import { EMPTY, MASS, PATH } from '../core/world.js';
import { DECK, buildWalkways } from '../core/walkways.js';

export const CELL = 2; // метров на воксель: человек 1,7 м против башен в 20–40 м
export const COLORS = { gold: 0xffb657, goldHot: 0xffdca3, steel: 0xaebfd1, ice: 0xdfeaf3, deep: 0x24405c, red: 0xff5a36, dust: 0x9aa3ac, human: 0xf3f5f7 };
const FOG = 0xb7bfc7;
// Атмосфера каждого восприятия: туман, небо (верх / горизонт / низ), облака и солнце, звёзды, земля, свет.
const ENV = {
  human: { fog: 0xb7bfc7, near: 55, far: 360, top: 0x56626d, horizon: 0xb7bfc7, low: 0x707982, cloudLit: 0xe3e7ea, cloudShade: 0x8a949d, sun: 0xfff0d2, cloud: 1.0, cloudScale: 0.9, stars: 0, ground: 0x4f5760, site: 0x5c646d, sunLight: 1.55, hemi: 0.85 },
  mass: { fog: 0x1a2431, near: 30, far: 290, top: 0x0a1118, horizon: 0x243246, low: 0x11181f, cloudLit: 0x45607e, cloudShade: 0x1a2634, sun: 0x243a52, cloud: 0.55, cloudScale: 1.3, stars: 0.3, ground: 0x1b232c, site: 0x202a34, sunLight: 0.9, hemi: 0.6 },
  path: { fog: 0x0c1118, near: 30, far: 330, top: 0x05080c, horizon: 0x151c25, low: 0x0a0e13, cloudLit: 0x1b2532, cloudShade: 0x0e131a, sun: 0x000000, cloud: 0.12, cloudScale: 1.6, stars: 1, ground: 0x0e1319, site: 0x111820, sunLight: 0.6, hemi: 0.5 },
};
const DECK_W = DECK.W, DECK_T = DECK.T, RAIL_H = DECK.RAIL_H, RAIL_R = 0.055, CURB_R = 0.07, PLATFORM_R = DECK.PLAT;   // настил, м; пол и ограждения — core/walkways.js
const GLOW = 0.16;                                 // сила свечения бортов дорожек
const easeOut = (t) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpB = new THREE.Box3();
// ── небо ──
// Направление взгляда → цвет: градиент (верх → горизонт → низ), плоский слой облаков в перспективной
// проекции (у горизонта сжимается в полосы), мягкое солнце, звёзды по ячейкам направления.
const SKY_VERT = 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const SKY_FRAG = `
  uniform vec3 top; uniform vec3 horizon; uniform vec3 low;
  uniform vec3 cloudLit; uniform vec3 cloudShade; uniform vec3 sunColor; uniform vec3 sunDir;
  uniform float cloud; uniform float cloudScale; uniform float stars; uniform float time;
  varying vec3 vP;
  float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float hash31(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(19.1, 7.3); a *= 0.5; }
    return v;
  }
  void main() {
    vec3 d = normalize(vP);
    float h = d.y;
    vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.55)) : mix(horizon, low, pow(-h, 0.45));
    if (h > 0.0) {
      vec2 uv = d.xz / (h + 0.18) * cloudScale + vec2(time * 0.006, time * 0.0025);   // ветер
      float n = fbm(uv) * 0.72 + fbm(uv * 2.6 + 31.0) * 0.28;
      float lo = 0.98 - cloud * 0.62;
      float cover = smoothstep(lo, lo + 0.2, n);
      float fade = smoothstep(0.0, 0.16, h) * (1.0 - 0.3 * smoothstep(0.7, 1.0, h));
      float s = max(dot(d, sunDir), 0.0);
      vec3 lit = mix(cloudShade, cloudLit, 0.5 + 0.5 * pow(s, 3.0));
      c = mix(c, lit, cover * fade);
      c += sunColor * (pow(s, 260.0) * 0.85 + pow(s, 10.0) * 0.16) * (1.0 - cover * 0.6);
      if (stars > 0.0) {
        vec3 sp = d * 70.0, si = floor(sp), sf = fract(sp) - 0.5;
        float hs = hash31(si);
        vec3 off = vec3(hash31(si + 1.3), hash31(si + 2.7), hash31(si + 4.1)) - 0.5;
        float star = step(0.93, hs) * smoothstep(0.17, 0.0, length(sf - off * 0.7)) * (0.35 + 0.65 * hash31(si + 9.1));
        c += vec3(0.62, 0.72, 0.78) * star * stars * smoothstep(0.02, 0.3, h);
      }
      c = mix(horizon, c, smoothstep(0.0, 0.1, h));     // полоса дымки = цвет тумана: геометрия тонет в небе без шва
    }
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }`;

export class WorldView {
  constructor(sim, sceneEl) {
    this.sim = sim; this.sceneEl = sceneEl; this.scene = sceneEl.object3D;
    this.W = sim.world.w; this.H = sim.world.h; this.D = sim.world.d;
    this.origin = new THREE.Vector3((-this.W / 2) * CELL, 0, (-this.D / 2) * CELL);
    this.size = new THREE.Vector3(this.W * CELL, (this.H - 1) * CELL, this.D * CELL);
    this.seenEvent = 0; this.view = 'human'; this.selected = null; this.volumesDirty = true; this.time = 0;
    this.field = new WorldField(sim.world);
    this.root = new THREE.Group(); this.root.name = 'ws-world'; this.scene.add(this.root);
    this.g = {};
    for (const name of ['sky', 'ground', 'structures', 'routes', 'volumes', 'grid', 'lattice', 'anchors', 'blocked', 'fx', 'links']) {
      this.g[name] = new THREE.Group(); this.g[name].name = 'ws-' + name; this.root.add(this.g[name]);
    }
    this.structs = new Map(); this.routeViews = new Map(); this.anims = [];
    this.pace = 1;   // во столько раз укорочены рост и угасание (равен темпу времени опыта)
    this.raycaster = new THREE.Raycaster();
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.transp = []; // учёт всех прозрачных материалов (для приёмки)
    this.concreteTex = makeConcreteTexture(THREE);
    this.buildEnvironment(); this.buildMaterials(); this.buildVolumes(); this.buildLattice(); this.buildParticles(); this.buildSelection(); this.buildAnnouncer();
    this.sceneEl.renderer.shadowMap.enabled = true;
    this.sceneEl.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.sceneEl.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.sceneEl.renderer.toneMappingExposure = 0.92;
    this.setView('human');
  }

  // ── атмосфера восприятия: человек видит светлый туман, MASS — стальную синеву, PATH — темноту ──
  applyEnvironment(mode) {
    const e = ENV[mode] || ENV.human;
    this.scene.fog.color.setHex(e.fog); this.scene.fog.near = e.near; this.scene.fog.far = e.far;
    this.scene.background.setHex(e.fog);
    const u = this.sky.material.uniforms;
    u.top.value.setHex(e.top); u.horizon.value.setHex(e.horizon); u.low.value.setHex(e.low);
    u.cloudLit.value.setHex(e.cloudLit); u.cloudShade.value.setHex(e.cloudShade); u.sunColor.value.setHex(e.sun);
    u.cloud.value = e.cloud * this.skyDetail; u.cloudScale.value = e.cloudScale; u.stars.value = e.stars * this.skyDetail;
    this.ground.material.color.setHex(e.ground); this.site.material.color.setHex(e.site);
    this.sun.intensity = e.sunLight; this.hemi.intensity = e.hemi;
  }
  // Отладка (приёмка): 0 — небо без облаков и звёзд; разница кадров с 1 и с 0 — мера того, что небо видно.
  setSkyDetail(on) { this.skyDetail = on ? 1 : 0; this.applyEnvironment(this.view); }
  // Отладка (приёмка): разметка фасадов включена / выключена — разница кадров показывает её вклад.
  setFacades(on) { if (this.facadeUniforms) this.facadeUniforms.uWindows.value = on ? 1 : 0; }

  // воксель (x, y, z) → мировой угол его нижней грани; ряд y = 0 — земля, пол на высоте 0
  toWorld(x, y, z, out = new THREE.Vector3()) { return out.set((x - this.W / 2) * CELL, (y - 1) * CELL, (z - this.D / 2) * CELL); }
  cellCenter(x, y, z, out = new THREE.Vector3()) { return this.toWorld(x + 0.5, y + 0.5, z + 0.5, out); }
  eventPosition(ev, out = new THREE.Vector3()) { return ev.at ? this.cellCenter(ev.at[0], ev.at[1], ev.at[2], out) : out.set(0, 4, 0); }
  // мировая точка → воксельные координаты (дробные)
  toVoxel(p, out = {}) { out.x = p.x / CELL + this.W / 2; out.y = p.y / CELL + 1; out.z = p.z / CELL + this.D / 2; return out; }

  // ── среда: небо, туман, свет, земля ─────────────────────────────────────────
  buildEnvironment() {
    const s = this.scene;
    s.fog = new THREE.Fog(FOG, 55, 360);
    s.background = new THREE.Color(FOG);
    // Небо — купол с процедурной оболочкой: послойные облака, солнце сквозь них, звёзды для PATH.
    // Единственный цвет, который не проходит через тональную кривую: туман смешивается с геометрией
    // уже в экранных цветах, и полоса дымки у горизонта обязана совпасть с ним до последнего уровня.
    const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        top: { value: new THREE.Color(0x56626d) }, horizon: { value: new THREE.Color(0xb7bfc7) }, low: { value: new THREE.Color(0x707982) },
        cloudLit: { value: new THREE.Color(0xe3e7ea) }, cloudShade: { value: new THREE.Color(0x8a949d) }, sunColor: { value: new THREE.Color(0xfff0d2) },
        sunDir: { value: new THREE.Vector3(95, 150, 60).normalize() },
        cloud: { value: 1 }, cloudScale: { value: 0.9 }, stars: { value: 0 }, time: { value: 0 },
      },
      vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    }));
    sky.renderOrder = 900; sky.frustumCulled = false; sky.name = 'ws-sky';   // после непрозрачных: закрытые пиксели не считаются
    this.sky = sky; this.skyDetail = 1;
    this.g.sky.add(sky);

    this.hemi = new THREE.HemisphereLight(0xd6dee5, 0x3b424a, 1.3); this.root.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xf3f5f8, 2.1);
    this.sun.position.set(95, 150, 60); this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -125; sc.right = 125; sc.top = 125; sc.bottom = -125; sc.near = 20; sc.far = 470;
    this.sun.shadow.mapSize.set(2048, 2048); this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.9;
    this.root.add(this.sun); this.root.add(this.sun.target);

    const far = this.concreteTex.clone(); far.repeat.set(150, 150); far.needsUpdate = true;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1500, 1500), this.withField(new THREE.MeshStandardMaterial({ color: 0x5b636c, map: far, roughness: 0.97, metalness: 0 })));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.name = 'ws-ground';
    this.ground = ground;
    this.g.ground.add(ground);
    // площадка мира: чуть светлее и с тёплым светом линий; контур — как рамка раскопа
    const near = this.concreteTex.clone(); near.repeat.set((this.W * CELL) / 9, (this.D * CELL) / 9); near.needsUpdate = true;
    const site = new THREE.Mesh(new THREE.PlaneGeometry(this.W * CELL, this.D * CELL), this.withField(new THREE.MeshStandardMaterial({ color: 0x6a727b, map: near, roughness: 0.9, metalness: 0 })));
    site.rotation.x = -Math.PI / 2; site.position.y = 0.04; site.receiveShadow = true; site.name = 'ws-site';
    this.site = site;
    this.g.ground.add(site);
    const hw = (this.W / 2) * CELL, hd = (this.D / 2) * CELL;
    const frame = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-hw, 0.12, -hd), new THREE.Vector3(hw, 0.12, -hd), new THREE.Vector3(hw, 0.12, -hd), new THREE.Vector3(hw, 0.12, hd),
      new THREE.Vector3(hw, 0.12, hd), new THREE.Vector3(-hw, 0.12, hd), new THREE.Vector3(-hw, 0.12, hd), new THREE.Vector3(-hw, 0.12, -hd),
    ]), this.transparent('рамка площадки', new THREE.LineBasicMaterial({ color: COLORS.gold, transparent: true, opacity: 0.45 })));
    frame.name = 'ws-frame'; this.g.ground.add(frame);
  }

  // Любой материал с этим дополнением читает объёмное поле: тёплый свет линий (R) и вспышки (G).
  withField(material, warm = 1) {
    const field = this.field;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uField = { value: field.texture };
      shader.uniforms.uOrigin = { value: this.origin };
      shader.uniforms.uSize = { value: this.size };
      shader.uniforms.uWarm = { value: warm };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWs;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWs = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWs;\nuniform sampler3D uField;\nuniform vec3 uOrigin;\nuniform vec3 uSize;\nuniform float uWarm;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          vec3 fuvw = (vWs - uOrigin) / uSize;
          if (all(greaterThan(fuvw, vec3(0.0))) && all(lessThan(fuvw, vec3(1.0)))) {
            vec4 fld = texture(uField, fuvw);
            totalEmissiveRadiance += vec3(1.0, 0.56, 0.18) * fld.r * uWarm;
            totalEmissiveRadiance += diffuseColor.rgb * fld.g * 0.014;
          }`);
    };
    return material;
  }
  transparent(owner, material) { this.transp.push({ owner, material }); return material; }

  // Фасады: разметка «домов» на вертикальных гранях монолитов — по клетке вокселя (2 м) окно, каждые
  // 8 м пояс этажа; часть окон светится, часть клеток глухая. Рисуется в мировых координатах, поэтому
  // не зависит от того, как грани слились в прямоугольники, и одинакова в вебе и в шлеме.
  withFacades(material) {
    const prev = material.onBeforeCompile;
    const uniforms = { uWindows: { value: 1 }, uLit: { value: new THREE.Color(0xffcf96) }, uGlass: { value: new THREE.Color(0x121a22) } };
    this.facadeUniforms = uniforms;
    material.onBeforeCompile = (shader, renderer) => {
      if (prev) prev(shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uWindows; uniform vec3 uLit; uniform vec3 uGlass;
          float wsHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          if (uWindows > 0.5) {
            vec3 wn = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
            vec3 an = abs(wn);
            if (an.y < 0.7 && vWs.y > 2.2) {
              vec2 g = (an.x > an.z ? vWs.zy : vWs.xy) / 2.0;
              vec2 cell = floor(g), loc = fract(g);
              float hsh = wsHash(cell + (an.x > an.z ? 17.0 : 0.0));
              float win = step(0.24, loc.x) * step(loc.x, 0.76) * step(0.34, loc.y) * step(loc.y, 0.94) * step(0.2, hsh);
              float lit = step(0.6, wsHash(cell + 5.5)) * win;
              float fb = fract(g.y / 4.0);
              float band = (1.0 - smoothstep(0.0, 0.045, fb)) + smoothstep(0.955, 1.0, fb);
              diffuseColor.rgb *= 1.0 - 0.26 * band;
              diffuseColor.rgb = mix(diffuseColor.rgb, uGlass * (0.8 + 0.5 * hsh), win);
              roughnessFactor = mix(roughnessFactor, 0.3, win);
              metalnessFactor = mix(metalnessFactor, 0.55, win);
              totalEmissiveRadiance += uLit * lit * 0.3 + uGlass * 2.2 * win * (1.0 - lit);   // свет в окне / отражение неба в стекле
            }
          }`);
    };
    return material;
  }

  buildMaterials() {
    this.matConcrete = this.withFacades(this.withField(new THREE.MeshStandardMaterial({ map: this.concreteTex, vertexColors: true, roughness: 0.93, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })));
    this.matSilhouette = new THREE.MeshBasicMaterial({ color: 0x0d1116 });
    this.matEdgesHuman = this.transparent('рёбра монолитов', new THREE.LineBasicMaterial({ color: 0xd8e0e8, transparent: true, opacity: 0.2 }));
    this.matEdgesPath = this.transparent('рёбра монолитов', new THREE.LineBasicMaterial({ color: 0x6d869b, transparent: true, opacity: 0.55 }));
    this.matRouteCore = new THREE.MeshBasicMaterial({ color: COLORS.gold, toneMapped: false });
    this.matRouteDull = new THREE.MeshBasicMaterial({ color: 0x6f6051 });
    // настил дорожек: тёмный графит с тёплым светом бортов; в восприятии PATH — золотистый
    // полотно настила — светлая тёплая сталь: на фоне тёмной земли тёмная плита читалась как каркас,
    // а не как дорога, по которой можно идти
    this.matDeck = new THREE.MeshStandardMaterial({ color: 0xa89a80, roughness: 0.62, metalness: 0.3, emissive: 0x1c160c });
    this.matDeckPath = new THREE.MeshStandardMaterial({ color: 0x7a6540, roughness: 0.5, metalness: 0.3, emissive: 0x3a2a0c });
    this.matRail = new THREE.MeshBasicMaterial({ color: 0xffd494, toneMapped: false });
    this.matSelect = this.transparent('выделение', new THREE.LineBasicMaterial({ color: COLORS.goldHot, transparent: true, opacity: 0.95, toneMapped: false }));
  }

  // ── монолиты ─────────────────────────────────────────────────────────────────
  addStructure(S, animate = true) {
    const built = buildStructureGeometry(S, this.sim.world, { cell: CELL, tint: this.tintFor(S), uvSeed: S.id });
    if (!built) return null;
    const mesh = new THREE.Mesh(built.geometry, this.view === 'path' ? this.matSilhouette : this.matConcrete);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData = { kind: 'structure', id: S.id };
    mesh.name = 'ws-structure-' + S.id;
    this.toWorld(S.x0, S.y0, S.z0, mesh.position);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(built.geometry, 28), this.view === 'path' ? this.matEdgesPath : this.matEdgesHuman);
    edges.userData = { kind: 'structure', id: S.id };
    edges.position.copy(mesh.position); // та же система координат, что у монолита
    edges.raycast = () => {};
    const v = { S, mesh, edges, bounds: built.bounds, born: animate && S.type !== 'infill' ? this.time : -1e9, dying: 0, cells: built.cells };
    // растущая постройка не мелькает на один кадр во всю высоту: рост начинается с первого же кадра
    if (v.born >= 0) mesh.scale.y = edges.scale.y = 0.001;
    // Уплотнение (infill) появляется сразу на месте: его клетки рассеяны по всей области рядом с материей,
    // и рост «от земли» сжимал бы их к базе области — клетки ехали вверх сквозь чужие постройки
    // (в шлеме читалось как дом, рождающийся внутри другого дома; измерено 05.12.2026).
    this.structs.set(S.id, v);
    this.g.structures.add(mesh); this.g.structures.add(edges);
    return v;
  }
  // лёгкие индивидуальные отличия: каждая структура чуть светлее или холоднее соседней
  tintFor(S) {
    const k = ((S.id * 0.6180339887) % 1) * 0.09 - 0.045;
    const cool = ((S.id * 0.3819660113) % 1) * 0.03;
    return [1 + k - cool, 1 + k, 1 + k + cool * 1.6];
  }
  refreshStructure(v) {
    const built = buildStructureGeometry(v.S, this.sim.world, { cell: CELL, tint: this.tintFor(v.S), uvSeed: v.S.id });
    if (!built) { this.removeStructure(v.S.id, true); return; }
    v.mesh.geometry.dispose(); v.edges.geometry.dispose();
    v.mesh.geometry = built.geometry; v.edges.geometry = new THREE.EdgesGeometry(built.geometry, 28);
    v.bounds = built.bounds; v.cells = built.cells;
    if (this.selected && this.selected.kind === 'structure' && this.selected.id === v.S.id) this.placeSelectionBox();
  }
  removeStructure(id, instant = false) {
    const v = this.structs.get(id);
    if (!v) return;
    this.structs.delete(id);
    if (instant) { this.disposeStructure(v); return; }
    v.dying = 1e-6;
  }
  disposeStructure(v) {
    this.g.structures.remove(v.mesh); this.g.structures.remove(v.edges);
    v.mesh.geometry.dispose(); v.edges.geometry.dispose();
  }

  // ── маршруты: прогулочные настилы PATH ──────────────────────────────────────
  // Маршрут — не линия в воздухе, а дорожка: настил по низу свободного коридора решётки,
  // золотые поручни и светящийся бордюр. Нижний уровень лежит на земле, подъёмы между
  // уровнями — пандусы не круче 27°: по дорожкам можно ходить и смотреть на архитектуру.
  routePoints(route) { return route.pts.map((p) => this.cellCenter(p[0], p[1], p[2], new THREE.Vector3())); }
  // верх настила в узле: низ коридора (зазор решётки 3×3×3) плюс толщина настила
  deckPoints(route) {
    // мост — прямая плита между двумя якорями; промежуточные точки оси дали бы зубчатый край
    const src = route.kind === 'bridge' ? [route.pts[0], route.pts[route.pts.length - 1]] : route.pts;
    return src.map((p) => new THREE.Vector3((p[0] + 0.5 - this.W / 2) * CELL, (p[1] - 2) * CELL + DECK_T, (p[2] + 0.5 - this.D / 2) * CELL));
  }
  // Несколько готовых геометрий с матрицами → одна индексированная (позиции и нормали).
  mergeParts(parts) {
    const pos = [], nrm = [], idx = [];
    const nm = new THREE.Matrix3(), v = new THREE.Vector3();
    for (const { g, m } of parts) {
      const base = pos.length / 3, p = g.attributes.position, n = g.attributes.normal;
      nm.getNormalMatrix(m);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m); pos.push(v.x, v.y, v.z);
        v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); nrm.push(v.x, v.y, v.z);
      }
      for (const i of g.index.array) idx.push(base + i);
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    out.setIndex(idx);
    return out;
  }
  // Ломаные → цилиндры с сочленениями: путь по решётке честно показан как путь. extra — линии своей толщины (стойки).
  polylineGeometry(lines, radius, radial, extra = []) {
    const parts = [], cyls = new Map([[radius, new THREE.CylinderGeometry(radius, radius, 1, radial, 1, true)]]), joint = new THREE.SphereGeometry(radius * 1.3, radial, 5);
    const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), ident = new THREE.Quaternion(), scl = new THREE.Vector3();
    for (const { pts, radius: r } of [...lines.map((pts) => ({ pts, radius })), ...extra]) {
      if (!cyls.has(r)) cyls.set(r, new THREE.CylinderGeometry(r, r, 1, radial, 1, true));
      const cyl = cyls.get(r);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], d = b.clone().sub(a), len = d.length();
        if (len < 1e-4) continue;
        q.setFromUnitVectors(up, d.normalize());
        parts.push({ g: cyl, m: new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, scl.set(1, len, 1)) });
        if (i < pts.length - 1) parts.push({ g: joint, m: new THREE.Matrix4().compose(b, ident, scl.set(1, 1, 1)) });
      }
    }
    const out = this.mergeParts(parts.map(({ g, m }, i) => ({ g: g.clone(), m })));
    for (const c of cyls.values()) c.dispose(); joint.dispose();
    return out;
  }
  // Настил: плиты по звеньям (наклонные — пандусы) и площадки в узлах; порядок — вдоль маршрута,
  // поэтому граница отрисовки раскрывает дорожку от начала к концу.
  deckGeometry(pts) {
    const parts = [], up = new THREE.Vector3(0, 1, 0);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], d = b.clone().sub(a), len = d.length();
      if (len < 1e-4) continue;
      const f = d.normalize();
      const r = new THREE.Vector3().crossVectors(up, f);           // поперёк, горизонтально
      if (r.lengthSq() < 1e-6) r.set(1, 0, 0);
      r.normalize();
      const n = new THREE.Vector3().crossVectors(f, r).normalize();   // «вверх» плоскости настила
      const m = new THREE.Matrix4().makeBasis(r, n, f);
      m.setPosition(a.clone().add(b).multiplyScalar(0.5).addScaledVector(n, -DECK_T / 2));
      parts.push({ g: new THREE.BoxGeometry(DECK_W, DECK_T, len), m });
      // площадка в узле — чуть ниже плит, чтобы не спорить с ними по глубине
      parts.push({ g: new THREE.CylinderGeometry(PLATFORM_R, PLATFORM_R, DECK_T, 14), m: new THREE.Matrix4().makeTranslation(b.x, b.y - DECK_T / 2 - 0.006, b.z) });
    }
    // площадка и в начале маршрута: пол и ограждения считаются по всем узлам (walkways.js),
    // и начало, где посетитель входит на дорожку, не должно висеть без опоры
    const p0 = pts[0];
    parts.push({ g: new THREE.CylinderGeometry(PLATFORM_R, PLATFORM_R, DECK_T, 14), m: new THREE.Matrix4().makeTranslation(p0.x, p0.y - DECK_T / 2 - 0.006, p0.z) });
    return this.mergeParts(parts);
  }
  // Поручни, борт и свечение — одна линия (walkways.js: край объединения всех настилов), у каждого
  // своя толщина и подъём; стойки-ориентиры входят только в поручни. Линия лежит на настиле и
  // приписана к маршруту; когда набор настилов меняется, соседи тоже получают новую линию — иначе
  // поручень начинался посреди прохода.
  setRailLines(v, lines, posts = v.posts || []) {
    const key = JSON.stringify(lines) + '|' + JSON.stringify(posts);
    if (v.railKey === key) return false;
    v.railKey = key; v.railLines = lines; v.posts = posts;
    for (const [m, radius, lift] of [[v.rails, RAIL_R, RAIL_H], [v.curbs, CURB_R, 0.04], [v.glow, CURB_R * 3.4, 0.04]]) {
      const lifted = lines.map((l) => l.map((p) => new THREE.Vector3(p[0], p[1] + lift, p[2])));
      const extra = m === v.rails ? posts.map((p) => ({ pts: p.map((q) => new THREE.Vector3(q[0], q[1], q[2])), radius: RAIL_R * 1.8 })) : [];
      m.geometry.dispose();
      m.geometry = this.polylineGeometry(lifted, radius, 6, extra);
    }
    v.totals = [v.deck, v.rails, v.curbs, v.glow, v.core].map((m) => m.geometry.index.count);
    // дорожка, раскрытая целиком, остаётся раскрытой; раскрывающаяся идёт дальше по новым суммам
    if (!(v.born >= 0)) for (const m of [v.deck, v.rails, v.curbs, v.glow, v.core]) m.geometry.setDrawRange(0, Infinity);
    return true;
  }
  addRoute(route, animate = true) {
    const pts = this.deckPoints(route), line = this.routePoints(route);
    if (pts.length < 2) return null;
    const id = route.id;
    const core = new THREE.Mesh(this.polylineGeometry([line], 0.16, 6), this.matRouteCore);   // ось маршрута — для восприятий MASS и PATH
    const deck = new THREE.Mesh(this.deckGeometry(pts), this.matDeck);
    // поручни, борт и свечение — линия по объединению всех настилов; её ставит rebuildWalkable()
    const blank = () => this.polylineGeometry([], RAIL_R, 6);
    const rails = new THREE.Mesh(blank(), this.matRail);
    const curbs = new THREE.Mesh(blank(), this.matRail);
    const glow = new THREE.Mesh(blank(), this.transparent('свечение маршрутов PATH', new THREE.MeshBasicMaterial({ color: 0xff8a1f, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })));
    deck.receiveShadow = true;
    deck.userData = { kind: 'route', id }; deck.name = 'ws-route-' + id;   // выбирается кликом
    for (const m of [core, rails, curbs, glow]) { m.userData = { kind: 'route', id }; m.raycast = () => {}; }
    glow.renderOrder = 5;
    for (const m of [deck, rails, curbs, glow, core]) this.g.routes.add(m);
    const v = {
      route, core, deck, rails, curbs, glow, deckPts: pts, railKey: null, railLines: [], born: animate ? this.time : -1e9, dying: 0, dull: false,
      mid: pts[Math.floor(pts.length / 2)].clone(),
      totals: [deck, rails, curbs, glow, core].map((m) => m.geometry.index.count),
    };
    this.styleRoute(v, this.view === 'mass', this.view === 'path');   // новый маршрут сразу в стиле текущего восприятия
    this.routeViews.set(id, v);
    return v;
  }
  // Стиль дорожки по восприятию: человек ходит по настилу; MASS видит лишь тонкую материю оси;
  // PATH — свой настил и ось.
  styleRoute(rv, mass, path) {
    rv.core.material = mass ? this.matRouteDull : this.matRouteCore; rv.dull = mass;
    if (!rv.dying) rv.glow.material.opacity = mass ? 0 : GLOW;
    if (rv.fading) return;   // гаснущая дорожка догорает как есть
    for (const m of [rv.deck, rv.rails, rv.curbs, rv.glow]) m.visible = !mass;
    rv.core.visible = mass || path;
    rv.deck.material = path ? this.matDeckPath : this.matDeck;
  }
  // Маршрут исчезает: один раз получает собственные материалы, которые гаснут.
  // Опорой он перестаёт быть сразу — стоящий на нём плавно опускается на то, что ниже.
  fadeRoute(id) {
    const v = this.routeViews.get(id);
    if (!v || v.dying > 0) return;   // уже гаснет: повторный запуск утёк бы материалами
    v.dying = 1e-6; v.route = null;
    v.fading = [v.deck, v.rails, v.curbs, v.core].map((m) => {
      const c = m.material.clone();
      c.transparent = true; c.depthWrite = false;
      m.material = c;
      return c;
    });
    this.transparent('исчезающий маршрут', v.fading[0]);
  }
  disposeRoute(v) {
    for (const m of [v.core, v.deck, v.rails, v.curbs, v.glow]) { this.g.routes.remove(m); m.geometry.dispose(); }
    const own = [v.glow.material, ...(v.fading || [])];
    for (const m of own) { m.dispose(); const i = this.transp.findIndex((t) => t.material === m); if (i >= 0) this.transp.splice(i, 1); }
  }
  // ── проходимые поверхности: пол, препятствия и ограждения настилов живых маршрутов ─────
  // Считается в core/walkways.js целиком для всего набора настилов; пересчитывается, только когда
  // набор изменился (маршрут вырос или исчез) — точки настила после постройки не меняются.
  rebuildWalkable() {
    const live = [...this.routeViews.values()].filter((v) => v.route);
    const stamp = live.map((v) => v.route.id).join(',');
    if (stamp === this.walkStamp) return;
    this.walkStamp = stamp;
    this.walk = buildWalkways(live.map((v) => ({ id: v.route.id, pts: v.deckPts.map((p) => [p.x, p.y, p.z]) })));
    this.walkSegs = this.walk.segs.map((s) => [s.ax, s.ay, s.az, s.ax + s.ex * s.len, s.ay + s.slope * s.len, s.az + s.ez * s.len, s.id]);
    for (const v of live) this.setRailLines(v, this.walk.rails.get(v.route.id) || [], this.walk.posts.get(v.route.id) || []);   // у соседей нового настила линия меняется тоже
  }
  // Пол под ногами в точке (x, z): настил дорожки или земля.
  floorAt(x, z, y) { return this.walk ? this.walk.floorAt(x, z, y) : 0; }
  // Плита настила на высоте тела: сквозь дорожку не проходят.
  deckBlocked(x, z, feet) { return this.walk ? this.walk.blocked(x, z, feet) : false; }

  // ── поля плотности (восприятие MASS) ─────────────────────────────────────────
  buildVolumes() {
    const { RW, RH, RD, regionBox } = this.sim.mass;
    this.volumes = [];
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const cDeep = new THREE.Color(COLORS.deep), cIce = new THREE.Color(COLORS.ice), cGold = new THREE.Color(COLORS.goldHot);
    for (let r = 0; r < RW * RH * RD; r++) {
      const b = regionBox(r);
      const mat = this.transparent('поля плотности MASS', new THREE.MeshBasicMaterial({ color: cDeep.clone(), transparent: true, opacity: 0, depthWrite: false }));
      const m = new THREE.Mesh(geo, mat);
      this.cellCenter(b.x0, b.y0, b.z0, m.position).add(tmpV.set((b.x1 - b.x0) * CELL / 2, (b.y1 - b.y0) * CELL / 2, (b.z1 - b.z0) * CELL / 2));
      m.userData = { kind: 'region', r };
      m.visible = false; m.renderOrder = 6;
      this.g.volumes.add(m);
      this.volumes.push({ mesh: m, mat, cDeep, cIce, cGold, flash: 0 });
    }
    // сетка областей ощущения — тонкий каркас
    const pts = [];
    for (let r = 0; r < RW * RH * RD; r++) {
      const b = regionBox(r), a = this.toWorld(b.x0, b.y0, b.z0, new THREE.Vector3()), c = this.toWorld(b.x1 + 1, b.y1 + 1, b.z1 + 1, new THREE.Vector3());
      const xs = [a.x, c.x], ys = [a.y, c.y], zs = [a.z, c.z];
      for (const y of ys) for (const z of zs) pts.push(new THREE.Vector3(a.x, y, z), new THREE.Vector3(c.x, y, z));
      for (const x of xs) for (const z of zs) pts.push(new THREE.Vector3(x, a.y, z), new THREE.Vector3(x, c.y, z));
      for (const x of xs) for (const y of ys) pts.push(new THREE.Vector3(x, y, a.z), new THREE.Vector3(x, y, c.z));
    }
    const grid = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), this.transparent('сетка областей MASS', new THREE.LineBasicMaterial({ color: 0x8fb3c9, transparent: true, opacity: 0.1 })));
    grid.raycast = () => {}; grid.name = 'ws-sensor-grid';
    this.g.grid.add(grid);
  }
  updateVolumes() {
    const view = this.sim.mass.state.view;
    for (const v of this.volumes) {
      const r = v.mesh.userData.r, rho = view.rho[r], fresh = view.fresh[r];
      if (fresh) v.flash = 1;
      if (rho < 0.012 && v.flash <= 0) { v.mesh.visible = false; continue; }
      v.mesh.visible = this.view === 'mass';
      const k = Math.min(1, rho / 0.6);
      v.mat.opacity = Math.min(0.66, 0.05 + rho * 1.5);
      v.mat.color.copy(v.cDeep).lerp(v.cIce, Math.pow(k, 0.7));
      if (v.flash > 0) { v.mat.color.lerp(v.cGold, v.flash * 0.85); v.mat.opacity = Math.min(0.85, v.mat.opacity + v.flash * 0.4); }
      const s = 0.55 + 0.45 * Math.pow(Math.min(1, rho / 0.25), 0.5);
      v.mesh.scale.set((8 * CELL - 0.3) * (0.6 + 0.4 * s), (8 * CELL - 0.3) * (0.55 + 0.45 * s), (8 * CELL - 0.3) * (0.6 + 0.4 * s));
    }
  }

  // ── решётка и якоря (восприятие PATH) ────────────────────────────────────────
  buildLattice() {
    const NN = this.sim.path.NN, NE = this.sim.path.edges.length;
    this.latticePts = new Float32Array(NN * 3); this.latticeSeg = new Float32Array(NE * 6);
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(this.latticePts, 3).setUsage(THREE.DynamicDrawUsage));
    this.latticePoints = new THREE.Points(pg, this.transparent('узлы решётки PATH', new THREE.PointsMaterial({ color: 0x7fcfe3, size: 0.9, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false })));
    this.latticePoints.raycast = () => {}; this.latticePoints.frustumCulled = false; this.latticePoints.renderOrder = 4;
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.BufferAttribute(this.latticeSeg, 3).setUsage(THREE.DynamicDrawUsage));
    this.latticeLines = new THREE.LineSegments(eg, this.transparent('рёбра решётки PATH', new THREE.LineBasicMaterial({ color: 0x6fa6bb, transparent: true, opacity: 0.09 })));
    this.latticeLines.raycast = () => {}; this.latticeLines.frustumCulled = false; this.latticeLines.renderOrder = 3;
    this.g.lattice.add(this.latticePoints); this.g.lattice.add(this.latticeLines);
    // перекрытые отрезки маршрутов
    const bg = new THREE.BufferGeometry(); this.blockedSeg = new Float32Array(4096 * 6);
    bg.setAttribute('position', new THREE.BufferAttribute(this.blockedSeg, 3).setUsage(THREE.DynamicDrawUsage)); bg.setDrawRange(0, 0);
    this.blockedLines = new THREE.LineSegments(bg, this.transparent('перекрытые отрезки PATH', new THREE.LineBasicMaterial({ color: COLORS.red, transparent: true, opacity: 0.95, toneMapped: false })));
    this.blockedLines.raycast = () => {}; this.blockedLines.frustumCulled = false; this.blockedLines.renderOrder = 6;
    this.g.blocked.add(this.blockedLines);
    // якоря — тело PATH
    this.anchorViews = this.sim.path.anchors.map((n) => {
      const p = this.sim.path.pos(n);
      const core = new THREE.Mesh(new THREE.OctahedronGeometry(1.25, 0), new THREE.MeshBasicMaterial({ color: COLORS.gold, toneMapped: false }));
      const halo = new THREE.Mesh(new THREE.OctahedronGeometry(2.6, 0), this.transparent('ореолы якорей PATH', new THREE.MeshBasicMaterial({ color: COLORS.gold, transparent: true, opacity: 0.16, depthWrite: false, toneMapped: false })));
      halo.raycast = () => {}; core.userData = { kind: 'anchor', n }; core.raycast = () => {};
      core.position.copy(halo.position).copy(this.cellCenter(p[0], p[1], p[2]));
      this.g.anchors.add(core); this.g.anchors.add(halo);
      return { core, halo, n };
    });
  }
  updateLattice() {
    const path = this.sim.path;
    let n = 0;
    for (let i = 0; i < path.NN; i++) {
      if (!path.open[i]) continue;
      const p = path.pos(i), c = this.cellCenter(p[0], p[1], p[2], tmpV);
      this.latticePts[n * 3] = c.x; this.latticePts[n * 3 + 1] = c.y; this.latticePts[n * 3 + 2] = c.z; n++;
    }
    this.latticePoints.geometry.setDrawRange(0, n);
    this.latticePoints.geometry.attributes.position.needsUpdate = true;
    let m = 0;
    for (const e of path.edges) {
      if (!e.open) continue;
      const a = path.pos(e.a), b = path.pos(e.b);
      this.cellCenter(a[0], a[1], a[2], tmpV); this.cellCenter(b[0], b[1], b[2], tmpV2);
      this.latticeSeg[m++] = tmpV.x; this.latticeSeg[m++] = tmpV.y; this.latticeSeg[m++] = tmpV.z;
      this.latticeSeg[m++] = tmpV2.x; this.latticeSeg[m++] = tmpV2.y; this.latticeSeg[m++] = tmpV2.z;
    }
    this.latticeLines.geometry.setDrawRange(0, m / 3);
    this.latticeLines.geometry.attributes.position.needsUpdate = true;
    let k = 0;
    for (const r of path.routes.values()) {
      for (const seg of r.blocked) {
        if (k + 6 > this.blockedSeg.length) break;
        const a = this.cellCenter(r.pts[seg][0], r.pts[seg][1], r.pts[seg][2], tmpV), b = this.cellCenter(r.pts[seg + 1][0], r.pts[seg + 1][1], r.pts[seg + 1][2], tmpV2);
        this.blockedSeg[k++] = a.x; this.blockedSeg[k++] = a.y; this.blockedSeg[k++] = a.z;
        this.blockedSeg[k++] = b.x; this.blockedSeg[k++] = b.y; this.blockedSeg[k++] = b.z;
      }
    }
    this.blockedLines.geometry.setDrawRange(0, k / 3);
    this.blockedLines.geometry.attributes.position.needsUpdate = true;
    for (const v of this.anchorViews) { v.core.material.color.setHex(path.open[v.n] ? COLORS.gold : COLORS.red); v.halo.material.color.setHex(path.open[v.n] ? COLORS.gold : COLORS.red); }
  }

  // ── пыль ─────────────────────────────────────────────────────────────────────
  buildParticles() {
    this.pMax = 700;
    this.pPos = new Float32Array(this.pMax * 3); this.pVel = new Float32Array(this.pMax * 3); this.pCol = new Float32Array(this.pMax * 3);
    this.pSize = new Float32Array(this.pMax); this.pAlpha = new Float32Array(this.pMax); this.pLife = new Float32Array(this.pMax); this.pMaxLife = new Float32Array(this.pMax); this.pGrav = new Float32Array(this.pMax);
    this.pCount = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.pGeo = g;
    // туман — стандартными кусками three.js, чтобы пыль тонула в перспективе вместе с миром
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uMap: { value: makeDotTexture(THREE) } }]),
      transparent: true, depthWrite: false, fog: true,
      vertexShader: `#include <common>
        #include <fog_pars_vertex>
        attribute vec3 aColor; attribute float aSize; attribute float aAlpha; varying vec3 vC; varying float vA;
        void main(){ vC = aColor; vA = aAlpha; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aSize * 320.0 / max(1.0, -mvPosition.z); gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
        }`,
      fragmentShader: `#include <common>
        #include <fog_pars_fragment>
        uniform sampler2D uMap; varying vec3 vC; varying float vA;
        void main(){ float a = texture2D(uMap, gl_PointCoord).a * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
        }`,
    });
    this.pMat = this.transparent('пыль событий', mat);
    this.points = new THREE.Points(g, mat); this.points.frustumCulled = false; this.points.renderOrder = 7; this.points.raycast = () => {};
    this.g.fx.add(this.points);
  }
  emitBurst(center, { count = 12, color = COLORS.dust, speed = 3, up = 2, size = 2.2, life = 1.6, gravity = -3, spread = 2.5 } = {}) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      if (this.pCount >= this.pMax) break;
      const k = this.pCount++, a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      this.pPos[k * 3] = center.x + Math.cos(a) * r; this.pPos[k * 3 + 1] = center.y + (Math.random() - 0.5) * spread; this.pPos[k * 3 + 2] = center.z + Math.sin(a) * r;
      this.pVel[k * 3] = Math.cos(a) * speed * (0.4 + Math.random()); this.pVel[k * 3 + 1] = up * (0.3 + Math.random()); this.pVel[k * 3 + 2] = Math.sin(a) * speed * (0.4 + Math.random());
      this.pCol[k * 3] = c.r; this.pCol[k * 3 + 1] = c.g; this.pCol[k * 3 + 2] = c.b;
      this.pSize[k] = size * (0.6 + Math.random() * 0.8); this.pAlpha[k] = 0.5 + Math.random() * 0.3;
      this.pMaxLife[k] = life * (0.6 + Math.random() * 0.8); this.pLife[k] = this.pMaxLife[k]; this.pGrav[k] = gravity;
    }
    this.pGeo.setDrawRange(0, this.pCount);
  }
  updateParticles(dt) {
    let w = 0;
    for (let k = 0; k < this.pCount; k++) {
      this.pLife[k] -= dt;
      if (this.pLife[k] <= 0) continue;
      this.pVel[k * 3 + 1] += this.pGrav[k] * dt;
      this.pVel[k * 3] *= 1 - 0.6 * dt; this.pVel[k * 3 + 2] *= 1 - 0.6 * dt;
      for (let j = 0; j < 3; j++) { this.pPos[w * 3 + j] = this.pPos[k * 3 + j] + this.pVel[k * 3 + j] * dt; this.pVel[w * 3 + j] = this.pVel[k * 3 + j]; this.pCol[w * 3 + j] = this.pCol[k * 3 + j]; }
      this.pSize[w] = this.pSize[k] * (1 + 0.25 * dt); this.pMaxLife[w] = this.pMaxLife[k]; this.pLife[w] = this.pLife[k]; this.pGrav[w] = this.pGrav[k];
      this.pAlpha[w] = 0.8 * (this.pLife[w] / this.pMaxLife[w]);
      w++;
    }
    this.pCount = w;
    this.pGeo.setDrawRange(0, w);
    for (const name of ['position', 'aColor', 'aSize', 'aAlpha']) this.pGeo.attributes[name].needsUpdate = true;
  }

  // ── выделение и связи происхождения ──────────────────────────────────────────
  buildSelection() {
    this.selBox = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), this.matSelect);
    this.selBox.visible = false; this.selBox.raycast = () => {}; this.selBox.renderOrder = 8;
    this.g.links.add(this.selBox);
    this.linkGroup = new THREE.Group(); this.g.links.add(this.linkGroup);
    this.selInfo = null;
  }
  placeSelectionBox() {
    const sel = this.selected; if (!sel) return;
    let min, max;
    if (sel.kind === 'structure') {
      const v = this.structs.get(sel.id); if (!v) return;
      const S = v.S, b = v.bounds;
      min = this.toWorld(S.x0 + b.min[0], S.y0 + b.min[1], S.z0 + b.min[2], new THREE.Vector3());
      max = this.toWorld(S.x0 + b.max[0] + 1, S.y0 + b.max[1] + 1, S.z0 + b.max[2] + 1, new THREE.Vector3());
    } else {
      const rv = this.routeViews.get(sel.id); if (!rv) return;
      tmpB.makeEmpty(); rv.deck.geometry.computeBoundingBox(); tmpB.copy(rv.deck.geometry.boundingBox);
      min = tmpB.min; max = tmpB.max;
    }
    this.selBox.position.copy(min).add(max).multiplyScalar(0.5);
    this.selBox.scale.copy(max).sub(min).addScalar(0.6);
    this.selBox.visible = true;
  }
  select(sel) {
    while (this.linkGroup.children.length) {
      const c = this.linkGroup.children.pop();
      if (c.geometry) c.geometry.dispose();
      if (c.userData && c.userData.own) c.material.dispose();
    }
    if (this.linkMats) for (const m of Object.values(this.linkMats)) { m.dispose(); const i = this.transp.findIndex((t) => t.material === m); if (i >= 0) this.transp.splice(i, 1); }
    this.linkMats = null;
    this.selected = sel && (sel.kind === 'structure' ? this.structs.get(sel.id) : sel.kind === 'route' ? this.routeViews.get(sel.id) : null) ? sel : null;
    this.selBox.visible = false; this.selInfo = null;
    if (!this.selected) return null;
    const kind = this.selected.kind, id = this.selected.id;
    const origin = kind === 'structure' ? this.structs.get(id).S.eventId : this.routeViews.get(id).route && this.routeViews.get(id).route.eventId;
    if (kind === 'structure') this.placeSelectionBox();
    const e = this.sim.events[origin - 1];
    if (!e) return { kind, id, origin, causes: [], answers: [] };
    const from = kind === 'structure' ? this.selBox.position.clone() : this.routeViews.get(id).mid.clone();
    const info = { kind, id, origin, causes: e.observed || [], answers: e.triggered || [], center: [from.x, from.y, from.z] };
    const mats = {
      gold: this.transparent('связи происхождения', new THREE.LineBasicMaterial({ color: COLORS.goldHot, transparent: true, opacity: 0.95, toneMapped: false })),
      steel: this.transparent('связи происхождения', new THREE.LineBasicMaterial({ color: COLORS.human, transparent: true, opacity: 0.95, toneMapped: false })),
      answer: this.transparent('связи происхождения', new THREE.LineBasicMaterial({ color: 0x9fe3c4, transparent: true, opacity: 0.5, toneMapped: false })),
    };
    this.linkMats = mats;
    const add = (evId, color, mat, dashed) => {
      const ev = this.sim.events[evId - 1]; if (!ev || !ev.at) return;
      const to = this.eventPosition(ev, new THREE.Vector3());
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, to]), mat);
      line.raycast = () => {}; line.renderOrder = 8; this.linkGroup.add(line);
      const mark = new THREE.Mesh(new THREE.OctahedronGeometry(0.9, 0), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
      mark.position.copy(to); mark.raycast = () => {}; mark.userData.own = true; this.linkGroup.add(mark);
    };
    for (const c of info.causes) add(c, this.sim.events[c - 1].system === 'PATH' ? COLORS.goldHot : COLORS.human, this.sim.events[c - 1].system === 'PATH' ? mats.gold : mats.steel, false);
    for (const a of info.answers) add(a, 0x9fe3c4, mats.answer, true);
    this.selInfo = info;
    return info;
  }

  // ── подписи высказываний в мире: видно, как Tracery разворачивает правило в постройку ──
  // Плашка над местом события: кто говорит и по какому правилу; на средней строке символы правила
  // один за другим разворачиваются в слова — пока структура растёт; внизу — что из этого вышло.
  // Размер держит угловой: близко плашка мала, из обзора — велика, прочесть можно отовсюду.
  buildAnnouncer() {
    this.announcePool = [];
    const W = 1408, H = 300;
    for (let i = 0; i < 4; i++) {
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const mat = this.transparent('подписи высказываний', new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false }));
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 4.4 * H / W), mat);
      mesh.renderOrder = 9; mesh.visible = false; mesh.raycast = () => {};
      this.g.fx.add(mesh);
      this.announcePool.push({ mesh, mat, canvas, ctx: canvas.getContext('2d'), tex, life: 0, total: 1, t: 0, key: '' });
    }
  }
  // card = { title, tokens: [{ sym, text } | { text }], note, color, dur }; at — точка события (мировая).
  announce(card, at) {
    if (!this.announcePool) this.buildAnnouncer();
    const slot = this.announcePool.find((s) => s.life <= 0) || this.announcePool[0];
    slot.card = card; slot.t = 0; slot.key = ''; slot.life = slot.total = 3.6;
    slot.baseY = Math.min(this.H * CELL - 2, at.y + 3.2);
    slot.mesh.position.set(at.x, slot.baseY, at.z);
    slot.mesh.scale.setScalar(1);
    slot.mesh.visible = true;
  }
  drawAnnounce(slot) {
    const { ctx, canvas } = slot, w = canvas.width, h = canvas.height, c = slot.card;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(9,12,17,0.86)';
    ctx.beginPath(); ctx.roundRect(6, 6, w - 12, h - 12, 18); ctx.fill();
    ctx.strokeStyle = c.color; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.roundRect(6, 6, w - 12, h - 12, 18); ctx.stroke();
    ctx.fillStyle = c.color;
    ctx.beginPath(); ctx.arc(50, 58, 14, 0, Math.PI * 2); ctx.fill();
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    // строка 1 — кто и по какому правилу
    ctx.font = '500 40px Geologica, Arial, sans-serif';
    ctx.fillText(c.title, 84, 58, w - 150);
    // строка 2 — разворачивание: #символ# один за другим становится словом
    ctx.font = '500 62px "JetBrains Mono", Consolas, monospace';
    const syms = c.tokens.filter((t) => t.sym).length;
    const done = syms ? Math.floor(Math.min(1, Math.max(0, (slot.t / c.dur - 0.2) / 0.8)) * (syms + 1)) : 1;   // сколько символов уже развернулось
    let x = 56, index = 0;
    for (const t of c.tokens) {
      const from = t.sym ? '#' + t.sym + '#' : t.text, to = t.text;
      const wf = ctx.measureText(from).width, cw = Math.max(wf, ctx.measureText(to).width) + (t.sym ? 46 : 0);
      const state = !t.sym ? 2 : index < done ? 2 : index === done ? 1 : 0;
      index++;
      ctx.fillStyle = state === 2 ? '#f4f6f8' : state === 1 ? '#ffd58a' : 'rgba(244,246,248,0.4)';
      if (state === 2) ctx.fillText(to, x, 162, cw);
      else ctx.fillText(state === 1 ? from + '→' : from, x, 162, cw);
      x += cw;
    }
    // строка 3 — последствие
    if (slot.t >= c.dur) {
      ctx.font = '400 40px Geologica, Arial, sans-serif';
      ctx.fillStyle = '#c3ccd5';
      ctx.fillText(c.note, 56, 252, w - 120);
    }
    slot.tex.needsUpdate = true;
  }
  updateAnnouncer(dt) {
    if (!this.announcePool) return;
    const cam = this.sceneEl.camera;
    if (!cam) return;
    cam.getWorldPosition(tmpV);
    for (const s of this.announcePool) {
      if (s.life <= 0) { s.mesh.visible = false; continue; }
      s.life -= dt; s.t += dt;
      s.mat.opacity = Math.min(1, s.t / 0.12, s.life / 0.6);   // появление и гашение — плавные
      const d = s.mesh.position.distanceTo(tmpV), k = Math.max(0.42, Math.min(4.5, d / 11));
      s.mesh.scale.setScalar(k);
      s.mesh.position.y = s.baseY + k * 1.9;   // над точкой события; издалека — над миром, как этикетка, не закрывая его
      cam.getWorldQuaternion(s.mesh.quaternion);   // всегда лицом к глазам
      const c = s.card, syms = c.tokens.filter((t) => t.sym).length;
      const step = syms ? Math.floor(Math.min(1, Math.max(0, (s.t / c.dur - 0.2) / 0.8)) * (syms + 1)) : 1;
      const key = step + '|' + (s.t >= c.dur);
      if (key !== s.key) { s.key = key; this.drawAnnounce(s); }
    }
  }
  pathCells() {
    const out = [], cells = this.sim.world.cells;
    for (let i = 0; i < cells.length; i++) if (cells[i] === PATH) out.push(i);
    return out;
  }
  sync(fromId = this.seenEvent + 1, { effects = true } = {}) {
    const sim = this.sim, evs = sim.events, world = sim.world;
    const rebuild = new Set();
    let warmDirty = false;
    for (let id = fromId; id <= evs.length; id++) {
      const e = evs[id - 1];
      if (e.kind === 'erode') { if (e.target) rebuild.add(e.target.id); }
      else if (e.status === 'applied') {
        const t = e.target;
        const ids = !t ? [] : Array.isArray(t) ? t.map((x) => x.id) : t.kind === 'structure' ? [t.id] : [];
        for (const sid of ids) rebuild.add(sid);
        if (e.structures) for (const sid of e.structures) rebuild.add(sid);
      }
      if (e.system === 'PATH' && (e.effect.added || e.effect.removed)) warmDirty = true;
      if (effects && e.cycle >= sim.cycle - 1) this.effectsFor(e);
    }
    const first = fromId;
    this.seenEvent = evs.length;
    for (const [id, v] of this.structs) if (!world.structures.has(id)) this.removeStructure(id);
    for (const S of world.structures.values()) {
      const v = this.structs.get(S.id);
      if (!v) this.addStructure(S, S.eventId >= first);
      else if (rebuild.has(S.id)) this.refreshStructure(v);
    }
    for (const [id, v] of this.routeViews) if (!sim.path.routes.has(id)) this.fadeRoute(id);
    for (const r of sim.path.routes.values()) if (!this.routeViews.has(r.id)) this.addRoute(r, r.eventId >= first);
    if (warmDirty || first === 1) this.field.setWarm(this.pathCells());
    this.volumesDirty = true;
    this.updateLattice();
    this.rebuildWalkable();
  }
  // след события в мире: пыль и вспышка объёмного поля
  effectsFor(e) {
    const added = e.effect.added, removed = e.effect.removed;
    if (!added && !removed) return;
    const at = this.eventPosition(e, new THREE.Vector3());
    if (e.at) this.field.flash(e.at[0], e.at[1], e.at[2], 2 + Math.sqrt(added + removed) / 5, 215);
    if (e.kind === 'erode') { this.emitBurst(at, { count: 7, color: COLORS.dust, speed: 1.6, up: 0.3, size: 2.6, life: 2.4, gravity: -2.2, spread: 3 }); return; }
    if (e.kind === 'fade') { this.emitBurst(at, { count: 6, color: COLORS.goldHot, speed: 1.2, up: -0.4, size: 1.2, life: 1.6, gravity: -1.6, spread: 4 }); return; }
    if (e.system === 'PATH') {
      if (removed) this.emitBurst(at, { count: 14, color: COLORS.dust, speed: 4, up: 2.5, size: 1.8, life: 1.2, gravity: -6, spread: 1.5 });
      if (removed) this.emitBurst(at, { count: 8, color: COLORS.goldHot, speed: 2.5, up: 2, size: 1.1, life: 1.4, gravity: -3, spread: 1.5 });
      return;
    }
    const n = Math.min(26, 8 + Math.round(Math.sqrt(added || removed) * 1.6));
    if (added) this.emitBurst(at, { count: n, color: e.system === 'HUMAN' ? COLORS.human : COLORS.dust, speed: 3.5, up: 1.4, size: 2.4, life: 1.8, gravity: -2.4, spread: Math.min(7, 1 + Math.sqrt(added) / 3) });
    else this.emitBurst(at, { count: n, color: COLORS.dust, speed: 4.5, up: 3, size: 2.6, life: 2.0, gravity: -4, spread: Math.min(7, 1 + Math.sqrt(removed) / 3) });
  }

  // ── восприятие ──────────────────────────────────────────────────────────────
  setView(mode) {
    this.view = mode;
    const human = mode === 'human', mass = mode === 'mass', path = mode === 'path';
    this.g.structures.visible = !mass;
    this.g.volumes.visible = mass;
    this.g.grid.visible = mass;
    this.g.lattice.visible = path;
    this.g.anchors.visible = path;
    this.g.blocked.visible = path;
    this.applyEnvironment(mode);
    for (const v of this.structs.values()) {
      v.mesh.material = path ? this.matSilhouette : this.matConcrete;
      v.mesh.castShadow = !path;
      v.edges.material = path ? this.matEdgesPath : this.matEdgesHuman;
    }
    for (const rv of this.routeViews.values()) this.styleRoute(rv, mass, path);
    this.matRouteCore.color.setHex(human ? COLORS.gold : 0xffd27a);
    this.volumesDirty = true;
    if (mass) this.updateVolumes();
  }

  // ── выбор ────────────────────────────────────────────────────────────────────
  pick(ndc, camera) {
    this.raycaster.setFromCamera(ndc, camera);
    if (this.view === 'mass') {
      const hits = this.raycaster.intersectObjects(this.g.volumes.children.filter((m) => m.visible), false);
      return hits.length ? { kind: 'region', r: hits[0].object.userData.r, point: hits[0].point } : null;
    }
    const targets = [];
    for (const v of this.structs.values()) targets.push(v.mesh);
    if (this.view !== 'mass') for (const rv of this.routeViews.values()) if (rv.route) targets.push(rv.deck);
    const hits = this.raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const u = hits[0].object.userData;
    return { kind: u.kind, id: u.id, point: hits[0].point };
  }
  groundHit(ndc, camera) {
    this.raycaster.setFromCamera(ndc, camera);
    const p = this.raycaster.ray.intersectPlane(this.plane, new THREE.Vector3());
    if (!p) return null;
    const v = this.toVoxel(p);
    const x = Math.floor(v.x), z = Math.floor(v.z);
    if (x < 0 || z < 0 || x >= this.W || z >= this.D) return null;
    return { x: x + 0.5, z: z + 0.5, point: p };
  }
  centerOf(sel, out = new THREE.Vector3()) {
    if (sel.kind === 'structure') { const v = this.structs.get(sel.id); return v ? this.placeSelectionBox() || this.selBox.position.clone() : out.set(0, 0, 0); }
    const rv = this.routeViews.get(sel.id); return rv ? out.copy(rv.mid) : out.set(0, 0, 0);
  }

  // ── кадр ─────────────────────────────────────────────────────────────────────
  // Темп анимаций равен темпу времени опыта. При ×4/×16 такт (1 с / 0,25 с) короче роста постройки
  // (2,4 с) и угасания (0,55 с): новая постройка вставала внутри ещё не выросшей или ещё не рассыпавшейся,
  // надстройка висла над не успевшим вырасти основанием. Длительности делятся на темп, но не короче
  // 0,12 с: рост ещё виден кадром. Выше 16× не укорачиваем (отладочные скорости).
  setSpeed(speed) { this.pace = Math.max(1, Math.min(16, +speed || 1)); }
  update(dt) {
    this.time += dt;
    this.sky.material.uniforms.time.value = this.time;   // ветер в облаках
    const dur = (base, floor = 0.12) => Math.max(floor, base / this.pace);   // при ×1 — как было
    for (const v of this.structs.values()) {
      if (v.dying > 0) {
        v.dying += dt / dur(0.55, 0.08);
        v.mesh.scale.y = v.edges.scale.y = Math.max(0.001, 1 - easeOut(v.dying));
        if (v.dying >= 1) this.disposeStructure(v);
      } else if (v.born >= 0) {
        const k = (this.time - v.born) / dur(v.S.y0 === 1 ? 2.4 : 1.3);
        v.mesh.scale.y = v.edges.scale.y = Math.max(0.001, easeOut(k));
        if (k >= 1) v.born = -1e9;
      }
    }
    for (const [id, rv] of this.routeViews) {
      if (rv.dying > 0) {
        rv.dying += dt / dur(1.6);
        const k = 1 - easeOut(rv.dying);
        rv.glow.material.opacity = (rv.dull ? 0 : GLOW) * k;
        for (const m of rv.fading) m.opacity = k;
        if (rv.dying >= 1) { this.disposeRoute(rv); this.routeViews.delete(id); }
      } else if (rv.born >= 0) {
        // дорожка раскрывается от начала к концу: настил, поручни, борт, свечение и ось — одной границей
        const k = easeOut((this.time - rv.born) / dur(Math.min(2.6, 0.5 + rv.deckPts.length * 0.16)));
        [rv.deck, rv.rails, rv.curbs, rv.glow, rv.core].forEach((m, i) => m.geometry.setDrawRange(0, Math.floor(rv.totals[i] * k)));
        rv.glow.material.opacity = (rv.dull ? 0 : GLOW) * k;
        if (k >= 1) rv.born = -1e9;
      } else if (this.view === 'path') {
        rv.glow.material.opacity = rv.route && rv.route.blocked.length ? GLOW + 0.12 * Math.sin(this.time * 6) : GLOW;
      } else if (!rv.dull) rv.glow.material.opacity = GLOW;
    }
    if (this.volumesDirty) { this.updateVolumes(); this.volumesDirty = false; }
    let flashing = false;
    for (const v of this.volumes) if (v.flash > 0) { v.flash = Math.max(0, v.flash - dt / 1.4); flashing = true; }
    if (flashing && this.view === 'mass') this.updateVolumes();
    for (const a of this.anchorViews) { a.halo.rotation.y = this.time * 0.6; a.core.rotation.y = this.time * 0.6; a.halo.scale.setScalar(1 + 0.08 * Math.sin(this.time * 2 + a.n)); }
    if (this.selBox.visible) this.selBox.material.opacity = 0.75 + 0.22 * Math.sin(this.time * 4);
    this.field.decay(Math.pow(0.972, dt * 60));
    this.field.upload();
    this.updateAnnouncer(dt);
    this.updateParticles(Math.min(dt, 0.05));
  }

  // после смены мира: всё снести и нарисовать заново без анимаций
  rebuildAll() {
    for (const v of this.structs.values()) this.disposeStructure(v);
    this.structs.clear();
    for (const rv of this.routeViews.values()) this.disposeRoute(rv);
    this.routeViews.clear();
    this.pCount = 0; this.pGeo.setDrawRange(0, 0);
    this.select(null);
    this.seenEvent = 0;
    this.walkStamp = '';   // другой мир: номера маршрутов начинаются заново, штамп набора не годится
    this.sync(1);
    this.setView(this.view);
  }

  stats() {
    return {
      view: this.view, structures: this.structs.size, routes: this.routeViews.size, particles: this.pCount,
      simStructures: this.sim.world.structures.size, simRoutes: this.sim.path.routes.size, seenEvent: this.seenEvent, events: this.sim.events.length,
    };
  }
  transparencyInventory() { return this.transp.map((t) => t.owner); }
}
