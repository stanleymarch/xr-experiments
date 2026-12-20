import {
  AdditiveBlending,
  BackSide,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  Group,
  HemisphereLight,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PointLight,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  SphereGeometry,
  SpotLight,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Texture,
  UnsignedByteType,
  Vector3,
} from '@iwsdk/core';
import type { BufferGeometry, Material, Object3D, WebGLRenderer } from '@iwsdk/core';
import type { SharedControl, Vec3 } from '../../simulation/types.js';
import { ROOM, ROOM_ORIGIN_SCENE, storagePose, toScene } from '../room-layout.js';
import { buildArchitecture } from './architecture.js';
import { buildFurniture } from './furniture.js';
import { ROCKER_TILT, buildFixtures } from './fixtures.js';
import {
  INDIRECT,
  INDIRECT_CONTROLS,
  LAMP_COLOR,
  SKY_INTENSITY,
  corridorLight,
  ceilingPool,
  glareIntensity,
  glareTextureData,
  indirectLevels,
  lampOn,
  lampOutput,
  lampPoolData,
  windowLight,
} from './lighting.js';
import { RoomIndirect } from './indirect.js';
import type { IndirectSource } from './indirect.js';
import { createMaterials } from './materials.js';
import type { QualityPreset, RoomTextures } from './materials.js';

export type { RoomTextures, QualityPreset } from './materials.js';
export { ROOM_TEXTURE_IDS } from './materials.js';
export { ROOM_MODEL_IDS } from './fixtures.js';
export {
  ROOM_IBL,
  ROOM_SKY_ID,
  ROOM_SKY_ROTATION_Y,
  SKY_INTENSITY,
  roomIbl,
  roomIblIntensity,
} from './lighting.js';
/** Pooled native scene-space lights, parented to root. Position via toScene(). */
export type LocalLight = PointLight;
export interface RoomView {
  root: Group;
  setQuality(preset: QualityPreset): void;
  setControl(target: SharedControl, value: number): void;
  setCamera(camera: PerspectiveCamera): void;
  localLights: LocalLight[];
  setVeil(active: boolean): void;
  update(dt: number, time: number): void;
  /** True while the baked irradiance volume stands in for the analytic hemisphere fill. */
  readonly indirect: boolean;
  /** Probes in the baked volume and the seconds the last bake took. */
  readonly probeCount: number;
  readonly lastBakeSeconds: number;
  /** The lamp's shared control as it stands this frame (0..1): a second's fade behind the switch, so the room's bounced light can follow it. */
  readonly lampControl: number;
  /** Soft goods that bounce light and live outside the root: the next bake copies them. */
  setIndirectExtras(roots: () => readonly Object3D[]): void;
  /** Switches the baked bounce on or off: flat sessions bake, an immersive session keeps the analytic fill. */
  setIndirectEnabled(on: boolean): void;
  /** Re-bakes the room's bounce from its current state. */
  bakeIndirect(): void;
  /** Runs after every bake: image-based light and status follow the settled room. */
  onIndirectSettle(listener: () => void): void;
  interactionMeshes: Record<string, Object3D>;
  /** The ladder's rails and rungs as parentless meshes in root-local coordinates: the interaction layer gives each its own grab hold. */
  climbMeshes: Mesh[];
  dispose(): void;
}

const CONTROL_KEYS: SharedControl[] = ['ceiling_light', 'curtain', 'window', 'door', 'laptop_lid', 'laptop_screen', 'wardrobe', 'drawer_a', 'drawer_b'];

/** Controls that move a part which casts into the shadow map; a level change alone does not. */
const CASTING_MOVES: SharedControl[] = ['door', 'laptop_lid', 'wardrobe', 'drawer_a', 'drawer_b'];

/**
 * Requires the twelve ROOM_TEXTURE_IDS, five ROOM_MODEL_IDS and the
 * `ROOM_SKY_ID` sRGB panorama. The root carries ROOM_ORIGIN_SCENE; all
 * children use local toScene coordinates. `sky` becomes the scene background
 * (visible only through the openings); `camera` drives the lamp glare
 * billboard and can be attached later via `setCamera`.
 */
export function createRoomView(options: {
  quality: QualityPreset;
  textures: RoomTextures;
  sky?: Texture;
  renderer?: WebGLRenderer;
  camera?: PerspectiveCamera;
}): RoomView {
  const root = new Group(); root.name = 'room'; root.position.set(ROOM_ORIGIN_SCENE.x, ROOM_ORIGIN_SCENE.y, ROOM_ORIGIN_SCENE.z);
  const materials = createMaterials(options.textures);
  const architecture = buildArchitecture(materials), fixtures = buildFixtures(materials), furniture = buildFurniture(materials);
  root.add(architecture.root, furniture.root, fixtures.root);
  architecture.curtain.add(fixtures.detail);
  // Approximately 3500 K source chromaticity; intensities come from lampOutput.
  const ceiling = new SpotLight(LAMP_COLOR, 0, 6, 1.5, 1, 2);
  ceiling.name = 'room-ceiling-light';
  const p = toScene({ x: ROOM.ceilingLamp.x, y: ROOM.ceilingLamp.y - 0.13, z: ROOM.ceilingLamp.z });
  ceiling.position.set(p.x, p.y, p.z);
  ceiling.target.position.set(p.x, 0, p.z);
  ceiling.shadow.camera.near = 0.1; ceiling.shadow.camera.far = 6;
  ceiling.shadow.bias = -0.00015; ceiling.shadow.normalBias = 0.012; ceiling.shadow.radius = 4;
  ceiling.shadow.camera.updateProjectionMatrix();
  root.add(ceiling, ceiling.target);
  // The overcast evening sky pours in from above the opening, steeply, so its patch lies on the
  // far bed and the floor by the window as in the room, not along the aisle toward the door.
  const SKY_ELEVATION = 55 * Math.PI / 180;
  const daylight = new DirectionalLight(0xf5f8ff, 0);
  daylight.name = 'room-window-daylight';
  const windowCenterX = (ROOM.window.openingX[0] + ROOM.window.openingX[1]) / 2;
  const windowCenterY = (ROOM.window.openingY[0] + ROOM.window.openingY[1]) / 2;
  // The light's line: through the window's centre, two metres outside it and two metres in.
  const skyY = 2 * Math.sin(SKY_ELEVATION), skyZ = 2 * Math.cos(SKY_ELEVATION);
  daylight.position.set(windowCenterX, windowCenterY + skyY, -ROOM.interior.depth - skyZ);
  daylight.target.position.set(windowCenterX, windowCenterY - skyY, -ROOM.interior.depth + skyZ);
  // The shadow camera spans the room and the corridor shell across the light's own axes, so
  // nothing the sky could light stands outside it, unshadowed.
  daylight.shadow.camera.left = -1.7; daylight.shadow.camera.right = 1.7;
  daylight.shadow.camera.top = 3.5; daylight.shadow.camera.bottom = -1.2;
  daylight.shadow.camera.near = 1; daylight.shadow.camera.far = 7;
  daylight.shadow.bias = -0.00008; daylight.shadow.normalBias = 0.006; daylight.shadow.radius = 4;
  daylight.shadow.camera.updateProjectionMatrix();
  root.add(daylight, daylight.target);
  // The room is static between control changes: a shadow map is re-rendered only while a part
  // that casts moves or the caster changes, never every frame.
  ceiling.shadow.autoUpdate = false; daylight.shadow.autoUpdate = false;
  // Sky colour lights upward faces; the warm ground term is what lifts the ceiling.
  const fill = new HemisphereLight(0xf0eeea, 0xd8c9b4, 1); fill.name = 'room-diffuse-bounce'; root.add(fill);
  // The corridor's lamp behind the door: its light reaches the room only through the open leaf.
  const corridor = new PointLight(0xe4d6ba, 0, 2.8, 2);
  corridor.name = 'room-corridor-light'; corridor.position.set(1.04, 1.8, 0.7); root.add(corridor);
  // Inhabitants' emitters, pooled: a body's light reaches across a bed, not just its own surface.
  const localLights = [new PointLight(0xc5ddda, 0, 3.2, 2), new PointLight(0xc6cadf, 0, 3.2, 2)];
  for (let i = 0; i < localLights.length; i++) { localLights[i].name = `room-local-light-${i}`; root.add(localLights[i]); }
  // Additive camera-facing glare at the bulb; opacity/scale come from glareIntensity.
  const glareData = glareTextureData();
  const glareTexture = new DataTexture(glareData.data, glareData.size, glareData.size, RGBAFormat, UnsignedByteType);
  glareTexture.needsUpdate = true;
  const glareMaterial = new SpriteMaterial({ map: glareTexture, transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending, toneMapped: false });
  const glare = new Sprite(glareMaterial); glare.name = 'room-lamp-glare';
  const bulbScene = toScene({ x: ROOM.ceilingLamp.x, y: ROOM.ceilingLamp.y - 0.075, z: ROOM.ceilingLamp.z });
  glare.position.set(bulbScene.x, bulbScene.y, bulbScene.z);
  // The bulb's own light pooling on the ceiling: an additive decal under the cage, no extra light.
  const poolData = lampPoolData();
  const poolTexture = new DataTexture(poolData.data, poolData.size, poolData.size, RGBAFormat, UnsignedByteType);
  poolTexture.colorSpace = SRGBColorSpace; poolTexture.needsUpdate = true;
  const poolMaterial = new MeshBasicMaterial({ map: poolTexture, transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending, toneMapped: false });
  const pool = new Mesh(new PlaneGeometry(INDIRECT.poolSize, INDIRECT.poolSize), poolMaterial);
  pool.name = 'room-ceiling-pool'; pool.position.set(p.x, ROOM.ceilingLamp.y - 0.004, p.z); pool.rotation.x = Math.PI / 2;
  root.add(pool);
  // Bounced light: one irradiance volume, re-baked from a stand-in of the room (see indirect.ts).
  const indirect = new RoomIndirect({
    mount: root, center: toScene(INDIRECT.center), door: architecture.door,
    // The leaf is proxied on its own pivot; the sash and the curtain are too thin to bounce.
    skip: [architecture.door, architecture.sash, architecture.curtain],
  });
  let indirectExtras: () => readonly Object3D[] = () => [];
  let indirectPending = false, indirectQuiet = 0, indirectSince = Infinity, indirectSeconds = 0, shadowDirty = true;
  let indirectWanted = true, quality: QualityPreset = options.quality;
  const settleListeners: (() => void)[] = [];
  const at = (object: Object3D): Vec3 => ({ x: object.position.x, y: object.position.y, z: object.position.z });
  const indirectSources = (): IndirectSource[] => {
    const levels = indirectLevels(values.ceiling_light, values.window * values.curtain);
    const sources: IndirectSource[] = [
      { kind: 'spot', color: LAMP_COLOR, intensity: levels.lamp, position: at(ceiling), target: at(ceiling.target), angle: ceiling.angle, penumbra: ceiling.penumbra, decay: ceiling.decay, distance: ceiling.distance },
      // A source half a metre under the ceiling gives the same soft pool the decal draws.
      { kind: 'spot', color: LAMP_COLOR, intensity: levels.ceiling, position: { x: p.x, y: ROOM.ceilingLamp.y - 0.5, z: p.z }, target: { x: p.x, y: ROOM.ceilingLamp.y + 1, z: p.z }, angle: 1.2, penumbra: 1, decay: 2 },
    ];
    if (levels.daylight > 0) sources.push({ kind: 'directional', color: daylight.color.getHex(), intensity: levels.daylight, position: at(daylight), target: at(daylight.target) });
    return sources;
  };
  /** Applies the settled room: a bake when the baked bounce is on, then everything that follows it. */
  function bakeIndirect(): void {
    if (disposed) return;
    indirectPending = false; indirectQuiet = 0; indirectSince = 0;
    if (options.renderer && indirect.enabled) {
      indirectSeconds = indirect.bake(options.renderer, indirectSources(), architecture.door.rotation.y, indirectExtras());
      shadowDirty = true;
    }
    lampSettled = true;
    for (const listener of settleListeners) listener();
  }
  function syncIndirect(): void {
    const next = indirectWanted && Boolean(options.renderer) && quality === 'high';
    if (next === indirect.enabled) return;
    indirect.setEnabled(next);
    shadowDirty = true;
    // A room that comes back to the baked bounce is baked at once, never lit by a stale volume.
    if (next) bakeIndirect();
  }
  glare.renderOrder = 999; glare.visible = false; root.add(glare);
  const bulbWorld = new Vector3(bulbScene.x + ROOM_ORIGIN_SCENE.x, bulbScene.y, bulbScene.z + ROOM_ORIGIN_SCENE.z);
  const cameraWorld = new Vector3();
  const veilMaterial = new MeshBasicMaterial({ color: 0x373b3c, side: BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false });
  const veil = new Mesh(new SphereGeometry(12, 12, 8), veilMaterial); veil.name = 'room-safety-veil'; veil.position.set(1.15, 1.3, -1.6); veil.renderOrder = 1000; veil.visible = false; root.add(veil);
  const targets: Record<SharedControl, number> = { ceiling_light: 0.7, curtain: 0.85, window: 0.2, door: 0, laptop_lid: 0.85, laptop_screen: 0.35, wardrobe: 0, drawer_a: 0, drawer_b: 0 };
  const values = { ...targets }, starts = { ...targets };
  const elapsed: Record<SharedControl, number> = { ceiling_light: 1, curtain: 1, window: 1, door: 1, laptop_lid: 1, laptop_screen: 1, wardrobe: 1, drawer_a: 1, drawer_b: 1 };
  let camera = options.camera ?? null;
  let veilTarget = 0, disposed = false;
  /** False from a change of the lamp until the room is baked again: meanwhile the baked volume is out and the fill carries the lamp's bounce. */
  let lampSettled = true;
  // Object3D has no scene accessor: find the owning scene by walking up once parented.
  let scene: Scene | null = null;
  const findScene = (): Scene | null => {
    let node: Object3D | null = root.parent;
    while (node && !(node as Scene).isScene) node = node.parent;
    return node as Scene | null;
  };
  function setQuality(preset: QualityPreset): void {
    const size = preset === 'low' ? 512 : 1024;
    for (const light of [ceiling, daylight]) {
      if (light.shadow.mapSize.x !== size) { light.shadow.map?.dispose(); light.shadow.map = null; light.shadow.mapSize.set(size, size); light.shadow.needsUpdate = true; }
    }
    fixtures.detail.visible = preset === 'high';
    architecture.curtainPanel.geometry = architecture.curtainGeometries[preset];
    quality = preset;
    syncIndirect();
  }
  function update(dt: number, _time: number): void {
    if (disposed) return;
    const step = Math.max(0, Math.min(dt, 1));
    for (const target of CONTROL_KEYS) {
      elapsed[target] = Math.min(1, elapsed[target] + step);
      const progress = elapsed[target] * elapsed[target] * (3 - 2 * elapsed[target]);
      values[target] = starts[target] + (targets[target] - starts[target]) * progress;
    }
    // The swing ends with the leaf's room-side face on the bunk frame; simulation/sensations.ts models that meeting.
    architecture.door.rotation.y = -values.door * ROOM.door.maxSwingRad;
    architecture.sash.rotation.y = -values.window * Math.PI * 0.48;
    architecture.curtain.scale.x = 1 - values.curtain * 0.88;
    fixtures.lid.rotation.x = -values.laptop_lid * ROOM.laptop.openAngle;
    // Shared storage answers like the door: each leaf swings out into the aisle, each drawer runs out toward it.
    const storage = storagePose(values);
    for (const [index, leaf] of furniture.leaves.entries()) leaf.rotation.y = storage.leaves[index];
    for (const [index, drawer] of furniture.drawers.entries()) drawer.position.x = storage.drawers[index];
    materials.screen.emissiveIntensity = values.laptop_screen * 0.8;
    // The rocker has two rests and rocks at the press, for whoever presses it, the visitor's hand
    // or a body beside it; the lamp follows at its own fade.
    fixtures.rocker.rotation.x = lampOn(targets.ceiling_light) ? ROCKER_TILT.on : ROCKER_TILT.off;
    const lamp = lampOutput(values.ceiling_light);
    materials.bulb.emissiveIntensity = lamp.emissive;
    ceiling.intensity = lamp.light;
    const throughWindow = windowLight(values.window * values.curtain);
    daylight.intensity = throughWindow.daylight;
    // Exactly one shadow map is active: the lamp owns it whenever it gives light (from its
    // cut-in up), the sky through the window only in a room without the lamp.
    const daylightShadows = lamp.light === 0 && throughWindow.daylight > 0;
    const lampShadows = !daylightShadows && lamp.light > 0;
    if (daylight.castShadow !== daylightShadows || ceiling.castShadow !== lampShadows) shadowDirty = true;
    daylight.castShadow = daylightShadows;
    ceiling.castShadow = lampShadows;
    // Under the baked bounce of a settled lamp the hemisphere is off. A room without a bake keeps the analytic fill, and so does a room whose lamp is fading: the volume still holds the room the lamp has left, and the fill follows the lamp frame by frame, so nothing of a lamp that is out outlives it.
    fill.intensity = indirect.active && lampSettled ? 0 : lamp.ambient + throughWindow.fill;
    poolMaterial.opacity = ceilingPool(values.ceiling_light);
    corridor.intensity = corridorLight(values.door);
    // The one active caster re-renders its map only while a moving part is in flight.
    const caster = lampShadows ? ceiling : daylightShadows ? daylight : null;
    if (caster && (shadowDirty || CASTING_MOVES.some((key) => elapsed[key] < 1))) caster.shadow.needsUpdate = true;
    shadowDirty = false;
    // Re-bake once the room has been quiet: a fade never costs a bake per frame.
    if (indirectPending) {
      indirectQuiet += step; indirectSince += step;
      if (indirectQuiet >= INDIRECT.settleSeconds && indirectSince >= INDIRECT.minIntervalSeconds) bakeIndirect();
    } else indirectSince += step;
    if (options.sky) {
      if (!scene) scene = findScene();
      if (scene && scene.background !== options.sky) {
        options.sky.mapping = EquirectangularReflectionMapping;
        scene.background = options.sky;
      }
      if (scene?.background instanceof Texture) {
        scene.backgroundIntensity = SKY_INTENSITY;
      }
    }
    if (camera) {
      camera.getWorldPosition(cameraWorld);
      const glareState = glareIntensity(values.ceiling_light, cameraWorld.distanceTo(bulbWorld));
      glareMaterial.opacity = glareState.opacity;
      glare.visible = glareState.opacity > 0.004;
      glare.scale.set(glareState.scale, glareState.scale, 1);
    } else glare.visible = false;
    const delta = veilTarget - veilMaterial.opacity;
    veilMaterial.opacity += Math.sign(delta) * Math.min(Math.abs(delta), step); veil.visible = veilMaterial.opacity > 0;
  }
  setQuality(options.quality); update(0, 0);
  return {
    root, localLights, setQuality, update,
    get indirect() { return indirect.active; },
    get probeCount() { return indirect.probeCount; },
    get lastBakeSeconds() { return indirectSeconds; },
    get lampControl() { return values.ceiling_light; },
    bakeIndirect,
    setIndirectEnabled(on) { if (on === indirectWanted) return; indirectWanted = on; syncIndirect(); },
    setIndirectExtras(roots) { indirectExtras = roots; },
    onIndirectSettle(listener) { settleListeners.push(listener); },
    interactionMeshes: { ...architecture.interactions, ...fixtures.interactions, ...furniture.handles },
    climbMeshes: furniture.ladder,
    setControl(target, value) {
      const next = Math.max(0, Math.min(1, value));
      if (next === targets[target]) return;
      starts[target] = values[target]; elapsed[target] = 0; targets[target] = next;
      if ((INDIRECT_CONTROLS as readonly SharedControl[]).includes(target)) { indirectPending = true; indirectQuiet = 0; }
      // The lamp is the one source whose light changes without a thing in the room moving: its bounce is the fill's until the room is baked again.
      if (target === 'ceiling_light') { lampSettled = false; indirect.hide(); }
    },
    setCamera(next) { camera = next; },
    setVeil(active) { veilTarget = active ? 1 : 0; },
    dispose() {
      if (disposed) return; disposed = true;
      const geometries = new Set<BufferGeometry>(), ownMaterials = new Set<Material>(Object.values(materials));
      geometries.add(architecture.curtainGeometries.low); geometries.add(architecture.curtainGeometries.high);
      root.traverse(object => {
        if (object instanceof Mesh && !object.userData.roomSharedAsset) { geometries.add(object.geometry); if (object.material instanceof MeshBasicMaterial) ownMaterials.add(object.material); }
        if (object instanceof InstancedMesh) object.dispose();
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of ownMaterials) material.dispose();
      ceiling.dispose(); daylight.dispose(); corridor.dispose();
      for (const light of localLights) light.dispose();
      glareMaterial.dispose(); glareTexture.dispose(); root.removeFromParent();
      indirect.dispose(); poolMaterial.dispose(); poolTexture.dispose();
    },
  };
}
