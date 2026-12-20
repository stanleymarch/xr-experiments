import { AssetManager, ContactShadow, DomeTexture, Group, IBLGradient, Texture } from '@iwsdk/core';
import type { Entity, Object3D, World } from '@iwsdk/core';
import { createBedding, createCurtain, createDayClothes } from '../environment/soft-goods/index.js';
import type { BeddingView, CurtainView } from '../environment/soft-goods/index.js';
import { COLLIDERS, toScene } from '../environment/room-layout.js';
import {
  createRoomView, ROOM_MODEL_IDS, ROOM_SKY_ID, ROOM_SKY_ROTATION_Y, ROOM_TEXTURE_IDS, SKY_INTENSITY, roomIbl, roomIblIntensity,
} from '../environment/room/room-view.js';
import type { QualityPreset, RoomTextures, RoomView } from '../environment/room/room-view.js';
import { createInitialState } from '../simulation/state.js';
import type { SharedControl, SharedControls } from '../simulation/types.js';

export type StageQuality = QualityPreset;

export interface Stage {
  readonly room: RoomView;
  /** The baked bounce: whether it lights the room, its probe count, and the bakes so far. */
  readonly indirect: { active: boolean; probes: number; bakes: number; lastMs: number };
  readonly entity: Entity;
  readonly quality: StageQuality;
  setQuality(preset: StageQuality): void;
  /** Baked bounce on (a flat session) or off (an immersive session keeps the analytic fill). */
  setBakedLight(on: boolean): void;
  setControls(controls: SharedControls): void;
  update(dt: number, time: number): void;
  dispose(): void;
}

interface SoftGoods {
  bedding: BeddingView;
  curtain: CurtainView;
  clothes: { root: Object3D; dispose(): void };
  entities: Entity[];
}

/**
 * The SDK's environment reads its sky by `src` once, on a single 30-second attempt of its own. So
 * the sky is not in the scene file: it is added here, once the room's load has put it in the asset
 * cache, and it is named by manifest key. The SDK then finds it cached and can neither fail nor
 * download it a second time, whatever the link did. The image-based light is not that sky: a
 * room-toned `IBLGradient` gives metal something indoor to reflect, and follows the lamp.
 */
function installSkyEnvironment(world: World): (lamp: number, aperture: number, colours: boolean) => void {
  const levelRoot = world.activeLevel.value;
  levelRoot.addComponent(DomeTexture, { src: ROOM_SKY_ID, intensity: SKY_INTENSITY });
  levelRoot.getVectorView(DomeTexture, 'rotation').set([0, ROOM_SKY_ROTATION_Y, 0]);
  const first = roomIbl(0, 0);
  levelRoot.addComponent(IBLGradient, { sky: first.sky, equator: first.equator, ground: first.ground, intensity: first.intensity });
  // Edits apply next frame. A colour change rebuilds the PMREM target, so the bands move once per
  // settled lamp state; the intensity is the lamp's own bounce and follows its fade frame by frame.
  return (lamp, aperture, colours) => {
    if (colours) {
      const next = roomIbl(lamp, aperture);
      levelRoot.getVectorView(IBLGradient, 'sky').set(next.sky);
      levelRoot.getVectorView(IBLGradient, 'equator').set(next.equator);
      levelRoot.getVectorView(IBLGradient, 'ground').set(next.ground);
    }
    levelRoot.setValue(IBLGradient, 'intensity', roomIblIntensity(lamp, aperture));
  };
}

/** The room's origin already carries ROOM_ORIGIN_SCENE; soft goods use toScene locally. */
export function createStage(world: World): Stage {
  const textures = {} as RoomTextures;
  for (const key of Object.keys(ROOM_TEXTURE_IDS) as (keyof RoomTextures)[]) {
    const ids = ROOM_TEXTURE_IDS[key];
    const color = AssetManager.getTexture(ids[0]);
    const normal = AssetManager.getTexture(ids[1]);
    const roughness = AssetManager.getTexture(ids[2]);
    if (!color || !normal || !roughness) throw new Error(`Room textures not preloaded: ${key}`);
    textures[key] = { color, normal, roughness };
  }
  for (const id of ROOM_MODEL_IDS) {
    if (!AssetManager.getAsset(id)) throw new Error(`Room model not preloaded: ${id}`);
  }
  const sky = AssetManager.getAsset(ROOM_SKY_ID);
  if (!(sky instanceof Texture)) throw new Error(`Room sky not preloaded: ${ROOM_SKY_ID}`);
  let quality: StageQuality = 'high';
  const room = createRoomView({ quality, textures, sky, camera: world.camera, renderer: world.renderer });
  const setRoomIbl = installSkyEnvironment(world);
  const entity = world.createTransformEntity(room.root, world.requireSceneEntity('room-root'));
  const oldCurtain = room.root.getObjectByName('room-curtain-folded-panel');
  if (oldCurtain) oldCurtain.visible = false;
  // A soft blob where each floor-standing piece meets the floor: the contact cue that neither the
  // baked bounce nor the single shadow map carries. One transparent quad per piece, no light.
  const contactEntities = COLLIDERS.filter((collider) => collider.floor).map((collider) => {
    const node = new Group();
    const center = toScene({ x: (collider.box.min.x + collider.box.max.x) / 2, y: 0, z: (collider.box.min.z + collider.box.max.z) / 2 });
    node.position.set(center.x, 0.004, center.z);
    const shadow = world.createTransformEntity(node, entity);
    shadow.addComponent(ContactShadow, {
      size: [collider.box.max.x - collider.box.min.x + 0.14, collider.box.max.z - collider.box.min.z + 0.14],
      opacity: 0.4,
      color: [0.2, 0.14, 0.1, 1],
    });
    return shadow;
  });
  const indirect = { active: false, probes: room.probeCount, bakes: 0, lastMs: 0 };
  let bakedLight = true;
  const controls = createInitialState().controls;
  let curtainOpen = controls.curtain;
  let soft = makeSoftGoods(quality);
  room.setIndirectExtras(() => [soft.bedding.root, soft.clothes.root, soft.curtain.root]);
  room.onIndirectSettle(() => {
    indirect.bakes += 1; indirect.lastMs = Math.round(room.lastBakeSeconds * 1000); indirect.active = room.indirect;
    setRoomIbl(controls.ceiling_light, controls.window * controls.curtain, bakedLight);
  });
  let disposed = false;

  function makeSoftGoods(preset: StageQuality): SoftGoods {
    const bedding = createBedding(preset);
    const curtain = createCurtain(preset);
    const clothes = createDayClothes(preset);
    const entities = [
      world.createTransformEntity(bedding.root, entity),
      world.createTransformEntity(curtain.root, entity),
      world.createTransformEntity(clothes.root, entity),
    ];
    curtain.setOpen(curtainOpen);
    curtain.update(10, 0);
    return { bedding, curtain, clothes, entities };
  }

  function releaseSoftGoods(): void {
    // The views own GPU resources; destroy only their ECS/transform bindings.
    for (const child of soft.entities) child.destroy();
    soft.bedding.dispose();
    soft.curtain.dispose();
    soft.clothes.dispose();
  }

  for (const target of Object.keys(controls) as SharedControl[]) room.setControl(target, controls[target]);
  room.update(1, 0);
  room.bakeIndirect();
  /** The lamp level the image-based light was last set for: it is set again only when the lamp's fade has moved it. */
  let fadedLamp = room.lampControl;
  return {
    room, entity, indirect,
    get quality() { return quality; },
    setQuality(preset) {
      if (quality === preset) return;
      quality = preset;
      room.setQuality(preset);
      releaseSoftGoods();
      soft = makeSoftGoods(preset);
      room.bakeIndirect();
    },
    setBakedLight(on) {
      if (on === bakedLight) return;
      bakedLight = on;
      room.setIndirectEnabled(on);
    },
    setControls(next) {
      for (const target of Object.keys(controls) as SharedControl[]) {
        if (next[target] === controls[target]) continue;
        controls[target] = next[target];
        room.setControl(target, next[target]);
      }
      curtainOpen = next.curtain;
      soft.curtain.setOpen(curtainOpen);
    },
    update(dt, time) {
      room.update(dt, time);
      // The image-based light is the lamp's own bounce: it follows the lamp's fade, frame by frame, so a lamp that goes out leaves no glow behind it.
      const lamp = room.lampControl;
      if (lamp !== fadedLamp) { fadedLamp = lamp; setRoomIbl(lamp, controls.window * controls.curtain, false); }
      soft.bedding.update(dt, time);
      soft.curtain.update(dt, time);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseSoftGoods();
      for (const shadow of contactEntities) shadow.destroy();
      entity.destroy();
      room.dispose();
    },
  };
}
