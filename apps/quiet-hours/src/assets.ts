import { AssetType, defineAssets } from '@iwsdk/core';
import { ROOM_SKY_HDRI_ID } from './environment/room/lighting.js';
import { createRoomFloor } from './scene-assets/room-floor.scene-asset.js';
const assetUrl = (path: string): string => `${import.meta.env.BASE_URL}${path}`;
// The room is lazy on purpose. The SDK's blocking critical preload allows each file 30 seconds and
// never retries, which ended the visit on a slow link; `src/index.ts` loads the room itself instead.
const texture = (path: string) => ({ url: assetUrl(`assets/textures/${path}`), type: AssetType.Texture, priority: 'lazy' as const });
const model = (name: string) => ({ url: assetUrl(`assets/models/${name}.glb`), type: AssetType.GLTF, priority: 'lazy' as const });
const hdri = (name: string) => ({ url: assetUrl(`assets/hdri/${name}`), type: AssetType.HDRTexture, priority: 'lazy' as const });
export default defineAssets({
  'room-floor': createRoomFloor(),
  'room-floor-color': texture('wood_floor/wood_floor_diff_1k.webp'),
  'room-floor-normal': texture('wood_floor/wood_floor_nor_gl_1k.webp'),
  'room-floor-roughness': texture('wood_floor/wood_floor_rough_1k.webp'),
  'room-plaster-color': texture('white_plaster_02/white_plaster_02_diff_1k.webp'),
  'room-plaster-normal': texture('white_plaster_02/white_plaster_02_nor_gl_1k.webp'),
  'room-plaster-roughness': texture('white_plaster_02/white_plaster_02_rough_1k.webp'),
  'room-wood-color': texture('dark_wood/dark_wood_diff_1k.webp'),
  'room-wood-normal': texture('dark_wood/dark_wood_nor_gl_1k.webp'),
  'room-wood-roughness': texture('dark_wood/dark_wood_rough_1k.webp'),
  'room-fabric-color': texture('fabric/Fabric001_1K_Color.webp'),
  'room-fabric-normal': texture('fabric/Fabric001_1K_NormalGL.webp'),
  'room-fabric-roughness': texture('fabric/Fabric001_1K_Roughness.webp'),
  'room-laptop': model('laptop'),
  'room-bottle': model('bottle'),
  'room-cup': model('cup'),
  'room-lamp-cage': model('lamp-cage'),
  'room-charger': model('charger'),
  [ROOM_SKY_HDRI_ID]: hdri('kloppenheim_01_puresky_1k.hdr'),
  'safety-panel': { url: assetUrl('ui/safety.uikitml'), type: AssetType.UIKitML, priority: 'critical' },
  'lab-panel': { url: assetUrl('ui/lab.uikitml'), type: AssetType.UIKitML, priority: 'critical' },
});
/** Every file the room is built from; `src/index.ts` loads them before the stage is created. */
export const ROOM_ASSET_IDS = [
  'room-floor-color', 'room-floor-normal', 'room-floor-roughness',
  'room-plaster-color', 'room-plaster-normal', 'room-plaster-roughness',
  'room-wood-color', 'room-wood-normal', 'room-wood-roughness',
  'room-fabric-color', 'room-fabric-normal', 'room-fabric-roughness',
  'room-laptop', 'room-bottle', 'room-cup', 'room-lamp-cage', 'room-charger',
  ROOM_SKY_HDRI_ID,
] as const;
