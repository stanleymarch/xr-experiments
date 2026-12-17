import { describe, expect, it } from 'vitest';
import { STORAGE, inStorageSweep, storageHandle, storageObstacles, storagePose, wardrobeHandles } from '../../../src/environment/room-layout.js';
import { applyAction } from '../../../src/simulation/apply-action.js';
import { advanceWorld } from '../../../src/simulation/advance.js';
import { replayEvents } from '../../../src/simulation/replay.js';
import { computeExtents, createInitialState, postureForZone } from '../../../src/simulation/state.js';
import { actorCanReach, bodyBox, boxesOverlap, findFreeSpot, intersectsStorage, planPath } from '../../../src/simulation/spatial.js';
import type { ActionCommand, ActionContext, Vec3, WorldEvent, WorldState } from '../../../src/simulation/types.js';
import { HUMAN_ACTOR_ID } from '../../../src/simulation/types.js';

const A = 'RESIDENT//01', B = 'RESIDENT//02', V = 'VISITOR//01';
const ctx: ActionContext = { mode: 'C', layer: 'behaviour' };

/** Both inhabitants at home; the visitor stands in the far corner, out of everybody's way. */
function room(): WorldState {
  const state = createInitialState();
  applyAction(state, HUMAN_ACTOR_ID, { action: 'BEGIN_COHABITATION' }, { mode: 'C', layer: 'human' });
  state.human.position = { x: 0.3, y: 0, z: 3.25 };
  return state;
}
/** Walks a body to a zone and lets it arrive. */
function arriveAt(state: WorldState, actorId: string, zoneId: string): void {
  const result = applyAction(state, actorId, { action: 'MOVE', target: zoneId }, ctx);
  expect(result.status, `${actorId} to ${zoneId}: ${result.event.reasonCode ?? ''}`).toBe('accepted');
  const motion = state.agents[actorId].motion!;
  advanceWorld(state, motion.startTimeMs + motion.durationMs);
  expect(state.agents[actorId].zoneId).toBe(zoneId);
}
/** Puts a body on a zone's best free spot without a walk, for cases that are not about the walking. */
function standIn(state: WorldState, actorId: string, zoneId: string): void {
  const actor = state.agents[actorId];
  const spot = findFreeSpot(state, zoneId, actor.body.extents, actorId);
  expect(spot, `a free spot in ${zoneId}`).not.toBeNull();
  Object.assign(actor, { zoneId, position: spot, motion: null, reservation: null });
}
function storage(state: WorldState, actorId: string, target: 'wardrobe' | 'drawer_a' | 'drawer_b', value: number, origin?: Vec3) {
  const command: ActionCommand = { action: 'SET_STORAGE', target, value };
  return actorId === HUMAN_ACTOR_ID
    ? applyAction(state, actorId, command, { mode: 'C', layer: 'human', humanOrigin: origin })
    : applyAction(state, actorId, command, ctx);
}
/** A standing visitor's hand, bent toward a control at `point` as far as a back and an arm allow. */
const hand = (eyes: Vec3, point: Vec3): Vec3 => ({ x: eyes.x, y: Math.max(point.y, eyes.y - 0.75), z: eyes.z });
/** The visitor at `eyes` opens or closes the wardrobe, reaching whichever handle is nearest. */
function visitorWardrobe(state: WorldState, value: 0 | 1, eyes: Vec3) {
  return storage(state, HUMAN_ACTOR_ID, 'wardrobe', value, hand(eyes, storageHandle('wardrobe', state.controls, eyes)));
}
const AISLE_BY_THE_WARDROBE = { x: 1.1, y: 1.6, z: 0.7 }, AISLE_PAST_THE_WARDROBE = { x: 1.1, y: 1.6, z: 1.3 };

describe('the wardrobe and the drawers in the simulation', () => {
  it('are reached at the handle a hand would take, and nowhere else', () => {
    const state = room();
    // Resting on the lower bunk: the wardrobe is out of reach.
    expect(storage(state, A, 'wardrobe', 1).event.reasonCode).toBe('OUT_OF_REACH');
    // Open, its handles have travelled with its leaves to the ends of the wardrobe: the reach point is there now.
    expect(visitorWardrobe(state, 1, AISLE_BY_THE_WARDROBE).status).toBe('accepted');
    expect(storageHandle('wardrobe', state.controls, { x: 0.95, y: 0, z: 1.4 })).toEqual(wardrobeHandles(1)[1]);
    standIn(state, A, 'floor_zone_01');
    expect(actorCanReach(state, A, wardrobeHandles(1)[1])).toBe(true);
    // The far leaf's handle, by the door, is out of reach from there.
    expect(actorCanReach(state, A, wardrobeHandles(1)[0])).toBe(false);
    expect(storage(state, A, 'wardrobe', 0).status).toBe('accepted');
    // A drawer is reached from the aisle beside its nightstand, and not from the far bed.
    expect(storage(state, A, 'drawer_b', 1).status).toBe('accepted');
    expect(storage(state, B, 'drawer_a', 1).event.reasonCode).toBe('OUT_OF_REACH');
  });

  it('never open through a body, and whoever opens them needs room to stand', () => {
    const state = room();
    arriveAt(state, A, 'cabinet_zone');
    // RESIDENT//02 stands in the quarter-circle the door-side leaf sweeps out.
    Object.assign(state.agents[B], { zoneId: 'entrance_zone', position: { x: 0.8, y: 0, z: 0.5 }, motion: null, reservation: null });
    expect(inStorageSweep('wardrobe', 1, state.agents[B].position, 0.21)).toBe(true);
    expect(storage(state, A, 'wardrobe', 1).event).toMatchObject({ status: 'rejected', reasonCode: 'OCCUPIED', reasonDetail: 'A body stands where it would open.' });
    // The visitor there is a body too, for an inhabitant.
    Object.assign(state.agents[B], { zoneId: 'far_bed', position: { x: 1.85, y: 0.45, z: 2.86 } });
    state.human.position = { x: 0.8, y: 0, z: 0.5 };
    expect(storage(state, A, 'wardrobe', 1).event.reasonCode).toBe('OCCUPIED');
    state.human.position = { x: 0.3, y: 0, z: 3.25 };
    // Whoever opens it must stand clear of where the leaves come to rest.
    Object.assign(state.agents[A], { position: { x: 0.73, y: 0, z: 1.12 } });
    expect(storage(state, A, 'wardrobe', 1).event).toMatchObject({ status: 'rejected', reasonCode: 'OCCUPIED', reasonDetail: 'No room to stand beside what opens.' });
    // The visitor opens it themself once nobody is in the way: they step aside as they do, so nothing refuses.
    standIn(state, A, 'cabinet_zone');
    expect(visitorWardrobe(state, 1, AISLE_BY_THE_WARDROBE).status).toBe('accepted');
    // Closing is never refused.
    expect(storage(state, A, 'wardrobe', 0).status).toBe('accepted');
  });

  it('cut the aisle in front of the wardrobe for every body while they stand open', () => {
    const state = room();
    expect(planPath(state, A, 'entrance_zone').ok).toBe(true);
    expect(visitorWardrobe(state, 1, AISLE_BY_THE_WARDROBE).status).toBe('accepted');
    // The open leaves reach across the aisle at both ends of the wardrobe: the door end and the window end are cut apart.
    expect(planPath(state, A, 'entrance_zone')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    expect(planPath(state, A, 'cabinet_zone')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    expect(planPath(state, B, 'entrance_zone')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    // RESIDENT//02 lies across the far bed, over the way to the window; with it elsewhere the window end stays whole.
    expect(planPath(state, A, 'window_zone')).toEqual({ ok: false, reason: 'OCCUPIED', blockedBy: B });
    Object.assign(state.agents[B], { zoneId: 'upper_bed', position: findFreeSpot(state, 'upper_bed', computeExtents(B, 1, 'compact', postureForZone('upper_bed')), B) });
    expect(planPath(state, A, 'window_zone').ok, 'the window end stays whole').toBe(true);
    expect(visitorWardrobe(state, 0, AISLE_PAST_THE_WARDROBE).status).toBe('accepted');
    expect(planPath(state, A, 'entrance_zone').ok).toBe(true);
    // A body resting by the door, where a leaf would come to rest, keeps anybody from opening it onto them.
    Object.assign(state.agents[A], { zoneId: 'entrance_zone', position: { x: 0.73, y: 0, z: 0.27 }, motion: null, reservation: null });
    expect(visitorWardrobe(state, 1, AISLE_BY_THE_WARDROBE).event).toMatchObject({ status: 'rejected', reasonCode: 'OCCUPIED' });
  });

  it('stop a body already under way when a drawer comes out across its path', () => {
    const state = room();
    arriveAt(state, B, 'floor_zone_01');
    expect(applyAction(state, B, { action: 'MOVE', target: 'floor_zone_02' }, ctx).status).toBe('accepted');
    expect(state.agents[B].motion).not.toBeNull();
    const opened = storage(state, HUMAN_ACTOR_ID, 'drawer_b', 1, hand({ x: 0.93, y: 1.6, z: 2.0 }, storageHandle('drawer_b', state.controls)));
    expect(opened.status, opened.event.reasonCode).toBe('accepted');
    const cut = opened.derived!.find((event) => event.action === 'MOVE' && event.actorId === B);
    expect(cut, 'the route past the drawer is stopped where the body last stood firm').toBeDefined();
    expect(cut?.causeSeq).toBe(opened.event.seq);
    expect(state.agents[B].motion).toBeNull();
    expect(state.agents[B].reservation).toBeNull();
    expect(state.agents[B].zoneId).toBe('floor_zone_01');
    expect(intersectsStorage(state, state.agents[B].position, state.agents[B].body.extents)).toBe(false);
  });

  it('narrow the aisle for the inhabitants and leave it for a thin guest', () => {
    const state = room();
    // A guest is asked in while the aisle is whole and stands past it; the inviter goes on up the aisle and opens the drawer from there.
    Object.assign(state.agents[B], { body: { scale: 1, form: 'compact', extents: computeExtents(B, 1, 'compact') } });
    standIn(state, B, 'entrance_zone');
    state.human.position = { x: 0.3, y: 0, z: 3.25 };
    expect(applyAction(state, HUMAN_ACTOR_ID, { action: 'SET_DOOR', target: 'door', value: 1 }, { mode: 'C', layer: 'human', humanOrigin: { x: 1.1, y: 1.1, z: 0.3 } }).status).toBe('accepted');
    expect(applyAction(state, B, { action: 'INVITE_VISITOR' }, ctx).status).toBe('accepted');
    arriveAt(state, B, 'floor_zone_01');
    standIn(state, V, 'far_bed');
    expect(planPath(state, B, 'floor_zone_02').ok).toBe(true);
    expect(planPath(state, A, 'floor_zone_02').ok).toBe(true);
    expect(storage(state, B, 'drawer_b', 1).status).toBe('accepted');
    // RESIDENT//02 is wide and RESIDENT//01 is long: neither clears the drawer along the aisle's centre line.
    expect(planPath(state, B, 'floor_zone_02')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    expect(planPath(state, A, 'floor_zone_02')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    // Only a guest made thin slips past.
    expect(computeExtents(V, 1, 'compact').x).toBeGreaterThan(0.3);
    expect(planPath(state, V, 'floor_zone_02')).toEqual({ ok: false, reason: 'PATH_BLOCKED' });
    expect(applyAction(state, V, { action: 'RESIZE_BODY', value: 0.9 }, ctx).status).toBe('accepted');
    expect(planPath(state, V, 'floor_zone_02').ok).toBe(true);
    // Closed again, the aisle is everybody's.
    expect(storage(state, HUMAN_ACTOR_ID, 'drawer_b', 0, hand({ x: 0.93, y: 1.6, z: 2.0 }, storageHandle('drawer_b', state.controls))).status).toBe('accepted');
    expect(planPath(state, B, 'floor_zone_02').ok).toBe(true);
  });

  it('rest a body where nothing that can open would strike it', () => {
    const state = room();
    arriveAt(state, A, 'cabinet_zone');
    const body = state.agents[A];
    // Clear of where both leaves come to rest and of the run of both drawers, whoever opens them.
    const everythingOpen = storageObstacles({ wardrobe: 1, drawer_a: 1, drawer_b: 1 });
    expect(everythingOpen.some((obstacle) => boxesOverlap(bodyBox(body.position, body.body.extents), obstacle))).toBe(false);
    expect(storage(state, A, 'wardrobe', 1).status).toBe('accepted');
    expect(intersectsStorage(state, body.position, body.body.extents)).toBe(false);
    expect(findFreeSpot(state, 'cabinet_zone', body.body.extents, A)).not.toBeNull();
  });

  it('give every change its sound and keep the whole record replayable', () => {
    const state = room(), events: WorldEvent[] = [];
    const before = structuredClone(state);
    /** Walks, and keeps every event the walk and its arrival produce. */
    const walk = (actorId: string, zoneId: string): void => {
      const result = applyAction(state, actorId, { action: 'MOVE', target: zoneId }, ctx);
      expect(result.status, `${actorId} to ${zoneId}: ${result.event.reasonCode ?? ''}`).toBe('accepted');
      events.push(result.event, ...(result.derived ?? []));
      const motion = state.agents[actorId].motion!;
      advanceWorld(state, motion.startTimeMs + motion.durationMs, { onDerived: (event) => events.push(event) });
    };
    const open = (actorId: string, target: 'wardrobe' | 'drawer_a' | 'drawer_b', value: 0 | 1, eyes?: Vec3): void => {
      const result = storage(state, actorId, target, value, eyes ? hand(eyes, storageHandle(target, state.controls, eyes)) : undefined);
      expect(result.status, `${actorId} ${target} ${value}: ${result.event.reasonCode ?? ''} ${result.event.reasonDetail ?? ''}`).toBe('accepted');
      events.push(result.event, ...(result.derived ?? []));
    };
    walk(A, 'cabinet_zone');
    open(A, 'wardrobe', 1);
    open(A, 'wardrobe', 0);
    walk(A, 'floor_zone_01');
    open(A, 'drawer_a', 1);
    // The open drawer cuts the aisle for the inhabitant; the visitor shuts it from the aisle.
    open(HUMAN_ACTOR_ID, 'drawer_a', 0, { x: 0.93, y: 1.6, z: 1.4 });
    walk(A, 'floor_zone_02');
    open(A, 'drawer_b', 1);
    open(HUMAN_ACTOR_ID, 'drawer_b', 0, { x: 0.93, y: 1.6, z: 2.0 });
    // Leaving the bunk, arriving, the wardrobe twice, arriving, a drawer twice, arriving, a drawer twice.
    expect(events.filter((event) => event.action === 'ACOUSTIC_EVENT').map((event) => event.target)).toEqual(['creak', 'step', 'creak', 'creak', 'step', 'drawer', 'drawer', 'step', 'drawer', 'drawer']);
    expect(replayEvents(before, events)).toEqual(state);
  });
});

describe('how the room draws the storage', () => {
  it('swings each leaf out into the aisle and runs each drawer toward it, in proportion to the aperture', () => {
    expect(storagePose({})).toEqual({ leaves: [0, 0], drawers: [0, 0] });
    const open = storagePose({ wardrobe: 1, drawer_a: 1, drawer_b: 0.5 });
    // A leaf's free edge sits `leafDepth` from its hinge along layout Z, times `toward`: -toward on scene Z.
    // Turned by its angle about Y (x' = x cos + z sin) it lands at leafDepth * sin(angle): out in the aisle, never inside the wardrobe.
    for (const [index, leaf] of STORAGE.wardrobe.leaves.entries()) {
      const freeEdge = { x: 0, z: -leaf.toward * STORAGE.wardrobe.leafDepth };
      const x = freeEdge.x * Math.cos(open.leaves[index]) + freeEdge.z * Math.sin(open.leaves[index]);
      expect(x).toBeCloseTo(STORAGE.wardrobe.leafDepth * Math.sin(STORAGE.wardrobe.openAngleRad), 12);
      expect(x).toBeGreaterThan(0.3);
    }
    expect(open.drawers).toEqual([STORAGE.drawer.travel, STORAGE.drawer.travel / 2]);
    expect(storagePose({ wardrobe: 0.5 }).leaves[0]).toBeCloseTo(-0.5 * STORAGE.wardrobe.openAngleRad, 12);
  });
});
