import { AssetManager, DomeTexture, IBLTexture, Texture } from '@iwsdk/core';
import type { Entity, Object3D, World } from '@iwsdk/core';
import { createBedding, createCurtain, createDayClothes } from '../environment/soft-goods/index.js';
import type { BeddingView, CurtainView } from '../environment/soft-goods/index.js';
import {
  createRoomView, ROOM_MODEL_IDS, ROOM_SKY_ID, ROOM_SKY_ROTATION_Y, ROOM_TEXTURE_IDS, SKY_IBL_INTENSITY, SKY_INTENSITY,
} from '../environment/room/room-view.js';
import type { QualityPreset, RoomTextures, RoomView } from '../environment/room/room-view.js';
import { createInitialState } from '../simulation/state.js';
import type { SharedControl, SharedControls } from '../simulation/types.js';

export type StageQuality = QualityPreset;

export interface Stage {
  readonly room: RoomView;
  readonly entity: Entity;
  readonly quality: StageQuality;
  setQuality(preset: StageQuality): void;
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
 * download it a second time, whatever the link did.
 */
function installSkyEnvironment(world: World): void {
  const levelRoot = world.activeLevel.value;
  const rotation = [0, ROOM_SKY_ROTATION_Y, 0];
  levelRoot.addComponent(IBLTexture, { src: ROOM_SKY_ID, intensity: SKY_IBL_INTENSITY });
  levelRoot.getVectorView(IBLTexture, 'rotation').set(rotation);
  levelRoot.addComponent(DomeTexture, { src: ROOM_SKY_ID, intensity: SKY_INTENSITY });
  levelRoot.getVectorView(DomeTexture, 'rotation').set(rotation);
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
  const room = createRoomView({ quality, textures, sky, camera: world.camera });
  installSkyEnvironment(world);
  const entity = world.createTransformEntity(room.root, world.requireSceneEntity('room-root'));
  const oldCurtain = room.root.getObjectByName('room-curtain-folded-panel');
  if (oldCurtain) oldCurtain.visible = false;
  const controls = createInitialState().controls;
  let curtainOpen = controls.curtain;
  let soft = makeSoftGoods(quality);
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
  return {
    room, entity,
    get quality() { return quality; },
    setQuality(preset) {
      if (quality === preset) return;
      quality = preset;
      room.setQuality(preset);
      releaseSoftGoods();
      soft = makeSoftGoods(preset);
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
      soft.bedding.update(dt, time);
      soft.curtain.update(dt, time);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseSoftGoods();
      entity.destroy();
      room.dispose();
    },
  };
}
