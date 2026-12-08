import { BoxGeometry, Mesh, MeshStandardMaterial } from '@iwsdk/core';
import { ROOM, ROOM_ORIGIN_SCENE } from '../environment/room-layout.js';

/** Navigation support lies 2 mm below the separately textured visible room floor. */
export function createRoomFloor(): Mesh {
  const mesh = new Mesh(new BoxGeometry(ROOM.interior.width, 0.05, ROOM.interior.depth), new MeshStandardMaterial({ color: 0x776b59, roughness: 1 }));
  mesh.name = 'room-navigation-floor';
  mesh.position.set(ROOM_ORIGIN_SCENE.x + ROOM.interior.width / 2, -0.027, ROOM_ORIGIN_SCENE.z - ROOM.interior.depth / 2);
  return mesh;
}
