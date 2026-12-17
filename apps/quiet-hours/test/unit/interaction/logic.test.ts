import { describe, expect, it } from 'vitest';
import { ANCHORS, UPPER_SEATED_ENVELOPE, ceilingY } from '../../../src/environment/room-layout.js';
import { commandForAnchor, ANCHOR_COMMANDS } from '../../../src/interaction/commands.js';
import { VeilFade, isInsideUpperEnvelope } from '../../../src/interaction/envelope.js';
import { restingPreview } from '../../../src/interaction/prop-preview.js';
import { canReachAnchor, canReachPoint } from '../../../src/interaction/reach.js';
import { TELEPORT_TARGETS, teleportTarget } from '../../../src/interaction/teleport-targets.js';
import { eyeTranslation, viewpoint } from '../../../src/interaction/viewpoints.js';
import { createInitialState } from '../../../src/simulation/state.js';
import { applyAction } from '../../../src/simulation/apply-action.js';
import { HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';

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
      for (const id of ['floor_standing', 'floor_seated', 'door', 'lower_bed', 'upper_bed'] as const) {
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
  it('requires an origin and accepts at most 0.85 metres', () => {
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
    // A step further into the room puts the switch out of arm's length again.
    expect(canReachPoint(state, { x: 0.95, y: 1.6, z: 0.5 }, lightSwitch)).toBe(false);
  });
  it('snaps support height but never repairs invalid XZ coordinates', () => {
    const state = createInitialState();
    const valid = restingPreview(state, { x: 0.95, y: 0.3, z: 1.5 }, 0.12, 'new-prop');
    expect(valid.position).toEqual({ x: 0.95, y: 0.06, z: 1.5 });
    expect(valid.valid).toBe(true);
    expect(restingPreview(state, { x: -1, y: 0.3, z: 1.5 }, 0.12, 'new-prop').valid).toBe(false);
  });
});
