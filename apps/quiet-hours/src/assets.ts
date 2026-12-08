import { AssetType, defineAssets } from '@iwsdk/core';
import { ROOM_SKY_HDRI_ID } from './environment/room/lighting.js';
import { createRoomFloor } from './scene-assets/room-floor.scene-asset.js';

const assetUrl = (path: string): string => `${import.meta.env.BASE_URL}${path}`;
const texture = (path: string) => ({ url: assetUrl(`assets/textures/${path}`), type: AssetType.Texture, priority: 'critical' as const });
const model = (name: string) => ({ url: assetUrl(`assets/models/${name}.glb`), type: AssetType.GLTF, priority: 'critical' as const });
const hdri = (name: string) => ({ url: assetUrl(`assets/hdri/${name}`), type: AssetType.HDRTexture, priority: 'critical' as const });
export default defineAssets({
  'room-floor': createRoomFloor(),
  'room-floor-color': texture('wood_floor/wood_floor_diff_1k.jpg'),
  'room-floor-normal': texture('wood_floor/wood_floor_nor_gl_1k.jpg'),
  'room-floor-roughness': texture('wood_floor/wood_floor_rough_1k.jpg'),
  'room-plaster-color': texture('white_plaster_02/white_plaster_02_diff_1k.jpg'),
  'room-plaster-normal': texture('white_plaster_02/white_plaster_02_nor_gl_1k.jpg'),
  'room-plaster-roughness': texture('white_plaster_02/white_plaster_02_rough_1k.jpg'),
  'room-wood-color': texture('dark_wood/dark_wood_diff_1k.jpg'),
  'room-wood-normal': texture('dark_wood/dark_wood_nor_gl_1k.jpg'),
  'room-wood-roughness': texture('dark_wood/dark_wood_rough_1k.jpg'),
  'room-fabric-color': texture('fabric/Fabric001_1K-JPG_Color.jpg'),
  'room-fabric-normal': texture('fabric/Fabric001_1K-JPG_NormalGL.jpg'),
  'room-fabric-roughness': texture('fabric/Fabric001_1K-JPG_Roughness.jpg'),
  'room-laptop': model('laptop'),
  'room-bottle': model('bottle'),
  'room-cup': model('cup'),
  'room-lamp-cage': model('lamp-cage'),
  'room-charger': model('charger'),
  [ROOM_SKY_HDRI_ID]: hdri('kloppenheim_01_puresky_1k.hdr'),
  'safety-panel': { url: assetUrl('ui/safety.uikitml'), type: AssetType.UIKitML, priority: 'critical' },
  'lab-panel': { url: assetUrl('ui/lab.uikitml'), type: AssetType.UIKitML, priority: 'critical' },
});
