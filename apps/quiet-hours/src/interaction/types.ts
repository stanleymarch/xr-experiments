import type { Entity, Mesh, Object3D } from '@iwsdk/core';
import type { ActionCommand, ActionResult, Vec3, WorldState } from '../simulation/types.js';

export interface InteractionHost {
  /** null while no session is running. */
  getSession(): { state: WorldState; timeMs: number; submitHuman(command: ActionCommand, origin: Vec3 | null): ActionResult } | null;
  onHumanPose(pose: { position: Vec3; zoneId: string | null; stance: 'floor' | 'lower_bed' | 'upper_bed'; eyesY: number; yaw: number }): void;
  onSeatedUpper(active: boolean): void;
  onVeil(active: boolean): void;
  isPaused(): boolean;
  requestSafetyUi(): void;
  onNotice(code: string, detail?: string): void;
}
export interface InteractionController {
  setViewpoint(id: 'floor_standing' | 'floor_seated' | 'lower_bed' | 'window_bed' | 'upper_bed'): void;
  enterUpperBerth(): void;
  returnToFloor(): void;
  reseat(): void;
  registerControl(anchorId: string, object: Object3D): void;
  registerTeleportAnchor(zoneId: string, object: Object3D): void;
  /** `mesh` is a parentless mesh in `parent`'s local space; only ladder parts are ever climbable. */
  registerClimbable(mesh: Mesh, parent: Entity): void;
  registerProp(entity: Entity, propId: string): void;
  unregisterProp(propId: string): void;
  setSessionActive(active: boolean): void;
  dispose(): void;
}
