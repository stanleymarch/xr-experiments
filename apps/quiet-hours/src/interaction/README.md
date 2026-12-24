# Human interaction

The controller is created once with `createInteractionController(world, host)`. Register RoomView meshes by ANCHOR id, the five floor markers by zone id, and live loose-prop entities by their state id. Call `unregisterProp` before disposing a prop, `setSessionActive` at session boundaries, and `dispose` at app teardown. The host contract has one definition in `types.ts`.

## Desktop

WASD and the arrow keys walk through the controller's `walk`, on the floor, during an active unpaused session. The SlideSystem stays stopped everywhere: its 0.5 m capsule does not fit the 0.75 m aisle (see `test/unit/interaction/walk.test.ts`). Click the canvas for pointer lock; right-drag is the unlocked alternative. Escape releases the lock and requests the host safety UI. Browser look never writes XR head tracking.

Click an interactable or aim and press E. All origins passed to the command bus are layout-space eye/hand positions, not the hit position. A missing XR pointer origin is rejected, not replaced with the target. Shared executor validation remains authoritative, including reach, occlusion, ownership, intervention mode and light rate limits.

| ANCHOR id | Command | Change |
| --- | --- | --- |
| light_switch | SET_LIGHT ceiling_light | +0.25, wrapping 1 to 0 |
| door_handle | SET_DOOR door | Toggle closed/open (0/1) |
| window_latch | SET_WINDOW window | Toggle closed/open (0/1) |
| curtain_pull | SET_CURTAIN curtain | Toggle closed/open (0/1); 1 is open |
| laptop | SET_LAPTOP laptop | Toggle lid closed/open (0/1) |
| laptop_screen | SET_LOCAL_LIGHT laptop_screen | +0.25, wrapping 1 to 0 |

| Loose-object input | Command |
| --- | --- |
| P in a named zone | PLACE_OBJECT token on that zone's validated surface |
| E over a reachable prop, then E to place | MOVE_OBJECT at the forward resting preview |
| Hold mouse / XR trigger or pinch, move, release | MOVE_OBJECT at the snapped resting preview |
| Delete over a prop | REMOVE_OWN_OBJECT; the executor enforces ownership |

The translucent footprint is a placement guide, not another world prop. Teal is valid; muted red is invalid. Only support height is snapped: an XZ point inside furniture or outside the room is never silently repaired. Invalid release goes through the command bus and snaps the mesh back after rejection. Dynamic room rendering must skip pose writes for entities with IWSDK's Grabbed tag.

## XR and seated safety

XR means an immersive browser session; IWER is IWSDK's browser-based headset emulator. The target ray is the pointing pose, distinct from the grip pose of a held controller. See the [Meta interaction guide](https://developers.meta.com/horizon/documentation/iwsdk/guides/06-built-in-interactions).

Free-parabola TeleportSystem and the continuous SlideSystem stay stopped. On the floor the left thumbstick walks the visitor instead (`walkByStick`): the step the keyboard takes against the room's own geometry, decided from the eyes on the floor and carried by the tracking origin, at the walking pace past a 0.2 dead zone (`stickWalk`). The right thumbstick snap-turns by the configured angle (TurnSystem). Registered floor centres are the only teleport destinations: entrance_zone, cabinet_zone and floor_zone_01..03. Occupancy/reservations and a 0.30 m human footprint use the simulation's zoneOccupancy/bodyFits checks. Markers turn red when blocked; a press revalidates before setPlayerPosition. Physical head XZ offset is accounted for, so eyes land on the requested centre. Floor return is an unconditional safety escape, not a capacity-limited teleport.

Upper berth entry is deliberate and available only after SlideSystem and TeleportSystem hold their initialized shared locomotor. LocomotionSystem, SlideSystem and TeleportSystem stop; TurnSystem stays in snap mode. Exactly one origin translation places the current eyes at layout (1.68, 2.05, 1.05), with no rotation. Lower-bed and upper-bed viewpoints stop walking, by the keys and by the stick alike. Authored desktop eye heights are 1.60 / 1.10 / 0.82 / 2.05 m for floor-standing / floor-seated / lower / upper.

On every frame the host receives the current layout-space eye pose and yaw. Leaving the upper seated envelope switches onVeil(true) immediately: the host must feed it to RoomView.setVeil, whose renderer fades the interior over one second while keeping safety UI visible. The pure VeilFade model specifies the same one-second linear ramp and reversal. No head motion causes an origin correction. Re-entering the envelope fades back out; Reseat makes one deliberate new translation. Floor return puts the locomotion origin at entrance with Y=0, restores floor locomotion and clears seated safety. Pause does not disable safety return or reseat.

## Verified reference contracts (IWSDK 1.2.0)

Queried with the app-local `npx @iwsdk/cli reference api/examples/search`, not older snippets:

- LocomotionSystem.setPlayerPosition: “Place the locomotion origin at an authored virtual-environment position.” It copies player.position and teleports its initialized locomotor.
- LocomotionSystem.initLocomotor: “await this.locomotor.initialize();” precedes registration of TeleportSystem and SlideSystem. Their config.locomotor is the readiness guard; no private fields are accessed.
- System: “update(delta: number, time: number)” uses seconds; public “play(): void; stop(): void”.
- TurnSystem: “Player yaw rotation via snap or smooth turning.” turningMethod is explicitly SnapTurn.
- RayInteractable: InputSystem “registers their Object3D roots as raycast targets” and “adds/removes the transient tags Hovered and Pressed”. The controller subscribes to Pressed qualification and reads Hovered for keyboard E; it does not add either tag.
- DistanceGrabbable: “MoveTowardsTarget: Object smoothly moves toward the input source that's grabbing.” returnToOrigin=false, rotate=false, scale=false.
- GrabSystem.forceRelease: “Cancels every active pointer on the entity's grab handle” and removes Grabbed on the next update. getHolderHand identifies left/right for current hand origins.
- XROrigin.head: “Viewer pose relative to this origin, updated from XRFrame.getViewerPose.” getWorldPosition/getWorldQuaternion read the world pose.
- world.input.keyboard.getKeyDown reads the one-frame key-down set. world.input.actions supplies the built-in browser locomotion bindings; this controller does not duplicate WASD bindings.
- world.visibilityState distinguishes NonImmersive from tracked immersive sessions and releases browser pointer lock on transition.

Scene fixture ray proxies preserve the original animated pivots; copied proxy geometry/materials are controller-owned and safely disposable. Teleport marker tint materials are restored at teardown.

## Verification boundaries

Pure unit tests and TypeScript checks cover geometry, commands and fade logic. This task does not run a managed browser. Actual controller/hand rays, snap turning, pose transitions, grip release and the rendered safety fade require integration-owner IWER verification. Physical Quest verification remains separate. The browser-run sequence is `test/xr/steps/interaction.mjs`; run it only inside a managed browser lease, after the app has an active unpaused live session with empty floor_zone_01.
