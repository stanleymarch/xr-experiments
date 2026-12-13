/**
 * QUIET//HOURS — what the door's meeting with the bunk frame does to a body.
 *
 * The leaf is hinged on the bunk's side and swings into the room along the
 * bunk. Its room-side face closes on the aisle face of the frame as the swing
 * ends, so only the last part of a swing touches the wood: a change that
 * stays below `doorContactFrom` never does. A contact reaches whoever rests
 * on the bunk as a vibration, stronger on the upper berth, and the room as a
 * wooden knock. A body settling on or pushing off a berth shakes the same
 * frame more gently.
 *
 * Nothing here is stored: the stimuli are the door entries of
 * `controlHistory` and the `BED_VIBRATION` events of the log, read at the
 * observer's time, so a replayed session reproduces them exactly.
 */
import { ROOM, anchorByControl, colliderById } from '../environment/room-layout.js';
import type { ActorId, Sensation, Vec3, WorldEvent, WorldState } from './types.js';
import { LIMITS } from './types.js';

/** Seconds a vibration keeps fading, how much harder the upper berth takes it, and how far the frame gives before the leaf's push registers. */
export const BUNK_VIBRATION = { decaySec: 2.5, upperBerth: 1.5, frameGiveM: 0.004 } as const;
/** Berths of the one bunk frame: a change there is felt on both of them. */
export const BUNK_ZONES = ['lower_bed', 'upper_bed'] as const;

export function isBunkZone(zoneId: string): zoneId is (typeof BUNK_ZONES)[number] {
  return (BUNK_ZONES as readonly string[]).includes(zoneId);
}

/** The share of a change a body in `zoneId` takes; 0 off the bunk. */
export function bunkVibrationGain(zoneId: string): number {
  return zoneId === 'upper_bed' ? BUNK_VIBRATION.upperBerth : zoneId === 'lower_bed' ? 1 : 0;
}

/**
 * Gap in metres between the leaf's room-side face and the aisle face of the
 * bunk frame, where the frame stands nearest the hinge, at aperture
 * `aperture`. Negative once the leaf is pressed into the wood.
 */
export function doorFrameGap(aperture: number): number {
  const door = ROOM.door, frame = colliderById('bunk')!.box;
  const angle = Math.max(1e-6, Math.min(Math.PI / 2 - 1e-6, aperture * door.maxSwingRad));
  const half = door.leafThickness / 2, along = frame.min.z - door.hingeZ, across = frame.min.x - door.hingeX;
  // The point of the face that first reaches the frame's aisle face: where the face crosses the frame's near end.
  const faceX = (half - along * Math.cos(angle)) / Math.sin(angle);
  return across - faceX;
}

/**
 * Aperture from which the leaf is on the wood. The frame gives a few
 * millimetres before it answers; Infinity when the swing cannot reach it.
 */
export function doorContactFrom(): number {
  let low = 0, high = 1;
  if (doorFrameGap(high) > BUNK_VIBRATION.frameGiveM) return Infinity;
  if (doorFrameGap(low) <= BUNK_VIBRATION.frameGiveM) return 0;
  for (let index = 0; index < 40; index += 1) {
    const middle = (low + high) / 2;
    if (doorFrameGap(middle) <= BUNK_VIBRATION.frameGiveM) high = middle;
    else low = middle;
  }
  return high;
}

export interface DoorContact {
  contact: boolean;
  /** 0.35 .. 1: how hard the frame takes it, by the swing that was still moving when the leaf arrived. */
  level: number;
}

/**
 * Whether a change of the aperture from `before` to `after` puts the leaf on
 * the bunk frame, and how hard. A swing that ends before the wood, or starts
 * after it on the way back, touches nothing.
 */
export function doorContact(before: number, after: number): DoorContact {
  const from = doorContactFrom();
  if (from === Infinity || Math.max(before, after) < from) return { contact: false, level: 0 };
  // Pulled off the wood, or moved while on it: a drag, not a blow.
  if (before >= from) return { contact: true, level: 0.35 };
  const swing = Math.min(1, (from - before) / from);
  return { contact: true, level: Math.round((0.4 + 0.6 * swing) * 1000) / 1000 };
}

/** Peak of one door change for the lower berth; the upper berth takes it 1.5 times harder. */
export function bunkVibrationLevel(level: number): number {
  return Math.min(1, Math.max(0, level));
}

/**
 * Vibrations still fading for a body in `zoneId` at simulation time `now`,
 * oldest first; undefined when it feels none. Door contacts come from the
 * control history, a body's own settling from the `BED_VIBRATION` events of
 * `events`. Each entry names the event that caused it.
 */
export function bunkSensations(state: WorldState, zoneId: string, now: number, events: readonly WorldEvent[] = []): Sensation[] | undefined {
  const gain = bunkVibrationGain(zoneId);
  if (gain === 0) return undefined;
  const decayMs = BUNK_VIBRATION.decaySec * 1000, history = state.controlHistory;
  const felt: { time: number; seq: number; by: ActorId; source: Sensation['source']; level: number }[] = [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const change = history[index];
    if (now - change.simulationTimeMs >= decayMs) break;
    if (change.target !== 'door' || change.after === undefined) continue;
    const contact = doorContact(change.after - change.delta, change.after);
    if (!contact.contact) continue;
    felt.push({ time: change.simulationTimeMs, seq: change.seq, by: change.actorId, source: 'door', level: contact.level });
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.action !== 'BED_VIBRATION') continue;
    const ageMs = now - event.simulationTimeMs;
    if (ageMs >= decayMs) break;
    const value = event.value as { source?: string; level?: number } | undefined;
    if (value?.source !== 'body' || typeof value.level !== 'number') continue;
    felt.push({ time: event.simulationTimeMs, seq: event.causeSeq ?? event.seq, by: event.actorId, source: 'body', level: value.level });
  }
  let sensations: Sensation[] | undefined;
  for (const item of felt.sort((a, b) => a.time - b.time || a.seq - b.seq)) {
    const ageMs = now - item.time;
    if (ageMs < 0) continue;
    const level = Math.round(bunkVibrationLevel(item.level) * gain * (1 - ageMs / decayMs) * 1000) / 1000;
    if (level > 0) (sensations ??= []).push({ kind: 'vibration', source: item.source, level, ageSec: Math.round(ageMs) / 1000, seq: item.seq, by: item.by });
    if (sensations?.length === LIMITS.sensations) break;
  }
  return sensations;
}

/**
 * Loudness of the knock a door contact makes for a listener: air-borne
 * everywhere, plus the share a berth of their own takes through the frame.
 */
export function doorKnockGain(level: number, listenerZoneId: string | null): number {
  return bunkVibrationLevel(level) * (1 + bunkVibrationGain(listenerZoneId ?? ''));
}

/** Where the knock comes from: the long face of the bunk frame the leaf runs along, at its door end and handle height. */
export function bunkFrameContact(): Vec3 {
  const frame = colliderById('bunk')!.box, hingeX = ROOM.door.hingeX;
  return { x: hingeX - frame.min.x < frame.max.x - hingeX ? frame.min.x : frame.max.x, y: anchorByControl('door')!.position.y, z: frame.min.z };
}
