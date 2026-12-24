import {
  BoxGeometry, CircleGeometry, Color, DistanceGrabbable, Euler, Grabbed, GrabSystem, Hovered,
  LocomotionSystem, Mesh, MeshBasicMaterial, MeshStandardMaterial, MovementMode,
  Quaternion, RayInteractable, SlideSystem, TeleportSystem, TurnSystem, TurningMethod, TwoHandsGrabbable,
  Vector3, VisibilityState, createSystem,
} from '@iwsdk/core';
import type { Entity, Material, Object3D, World } from '@iwsdk/core';
import {
  ANCHORS, ZONES, layoutToWorld, rectContains, worldToLayout, yawToLayout,
} from '../environment/room-layout.js';
import type { ViewpointDef } from '../environment/room-layout.js';
import { humanCanReach } from '../simulation/spatial.js';
import type { ActionCommand, Vec3 } from '../simulation/types.js';
import { sameAim, type AimView } from '../runtime/contracts.js';
import { commandForAnchor } from './commands.js';
import { VeilFade, isInsideUpperEnvelope } from './envelope.js';
import { restingPreview } from './prop-preview.js';
import { canReachAnchor } from './reach.js';
import { TELEPORT_TARGETS, teleportTarget } from './teleport-targets.js';
import { WALK_SPEED, stickWalk, walkStep } from './walk.js';
import { CLIMB, CLIMB_HANDS, ClimbHold, TRAVERSE, climbDriver, climbLimits, climbPull, climbStep, descentStep, ladderInLook, ladderTrip, reachesBerth, releaseTarget, traverseStep } from './climb.js';
import { eyeTranslation, viewpoint } from './viewpoints.js';
import type { ClimbHand, TraverseStep } from './climb.js';
import type { ViewpointId } from './viewpoints.js';
import type { InteractionController, InteractionHost } from './types.js';

type Target = { kind: 'control' | 'teleport'; id: string; source: Object3D; entity: Entity; origin: Vec3 | null; tint: Tint | null; glow: 'none' | 'ready' | 'far' };
type PropBinding = { id: string; entity: Entity; preview: Entity; material: MeshBasicMaterial; held: boolean; cancelled: boolean; origin: Vec3 | null; position: Vec3 | null; down: () => void };
type Tint = { originals: Map<Mesh, Material | Material[]>; materials: Material[] };
/** A ladder rail or rung: one grab entity; its visible mesh and its invisible grab volume both lead back to it. */
type Climbable = { entity: Entity; meshes: Mesh[]; tint: Tint; glow: 'none' | 'ready' | 'far' };
type Grip = { part: Climbable; hold: ClimbHold };
/** The desktop visitor's trip along the ladder under way: the corners still ahead, and on a level stretch the look it is turning from. */
type Traversal = { corners: Vec3[]; up: boolean; lookFrom: { yaw: number; pitch: number; x: number; z: number } | null };
/** Where a trip looks on its level stretch: at the boards it sets out to climb, or down them. */
const LADDER_LOOK = { up: { yaw: Math.PI / 2, pitch: 0.18 }, down: { yaw: Math.PI / 2, pitch: -0.3 } } as const;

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
/**
 * A control under the aim warms its own light, so a visitor sees what a press would take before
 * pressing: soft when their hand reaches it, dim red when it does not. Emissive only: the wood and
 * the metal keep their colour.
 */
function setGlow(tint: Tint, state: Target['glow']): void {
  for (const material of tint.materials) {
    if (!(material instanceof MeshStandardMaterial)) continue;
    material.emissive.setHex(state === 'ready' ? 0x719b92 : state === 'far' ? 0x9b5555 : 0x000000);
    material.emissiveIntensity = state === 'ready' ? 0.55 : 0.3;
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
    hovered: { required: [RayInteractable, Hovered] },
    held: { required: [DistanceGrabbable, Grabbed] },
  }) implements InteractionController {
    private active = false;
    private disposed = false;
    private stance: 'floor' | 'lower_bed' | 'upper_bed' = 'floor';
    private desktopView: ViewpointId = 'floor_standing';
    /** Why the walking keys did nothing last time, so the reason is said once per stop. */
    private stillness: 'paused' | 'seated' | null = null;
    private desktopPitch = 0;
    private rightDrag = false;
    private readonly targets = new Map<Entity, Target>();
    private readonly props = new Map<Entity, PropBinding>();
    private readonly climbables: Climbable[] = [];
    private readonly climbableOf = new Map<Object3D, Climbable>();
    private readonly climbableOfEntity = new Map<Entity, Climbable>();
    private traversal: Traversal | null = null;
    /** Per hand, in `CLIMB_HANDS` order: the ladder part it holds and where that hand last pulled from. */
    private readonly grips: (Grip | null)[] = [null, null];
    private readonly lengths = [0, 0];
    private driver: ClimbHand | null = null;
    /** Set while a released visitor is eased back to the ladder foot; `veiled` once the drop was long enough to fade. */
    private descent: { veiled: boolean } | null = null;
    private readonly grabMaterial = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    private readonly veil = new VeilFade();
    private readonly eye = new Vector3();
    private readonly temporary = new Vector3();
    private readonly rotation = new Quaternion();
    private readonly angles = new Euler(0, 0, 0, 'YXZ');
    private readonly playerRotation = new Quaternion();
    private readonly residuals = [new Vector3(), new Vector3()];
    private readonly pull = new Vector3();
    private xrBefore = false;
    private desktopHold: PropBinding | null = null;
    private aim: AimView | null = null;

    init(): void {
      this.camera.rotation.reorder('YXZ');
      // The player carries the position on desktop; a camera offset from the
      // project config or a former head pose would be added to every viewpoint.
      this.camera.position.set(0, viewpoint('floor_standing').eyes.y, 0);
      this.cleanupFuncs.push(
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
      // Pointer events, not mouse events: the right press is cancelled for the relay below, and a
      // cancelled pointerdown suppresses the compatibility mouse events, mousemove included.
      const look = (event: PointerEvent): void => {
        this.player.rotateY(-event.movementX * 0.0025);
        this.desktopPitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.desktopPitch - event.movementY * 0.0025));
        this.camera.rotation.x = this.desktopPitch;
      };
      // The pointer free: a drag with the right button turns the look. While the pointer is locked the
      // relay below turns it from the trusted move itself: the event it re-dispatches carries no movement.
      const move = (event: PointerEvent): void => {
        if (!event.isTrusted || !this.isDesktop() || !this.active || host.isPaused() || !this.rightDrag) return;
        look(event);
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
        // The relayed event carries no movement, so the trusted move turns the look itself.
        if (event.type === 'pointermove' && this.active && !host.isPaused()) look(event);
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
      document.addEventListener('pointermove', move);
      document.addEventListener('keydown', key);
      this.cleanupFuncs.push(
        () => canvas.removeEventListener('pointermove', relayLockedPointer, true),
        () => canvas.removeEventListener('pointerdown', relayLockedPointer, true),
        () => canvas.removeEventListener('pointerup', relayLockedPointer, true),
        () => document.removeEventListener('pointerlockchange', lockChanged),
        () => canvas.removeEventListener('pointerdown', down),
        () => canvas.removeEventListener('contextmenu', context),
        () => document.removeEventListener('pointerup', up),
        () => document.removeEventListener('pointermove', move),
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
      // A climb owns the origin: the locomotion engine would ground it again, and
      // a snap turn would swing a hanging body about its feet.
      const free = floor && running && !this.climbing;
      const locomotion = this.world.getSystem(LocomotionSystem);
      const slide = this.world.getSystem(SlideSystem);
      const teleport = this.world.getSystem(TeleportSystem);
      const turn = this.world.getSystem(TurnSystem);
      teleport?.stop();
      if (free) locomotion?.play(); else locomotion?.stop();
      // The slide engine never moves the visitor: walk() and walkByStick() do, against the room's
      // own geometry (see walkStep for why the engine is not used).
      slide?.stop();
      if (free) turn?.play(); else turn?.stop();
      if (turn && turn.config.turningMethod.peek() !== TurningMethod.SnapTurn) turn.config.turningMethod.value = TurningMethod.SnapTurn;
    }
    /** A field has the keyboard: the walking keys are the visitor's text, not a step. */
    private typing(): boolean {
      const focused = document.activeElement;
      return focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement || focused instanceof HTMLSelectElement || (focused instanceof HTMLElement && focused.isContentEditable);
    }
    /**
     * The walking keys do nothing on a bed or during a pause. A visitor who presses them there
     * is told why, once per stop, instead of being left with keys that seem broken.
     */
    private explainStillness(): void {
      if (this.typing()) return;
      const down = (code: string): boolean => this.input.keyboard.getKeyPressed(code);
      if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].some(down)) return;
      const reason = host.isPaused() ? 'paused' : this.stance === 'floor' ? null : 'seated';
      if (reason === null || this.stillness === reason) return;
      this.stillness = reason;
      host.onNotice(reason === 'paused' ? 'walk.paused' : 'walk.seated');
    }
    /**
     * One walking step in layout metres, walked toward the look: `forward` and `side` are a
     * unit vector of where the keys or the stick point, `distance` the step's length, `from` the
     * floor point the body stands on. The room's own geometry decides the step (see walkStep)
     * and the tracking origin carries it.
     */
    private stepTowardLook(from: Pick<Vec3, 'x' | 'z'>, forward: number, side: number, distance: number): void {
      const sin = Math.sin(this.angles.y), cos = Math.cos(this.angles.y);
      // The camera looks down its -Z; layout Z runs opposite to scene Z.
      const next = walkStep(from, (-sin * forward + cos * side) * distance, (cos * forward + sin * side) * distance);
      if (next.x === from.x && next.z === from.z) return;
      const origin = worldToLayout(this.player.position);
      this.temporary.copy(layoutToWorld({ x: origin.x + next.x - from.x, y: origin.y, z: origin.z + next.z - from.z }));
      this.world.getSystem(LocomotionSystem)?.setPlayerPosition(this.temporary);
    }
    /**
     * Desktop walking (WASD and arrow keys, by physical key code so the layout
     * does not matter). The origin stays on the floor and inside the room.
     */
    private walk(delta: number): void {
      if (this.typing()) return;
      const pressed = (code: string): number => (this.input.keyboard.getKeyPressed(code) ? 1 : 0);
      const forward = pressed('KeyW') + pressed('ArrowUp') - pressed('KeyS') - pressed('ArrowDown');
      const side = pressed('KeyD') + pressed('ArrowRight') - pressed('KeyA') - pressed('ArrowLeft');
      if (forward === 0 && side === 0) return;
      this.stepTowardLook(worldToLayout(this.player.position), forward, side, (Math.min(delta, 0.25) * WALK_SPEED) / Math.hypot(forward, side));
    }
    /**
     * Walking by the left thumbstick in XR: the step the keyboard takes, at the same pace,
     * against the room's own geometry. The body is where the visitor stands, not the tracking
     * origin: the step is decided from the eyes on the floor and the origin carries it, so a
     * lean over a bunk does not let the stick carry the body through it. Without a controller
     * (hands, gaze) there is no stick and nothing to walk by.
     */
    private walkByStick(delta: number): void {
      const pad = this.input.xr.gamepads.left;
      const step = pad && stickWalk(pad.getAxesValues('xr-standard-thumbstick') ?? { x: 0, y: 0 }, delta);
      if (!step) return;
      const eyes = this.readEyes();
      this.stepTowardLook(eyes, step.forward, step.side, step.distance);
    }
    /** A climb owns the origin: a hand holds the ladder, the page's trip along it is under way, or a release is still easing back to the floor. */
    private get climbing(): boolean {
      return this.grips[0] !== null || this.grips[1] !== null || this.descent !== null || this.traversal !== null;
    }
    /**
     * Makes one ladder part holdable. `mesh` is a parentless mesh in `parent`'s
     * local space; it becomes the root of a grab entity under `parent`, carrying
     * an invisible box `CLIMB.grabPlay` larger as its grab volume. The part takes
     * one or two hands and never moves (ISDK's Climbable): every transform is
     * refused, so the inverted grab delta is this system's to route to the origin.
     */
    registerClimbable(mesh: Mesh, parent: Entity): void {
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox!;
      const centre = box.getCenter(new Vector3());
      const size = box.getSize(new Vector3()).addScalar(2 * CLIMB.grabPlay);
      const volume = new Mesh(new BoxGeometry(size.x, size.y, size.z).translate(centre.x, centre.y, centre.z), this.grabMaterial);
      volume.name = `${mesh.name}:grab`;
      mesh.add(volume);
      const entity = this.world.createTransformEntity(mesh, parent);
      entity.addComponent(TwoHandsGrabbable, { rotate: false, translate: false, scale: false });
      // The page has no hands: there the aim rests on the same parts too, and a press on one is the trip along the ladder.
      entity.addComponent(RayInteractable);
      entity.object3D!.addEventListener('pointerdown', () => { if (this.isDesktop()) this.takeLadder(true); });
      const part: Climbable = { entity, meshes: [mesh, volume], tint: installTint(mesh), glow: 'none' };
      this.climbables.push(part);
      this.climbableOfEntity.set(entity, part);
      for (const object of part.meshes) this.climbableOf.set(object, part);
    }
    private removeClimbable(part: Climbable): void {
      this.world.getSystem(GrabSystem)?.forceRelease(part.entity);
      restoreTint(part.tint);
      this.climbableOfEntity.delete(part.entity);
      // The wood material is the room's; only the part's own geometries go.
      for (const object of part.meshes) object.geometry.dispose();
      part.entity.dispose({ disposeResources: false });
    }
    /**
     * Hand climbing, immersive XR only. Each frame the hands on the ladder are
     * read from their grab captures; the pulling hand moves the origin the other
     * way; the eyes are checked for the berth. A pause lets go, and with no hand
     * left an origin off the floor is eased back to the ladder foot.
     */
    private updateClimb(delta: number): void {
      if (this.climbables.length === 0 && this.descent === null) return;
      const paused = host.isPaused();
      if (!this.isDesktop() && !paused) this.syncGrips();
      if (paused) for (let index = 0; index < CLIMB_HANDS.length; index += 1) this.letGo(index);
      if (this.grips[0] === null && this.grips[1] === null) {
        if (this.descent !== null) this.stepDescent(delta);
        return;
      }
      this.pullClimb(delta);
    }
    /** Matches each hand's grab capture to a ladder part: a new capture takes a hold, a lost one lets go. */
    private syncGrips(): void {
      for (let index = 0; index < CLIMB_HANDS.length; index += 1) {
        const captured = this.input.xr.multiPointers[CLIMB_HANDS[index]].getPointer('grab').getPointerCapture()?.object;
        const part = captured === undefined ? undefined : this.climbableOf.get(captured);
        const grip = this.grips[index];
        if (!part) { if (grip) this.letGo(index); continue; }
        // Only from the floor: seated, the ladder is something to hold, not to climb.
        if (grip || this.stance !== 'floor' || !this.ready()) continue;
        this.grips[index] = { part, hold: new ClimbHold(this.player.gripSpaces[CLIMB_HANDS[index]].position) };
        // A hand caught the ladder again: whatever descent was under way is off.
        this.descent = null;
        this.applyMotionPolicy();
      }
    }
    /** One hand leaves the ladder. With no hand left, an origin off the floor starts back down. */
    private letGo(index: number): void {
      const grip = this.grips[index];
      if (!grip) return;
      this.grips[index] = null;
      if (this.driver === CLIMB_HANDS[index]) this.driver = null;
      this.world.getSystem(GrabSystem)?.forceRelease(grip.part.entity);
      if (this.grips[0] === null && this.grips[1] === null) {
        const height = this.player.position.y;
        this.descent = height > CLIMB.offFloor ? { veiled: height > CLIMB.veilDescent } : null;
      }
      this.applyMotionPolicy();
    }
    /** Ends a climb where it stands (a stance change, the end of a session): hands let go, a trip is forgotten, and nothing eases back. The caller places the visitor. */
    private endClimb(): void {
      for (let index = 0; index < CLIMB_HANDS.length; index += 1) this.letGo(index);
      this.descent = null;
      this.traversal = null;
    }
    /**
     * The ladder taken on the page: one press is the whole trip. From the floor it ends seated on
     * the berth, from the berth back at the ladder foot. In XR the hands do this.
     *
     * Seated on the berth only the top of the upright is in sight, a small stub between the end
     * of the mid-rail and the window-end rail: there, as at the ladder's foot, the ladder is also
     * taken without aiming at a part, by E with nothing else under the aim (`aimed` false). A
     * part aimed at from too far is refused in words.
     */
    private takeLadder(aimed: boolean): void {
      if (this.traversal !== null || !this.requireReady()) return;
      const way = this.ladderWay(this.active && !host.isPaused());
      if (!way) { if (aimed && this.active && !host.isPaused()) host.onNotice('reach.rejected'); return; }
      this.endClimb();
      // Off the berth the visitor is a climber, not a seated guest: no seated envelope guards the trip.
      if (way === 'down') { this.stance = 'floor'; this.desktopView = 'floor_standing'; host.onSeatedUpper(false); this.clearVeil(); }
      this.traversal = { corners: ladderTrip(way === 'up'), up: way === 'up', lookFrom: null };
      this.applyMotionPolicy();
      this.aim = null;
      host.onAim(null);
    }
    /**
     * Which way the ladder would take the visitor from where they are: nothing when they are neither
     * at its foot nor on the berth above it, nor looking toward it. By proximity the ladder is theirs
     * only while its top is in their look: beside the foot, a look down at a nightstand is not a look
     * at the ladder, and E there must not become a climb.
     */
    private ladderWay(canAct: boolean): 'up' | 'down' | null {
      if (!canAct || !this.isDesktop() || this.traversal !== null) return null;
      if (this.stance !== 'floor' && this.stance !== 'upper_bed') return null;
      const here = worldToLayout(this.player.position);
      if (this.stance === 'floor' && Math.hypot(here.x - CLIMB.foot.x, here.z - CLIMB.foot.z) > TRAVERSE.reach) return null;
      return ladderInLook(this.readEyes(), yawToLayout(this.angles.y), this.angles.x) ? (this.stance === 'floor' ? 'up' : 'down') : null;
    }
    /** One frame of the trip: the origin follows its corners; the trip ends seated on the berth, or standing at the foot. */
    private stepTraversal(delta: number): void {
      const trip = this.traversal;
      if (!trip || host.isPaused()) return;
      const here = worldToLayout(this.player.position);
      const step = traverseStep(here, trip.corners, delta);
      this.temporary.copy(layoutToWorld(step.position));
      this.world.getSystem(LocomotionSystem)?.setPlayerPosition(this.temporary);
      if (step.done) {
        this.traversal = null;
        if (trip.up) { this.enterUpperBerth(); host.onNotice('ladder.top', undefined); }
        else this.applyMotionPolicy();
        return;
      }
      this.turnAlong(trip, step, here);
      trip.corners = step.corners;
    }
    /**
     * On a level stretch of the trip the look turns to where the trip is heading, in step with the
     * distance covered; on the boards it stays the visitor's own. Up: to the boards, then, in through
     * the opening, then along the berth, to the room it looks out on. Down: from the room to the boards.
     */
    private turnAlong(trip: Traversal, step: TraverseStep, here: Vec3): void {
      if (!step.level) { trip.lookFrom = null; return; }
      const from = trip.lookFrom ?? { yaw: this.player.rotation.y, pitch: this.desktopPitch, x: here.x, z: here.z };
      trip.lookFrom = from;
      const target = step.corners[0];
      const to = trip.up && step.corners.length === 1 ? viewpoint('upper_bed') : LADDER_LOOK[trip.up ? 'up' : 'down'];
      const length = Math.hypot(target.x - from.x, target.z - from.z);
      const covered = length > 0 ? Math.min(1, Math.hypot(here.x - from.x, here.z - from.z) / length) : 1;
      const weight = covered * covered * (3 - 2 * covered);
      const turn = Math.atan2(Math.sin(-to.yaw - from.yaw), Math.cos(-to.yaw - from.yaw));
      this.player.rotation.set(0, from.yaw + turn * weight, 0);
      this.camera.rotation.y = 0;
      this.camera.rotation.x = this.desktopPitch = from.pitch + ((to.pitch ?? 0) - from.pitch) * weight;
    }
    private stepDescent(delta: number): void {
      const target = releaseTarget();
      const next = descentStep(worldToLayout(this.player.position), target, delta);
      this.temporary.copy(layoutToWorld(next));
      this.world.getSystem(LocomotionSystem)?.setPlayerPosition(this.temporary);
      if (next.x === target.x && next.y === target.y && next.z === target.z) { this.descent = null; this.applyMotionPolicy(); }
    }
    /**
     * One frame of climbing. The pulling hand's residual (player-local) becomes
     * an origin step through `climbStep` in layout metres, held to the ladder
     * footprint, the floor and the berth height. The pull is consumed even where
     * a limit refused it, and a hand the pull carried along starts afresh: no
     * motion is replayed when a limit opens or the other hand moves next.
     */
    private pullClimb(delta: number): void {
      const player = this.player;
      for (let index = 0; index < CLIMB_HANDS.length; index += 1) {
        const grip = this.grips[index];
        this.lengths[index] = grip ? grip.hold.residual(player.gripSpaces[CLIMB_HANDS[index]].position, this.residuals[index]) : 0;
      }
      const driver = climbDriver(this.driver, this.lengths[0], this.lengths[1]);
      this.driver = driver;
      // A lean of the head over the berth can finish a climb no hand is pulling this frame.
      if (reachesBerth(this.readEyes())) { this.enterUpperBerth(); return; }
      if (driver === null) return;
      const index = driver === 'left' ? 0 : 1, other = 1 - index;
      const here = worldToLayout(player.position);
      const limits = climbLimits(this.readEyes(), here.y, delta);
      const pull = climbPull(this.residuals[index], limits.maxStep, this.pull);
      player.getWorldQuaternion(this.playerRotation);
      this.temporary.copy(pull).applyQuaternion(this.playerRotation);
      // Layout Z runs opposite to scene Z.
      const next = climbStep(here, { x: -this.temporary.x, y: -this.temporary.y, z: this.temporary.z }, limits);
      this.temporary.copy(layoutToWorld(next));
      this.world.getSystem(LocomotionSystem)?.setPlayerPosition(this.temporary);
      this.grips[index]!.hold.moved(pull);
      const carried = this.grips[other];
      if (carried) carried.hold.reset(player.gripSpaces[CLIMB_HANDS[other]].position);
      if (reachesBerth(this.readEyes())) this.enterUpperBerth();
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
      if (!this.isDesktop() && id !== 'lower_bed' && id !== 'window_bed') { this.returnToFloor(); return; }
      this.endClimb();
      this.stance = viewpoint(id).stance;
      this.desktopView = id;
      this.applyMotionPolicy();
      if (this.stance === 'floor') {
        const point = layoutToWorld({ ...viewpoint(id).eyes, y: 0 });
        this.temporary.set(point.x, 0, point.z);
        this.world.getSystem(LocomotionSystem)!.setPlayerPosition(this.temporary);
        this.camera.position.set(0, viewpoint(id).eyes.y, 0);
      } else this.translateEyes(id);
      this.turnTo(viewpoint(id));
      host.onSeatedUpper(false);
      this.clearVeil();
    }
    /**
     * The desktop visitor's look set at once: a layout yaw on the player and a scene pitch on the
     * camera. The camera keeps the project's own look offset; an authored yaw lives on the player alone.
     */
    private look(yaw: number, pitch: number): void {
      if (!this.isDesktop()) return;
      this.player.rotation.set(0, -yaw, 0);
      this.camera.rotation.y = 0;
      this.camera.rotation.x = this.desktopPitch = pitch;
    }
    /**
     * On the desktop page a viewpoint turns the visitor the way it looks, so the aim starts where it
     * means it: on the switch, on the sash, out over the room from a berth, up the ladder's boards.
     */
    private turnTo(view: ViewpointDef): void {
      this.look(view.yaw, view.pitch ?? 0);
    }
    enterUpperBerth(): void {
      if (!this.active || !this.requireReady()) return;
      this.endClimb();
      this.stance = 'upper_bed';
      this.desktopView = 'upper_bed';
      this.applyMotionPolicy();
      this.translateEyes('upper_bed');
      this.turnTo(viewpoint('upper_bed'));
      host.onSeatedUpper(true);
      this.clearVeil();
    }
    returnToFloor(): void {
      if (!this.active || !this.requireReady()) return;
      this.endClimb();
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
      const target: Target = { kind, id, source, entity, origin: null, tint: installTint(source), glow: 'none' };
      this.targets.set(entity, target);
      // Reach is measured from where the visitor is, the eyes, on every platform: the rule of
      // the desktop page and of every body in the room. A pointer pose says where the pointing
      // hand was at its last XR frame, not where the visitor stands. The press acts on the
      // event itself: a tag polled once a frame would miss a press shorter than a frame.
      entity.object3D!.addEventListener('pointerdown', () => {
        target.origin = this.readEyes();
        this.activate(target);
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
      const down = (): void => {
        binding.origin = this.readEyes();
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
        // A climb cannot outlive its session: the hands let go, and an origin still in the air stands at the ladder foot.
        if (this.climbing && this.player.position.y > CLIMB.offFloor) this.world.getSystem(LocomotionSystem)?.setPlayerPosition(this.temporary.copy(layoutToWorld(releaseTarget())));
        this.endClimb();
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
        // XR ended mid-climb: its hands are gone with it, and the origin eases down on the flat page.
        if (!xr) for (let index = 0; index < CLIMB_HANDS.length; index += 1) this.letGo(index);
        if (this.active && this.ready()) {
          if (this.stance === 'upper_bed') this.translateEyes('upper_bed');
          else if (this.stance === 'lower_bed') this.translateEyes(this.desktopView);
          else if (!xr) this.camera.position.set(0, viewpoint(this.desktopView).eyes.y, 0);
        }
      }
      this.applyMotionPolicy();
      // One aim: the first control or loose object under the ray. Reach is judged where a press would
      // be made, the eyes on the desktop page and the pointing hand in XR, where nothing is out of reach
      // until the hand tries.
      let aimed: Target | null = null, aimedProp = false, aimedLadder: Climbable | null = null;
      for (const entity of this.queries.hovered.entities) {
        const target = this.targets.get(entity);
        if (target?.kind === 'control') { aimed = target; break; }
        const ladder = this.climbableOfEntity.get(entity);
        if (ladder) { aimedLadder = ladder; break; }
        if (this.props.has(entity)) { aimedProp = true; break; }
      }
      // Where the visitor looks, read before the aim: the ladder is theirs by proximity only while they look toward it.
      (this.isDesktop() ? this.camera : this.player.head).getWorldQuaternion(this.rotation);
      this.angles.setFromQuaternion(this.rotation, 'YXZ');
      const session = host.getSession();
      // A trip along the ladder owns the visitor: nothing is aimed at while it lasts.
      const canAct = this.active && !host.isPaused() && session !== null && this.traversal === null;
      const reachable = !aimed ? false : !this.isDesktop() || canReachAnchor(session!.state, this.readEyes(), aimed.id);
      const way = this.ladderWay(canAct);
      for (const target of this.targets.values()) {
        this.syncProxy(target);
        if (target.kind === 'teleport') {
          const blocked = !this.active || host.isPaused() || this.stance !== 'floor' || !session || teleportTarget(session.state, target.id)?.blocked !== false;
          setTint(target.tint!, blocked);
          target.source.userData.teleportBlocked = blocked;
        } else {
          const glow = target === aimed && canAct ? (reachable ? 'ready' : 'far') : 'none';
          if (target.glow !== glow) { target.glow = glow; setGlow(target.tint!, glow); }
        }
      }
      for (const part of this.climbables) {
        const glow = part === aimedLadder && canAct ? way ? 'ready' : 'far' : 'none';
        if (part.glow !== glow) { part.glow = glow; setGlow(part.tint, glow); }
      }
      // Nothing else under the aim, the ladder is still captioned where it is the visitor's to take: at its foot, or from the berth above it.
      const nextAim: AimView | null = !canAct || !this.isDesktop() ? null
        : aimed ? { kind: 'control', anchorId: aimed.id, reachable }
          : aimedProp ? { kind: 'prop' } : way || aimedLadder ? { kind: 'ladder', way } : null;
      if (!sameAim(nextAim, this.aim)) { this.aim = nextAim; host.onAim(nextAim); }
      if (!this.active) return;
      // Walking moves the origin first; the pose reports where the eyes ended up.
      if (this.stance === 'floor' && !host.isPaused() && !this.climbing) {
        if (this.isDesktop()) { this.walk(delta); this.stillness = null; }
        else this.walkByStick(delta);
      } else if (this.isDesktop()) this.explainStillness();
      this.updateClimb(delta);
      this.stepTraversal(delta);
      const position = this.readEyes();
      // Seated on a bed the eyes sit below standing height; only eyes under
      // the floor mean the visitor has left the room's solid ground.
      if (position.y < 0.2) { this.returnToFloor(); return; }
      const zone = ZONES.find((item) => (this.stance === 'floor' ? item.kind === 'floor' : item.id === this.stance) && rectContains(item.rect, position.x, position.z));
      host.onHumanPose({ position, zoneId: zone?.id ?? null, stance: this.stance, eyesY: position.y, yaw: yawToLayout(this.angles.y) });
      const outside = (this.stance === 'upper_bed' && !isInsideUpperEnvelope(position)) || this.descent?.veiled === true;
      const wasActive = this.veil.active;
      this.veil.update(outside, delta);
      if (outside !== wasActive) host.onVeil(outside);
      if (this.isDesktop() && !host.isPaused()) {
        if (this.input.keyboard.getKeyDown('KeyE')) {
          if (this.desktopHold) this.finishGrab(this.desktopHold.entity);
          else {
            let acted = false;
            for (const entity of this.queries.hovered.entities) {
              const target = this.targets.get(entity);
              if (target) { this.activate(target); acted = true; break; }
              if (this.climbableOfEntity.has(entity)) { this.takeLadder(true); acted = true; break; }
              const prop = this.props.get(entity);
              if (prop) {
                prop.origin = position;
                this.startGrab(entity);
                if (!prop.cancelled) this.desktopHold = prop;
                acted = true;
                break;
              }
            }
            if (!acted && this.ladderWay(this.active && !host.isPaused())) this.takeLadder(false);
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
      for (const part of this.climbables) this.removeClimbable(part);
      this.grabMaterial.dispose();
      this.world.unregisterSystem(HumanInteractionSystem);
    }
  }
  world.registerSystem(HumanInteractionSystem, { priority: 1000 });
  return world.getSystem(HumanInteractionSystem)!;
}
