import {
  BoxGeometry, CircleGeometry, Color, DistanceGrabbable, Euler, Grabbed, GrabSystem, Hovered,
  LocomotionSystem, Mesh, MeshBasicMaterial, MovementMode, Pressed,
  Quaternion, RayInteractable, SlideSystem, TeleportSystem, TurnSystem, TurningMethod,
  Vector3, VisibilityState, createSystem,
} from '@iwsdk/core';
import type { Entity, Material, Object3D, World } from '@iwsdk/core';
import {
  ANCHORS, ZONES, layoutToWorld, rectContains, worldToLayout, yawToLayout,
} from '../environment/room-layout.js';
import { humanCanReach } from '../simulation/spatial.js';
import type { ActionCommand, Vec3 } from '../simulation/types.js';
import { commandForAnchor } from './commands.js';
import { VeilFade, isInsideUpperEnvelope } from './envelope.js';
import { restingPreview } from './prop-preview.js';
import { canReachAnchor } from './reach.js';
import { TELEPORT_TARGETS, teleportTarget } from './teleport-targets.js';
import { eyeTranslation, viewpoint } from './viewpoints.js';
import type { ViewpointId } from './viewpoints.js';
import type { InteractionController, InteractionHost } from './types.js';

type Target = { kind: 'control' | 'teleport'; id: string; source: Object3D; entity: Entity; origin: Vec3 | null; tint: Tint | null };
type PropBinding = { id: string; entity: Entity; preview: Entity; material: MeshBasicMaterial; held: boolean; cancelled: boolean; origin: Vec3 | null; position: Vec3 | null; down: () => void };
type Tint = { originals: Map<Mesh, Material | Material[]>; materials: Material[] };

/** Clone only materials: restore them before the caller disposes its mesh. */
function installTint(root: Object3D): Tint {
  const originals = new Map<Mesh, Material | Material[]>();
  const materials: Material[] = [];
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    originals.set(object, object.material);
    const clone = (material: Material): Material => {
      const copy = material.clone();
      materials.push(copy);
      return copy;
    };
    object.material = Array.isArray(object.material) ? object.material.map(clone) : clone(object.material);
  });
  return { originals, materials };
}
function setTint(tint: Tint, blocked: boolean): void {
  for (const material of tint.materials) {
    if ('color' in material && material.color instanceof Color) material.color.setHex(blocked ? 0x9b5555 : 0x719b92);
  }
}
function restoreTint(tint: Tint): void {
  for (const [mesh, material] of tint.originals) mesh.material = material;
  for (const material of tint.materials) material.dispose();
}

/** Registered once per controller, after IWSDK's input/grab/locomotion updates. */
export function createInteractionController(world: World, host: InteractionHost): InteractionController {
  class HumanInteractionSystem extends createSystem({
    rays: { required: [RayInteractable] },
    pressed: { required: [RayInteractable, Pressed] },
    hovered: { required: [RayInteractable, Hovered] },
    held: { required: [DistanceGrabbable, Grabbed] },
  }) implements InteractionController {
    private active = false;
    private disposed = false;
    private stance: 'floor' | 'lower_bed' | 'upper_bed' = 'floor';
    private desktopView: ViewpointId = 'floor_standing';
    private desktopPitch = 0;
    private rightDrag = false;
    private readonly targets = new Map<Entity, Target>();
    private readonly props = new Map<Entity, PropBinding>();
    private readonly veil = new VeilFade();
    private readonly eye = new Vector3();
    private readonly temporary = new Vector3();
    private readonly rotation = new Quaternion();
    private readonly angles = new Euler(0, 0, 0, 'YXZ');
    private xrBefore = false;
    private desktopHold: PropBinding | null = null;

    init(): void {
      this.camera.rotation.reorder('YXZ');
      // The player carries the position on desktop; a camera offset from the
      // project config or a former head pose would be added to every viewpoint.
      this.camera.position.set(0, viewpoint('floor_standing').eyes.y, 0);
      this.cleanupFuncs.push(
        this.queries.pressed.subscribe('qualify', (entity) => {
          const target = this.targets.get(entity);
          if (target) this.activate(target);
        }),
        this.queries.held.subscribe('qualify', (entity) => this.startGrab(entity)),
        this.queries.held.subscribe('disqualify', (entity) => this.finishGrab(entity)),
      );
      const canvas = this.renderer.domElement;
      const down = (event: PointerEvent): void => {
        if (!this.isDesktop() || !this.active || host.isPaused()) return;
        if (event.button === 2) { event.preventDefault(); this.rightDrag = true; }
        if (event.button === 0 && document.pointerLockElement !== canvas) {
          void canvas.requestPointerLock().catch(() => host.onNotice('pointer.lock.unavailable'));
        }
      };
      const up = (event: PointerEvent): void => { if (event.button === 2) this.rightDrag = false; };
      const move = (event: MouseEvent): void => {
        if (!this.isDesktop() || !this.active || host.isPaused()
          || (document.pointerLockElement !== canvas && !this.rightDrag)) return;
        this.player.rotateY(-event.movementX * 0.0025);
        this.desktopPitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.desktopPitch - event.movementY * 0.0025));
        this.camera.rotation.x = this.desktopPitch;
      };
      const key = (event: KeyboardEvent): void => {
        if (!this.active || event.code !== 'Escape') return;
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        this.rightDrag = false;
        host.requestSafetyUi();
      };
      const context = (event: Event): void => { if (this.active) event.preventDefault(); };
      let wasLocked = false;
      // Keep SDK canvas-ray forwarding, but aim it at the reticle while locked.
      // Re-dispatched events are ignored here, so there is no recursive relay.
      const centredPointer = (type: string, original?: PointerEvent): void => {
        const rect = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new PointerEvent(type, {
          bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
          pointerId: original?.pointerId ?? 1, pointerType: 'mouse',
          button: original?.button ?? -1, buttons: original?.buttons ?? 0,
        }));
      };
      const relayLockedPointer = (event: PointerEvent): void => {
        if (event.button === 2 && this.isDesktop() && this.active && !host.isPaused()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.rightDrag = event.type !== 'pointerup';
          return;
        }
        if (!event.isTrusted || document.pointerLockElement !== canvas || !this.isDesktop()) return;
        event.stopImmediatePropagation();
        centredPointer(event.type, event);
      };
      const lockChanged = (): void => {
        const locked = document.pointerLockElement === canvas;
        if (locked) centredPointer('pointermove');
        else if (wasLocked && this.active && this.isDesktop()) host.requestSafetyUi();
        wasLocked = locked;
      };
      canvas.addEventListener('pointermove', relayLockedPointer, true);
      canvas.addEventListener('pointerdown', relayLockedPointer, true);
      canvas.addEventListener('pointerup', relayLockedPointer, true);
      document.addEventListener('pointerlockchange', lockChanged);
      canvas.addEventListener('pointerdown', down);
      canvas.addEventListener('contextmenu', context);
      document.addEventListener('pointerup', up);
      document.addEventListener('mousemove', move);
      document.addEventListener('keydown', key);
      this.cleanupFuncs.push(
        () => canvas.removeEventListener('pointermove', relayLockedPointer, true),
        () => canvas.removeEventListener('pointerdown', relayLockedPointer, true),
        () => canvas.removeEventListener('pointerup', relayLockedPointer, true),
        () => document.removeEventListener('pointerlockchange', lockChanged),
        () => canvas.removeEventListener('pointerdown', down),
        () => canvas.removeEventListener('contextmenu', context),
        () => document.removeEventListener('pointerup', up),
        () => document.removeEventListener('mousemove', move),
        () => document.removeEventListener('keydown', key),
        this.world.visibilityState.subscribe((visibility) => {
          if (visibility !== VisibilityState.NonImmersive && document.pointerLockElement === canvas) document.exitPointerLock();
          this.rightDrag = false;
        }),
      );
    }

    private isDesktop(): boolean {
      return this.world.visibilityState.peek() === VisibilityState.NonImmersive;
    }
    private ready(): boolean {
      return Boolean(this.world.getSystem(LocomotionSystem)
        && this.world.getSystem(SlideSystem)?.config.locomotor.peek()
        && this.world.getSystem(TeleportSystem)?.config.locomotor.peek()
        && this.world.getSystem(TurnSystem));
    }
    private requireReady(): boolean {
      if (this.ready()) return true;
      host.onNotice('locomotion.initializing');
      return false;
    }
    private readEyes(): Vec3 {
      (this.isDesktop() ? this.camera : this.player.head).getWorldPosition(this.eye);
      return worldToLayout(this.eye);
    }
    private applyMotionPolicy(): void {
      const floor = this.stance === 'floor';
      const running = this.active && !host.isPaused();
      const locomotion = this.world.getSystem(LocomotionSystem);
      const slide = this.world.getSystem(SlideSystem);
      const teleport = this.world.getSystem(TeleportSystem);
      const turn = this.world.getSystem(TurnSystem);
      teleport?.stop();
      if (floor && running) locomotion?.play(); else locomotion?.stop();
      if (floor && running && this.isDesktop()) slide?.play(); else slide?.stop();
      if (running) turn?.play(); else turn?.stop();
      if (turn && turn.config.turningMethod.peek() !== TurningMethod.SnapTurn) turn.config.turningMethod.value = TurningMethod.SnapTurn;
    }
    private translateEyes(id: ViewpointId): void {
      const destination = layoutToWorld(viewpoint(id).eyes);
      this.readEyes();
      const delta = eyeTranslation(this.eye, destination);
      this.player.position.x += delta.x;
      this.player.position.y += delta.y;
      this.player.position.z += delta.z;
      this.player.updateMatrixWorld(true);
    }
    setViewpoint(id: ViewpointId): void {
      if (id === 'upper_bed') { this.enterUpperBerth(); return; }
      if (!this.active || !this.requireReady()) return;
      if (!this.isDesktop() && id !== 'lower_bed') { this.returnToFloor(); return; }
      this.stance = viewpoint(id).stance;
      this.desktopView = id;
      this.applyMotionPolicy();
      if (this.stance === 'floor') {
        const point = layoutToWorld({ ...viewpoint(id).eyes, y: 0 });
        this.temporary.set(point.x, 0, point.z);
        this.world.getSystem(LocomotionSystem)!.setPlayerPosition(this.temporary);
        this.camera.position.set(0, viewpoint(id).eyes.y, 0);
      } else this.translateEyes(id);
      host.onSeatedUpper(false);
      this.clearVeil();
    }
    enterUpperBerth(): void {
      if (!this.active || !this.requireReady()) return;
      this.stance = 'upper_bed';
      this.desktopView = 'upper_bed';
      this.applyMotionPolicy();
      this.translateEyes('upper_bed');
      host.onSeatedUpper(true);
      this.clearVeil();
    }
    returnToFloor(): void {
      if (!this.active || !this.requireReady()) return;
      this.stance = 'floor';
      this.desktopView = 'floor_standing';
      const entrance = TELEPORT_TARGETS.find((item) => item.zoneId === 'entrance_zone')!;
      const point = layoutToWorld(entrance.position);
      this.temporary.set(point.x, 0, point.z);
      this.world.getSystem(LocomotionSystem)!.setPlayerPosition(this.temporary);
      if (this.isDesktop()) this.camera.position.set(0, viewpoint('floor_standing').eyes.y, 0);
      this.applyMotionPolicy();
      host.onSeatedUpper(false);
      this.clearVeil();
    }
    reseat(): void {
      if (!this.active || this.stance !== 'upper_bed' || !this.requireReady()) return;
      this.translateEyes('upper_bed');
      this.clearVeil();
    }
    private clearVeil(): void {
      this.veil.reset();
      host.onVeil(false);
    }

    registerControl(anchorId: string, object: Object3D): void {
      if (!ANCHORS.some((anchor) => anchor.id === anchorId)) throw new Error(`Unknown control anchor: ${anchorId}`);
      this.registerTarget('control', anchorId, object);
    }
    registerTeleportAnchor(zoneId: string, object: Object3D): void {
      if (!TELEPORT_TARGETS.some((target) => target.zoneId === zoneId)) throw new Error(`Unknown floor anchor: ${zoneId}`);
      this.registerTarget('teleport', zoneId, object);
    }
    private registerTarget(kind: Target['kind'], id: string, source: Object3D): void {
      for (const target of this.targets.values()) {
        if (target.id === id && target.kind === kind) { this.removeTarget(target); break; }
      }
      // Ray proxies follow animated fixtures without reparenting their door/lid pivots.
      // They own geometry/material copies so entity disposal cannot damage the room.
      const proxy = source.clone(true);
      proxy.name = kind === 'teleport' ? `teleport:${id}` : `control:${id}`;
      proxy.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        // A floor marker is a thin ring: a ray aimed at its centre would pass
        // straight through the hole. Its hit area is the filled disc of the same radius.
        if (kind === 'teleport') {
          object.geometry.computeBoundingSphere();
          object.geometry = new CircleGeometry(object.geometry.boundingSphere!.radius, 24);
        } else object.geometry = object.geometry.clone();
        const material = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
        object.material = material;
        object.castShadow = false;
        object.receiveShadow = false;
      });
      const entity = this.world.createTransformEntity(proxy, { parent: this.world.sceneEntity, persistent: true });
      const target: Target = { kind, id, source, entity, origin: null, tint: kind === 'teleport' ? installTint(source) : null };
      this.targets.set(entity, target);
      entity.object3D!.addEventListener('pointerdown', (event) => {
        target.origin = this.isDesktop() ? this.readEyes() : worldToLayout(event.pointerPosition);
      });
      entity.addComponent(RayInteractable);
      this.syncProxy(target);
    }
    private syncProxy(target: Target): void {
      target.source.updateWorldMatrix(true, false);
      target.source.matrixWorld.decompose(target.entity.object3D!.position, target.entity.object3D!.quaternion, target.entity.object3D!.scale);
    }
    private removeTarget(target: Target): void {
      this.targets.delete(target.entity);
      if (target.tint) {
        restoreTint(target.tint);
        delete target.source.userData.teleportBlocked;
      }
      target.entity.dispose();
    }
    private activate(target: Target): void {
      const session = host.getSession();
      if (!this.active || host.isPaused() || !session) return;
      if (target.kind === 'teleport') {
        if (this.stance !== 'floor' || !this.requireReady()) return;
        const validated = teleportTarget(session.state, target.id, this.isDesktop() ? this.camera.position.y : this.player.head.position.y);
        if (!validated || validated.blocked) { host.onNotice('teleport.blocked'); return; }
        const point = layoutToWorld(validated.position);
        // Preserve physical head XZ offset: place the eyes, not just the origin.
        this.readEyes();
        this.temporary.set(point.x - (this.eye.x - this.player.position.x), 0, point.z - (this.eye.z - this.player.position.z));
        this.world.getSystem(LocomotionSystem)!.setPlayerPosition(this.temporary);
        return;
      }
      const origin = this.isDesktop() ? this.readEyes() : target.origin;
      if (!canReachAnchor(session.state, origin, target.id)) { host.onNotice('reach.rejected'); return; }
      const command = commandForAnchor(target.id, session.state.controls);
      if (command) this.submit(command, origin);
    }
    private submit(command: ActionCommand, origin: Vec3 | null): boolean {
      const session = host.getSession();
      if (!this.active || host.isPaused() || !session) return false;
      const result = session.submitHuman(command, origin);
      if (result.status === 'accepted') return true;
      const reason = result.event.reasonCode;
      const code = reason === 'OUT_OF_REACH' || reason === 'WALL_BLOCKED' ? 'reach.rejected'
        : reason === 'RATE_LIMITED' ? 'rate.limited' : reason === 'INVALID_POSITION' ? 'position.invalid'
          : reason === 'CAPACITY' || reason === 'OCCUPIED' ? 'occupancy'
            : reason === 'PATH_BLOCKED' || reason === 'BLOCKED' ? 'path.blocked'
              : reason === 'HUMAN_INTERVENTION_DISABLED' ? 'intervention.disabled' : 'action.rejected';
      host.onNotice(code, reason);
      return false;
    }

    registerProp(entity: Entity, propId: string): void {
      if (!entity.object3D) throw new Error('Loose prop requires a transform entity');
      this.unregisterProp(propId);
      const prop = host.getSession()?.state.props[propId];
      if (!prop) throw new Error(`Unknown loose prop: ${propId}`);
      const size = prop.size;
      const material = new MeshBasicMaterial({ color: 0x719b92, transparent: true, opacity: 0.35, depthWrite: false });
      const mesh = new Mesh(new BoxGeometry(size, size, size), material);
      mesh.name = `resting-preview:${propId}`;
      mesh.visible = false;
      const preview = this.world.createTransformEntity(mesh, { parent: this.world.sceneEntity, persistent: true });
      const down = (event: { pointerPosition: Vec3 }): void => {
        binding.origin = this.isDesktop() ? this.readEyes() : worldToLayout(event.pointerPosition);
      };
      const binding: PropBinding = { id: propId, entity, preview, material, held: false, cancelled: false, origin: null, position: null,
        down: () => entity.object3D?.removeEventListener('pointerdown', down) };
      entity.object3D.addEventListener('pointerdown', down);
      this.props.set(entity, binding);
      if (!entity.hasComponent(RayInteractable)) entity.addComponent(RayInteractable);
      if (this.active && !host.isPaused()) this.enableGrab(binding);
    }
    private enableGrab(binding: PropBinding): void {
      if (!binding.entity.hasComponent(DistanceGrabbable)) binding.entity.addComponent(DistanceGrabbable, {
        movementMode: MovementMode.MoveTowardsTarget, returnToOrigin: false,
        detachOnGrab: false, rotate: false, scale: false, targetPositionOffset: [0, 0, -0.3],
      });
    }
    unregisterProp(propId: string): void {
      for (const binding of this.props.values()) {
        if (binding.id !== propId) continue;
        binding.cancelled = true;
        if (this.desktopHold === binding) this.desktopHold = null;
        this.world.getSystem(GrabSystem)?.forceRelease(binding.entity);
        this.restoreProp(binding);
        this.props.delete(binding.entity);
        binding.down();
        if (binding.entity.hasComponent(DistanceGrabbable)) binding.entity.removeComponent(DistanceGrabbable);
        binding.preview.dispose();
        break;
      }
    }
    private startGrab(entity: Entity): void {
      const binding = this.props.get(entity);
      if (!binding) return;
      const session = host.getSession();
      const prop = session?.state.props[binding.id];
      binding.held = true;
      binding.cancelled = !this.active || host.isPaused() || !session || !prop || !binding.origin || !humanCanReach(session.state, binding.origin, prop.position);
      if (binding.cancelled) {
        this.world.getSystem(GrabSystem)?.forceRelease(entity);
        this.restoreProp(binding);
        host.onNotice('reach.rejected');
      }
    }
    private restoreProp(binding: PropBinding): void {
      binding.preview.object3D!.visible = false;
      const prop = host.getSession()?.state.props[binding.id];
      if (!prop || !binding.entity.object3D) return;
      const point = layoutToWorld(prop.position);
      this.temporary.set(point.x, point.y, point.z);
      binding.entity.object3D.parent?.worldToLocal(this.temporary);
      binding.entity.object3D.position.copy(this.temporary);
    }
    private finishGrab(entity: Entity): void {
      const binding = this.props.get(entity);
      if (!binding?.held) return;
      if (!binding.cancelled && this.desktopHold !== binding && entity.object3D) {
        const session = host.getSession();
        const prop = session?.state.props[binding.id];
        if (session && prop) {
          entity.object3D.getWorldPosition(this.temporary);
          binding.position = restingPreview(session.state, worldToLayout(this.temporary), prop.size, binding.id).position;
        }
      }
      binding.held = false;
      if (this.desktopHold === binding) this.desktopHold = null;
      if (!binding.cancelled && binding.position) {
        if (!this.submit({ action: 'MOVE_OBJECT', target: binding.id, value: { position: binding.position } }, binding.origin)) {
          this.world.getSystem(GrabSystem)?.forceRelease(entity);
        }
      }
      binding.position = null;
      binding.origin = null;
      this.restoreProp(binding);
    }

    setSessionActive(active: boolean): void {
      const starting = active && !this.active;
      this.active = active;
      if (starting && this.ready()) this.returnToFloor();
      if (!active) {
        for (const binding of this.props.values()) {
          binding.cancelled = true;
          binding.held = false;
          if (this.desktopHold === binding) this.desktopHold = null;
          this.world.getSystem(GrabSystem)?.forceRelease(binding.entity);
          this.restoreProp(binding);
          if (binding.entity.hasComponent(DistanceGrabbable)) binding.entity.removeComponent(DistanceGrabbable);
        }
        if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock();
        this.rightDrag = false;
        this.clearVeil();
      }
      this.applyMotionPolicy();
    }
    update(delta: number): void {
      if (this.disposed) return;
      const xr = !this.isDesktop();
      if (xr !== this.xrBefore) {
        this.xrBefore = xr;
        if (this.active && this.ready()) {
          if (this.stance === 'upper_bed') this.translateEyes('upper_bed');
          else if (this.stance === 'lower_bed') this.translateEyes('lower_bed');
          else if (!xr) this.camera.position.set(0, viewpoint(this.desktopView).eyes.y, 0);
        }
      }
      this.applyMotionPolicy();
      for (const target of this.targets.values()) {
        this.syncProxy(target);
        if (target.tint) {
          const session = host.getSession();
          const blocked = !this.active || host.isPaused() || this.stance !== 'floor' || !session || teleportTarget(session.state, target.id)?.blocked !== false;
          setTint(target.tint, blocked);
          target.source.userData.teleportBlocked = blocked;
        }
      }
      if (!this.active) return;
      const position = this.readEyes();
      (this.isDesktop() ? this.camera : this.player.head).getWorldQuaternion(this.rotation);
      this.angles.setFromQuaternion(this.rotation, 'YXZ');
      const zone = ZONES.find((item) => (this.stance === 'floor' ? item.kind === 'floor' : item.id === this.stance) && rectContains(item.rect, position.x, position.z));
      host.onHumanPose({ position, zoneId: zone?.id ?? null, stance: this.stance, eyesY: position.y, yaw: yawToLayout(this.angles.y) });
      const outside = this.stance === 'upper_bed' && !isInsideUpperEnvelope(position);
      const wasActive = this.veil.active;
      this.veil.update(outside, delta);
      if (outside !== wasActive) host.onVeil(outside);
      if (this.isDesktop() && !host.isPaused()) {
        if (this.input.keyboard.getKeyDown('KeyE')) {
          if (this.desktopHold) this.finishGrab(this.desktopHold.entity);
          else for (const entity of this.queries.hovered.entities) {
            const target = this.targets.get(entity);
            if (target) { this.activate(target); break; }
            const prop = this.props.get(entity);
            if (prop) {
              prop.origin = position;
              this.startGrab(entity);
              if (!prop.cancelled) this.desktopHold = prop;
              break;
            }
          }
        }
        if (this.input.keyboard.getKeyDown('KeyP')) {
          const session = host.getSession();
          if (session && zone) this.submit({ action: 'PLACE_OBJECT', target: zone.id, value: { kind: 'token' } }, position);
        }
        if (this.input.keyboard.getKeyDown('Delete')) {
          for (const entity of this.queries.hovered.entities) {
            const prop = this.props.get(entity);
            if (prop) { this.submit({ action: 'REMOVE_OWN_OBJECT', target: prop.id }, position); break; }
          }
        }
      }
      for (const binding of this.props.values()) {
        if (host.isPaused()) {
          binding.cancelled = true;
          if (this.desktopHold === binding) {
            binding.held = false;
            this.desktopHold = null;
          }
          this.world.getSystem(GrabSystem)?.forceRelease(binding.entity);
          if (binding.entity.hasComponent(DistanceGrabbable)) binding.entity.removeComponent(DistanceGrabbable);
          this.restoreProp(binding);
          continue;
        }
        this.enableGrab(binding);
        if (!binding.held || binding.cancelled || !binding.entity.object3D) continue;
        const session = host.getSession();
        const prop = session?.state.props[binding.id];
        if (!session || !prop) continue;
        if (this.desktopHold === binding) {
          this.camera.getWorldDirection(this.temporary).multiplyScalar(0.55).add(this.eye);
        } else binding.entity.object3D.getWorldPosition(this.temporary);
        const preview = restingPreview(session.state, worldToLayout(this.temporary), prop.size, binding.id);
        binding.position = preview.position;
        binding.material.color.setHex(preview.valid ? 0x719b92 : 0xb45555);
        const point = layoutToWorld(preview.position);
        binding.preview.object3D!.position.set(point.x, point.y, point.z);
        binding.preview.object3D!.visible = true;
        const hand = this.world.getSystem(GrabSystem)?.getHolderHand(binding.entity);
        if (!this.isDesktop() && hand) {
          this.player.raySpaces[hand].getWorldPosition(this.temporary);
          binding.origin = worldToLayout(this.temporary);
        } else if (this.isDesktop()) binding.origin = position;
      }
    }
    dispose(): void {
      if (this.disposed) return;
      this.setSessionActive(false);
      this.disposed = true;
      for (const target of this.targets.values()) this.removeTarget(target);
      for (const binding of this.props.values()) this.unregisterProp(binding.id);
      this.world.unregisterSystem(HumanInteractionSystem);
    }
  }
  world.registerSystem(HumanInteractionSystem, { priority: 1000 });
  return world.getSystem(HumanInteractionSystem)!;
}
