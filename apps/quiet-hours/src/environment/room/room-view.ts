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
  RGBAFormat,
  Scene,
  SphereGeometry,
  SpotLight,
  Sprite,
  SpriteMaterial,
  Texture,
  UnsignedByteType,
  Vector3,
} from '@iwsdk/core';
import type { BufferGeometry, Material, Object3D } from '@iwsdk/core';
import type { SharedControl } from '../../simulation/types.js';
import { ROOM, ROOM_ORIGIN_SCENE, toScene } from '../room-layout.js';
import { buildArchitecture } from './architecture.js';
import { buildFurniture } from './furniture.js';
import { buildFixtures } from './fixtures.js';
import {
  SKY_INTENSITY_DAY,
  SKY_INTENSITY_DUSK,
  glareIntensity,
  glareTextureData,
  lampOutput,
} from './lighting.js';
import { createMaterials } from './materials.js';
import type { QualityPreset, RoomTextures } from './materials.js';

export type { RoomTextures, QualityPreset } from './materials.js';
export { ROOM_TEXTURE_IDS } from './materials.js';
export { ROOM_MODEL_IDS } from './fixtures.js';
export {
  ROOM_SKY_HDRI_ID,
  ROOM_SKY_ROTATION_Y,
  SKY_INTENSITY_DAY,
  SKY_INTENSITY_DUSK,
} from './lighting.js';
/** Pooled native scene-space lights, parented to root. Position via toScene(). */
export type LocalLight = PointLight;
export interface RoomView {
  root: Group;
  setQuality(preset: QualityPreset): void;
  setControl(target: SharedControl, value: number): void;
  setDaylight(value: number): void;
  setCamera(camera: PerspectiveCamera): void;
  localLights: LocalLight[];
  setVeil(active: boolean): void;
  update(dt: number, time: number): void;
  interactionMeshes: Record<string, Object3D>;
  dispose(): void;
}

const CONTROL_KEYS: SharedControl[] = ['ceiling_light', 'curtain', 'window', 'door', 'laptop_lid', 'laptop_screen'];

/**
 * Requires the twelve ROOM_TEXTURE_IDS, five critical ROOM_MODEL_IDS and the
 * `ROOM_SKY_HDRI_ID` HDR texture. The root carries ROOM_ORIGIN_SCENE; all
 * children use local toScene coordinates. `sky` becomes the scene background
 * (visible only through the openings); `camera` drives the lamp glare
 * billboard and can be attached later via `setCamera`.
 */
export function createRoomView(options: {
  quality: QualityPreset;
  textures: RoomTextures;
  sky?: Texture;
  camera?: PerspectiveCamera;
}): RoomView {
  const root = new Group(); root.name = 'room'; root.position.set(ROOM_ORIGIN_SCENE.x, ROOM_ORIGIN_SCENE.y, ROOM_ORIGIN_SCENE.z);
  const materials = createMaterials(options.textures);
  const architecture = buildArchitecture(materials), fixtures = buildFixtures(materials);
  root.add(architecture.root, buildFurniture(materials), fixtures.root);
  architecture.curtain.add(fixtures.detail);
  // Approximately 3200 K source chromaticity; intensities come from lampOutput.
  const ceiling = new SpotLight(0xffb87c, 0, 6, 1.5, 1, 2);
  ceiling.name = 'room-ceiling-light';
  const p = toScene({ x: ROOM.ceilingLamp.x, y: ROOM.ceilingLamp.y - 0.13, z: ROOM.ceilingLamp.z });
  ceiling.position.set(p.x, p.y, p.z);
  ceiling.target.position.set(p.x, 0, p.z);
  ceiling.shadow.camera.near = 0.1; ceiling.shadow.camera.far = 6;
  ceiling.shadow.bias = -0.00015; ceiling.shadow.normalBias = 0.012; ceiling.shadow.radius = 4;
  ceiling.shadow.camera.updateProjectionMatrix();
  root.add(ceiling, ceiling.target);
  const daylight = new DirectionalLight(0xf5f8ff, 5);
  daylight.name = 'room-window-daylight';
  const windowCenterX = (ROOM.window.openingX[0] + ROOM.window.openingX[1]) / 2;
  const windowCenterY = (ROOM.window.openingY[0] + ROOM.window.openingY[1]) / 2;
  daylight.position.set(windowCenterX, windowCenterY + 0.3, -ROOM.interior.depth - 0.5);
  daylight.target.position.set(windowCenterX, 0.85, -0.7);
  daylight.shadow.camera.left = -1.7; daylight.shadow.camera.right = 1.7;
  daylight.shadow.camera.top = 2; daylight.shadow.camera.bottom = -2;
  daylight.shadow.camera.near = 0.1; daylight.shadow.camera.far = 7;
  daylight.shadow.bias = -0.00008; daylight.shadow.normalBias = 0.006; daylight.shadow.radius = 4;
  daylight.shadow.camera.updateProjectionMatrix();
  root.add(daylight, daylight.target);
  // Sky colour lights upward faces; the warm ground term is what lifts the ceiling.
  const fill = new HemisphereLight(0xf0eeea, 0xd8c9b4, 1); fill.name = 'room-diffuse-bounce'; root.add(fill);
  const corridorLight = new PointLight(0xe4d6ba, 0.25, 2.8, 2);
  corridorLight.name = 'room-corridor-light'; corridorLight.position.set(1.04, 1.8, 0.7); root.add(corridorLight);
  const localLights = [new PointLight(0xc5ddda, 0, 1.5, 2), new PointLight(0xc6cadf, 0, 1.5, 2)];
  for (let i = 0; i < localLights.length; i++) { localLights[i].name = `room-local-light-${i}`; root.add(localLights[i]); }
  // Additive camera-facing glare at the bulb; opacity/scale come from glareIntensity.
  const glareData = glareTextureData();
  const glareTexture = new DataTexture(glareData.data, glareData.size, glareData.size, RGBAFormat, UnsignedByteType);
  glareTexture.needsUpdate = true;
  const glareMaterial = new SpriteMaterial({ map: glareTexture, transparent: true, opacity: 0, depthWrite: false, blending: AdditiveBlending, toneMapped: false });
  const glare = new Sprite(glareMaterial); glare.name = 'room-lamp-glare';
  const bulbScene = toScene({ x: ROOM.ceilingLamp.x, y: ROOM.ceilingLamp.y - 0.075, z: ROOM.ceilingLamp.z });
  glare.position.set(bulbScene.x, bulbScene.y, bulbScene.z);
  glare.renderOrder = 999; glare.visible = false; root.add(glare);
  const bulbWorld = new Vector3(bulbScene.x + ROOM_ORIGIN_SCENE.x, bulbScene.y, bulbScene.z + ROOM_ORIGIN_SCENE.z);
  const cameraWorld = new Vector3();
  const veilMaterial = new MeshBasicMaterial({ color: 0x373b3c, side: BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false });
  const veil = new Mesh(new SphereGeometry(12, 12, 8), veilMaterial); veil.name = 'room-safety-veil'; veil.position.set(1.15, 1.3, -1.6); veil.renderOrder = 1000; veil.visible = false; root.add(veil);
  const targets: Record<SharedControl, number> = { ceiling_light: 0.7, curtain: 0.85, window: 0.2, door: 0, laptop_lid: 0.85, laptop_screen: 0.35 };
  const values = { ...targets }, starts = { ...targets };
  const elapsed: Record<SharedControl, number> = { ceiling_light: 1, curtain: 1, window: 1, door: 1, laptop_lid: 1, laptop_screen: 1 };
  let camera = options.camera ?? null;
  let day = 1, dayTarget = 1, dayStart = 1, dayElapsed = 1, veilTarget = 0, disposed = false;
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
  }
  function update(dt: number, _time: number): void {
    if (disposed) return;
    const step = Math.max(0, Math.min(dt, 1));
    dayElapsed = Math.min(1, dayElapsed + step);
    day = dayStart + (dayTarget - dayStart) * dayElapsed * dayElapsed * (3 - 2 * dayElapsed);
    for (const target of CONTROL_KEYS) {
      elapsed[target] = Math.min(1, elapsed[target] + step);
      const progress = elapsed[target] * elapsed[target] * (3 - 2 * elapsed[target]);
      values[target] = starts[target] + (targets[target] - starts[target]) * progress;
    }
    architecture.door.rotation.y = -values.door * Math.PI * 0.56;
    architecture.sash.rotation.y = -values.window * Math.PI * 0.48;
    architecture.curtain.scale.x = 1 - values.curtain * 0.88;
    fixtures.lid.rotation.x = -values.laptop_lid * ROOM.laptop.openAngle;
    materials.screen.emissiveIntensity = values.laptop_screen * 0.8;
    const lamp = lampOutput(values.ceiling_light);
    materials.bulb.emissiveIntensity = lamp.emissive;
    ceiling.intensity = lamp.light;
    const aperture = values.window * values.curtain;
    const dayThroughWindow = day * aperture;
    daylight.intensity = dayThroughWindow * 5 + (1 - day) * aperture * 0.03;
    // Exactly one shadow map is active: daylight owns it whenever the window
    // is the stronger source, otherwise the lamp does.
    const daylightShadows = dayThroughWindow > values.ceiling_light && dayThroughWindow > 0;
    daylight.castShadow = daylightShadows;
    ceiling.castShadow = !daylightShadows && values.ceiling_light > 0;
    fill.intensity = lamp.ambient + dayThroughWindow * 1.9;
    if (options.sky) {
      if (!scene) scene = findScene();
      if (scene && scene.background !== options.sky) {
        options.sky.mapping = EquirectangularReflectionMapping;
        scene.background = options.sky;
      }
      if (scene?.background instanceof Texture) {
        scene.backgroundIntensity = SKY_INTENSITY_DUSK + (SKY_INTENSITY_DAY - SKY_INTENSITY_DUSK) * day;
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
    interactionMeshes: { ...architecture.interactions, ...fixtures.interactions },
    setControl(target, value) {
      const next = Math.max(0, Math.min(1, value));
      if (next === targets[target]) return;
      starts[target] = values[target]; elapsed[target] = 0; targets[target] = next;
    },
    setDaylight(value) {
      const next = Math.max(0, Math.min(1, value));
      if (next === dayTarget) return;
      dayStart = day; dayElapsed = 0; dayTarget = next;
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
      ceiling.dispose(); daylight.dispose(); corridorLight.dispose();
      for (const light of localLights) light.dispose();
      glareMaterial.dispose(); glareTexture.dispose(); root.removeFromParent();
    },
  };
}
