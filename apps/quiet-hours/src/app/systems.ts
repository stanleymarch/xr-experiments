import { Box3, Grabbed, VisibilityState, createSystem } from '@iwsdk/core';
import type { Entity, World } from '@iwsdk/core';
import type { AudioEngine, RoomAudioState } from '../audio/audio-engine.js';
import { ROOM, layoutToWorld, toScene } from '../environment/room-layout.js';
import { createBodyView } from '../environment/bodies/index.js';
import type { BodyView } from '../environment/bodies/index.js';
import { createLooseProp } from '../environment/props/index.js';
import type { LoosePropView } from '../environment/props/index.js';
import type { InteractionController } from '../interaction/index.js';
import type { AppController } from '../runtime/app-controller.js';
import { sampleActorPosition } from '../simulation/advance.js';
import { createBunkMotion } from './bunk-motion.js';
import { createControllerHaptics } from './haptics.js';
import type { ConsequenceSpec } from '../simulation/consequences.js';
import type { HouseholdKind } from '../audio/recipes.js';
import type { AgentState, PropState, SharedControl, Vec3, WorldEvent } from '../simulation/types.js';
import { LIMITS } from '../simulation/types.js';
import { Inhabitant, QuietHoursState } from './components.js';
import type { SensorAdapter } from './adapters.js';
import type { Stage } from './stage.js';

export interface LivePose {
  position: Vec3;
  zoneId: string | null;
  stance: 'floor' | 'lower_bed' | 'upper_bed';
  eyesY: number;
  yaw: number;
  received: boolean;
}

export interface LiveFrame { pose: LivePose }

export function createLiveFrame(): LiveFrame {
  return { pose: { position: { x: 0.95, y: 1.6, z: 0.18 }, zoneId: 'entrance_zone', stance: 'floor', eyesY: 1.6, yaw: 0, received: false } };
}

/**
 * `?quality=low|high` pins the quality preset, so a headset can be talked into the baked bounce
 * for a device check; without it the device decides (mobile XR runs the low preset).
 */
const QUALITY_OVERRIDE = ((): 'low' | 'high' | null => {
  const value = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('quality');
  return value === 'low' || value === 'high' ? value : null;
})();

export interface AppSystemDeps {
  world: World;
  controller: AppController;
  interaction: InteractionController;
  stage: Stage;
  sensors: SensorAdapter;
  audio: AudioEngine;
  frame: LiveFrame;
  stateEntity: Entity;
}

export interface AppSystems { dispose(): void }

interface BodyBinding {
  actor: AgentState;
  entity: Entity;
  view: BodyView;
  position: Vec3;
  extents: Vec3;
  form: string;
  zoneId: string;
  sound: string;
}
interface PropBinding { prop: PropState; entity: Entity; view: LoosePropView }

const CONTROL_FIELDS = {
  ceiling_light: 'ceilingLight', curtain: 'curtain', window: 'window', door: 'door',
  laptop_lid: 'laptopLid', laptop_screen: 'laptopScreen',
  wardrobe: 'wardrobe', drawer_a: 'drawerA', drawer_b: 'drawerB',
} as const satisfies Record<SharedControl, keyof typeof QuietHoursState.schema>;

/** Systems read the bus's current state; all view lifetime changes have a matching teardown. */
export function registerAppSystems(deps: AppSystemDeps): AppSystems {
  const { world, controller, interaction, stage, sensors, audio, frame, stateEntity } = deps;
  const bodies = new Map<string, BodyBinding>();
  const props = new Map<string, PropBinding>();
  const agentPositions: { actorId: string; position: Vec3 }[] = [];
  let resync = true;
  let audioResync = true;
  let roomDirty = true;
  let bakedLight = true;
  let session = controller.activeSession;
  const onEvent = (event: WorldEvent): void => {
    for (const change of event.changes) {
      if (change.kind === 'actorSpawn') addBody(change.actor);
      else if (change.kind === 'actorRemove') {
        removeBody(change.actorId);
        audio.stopAgentSound(change.actorId);
      } else if (change.kind === 'propAdd') addProp(change.prop);
      else if (change.kind === 'propRemove') removeProp(change.propId);
      else if (change.kind === 'actorSound') {
        const actor = controller.activeSession?.state.agents[change.actorId];
        if (!actor || !change.sound) audio.stopAgentSound(change.actorId);
        else if (event.action === 'MODULATE_SOUND') audio.modulateAgentSound(change.actorId, change.sound);
        else audio.startAgentSound(change.actorId, change.sound, actor.position);
      }
      if (change.kind === 'control' || change.kind === 'actorBody' || change.kind === 'actorSpawn' || change.kind === 'actorRemove') roomDirty = true;
    }
    if (event.status === 'accepted') {
      // Every short sound is one `ACOUSTIC_EVENT`: the audio plays the record the agents hear, at the place it happened.
      if (event.action === 'ACOUSTIC_EVENT') {
        const sound = event.value as ConsequenceSpec['value'] | undefined;
        // The knock waits for the leaf to reach the wood: the bunk motion times it with the swing.
        if (event.target !== 'knock' && sound?.position && typeof sound.level === 'number') audio.playHousehold(event.target as HouseholdKind, sound.position, 0.6 + 0.6 * sound.level);
      } else if (event.action === 'BUNK_CONTACT') {
        const contact = event.value as { level?: number; before?: number; after?: number } | undefined;
        bunk.doorChange(contact?.before ?? 0, contact?.after ?? 0, contact?.level ?? 0.5);
      } else if (event.action === 'BED_VIBRATION' && (event.value as { source?: string } | undefined)?.source === 'body') {
        bunk.berthActivity((event.value as { level?: number }).level ?? 0.25);
      }
      if (event.actorId === 'RESIDENT//00' && event.layer === 'human' && event.action !== 'WAIT') sensors.countInteraction();
    }
  };
  const unsubscribeEvent = controller.onSessionEvent(onEvent);
  const unsubscribeReplaced = controller.onStateReplaced(() => { resync = true; audioResync = true; bunk.reset(); });
  /** The bunk frame answers the door and the bodies on it; it never moves the camera. */
  const bunk = createBunkMotion({
    root: stage.room.root, audio, haptics: createControllerHaptics(world),
    humanZone: () => controller.activeSession?.state.human.zoneId ?? null,
  });

  function addBody(actor: AgentState): void {
    if (bodies.has(actor.actorId)) return;
    const kind = actor.kind === 'visitor' ? 'visitor' : actor.actorId === 'RESIDENT//01' ? 'RESIDENT//01' : 'RESIDENT//02';
    const view = createBodyView(kind, actor.visualSeed, stage.quality);
    view.root.name = `inhabitant:${actor.actorId}`;
    const entity = world.createTransformEntity(view.root);
    entity.addComponent(Inhabitant, { actorId: actor.actorId, kind: actor.kind, zoneId: actor.zoneId });
    const position = { ...actor.position };
    bodies.set(actor.actorId, { actor, view, entity, position, extents: { x: -1, y: -1, z: -1 }, form: '', zoneId: actor.zoneId, sound: '' });
    agentPositions.push({ actorId: actor.actorId, position });
  }

  function removeBody(actorId: string): void {
    const body = bodies.get(actorId);
    if (!body) return;
    bodies.delete(actorId);
    body.entity.destroy();
    body.view.dispose();
    const index = agentPositions.findIndex((entry) => entry.actorId === actorId);
    if (index >= 0) agentPositions.splice(index, 1);
  }

  function addProp(prop: PropState): void {
    if (props.has(prop.id)) return;
    const view = createLooseProp(prop.kind, prop.visualSeed);
    view.root.name = `loose-prop:${prop.id}`;
    const entity = world.createTransformEntity(view.root);
    props.set(prop.id, { prop, entity, view });
    interaction.registerProp(entity, prop.id);
  }

  function removeProp(id: string): void {
    const prop = props.get(id);
    if (!prop) return;
    props.delete(id);
    interaction.unregisterProp(id);
    prop.entity.destroy();
    prop.view.dispose();
  }

  class SimulationSystem extends createSystem({ inhabitants: { required: [Inhabitant] } }) {
    private revision = -1;
    private seq = -1;
    private mirroredSession = controller.activeSession;

    update(): void {
      controller.frame();
      const runtime = controller.activeSession;
      const snapshot = controller.getSnapshot();
      const state = runtime?.state;
      // Safety and time change independently of world revisions, without allocating a snapshot.
      stateEntity.setValue(QuietHoursState, 'simulationTimeMs', state?.simulationTimeMs ?? 0);
      stateEntity.setValue(QuietHoursState, 'paused', snapshot.session?.paused ?? false);
      stateEntity.setValue(QuietHoursState, 'veilActive', snapshot.veilActive);
      stateEntity.setValue(QuietHoursState, 'seatedUpper', snapshot.seatedUpper);
      if (!state) return;
      if (this.revision === state.revision && this.seq === state.nextSeq && this.mirroredSession === runtime) return;
      this.mirroredSession = runtime;
      this.revision = state.revision;
      this.seq = state.nextSeq;
      stateEntity.setValue(QuietHoursState, 'revision', state.revision);
      stateEntity.setValue(QuietHoursState, 'phase', state.phase);
      stateEntity.setValue(QuietHoursState, 'mode', runtime!.metadata.mode);
      for (const control in CONTROL_FIELDS) {
        const target = control as SharedControl;
        stateEntity.setValue(QuietHoursState, CONTROL_FIELDS[target], state.controls[target]);
      }
      for (const entity of this.queries.inhabitants.entities) {
        const actorId = entity.getValue(Inhabitant, 'actorId');
        const actor = actorId ? state.agents[actorId] : undefined;
        if (!actor) continue;
        entity.setValue(Inhabitant, 'kind', actor.kind);
        entity.setValue(Inhabitant, 'zoneId', actor.zoneId);
        entity.setValue(Inhabitant, 'scale', actor.body.scale);
        entity.setValue(Inhabitant, 'form', actor.body.form);
        entity.setValue(Inhabitant, 'emitter', actor.emitter);
        entity.setValue(Inhabitant, 'soundPreset', actor.sound?.preset ?? 'none');
        entity.setValue(Inhabitant, 'moving', actor.motion !== null);
        entity.setValue(Inhabitant, 'intention', actor.intention?.motive ?? '');
      }
    }
  }

  class SceneSyncSystem extends createSystem({}) {
    /** The box a body occupies now, folds included: its pooled light sits at the heart of it. */
    private readonly bodyBox = new Box3();
    update(dt: number, time: number): void {
      const runtime = controller.activeSession;
      const snapshot = controller.getSnapshot();
      const mobile = navigator.hardwareConcurrency <= 8 || devicePixelRatio > 2;
      const quality = QUALITY_OVERRIDE ?? (snapshot.xrActive && mobile ? 'low' : 'high');
      if (stage.quality !== quality) {
        stage.setQuality(quality);
        bunk.reset();
        resync = true;
      }
      // The baked bounce belongs to flat sessions: an immersive session keeps the analytic fill, so a
      // bake's render-target switches never touch a headset frame (they cost FFR and MSAA).
      if (bakedLight === snapshot.xrActive) {
        bakedLight = !snapshot.xrActive;
        stage.setBakedLight(bakedLight);
      }
      if (session !== runtime) {
        session = runtime;
        resync = audioResync = roomDirty = true;
        sensors.resetSummary();
        interaction.setSessionActive(runtime !== null);
      }
      if (resync) {
        resync = false;
        for (const id of bodies.keys()) removeBody(id);
        for (const id of props.keys()) removeProp(id);
        const state = runtime?.state;
        if (state) {
          for (const id in state.agents) if (state.agents[id].present) addBody(state.agents[id]);
          for (const id in state.props) addProp(state.props[id]);
        }
      }
      stage.room.setVeil(snapshot.veilActive);
      if (runtime) stage.setControls(runtime.state.controls);
      for (const binding of bodies.values()) {
        // The state is replaced on every revision: read the actor of this frame, never the one the body was built
        // from. A body bound to its first snapshot stands where it appeared while its actor walks, resizes and
        // changes the room, and the room seems to answer nobody.
        const actor = runtime?.state.agents[binding.actor.actorId] ?? binding.actor;
        binding.actor = actor;
        if (actor.zoneId !== binding.zoneId) { binding.zoneId = actor.zoneId; binding.entity.setValue(Inhabitant, 'zoneId', actor.zoneId); }
        const sampled = actor.motion && runtime ? sampleActorPosition(runtime.state, actor.actorId, runtime.state.simulationTimeMs) : actor.position;
        binding.position.x = sampled.x; binding.position.y = sampled.y; binding.position.z = sampled.z;
        const point = layoutToWorld(sampled);
        binding.view.root.position.set(point.x, point.y, point.z);
        const extents = actor.body.extents;
        if (binding.extents.x !== extents.x || binding.extents.y !== extents.y || binding.extents.z !== extents.z) {
          binding.view.setExtents(extents);
          Object.assign(binding.extents, extents);
        }
        if (binding.form !== actor.body.form) { binding.form = actor.body.form; binding.view.setForm(actor.body.form); binding.entity.setValue(Inhabitant, 'form', actor.body.form); }
        binding.view.setEmitter(actor.emitter);
        binding.entity.setValue(Inhabitant, 'emitter', actor.emitter);
        const preset = actor.sound?.preset ?? 'none';
        if (binding.sound !== preset) { binding.sound = preset; binding.entity.setValue(Inhabitant, 'soundPreset', preset); }
        binding.view.setSound(actor.sound?.preset ?? null, (actor.sound?.gain ?? 0) / LIMITS.soundGainMax, actor.sound?.frequencyHz);
        binding.view.update(dt, (runtime?.state.simulationTimeMs ?? 0) / 1000);
      }
      for (const binding of props.values()) {
        if (binding.entity.hasComponent(Grabbed)) continue;
        const prop = runtime?.state.props[binding.prop.id] ?? binding.prop;
        binding.prop = prop;
        const point = layoutToWorld(prop.position);
        binding.view.root.position.set(point.x, point.y, point.z);
        bunk.displace(binding.view.root, prop.position);
      }
      let first: BodyBinding | null = null, second: BodyBinding | null = null;
      for (const binding of bodies.values()) {
        if (!first || binding.actor.emitter > first.actor.emitter) { second = first; first = binding; }
        else if (!second || binding.actor.emitter > second.actor.emitter) second = binding;
      }
      for (let i = 0; i < stage.room.localLights.length; i++) {
        const light = stage.room.localLights[i];
        const body = i === 0 ? first : second;
        if (!body) { light.intensity = 0; continue; }
        // The pooled lights are room-local, unlike the body entities. The light rides the box the body occupies
        // while it folds, in the body's own hue, and breathes with the surface the way that surface's radiance does.
        const point = toScene(body.position);
        const box = body.view.getBounds(this.bodyBox);
        light.position.set(point.x, point.y + (box.min.y + box.max.y) / 2, point.z);
        light.color.setHex(body.view.light.colour);
        light.intensity = body.view.light.intensity * body.view.light.level;
      }
      stage.update(dt, time);
      // A paused session keeps the frame where it is: nothing shakes or strikes until it runs again.
      bunk.update(controller.getSnapshot().session?.paused === true ? 0 : dt);
    }
  }

  class AudioSyncSystem extends createSystem({}) {
    private paused = true;
    private readonly listener = { position: frame.pose.position, yaw: 0 };
    private readonly roomState: RoomAudioState = { controls: { ceiling_light: 1, curtain: 1, window: 0, door: 0, laptop_lid: 1, laptop_screen: 0, wardrobe: 0, drawer_a: 0, drawer_b: 0 }, bodies: [] };

    update(): void {
      const runtime = controller.activeSession;
      if (!runtime) return;
      const paused = controller.getSnapshot().session?.paused ?? true;
      if (this.paused && !paused) audioResync = true;
      this.paused = paused;
      this.listener.yaw = frame.pose.yaw;
      if (frame.pose.received) audio.updateListener(this.listener);
      if (roomDirty) {
        roomDirty = false;
        this.roomState.controls = runtime.state.controls;
        this.roomState.bodies.length = 0;
        for (const body of bodies.values()) this.roomState.bodies.push({ actorId: body.actor.actorId, extents: body.actor.body.extents });
        audio.setRoom(this.roomState);
      }
      if (audioResync) {
        audioResync = false;
        audio.stopAll();
        if (!paused) for (const body of bodies.values()) if (body.actor.sound) audio.startAgentSound(body.actor.actorId, body.actor.sound, body.position);
      }
      if (!paused) for (const body of bodies.values()) if (body.actor.sound) audio.moveAgentSound(body.actor.actorId, body.position);
    }
  }

  class HumanPoseSystem extends createSystem({}) {
    update(dt: number): void {
      const runtime = controller.activeSession;
      if (!runtime || runtime.isReplay || !frame.pose.received) return;
      sensors.track(frame.pose.position, performance.now(), !controller.getSnapshot().xrActive);
      sensors.syncAgents(agentPositions);
      sensors.accumulate(dt, performance.now());
    }
  }

  world.registerSystem(SimulationSystem, { priority: 10 });
  world.registerSystem(SceneSyncSystem, { priority: 20 });
  world.registerSystem(AudioSyncSystem, { priority: 30 });
  world.registerSystem(HumanPoseSystem, { priority: 1001 });
  return {
    dispose() {
      unsubscribeEvent(); unsubscribeReplaced();
      for (const id of bodies.keys()) removeBody(id);
      for (const id of props.keys()) removeProp(id);
      world.unregisterSystem(HumanPoseSystem);
      world.unregisterSystem(AudioSyncSystem);
      world.unregisterSystem(SceneSyncSystem);
      world.unregisterSystem(SimulationSystem);
    },
  };
}
