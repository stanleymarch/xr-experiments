import { MeshStandardMaterial, NoColorSpace, RepeatWrapping, SRGBColorSpace, Vector2 } from '@iwsdk/core';
import type { Texture } from '@iwsdk/core';

export type QualityPreset = 'low' | 'high';
export const ROOM_TEXTURE_IDS = {
  floor: ['room-floor-color', 'room-floor-normal', 'room-floor-roughness'],
  plaster: ['room-plaster-color', 'room-plaster-normal', 'room-plaster-roughness'],
  wood: ['room-wood-color', 'room-wood-normal', 'room-wood-roughness'],
  fabric: ['room-fabric-color', 'room-fabric-normal', 'room-fabric-roughness'],
} as const;
export interface TextureSet { color: Texture; normal: Texture; roughness: Texture }
/** Preload all twelve ROOM_TEXTURE_IDS through the SDK manifest before creation. */
export interface RoomTextures { floor: TextureSet; plaster: TextureSet; wood: TextureSet; fabric: TextureSet }
export interface RoomMaterials {
  floor: MeshStandardMaterial; plaster: MeshStandardMaterial; wood: MeshStandardMaterial;
  trim: MeshStandardMaterial; door: MeshStandardMaterial; steel: MeshStandardMaterial; brass: MeshStandardMaterial; metal: MeshStandardMaterial; navy: MeshStandardMaterial;
  black: MeshStandardMaterial; glass: MeshStandardMaterial; bulb: MeshStandardMaterial;
  screen: MeshStandardMaterial; corridor: MeshStandardMaterial;
}

export function createMaterials(textures: RoomTextures): RoomMaterials {
  for (const set of [textures.floor, textures.plaster, textures.wood, textures.fabric]) {
    for (const kind of ['color', 'normal', 'roughness'] as const) {
      const texture = set[kind];
      texture.colorSpace = kind === 'color' ? SRGBColorSpace : NoColorSpace;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.anisotropy = 4;
      texture.needsUpdate = true;
    }
  }
  // Furniture veneer is finer than the 2 m tile the parts are mapped with: four repeats keep the
  // grain a texture rather than stripes.
  for (const texture of Object.values(textures.wood)) texture.repeat.set(4, 4);
  return {
    floor: new MeshStandardMaterial({ map: textures.floor.color, normalMap: textures.floor.normal, roughnessMap: textures.floor.roughness, roughness: 0.9, normalScale: new Vector2(0.35, 0.35) }),
    plaster: new MeshStandardMaterial({ map: textures.plaster.color, normalMap: textures.plaster.normal, roughnessMap: textures.plaster.roughness, roughness: 1, normalScale: new Vector2(0.16, 0.16) }),
    wood: new MeshStandardMaterial({ map: textures.wood.color, normalMap: textures.wood.normal, roughnessMap: textures.wood.roughness, color: 0xb5b0a7, roughness: 1, normalScale: new Vector2(0.1, 0.1) }),
    trim: new MeshStandardMaterial({ color: 0xf0efe8, roughness: 0.55 }),
    door: new MeshStandardMaterial({ color: 0x45494c, metalness: 0.3, roughness: 0.52 }),
    steel: new MeshStandardMaterial({ color: 0xc2c7cb, metalness: 0.9, roughness: 0.24 }),
    brass: new MeshStandardMaterial({ color: 0xb8924a, metalness: 0.85, roughness: 0.35 }),
    metal: new MeshStandardMaterial({ color: 0x686b67, metalness: 0.65, roughness: 0.48 }),
    navy: new MeshStandardMaterial({ map: textures.fabric.color, normalMap: textures.fabric.normal, roughnessMap: textures.fabric.roughness, color: 0x253b52, roughness: 1, normalScale: new Vector2(0.28, 0.28) }),
    black: new MeshStandardMaterial({ color: 0x191b1d, roughness: 0.7 }),
    glass: new MeshStandardMaterial({ color: 0xa2bdc5, transparent: true, opacity: 0.13, roughness: 0.22, metalness: 0.08, depthWrite: false }),
    bulb: new MeshStandardMaterial({ color: 0xf2eee3, emissive: 0xffc58f, emissiveIntensity: 0.8, roughness: 0.6 }),
    screen: new MeshStandardMaterial({ color: 0x22292c, emissive: 0xb3c6c4, emissiveIntensity: 0.3, roughness: 0.6 }),
    corridor: new MeshStandardMaterial({ color: 0x73746e, roughness: 1 }),
  };
}
