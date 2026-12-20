import { describe, expect, it } from 'vitest';
import { ANCHORS, UPPER_SEATED_ENVELOPE, ceilingY } from '../../../src/environment/room-layout.js';
import { LAMP_CUT_IN } from '../../../src/environment/room/lighting.js';
import { commandForAnchor, ANCHOR_COMMANDS } from '../../../src/interaction/commands.js';
import { VeilFade, isInsideUpperEnvelope } from '../../../src/interaction/envelope.js';
import { restingPreview } from '../../../src/interaction/prop-preview.js';
import { canReachAnchor, canReachPoint } from '../../../src/interaction/reach.js';
import { TELEPORT_TARGETS, teleportTarget } from '../../../src/interaction/teleport-targets.js';
import { eyeTranslation, viewpoint } from '../../../src/interaction/viewpoints.js';
import { createInitialState } from '../../../src/simulation/state.js';
import { applyAction } from '../../../src/simulation/apply-action.js';
import { advanceWorld } from '../../../src/simulation/advance.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../../src/simulation/types.js';
import type { Vec3 } from '../../../src/simulation/types.js';
import { dist } from '../../../src/environment/room-layout.js';

describe('upper berth safety', () => {
  it('includes exact envelope borders and rejects beyond each border', () => {
    const e = UPPER_SEATED_ENVELOPE;
    for (const x of e.x) for (const z of e.z) {
      expect(isInsideUpperEnvelope({ x, z, y: e.eyesYMin })).toBe(true);
      const top = ceilingY(x, z) - e.ceilingMargin;
      expect(isInsideUpperEnvelope({ x, z, y: top })).toBe(true);
      expect(isInsideUpperEnvelope({ x, z, y: top + 0.0001 })).toBe(false);
    }
    expect(isInsideUpperEnvelope({ x: e.x[0] - 0.0001, y: 2, z: 1 })).toBe(false);
    expect(isInsideUpperEnvelope({ x: e.x[1] + 0.0001, y: 2, z: 1 })).toBe(false);
    expect(isInsideUpperEnvelope({ x: 1.68, y: 2, z: e.z[0] - 0.0001 })).toBe(false);
    expect(isInsideUpperEnvelope({ x: 1.68, y: 2, z: e.z[1] + 0.0001 })).toBe(false);
    expect(isInsideUpperEnvelope({ x: 1.68, y: e.eyesYMin - 0.0001, z: 1 })).toBe(false);
    expect(isInsideUpperEnvelope({ x: NaN, y: 2, z: 1 })).toBe(false);
  });
  it('follows the asymmetric sloping ceiling, not a constant Y maximum', () => {
    expect(isInsideUpperEnvelope({ x: 1.35, y: 2.4, z: 1 })).toBe(true);
    expect(isInsideUpperEnvelope({ x: 2.1, y: 2.4, z: 1 })).toBe(false);
  });
  it('fades over one real second, reverses without jumps, and clamps', () => {
    const veil = new VeilFade();
    expect(veil.update(true, 0.25)).toBe(0.25);
    expect(veil.active).toBe(true);
    expect(veil.update(true, 0.75)).toBe(1);
    expect(veil.update(true, 5)).toBe(1);
    expect(veil.update(false, 0.4)).toBeCloseTo(0.6);
    expect(veil.update(true, 0.2)).toBeCloseTo(0.8);
    expect(veil.update(false, 1)).toBe(0);
    veil.reset();
    expect(veil.active).toBe(false);
  });
});

describe('authored viewpoints', () => {
  it('uses the authored eye heights', () => {
    expect(viewpoint('floor_standing').eyes.y).toBe(1.6);
    expect(viewpoint('floor_seated').eyes.y).toBe(1.1);
    expect(viewpoint('lower_bed').eyes.y).toBe(0.82);
    expect(viewpoint('upper_bed').eyes).toEqual({ x: 1.68, y: 2.05, z: 1.05 });
    expect(viewpoint('window_bed').eyes).toEqual({ x: 0.95, y: 1.08, z: 2.78 });
  });
  it('offers the window bed as the only stance from which the curtain and the window are within reach', () => {
    expect(viewpoint('window_bed')).toMatchObject({ stance: 'lower_bed', seated: true });
    const state = createInitialState();
    for (const anchorId of ['curtain_pull', 'window_latch'] as const) {
      expect(canReachAnchor(state, viewpoint('window_bed').eyes, anchorId), anchorId).toBe(true);
      for (const id of ['floor_standing', 'floor_seated', 'door', 'ladder', 'lower_bed', 'upper_bed'] as const) {
        expect(canReachAnchor(state, viewpoint(id).eyes, anchorId), `${anchorId} from ${id}`).toBe(false);
      }
    }
    // The end of the aisle is as close as a walking visitor gets, and it is still out of reach.
    expect(canReachAnchor(state, { x: 0.95, y: 1.6, z: 2.28 }, 'curtain_pull')).toBe(false);
    // A seated head fits between the eyes and the window soffit.
    const { x, y, z } = viewpoint('window_bed').eyes;
    expect(ceilingY(x, z)).toBeGreaterThan(y + 0.4);
  });
  it('looks straight at the light switch from where it and the door handle are within reach', () => {
    const door = viewpoint('door');
    expect(door).toMatchObject({ stance: 'floor', seated: true });
    const state = createInitialState();
    for (const anchorId of ['light_switch', 'door_handle'] as const) {
      expect(canReachAnchor(state, door.eyes, anchorId), anchorId).toBe(true);
    }
    // The aim starts on the switch: the view direction passes within two degrees of it.
    const pitch = door.pitch ?? 0;
    const forward = { x: Math.sin(door.yaw) * Math.cos(pitch), y: Math.sin(pitch), z: Math.cos(door.yaw) * Math.cos(pitch) };
    const anchor = ANCHORS.find((item) => item.id === 'light_switch')!.position;
    const to = { x: anchor.x - door.eyes.x, y: anchor.y - door.eyes.y, z: anchor.z - door.eyes.z };
    expect((forward.x * to.x + forward.y * to.y + forward.z * to.z) / Math.hypot(to.x, to.y, to.z)).toBeGreaterThan(0.999);
    // Standing a step inside the room, clear of the door's swing.
    expect(door.eyes.z).toBeGreaterThan(0.3);
  });
  it('computes one origin translation independent of physical starting height', () => {
    const target = viewpoint('upper_bed').eyes;
    for (const y of [1.1, 1.6, 1.9]) {
      const from = { x: 0.95, y, z: 0.18 };
      const delta = eyeTranslation(from, target);
      expect({ x: from.x + delta.x, y: from.y + delta.y, z: from.z + delta.z }).toEqual(target);
    }
  });
});

describe('human reach and command mapping', () => {
  it('requires an origin and reaches 0.85 metres from the eyes for a point at eye level', () => {
    const state = createInitialState();
    expect(canReachAnchor(state, null, 'light_switch')).toBe(false);
    expect(canReachAnchor(state, { x: 0.44, y: 1, z: 0.88 }, 'light_switch')).toBe(true);
    expect(canReachAnchor(state, { x: 0.44, y: 1, z: 0.881 }, 'light_switch')).toBe(false);
    expect(canReachAnchor(state, { x: 1, y: 1, z: 1 }, 'unknown')).toBe(false);
    // Where the visitor enters, the switch by the wardrobe is within an arm's length; the window is not.
    expect(canReachAnchor(state, viewpoint('floor_standing').eyes, 'light_switch')).toBe(true);
    expect(canReachAnchor(state, viewpoint('floor_standing').eyes, 'window_latch')).toBe(false);
  });
  it('uses shared occluders instead of distance alone', () => {
    const state = createInitialState();
    const origin = { x: 0.6, y: 0.2, z: 1.46 };
    expect(canReachPoint(state, origin, { x: 0.2, y: 0.8, z: 1.46 })).toBe(false);
    expect(canReachPoint(state, origin, { x: 0.6, y: 0.8, z: 1.46 })).toBe(true);
  });
  it('maps every authored anchor to its shared resource, with aperture semantics', () => {
    const state = createInitialState();
    for (const anchor of ANCHORS) {
      const command = commandForAnchor(anchor.id, state.controls);
      expect(command?.action).toBe(ANCHOR_COMMANDS[anchor.id as keyof typeof ANCHOR_COMMANDS]);
      expect(command).not.toBeNull();
    }
    expect(commandForAnchor('door_handle', { ...state.controls, door: 0 })).toEqual({ action: 'SET_DOOR', target: 'door', value: 1 });
    expect(commandForAnchor('curtain_pull', { ...state.controls, curtain: 1 })).toEqual({ action: 'SET_CURTAIN', target: 'curtain', value: 0 });
    expect(commandForAnchor('laptop', { ...state.controls, laptop_lid: 0 })).toEqual({ action: 'SET_LAPTOP', target: 'laptop', value: 1 });
    expect(commandForAnchor('light_switch', { ...state.controls, ceiling_light: 1 })).toEqual({ action: 'SET_LIGHT', target: 'ceiling_light', value: 0 });
    expect(commandForAnchor('unknown', state.controls)).toBeNull();
  });
  it('presses the light switch as a rocker: one press from a burning lamp is off and one press from a dark room is on, whatever level a composition left it at', () => {
    const state = createInitialState();
    const press = (ceiling_light: number) => commandForAnchor('light_switch', { ...state.controls, ceiling_light });
    for (const level of [1, 0.75, 0.4, 0.25, LAMP_CUT_IN + 1e-6]) expect(press(level), `from ${level}`).toEqual({ action: 'SET_LIGHT', target: 'ceiling_light', value: 0 });
    for (const level of [0, 0.05, LAMP_CUT_IN]) expect(press(level), `from ${level}`).toEqual({ action: 'SET_LIGHT', target: 'ceiling_light', value: 1 });
  });
  it('lets the visitor swap the lamp between off and on press after press, with nothing left in between', () => {
    const state = createInitialState();
    applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
    const seen: number[] = [];
    for (const expected of [0, 1, 0]) {
      const result = applyAction(state, HUMAN_ACTOR_ID, commandForAnchor('light_switch', state.controls)!, { mode: 'C', layer: 'human', humanOrigin: viewpoint('door').eyes });
      expect(result.status, `press ${seen.length + 1}`).toBe('accepted');
      seen.push(state.controls.ceiling_light);
      expect(state.controls.ceiling_light).toBe(expected);
      advanceWorld(state, state.simulationTimeMs + LIMITS.lightMinIntervalMs);
    }
    expect(seen).toEqual([0, 1, 0]);
  });
});

describe('a visitor bends for what is below the eyes', () => {
  const handle = (anchorId: string): Vec3 => ANCHORS.find((anchor) => anchor.id === anchorId)!.position;

  it('takes a drawer handle from the floor in front of it, where an upright arm never reaches it, and not from across the room', () => {
    const state = createInitialState(), drawer = handle('drawer_a_handle');
    // In the aisle beside the nightstand the eyes stand 1.18 m above the handle and 0.45 m from it: 1.26 m away, past an upright arm's 0.85 m.
    const beside = { x: 0.93, y: 1.6, z: 1.45 };
    expect(dist(beside, drawer)).toBeGreaterThan(LIMITS.humanReach);
    expect(canReachAnchor(state, beside, 'drawer_a_handle')).toBe(true);
    // Hugging the bunk side of the aisle the visitor is 0.65 m from the handle: still within a stooped body's reach.
    expect(canReachAnchor(state, { x: 1.13, y: 1.6, z: 1.45 }, 'drawer_a_handle')).toBe(true);
    // From the doorway, from the next nightstand, from the door stance and from the berths it stays out of reach.
    for (const eyes of [viewpoint('floor_standing').eyes, { x: 0.93, y: 1.6, z: 2.05 }, viewpoint('door').eyes, viewpoint('lower_bed').eyes, viewpoint('upper_bed').eyes]) {
      expect(canReachAnchor(state, eyes, 'drawer_a_handle'), `from ${eyes.x}, ${eyes.y}, ${eyes.z}`).toBe(false);
    }
  });

  it('takes the wardrobe from the floor stance by a stoop, and from where a session stands the visitor with an upright arm', () => {
    const state = createInitialState(), wardrobe = handle('wardrobe_handle');
    // A session stands the visitor by the door, a step from the wardrobe: the handle is within an arm's 0.85 m of the eyes.
    const entrance = TELEPORT_TARGETS.find((item) => item.zoneId === 'entrance_zone')!.position;
    expect(dist({ ...entrance, y: 1.6 }, wardrobe)).toBeLessThan(LIMITS.humanReach);
    expect(canReachAnchor(state, { ...entrance, y: 1.6 }, 'wardrobe_handle')).toBe(true);
    // From the floor stance in the doorway the handle is 0.87 m from the eyes and 0.63 m from the feet: a stoop takes it.
    const start = viewpoint('floor_standing').eyes;
    expect(dist(start, wardrobe)).toBeGreaterThan(LIMITS.humanReach);
    expect(canReachAnchor(state, start, 'wardrobe_handle')).toBe(true);
  });

  it('closes the wardrobe by the handle of the open leaf beside the visitor, the handle the simulation judges by', () => {
    const state = createInitialState(), pastTheWardrobe = { x: 1.1, y: 1.6, z: 1.3 };
    expect(canReachAnchor(state, pastTheWardrobe, 'wardrobe_handle')).toBe(false);
    state.controls.wardrobe = 1;
    expect(canReachAnchor(state, pastTheWardrobe, 'wardrobe_handle')).toBe(true);
    const closed = applyAction(state, HUMAN_ACTOR_ID, { action: 'SET_STORAGE', target: 'wardrobe', value: 0 }, { mode: 'C', layer: 'human', humanOrigin: pastTheWardrobe });
    expect(closed.status, closed.event.reasonCode).toBe('accepted');
  });

  it('judges what blocks a stooped reach from the stooped eyes, and reaches nothing below what a stoop goes to', () => {
    const state = createInitialState(), eyes = { x: 0.75, y: 1.6, z: 0.5 };
    // The floor by the door is a stoop's reach from the entrance area.
    expect(canReachPoint(state, eyes, { x: 0.75, y: 0.15, z: 0.2 })).toBe(true);
    // With the wardrobe open, its door-side leaf swings out over that floor: the leaf is in the way of a stooped reach.
    state.controls.wardrobe = 1;
    expect(canReachPoint(state, eyes, { x: 0.75, y: 0.15, z: 0.2 })).toBe(false);
    // Lower than 0.15 m nothing is reached: that takes a knee.
    state.controls.wardrobe = 0;
    expect(canReachPoint(state, eyes, { x: 0.75, y: 0.1, z: 0.3 })).toBe(false);
  });
});

describe('named teleports and prop previews', () => {
  it('offers only floor centres, rejecting occupied or reserved capacity', () => {
    const state = createInitialState();
    expect(TELEPORT_TARGETS.map((item) => item.zoneId)).toEqual(['entrance_zone', 'cabinet_zone', 'floor_zone_01', 'floor_zone_02', 'floor_zone_03']);
    expect(teleportTarget(state, 'floor_zone_01')?.blocked).toBe(false);
    expect(teleportTarget(state, 'upper_bed')).toBeNull();
    applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
    const resident = state.agents['RESIDENT//01'];
    resident.zoneId = 'floor_zone_01';
    resident.position = { x: 0.93, y: 0, z: 1.46 };
    expect(teleportTarget(state, 'floor_zone_01')?.blocked).toBe(true);
    resident.zoneId = 'lower_bed';
    resident.position = { x: 1.8, y: 0.45, z: 1.46 };
    resident.reservation = 'floor_zone_01';
    expect(teleportTarget(state, 'floor_zone_01')?.blocked).toBe(true);
  });
  it('rejects a free zone when the actual human footprint overlaps a neighbouring body', () => {
    const state = createInitialState();
    applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
    const resident = state.agents['RESIDENT//01'];
    resident.zoneId = 'cabinet_zone';
    resident.position = { x: 0.93, y: 0, z: 1.2 };
    expect(teleportTarget(state, 'floor_zone_01')?.blocked).toBe(true);
  });
  it('stands an arriving visitor a step toward the light switch, within reach of it', () => {
    const state = createInitialState();
    const entrance = TELEPORT_TARGETS.find((item) => item.zoneId === 'entrance_zone')!;
    const lightSwitch = ANCHORS.find((item) => item.id === 'light_switch')!.position;
    expect(canReachPoint(state, { ...entrance.position, y: 1.6 }, lightSwitch)).toBe(true);
    // A stoop carries the reach 0.7 m from the feet, so a step further in still takes the switch; by the wardrobe it is out of reach.
    expect(canReachPoint(state, { x: 0.95, y: 1.6, z: 0.5 }, lightSwitch)).toBe(true);
    expect(canReachPoint(state, { x: 0.95, y: 1.6, z: 0.9 }, lightSwitch)).toBe(false);
  });
  it('snaps support height but never repairs invalid XZ coordinates', () => {
    const state = createInitialState();
    const valid = restingPreview(state, { x: 0.95, y: 0.3, z: 1.5 }, 0.12, 'new-prop');
    expect(valid.position).toEqual({ x: 0.95, y: 0.06, z: 1.5 });
    expect(valid.valid).toBe(true);
    expect(restingPreview(state, { x: -1, y: 0.3, z: 1.5 }, 0.12, 'new-prop').valid).toBe(false);
  });
});
