import { describe, expect, it } from 'vitest';
import { COLLIDERS, zoneById } from '../../src/environment/room-layout.js';
import type { AABB } from '../../src/simulation/types.js';
import { HUMAN_ACTOR_ID, LIMITS } from '../../src/simulation/types.js';
import { bodyBox, boxesOverlap, intersectsStorage } from '../../src/simulation/spatial.js';
import { sampleActorPosition } from '../../src/simulation/advance.js';
import { MockProvider, rig } from '../unit/agents/fixtures.js';
import type { AgentRig } from '../unit/agents/fixtures.js';

/** How far two boxes are apart, as the crow flies; 0 when they overlap. */
function clearance(a: AABB, b: AABB): number {
  if (boxesOverlap(a, b)) return 0;
  return Math.hypot(...(['x', 'y', 'z'] as const).map((axis) => Math.max(b.min[axis] - a.max[axis], a.min[axis] - b.max[axis], 0)));
}
/**
 * Runs an autonomous session, nobody at the controls, a tick four times a
 * second, and returns every sampled moment at which two bodies shared a place
 * or a body was in the furniture, less than a hand's width from another body.
 */
async function live(test: AgentRig, minutes: number): Promise<string[]> {
  const problems: string[] = [];
  for (let time = 250; time <= minutes * 60_000; time += 250) {
    await test.tick(time);
    const state = test.state, bodies = Object.values(state.agents).filter((actor) => actor.present).map((actor) => {
      const position = sampleActorPosition(state, actor.actorId, time);
      // The furniture a body's own zones are made of is not furniture to it: the bed it lies on, the bunk it climbs.
      const hosts = new Set([zoneById(actor.zoneId)?.hostCollider, zoneById(actor.motion?.reservedZone)?.hostCollider]);
      return { actor, position, box: bodyBox(position, actor.body.extents), hosts };
    });
    for (const [index, one] of bodies.entries()) {
      const where = `${one.actor.actorId} ${one.actor.motion ? `from ${one.actor.zoneId} to ${one.actor.motion.reservedZone}` : `at ${one.actor.zoneId}`} at ${one.position.x.toFixed(2)},${one.position.y.toFixed(2)},${one.position.z.toFixed(2)}`;
      const collider = COLLIDERS.find((item) => item.floor && !one.hosts.has(item.id) && boxesOverlap(one.box, item.box));
      if (collider) problems.push(`t=${time} ${where} is inside the ${collider.id}`);
      if (intersectsStorage(state, one.position, one.actor.body.extents)) problems.push(`t=${time} ${where} is inside open storage`);
      for (const other of bodies.slice(index + 1)) {
        const room = clearance(one.box, other.box);
        if (room < LIMITS.bodyGap - 1e-6) problems.push(`t=${time} ${where} is ${room.toFixed(3)} m from ${other.actor.actorId}`);
      }
    }
  }
  return problems;
}

describe('an autonomous session', () => {
  it('never has two bodies in one place, nor a body in the furniture, sampled four times a second for four minutes', async () => {
    for (const options of [{ mode: 'A' as const, seed: 178 }, { mode: 'A' as const, seed: 80 }]) {
      const test = rig(null, options);
      const problems = await live(test, 4);
      expect(problems.slice(0, 5), JSON.stringify(options)).toEqual([]);
      // The session went on: both bodies moved about, and nobody stood in for the visitor.
      expect(test.events.some((event) => event.actorId === HUMAN_ACTOR_ID && event.action !== 'BEGIN_COHABITATION')).toBe(false);
      for (const actorId of ['RESIDENT//01', 'RESIDENT//02']) expect(test.events.some((event) => event.actorId === actorId && event.action === 'MOVE' && event.status === 'accepted'), `${actorId} moved`).toBe(true);
      test.runtime.dispose();
    }
  });

  it('shows in the journal a wait and a yield when the way is contested', async () => {
    const test = rig(null, { mode: 'A', seed: 178 });
    const problems = await live(test, 4);
    expect(problems.slice(0, 5)).toEqual([]);
    const journal = test.runtime.getLab().behaviour;
    const waits = journal.filter((entry) => entry.intention.startsWith('wait:'));
    const yields = journal.filter((entry) => entry.intention === 'yield');
    expect(waits.length).toBeGreaterThan(0);
    // Each wait put in as a move is refused on record with the body that stands in the way.
    const refusedWaits = journal.filter((entry) => entry.intention.startsWith('wait:') && entry.action === 'MOVE');
    expect(refusedWaits.length).toBeGreaterThan(0);
    const named = test.events.filter((event) => event.status === 'rejected' && event.action === 'MOVE' && event.motive?.startsWith('recovery:wait:'));
    expect(named).toHaveLength(refusedWaits.length);
    expect(named.every((event) => event.reasonDetail?.endsWith('stands in the way.'))).toBe(true);
    // A yield is a body's own answer to a voice, or a flare, raised at it, and it comes after that call.
    expect(yields.length).toBeGreaterThan(0);
    for (const yielded of yields) {
      const call = test.events.find((event) => event.addressee === yielded.actorId && event.status === 'accepted' && event.motive?.startsWith('recovery:wait:') && event.simulationTimeMs <= yielded.simulationTimeMs);
      expect(call, `${yielded.actorId} gave way at ${yielded.simulationTimeMs}`).toBeDefined();
      expect(yielded).toMatchObject({ action: 'MOVE', status: 'accepted', motive: 'drive:yield' });
    }
    test.runtime.dispose();
  });

  it('keeps the room to the same rules when the mind says nothing and only the behaviour layer lives', async () => {
    const test = rig(new MockProvider('local', () => '{"waitSec":60}'), { seed: 178 });
    const problems = await live(test, 4);
    expect(problems.slice(0, 5)).toEqual([]);
    test.runtime.dispose();
  });
});
