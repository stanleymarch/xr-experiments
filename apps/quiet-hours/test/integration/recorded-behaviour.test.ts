/**
 * The published recordings, read as evidence for the behaviour the concept
 * declares. A bodily intervention of the human becomes a condition an
 * inhabitant observes and answers, and an inhabitant's composition for the
 * other one is realised in the room: a breathing light on its own body, a
 * sound, and objects laid along the edge of the audience's place. The
 * recordings are never edited, so these facts hold for what visitors replay.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZONES } from '../../src/environment/room-layout.js';
import type { Change, Composition, SessionEnvelope, WorldEvent } from '../../src/simulation/types.js';

const recording = (id: string): SessionEnvelope =>
  JSON.parse(readFileSync(resolve('public/replays', `${id}.json`), 'utf8')) as SessionEnvelope;
const accepted = (events: WorldEvent[], action: string): WorldEvent[] => events.filter((event) => event.action === action && event.status === 'accepted');
const ofMotive = (events: WorldEvent[], motive: string): WorldEvent[] => events.filter((event) => event.motive === motive);
function change<K extends Change['kind']>(event: WorldEvent, kind: K): Extract<Change, { kind: K }> | undefined {
  return event.changes.find((entry): entry is Extract<Change, { kind: K }> => entry.kind === kind);
}
const compositions = (events: WorldEvent[]): Record<string, Composition> =>
  Object.fromEntries(accepted(events, 'SET_COMPOSITION')
    .map((event) => change(event, 'composition')?.after)
    .filter((composition): composition is Composition => composition !== undefined)
    .map((composition) => [composition.id, composition]));

describe('a session where the human raises the shared light (recorded-free-router-02)', () => {
  const events = recording('recorded-free-router-02').events;
  const human = events.findIndex((event) => event.layer === 'human' && event.action === 'SET_LIGHT');

  it('begins with the human raising the ceiling light through the shared validation', () => {
    expect(human).toBeGreaterThan(-1);
    expect(events[human].status).toBe('accepted');
    expect(events[human].value).toBe(0.6);
  });

  it('a resident answers at once through its behaviour layer', () => {
    const answer = events[human + 1];
    expect(answer.layer).toBe('behaviour');
    expect(answer.actorId).toBe('RESIDENT//01');
    expect(answer.action).toBe('SET_LIGHT');
    expect(answer.value as number).toBeLessThan(0.6);
    expect(answer.motive).toMatch(/^drive:illumination/u);
  });

  it('its slower cognitive layer then revises its own preference, rules and memory', () => {
    const revision = events.slice(human + 2, human + 7).filter((event) => event.layer === 'cognitive');
    expect(revision.every((event) => event.actorId === 'RESIDENT//01')).toBe(true);
    expect(revision.some((event) => event.action === 'UPDATE_PREFERENCE')).toBe(true);
    const rules = accepted(revision, 'SET_RULES').flatMap((event) => change(event, 'rules')?.after ?? []);
    expect(rules.some((rule) => rule.when.kind === 'changedBy' && rule.when.actor === 'human' && rule.when.target === 'ceiling_light')).toBe(true);
    const memory = accepted(revision, 'UPDATE_MEMORY').map((event) => change(event, 'memory')?.added.text).join(' ');
    expect(memory).toMatch(/human/iu);
    expect(memory).toMatch(/0\.6/u);
  });
});

describe('two inhabitants composing for each other (recorded-free-router-03)', () => {
  const events = recording('recorded-free-router-03').events;
  const byId = compositions(events);

  it('each composition is dedicated to the other inhabitant', () => {
    const ids = Object.keys(byId);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    for (const [actor, composition] of Object.entries(events.flatMap((event) => accepted([event], 'SET_COMPOSITION')).map((event) => [event.actorId, change(event, 'composition')!.after!] as const))) {
      expect(composition.audience).not.toBe('self');
      expect(composition.audience).not.toBe(actor);
    }
  });

  it('a breathing light stays within its level and keeps swinging', () => {
    const light = Object.values(byId).find((composition) => composition.light?.principle === 'breathing' && composition.light.target === 'own_emitter');
    expect(light).toBeDefined();
    const emitter = ofMotive(accepted(events, 'SET_LOCAL_LIGHT'), `composition:${light!.id}`).map((event) => change(event, 'actorEmitter')!.after);
    expect(emitter.length).toBeGreaterThanOrEqual(6);
    expect(Math.max(...emitter)).toBeLessThanOrEqual(light!.light!.level * 1.02);
    expect(Math.min(...emitter)).toBeLessThanOrEqual(light!.light!.level * 0.45);
    // Breathing alternates: no two steps in a row in the same direction.
    const directions = emitter.slice(1).map((value, index) => Math.sign(value - emitter[index]));
    expect(directions.slice(1).every((direction, index) => direction === -directions[index])).toBe(true);
  });

  it('the sound follows the composed principle and never exceeds its gain', () => {
    for (const composition of Object.values(byId)) {
      if (!composition.acoustic) continue;
      const sounds = ofMotive(accepted(events, 'PLAY_SOUND').concat(accepted(events, 'MODULATE_SOUND')), `composition:${composition.id}`)
        .map((event) => change(event, 'actorSound')!.sound!);
      expect(sounds.length).toBeGreaterThan(0);
      // The composed gain is a ceiling, and a drift stays around the composed pitch.
      for (const sound of sounds) expect(sound.gain).toBeLessThanOrEqual(composition.acoustic.gain + 1e-9);
      if (composition.acoustic.principle === 'rustle-drift') {
        for (const sound of sounds) expect(Math.abs(sound.frequencyHz / composition.acoustic.frequencyHz - 1)).toBeLessThanOrEqual(0.13);
      }
    }
  });

  it('an edge arrangement lays both objects on one border of the audience\u2019s place', () => {
    const edge = Object.values(byId).find((composition) => composition.spatial?.principle === 'edge');
    expect(edge).toBeDefined();
    const zone = ZONES.find((entry) => entry.id === edge!.spatial!.anchor)!;
    const finalPosition = new Map<string, { x: number; y: number; z: number }>();
    for (const event of ofMotive(events, `composition:${edge!.id}`)) {
      const placed = change(event, 'propAdd');
      if (placed) finalPosition.set(placed.prop.id, placed.prop.position);
      const moved = change(event, 'propMove');
      if (moved) finalPosition.set(moved.propId, moved.after);
    }
    const positions = [...finalPosition.values()];
    expect(positions.length).toBe(edge!.spatial!.count);
    for (const position of positions) {
      expect(position.x).toBeGreaterThanOrEqual(zone.rect.x[0] - 1e-9);
      expect(position.x).toBeLessThanOrEqual(zone.rect.x[1] + 1e-9);
      expect(position.z).toBeGreaterThanOrEqual(zone.rect.z[0] - 1e-9);
      expect(position.z).toBeLessThanOrEqual(zone.rect.z[1] + 1e-9);
    }
    // One border: every object sits within 20 cm of the same side of the zone.
    const distances = positions.map((position) => ({
      west: position.x - zone.rect.x[0], east: zone.rect.x[1] - position.x,
      south: position.z - zone.rect.z[0], north: zone.rect.z[1] - position.z,
    }));
    for (const side of ['west', 'east', 'south', 'north'] as const) {
      if (distances.every((entry) => entry[side] <= 0.2)) return;
    }
    expect.fail(`no common border for ${JSON.stringify(positions)} in ${zone.id}`);
  });

  it('the composer walks to the audience\u2019s place to compose', () => {
    // A composer already in its audience's place need not walk; one that is elsewhere walks there.
    const moves = Object.keys(byId).flatMap((id) => ofMotive(accepted(events, 'MOVE'), `composition:${id}`).map((event) => ({ id, motion: change(event, 'actorMotion')!.motion! })));
    expect(moves.length).toBeGreaterThan(0);
    for (const { id, motion } of moves) expect(motion.reservedZone).toBe(byId[id]!.spatial?.anchor);
  });
});
