import { DoubleSide, Mesh, MeshBasicMaterial, RingGeometry, VisibilityState } from '@iwsdk/core';
import type { Entity, World } from '@iwsdk/core';
import { createInteractionController } from '../interaction/index.js';
import type { InteractionController, InteractionHost } from '../interaction/index.js';
import { TELEPORT_TARGETS } from '../interaction/teleport-targets.js';
import { layoutToWorld } from '../environment/room-layout.js';
import type { AppController } from '../runtime/app-controller.js';
import type { AppBridge } from '../runtime/contracts.js';
import type { SceneGateway } from '../runtime/intelligence.js';
import { createXrSafetyPanel } from '../ui/index.js';
import type { SensorAdapter } from './adapters.js';
import type { LiveFrame } from './systems.js';
import type { Stage } from './stage.js';

export interface XrLifecycle { interaction: InteractionController; dispose(): void }

/** Scene operations exist before the interaction system is attached during bootstrap. */
export function createSceneGateway(world: World, getInteraction: () => InteractionController): SceneGateway {
  return {
    enterXr() { world.launchXR(); },
    isXrActive() { return world.visibilityState.peek() !== VisibilityState.NonImmersive; },
    exitXr() {
      if (world.visibilityState.peek() === VisibilityState.NonImmersive) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let unsubscribe = () => {};
        const finish = (): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          resolve();
        };
        const timer = setTimeout(finish, 750);
        unsubscribe = world.visibilityState.subscribe((state) => { if (state === VisibilityState.NonImmersive) finish(); });
        try { world.exitXR(); }
        catch (error) { settled = true; clearTimeout(timer); unsubscribe(); reject(error); }
      });
    },
    setViewpoint(id) { getInteraction().setViewpoint(id); },
    enterUpperBerth() { getInteraction().enterUpperBerth(); },
    returnToFloor() { getInteraction().returnToFloor(); },
  };
}

export function installXrLifecycle(
  world: World,
  controller: AppController,
  bridge: AppBridge,
  sensors: SensorAdapter,
  stage: Stage,
  frame: LiveFrame,
): XrLifecycle {
  const host: InteractionHost = {
    getSession() {
      const runtime = controller.activeSession;
      if (!runtime) return null;
      return {
        state: runtime.state,
        timeMs: runtime.timeMs,
        // Synchronous dispatch cannot lose the checked session between these calls.
        submitHuman: (command, origin) => controller.submitHuman(command, origin)!,
      };
    },
    onHumanPose(pose) {
      controller.setHumanPose(pose);
      Object.assign(frame.pose.position, pose.position);
      frame.pose.zoneId = pose.zoneId;
      frame.pose.stance = pose.stance;
      frame.pose.eyesY = pose.eyesY;
      frame.pose.yaw = pose.yaw;
      frame.pose.received = true;
    },
    onSeatedUpper(active) { controller.setSeatedUpper(active); },
    onVeil(active) { controller.setVeil(active); },
    onAim(aim) { controller.setAim(aim); },
    isPaused() { return controller.getSnapshot().session?.paused ?? true; },
    // Escape has one owner: the DOM UI's capture-phase handler (close LAB
    // first, otherwise pause and focus Pause). Opening the LAB here too made
    // one keypress pause and then reopen the LAB.
    requestSafetyUi() { /* handled by the DOM UI */ },
    onNotice(code, detail) { controller.onInteractionNotice(code, detail); },
  };
  const interaction = createInteractionController(world, host);
  for (const id in stage.room.interactionMeshes) interaction.registerControl(id, stage.room.interactionMeshes[id]);
  for (const mesh of stage.room.climbMeshes) interaction.registerClimbable(mesh, stage.entity);
  const markerEntities: Entity[] = [];
  const markerMeshes: Mesh[] = [];
  const markerGeometry = new RingGeometry(0.075, 0.1, 24);
  // Drawn at 0.4 opacity inside an immersive session only: a desktop visitor walks and never sees the rings. They stay
  // visible objects, because the emulated runtime lists its ray targets when the session starts, visible or faded.
  const markerMaterial = new MeshBasicMaterial({ color: 0x719b92, transparent: true, opacity: 0, side: DoubleSide, depthWrite: false });
  for (const target of TELEPORT_TARGETS) {
    const marker = new Mesh(markerGeometry, markerMaterial);
    marker.name = `floor-marker:${target.zoneId}`;
    const point = layoutToWorld(target.position);
    marker.position.set(point.x, 0.006, point.z);
    marker.rotation.x = -Math.PI / 2;
    markerMeshes.push(marker);
    markerEntities.push(world.createTransformEntity(marker));
    interaction.registerTeleportAnchor(target.zoneId, marker);
  }
  // The panels draw after the room's depth-independent safety veil (render order 1000) through the
  // render-order their markup declares on the root: inherited, it reaches the glyph meshes a font
  // creates long after this point, which a one-time traverse over the loaded objects missed.
  const ui = createXrSafetyPanel(world, bridge);
  const unsubscribe = world.visibilityState.subscribe((visibility) => {
    controller.setXrActive(visibility !== VisibilityState.NonImmersive);
    for (const mesh of markerMeshes) (mesh.material as MeshBasicMaterial).opacity = visibility === VisibilityState.NonImmersive ? 0 : 0.4;
    if (visibility === VisibilityState.Hidden || visibility === VisibilityState.VisibleBlurred) controller.onHidden();
  });
  const hidden = (): void => {
    if (document.hidden) { controller.onHidden(); sensors.setTicking(false); }
    else sensors.setTicking(true);
  };
  document.addEventListener('visibilitychange', hidden);
  return {
    interaction,
    dispose() {
      document.removeEventListener('visibilitychange', hidden);
      unsubscribe(); ui.destroy(); interaction.dispose();
      for (const entity of markerEntities) entity.destroy();
      markerGeometry.dispose(); markerMaterial.dispose();
    },
  };
}
