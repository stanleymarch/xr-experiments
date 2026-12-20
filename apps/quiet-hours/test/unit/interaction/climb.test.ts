/**
 * Hand climbing of the bunk ladder: the pure half. IWSDK has no Climbable, so
 * the inversion ISDK routes to the player locomotor lives here and the
 * controller only converts bases.
 */
import { describe, expect, it } from 'vitest';
import { ROOM, VIEWPOINTS } from '../../../src/environment/room-layout.js';
import { LADDER_X, aisleRailSpans, ladderParts } from '../../../src/environment/room/ladder.js';
import { humanFits } from '../../../src/interaction/walk.js';
import {
  CLIMB, ClimbHold, TRAVERSE, climbDriver, climbLimits, climbPull, climbStep, descentStep, ladderInLook, ladderTrip, reachesBerth, releaseTarget, traverseStep,
} from '../../../src/interaction/climb.js';
import type { Vec3 } from '../../../src/simulation/types.js';

/** A 1.60 m visitor standing at the ladder foot, eyes above the origin. */
const FOOT = CLIMB.foot;
const EYES = { x: FOOT.x, y: 1.6, z: FOOT.z };
const limits = (eyes: Partial<Vec3> = {}, originY = 0, deltaSec?: number) => climbLimits({ ...EYES, ...eyes }, originY, deltaSec);
const rectContains = (rect: { x: [number, number]; z: [number, number] }, x: number, z: number) =>
  x >= rect.x[0] && x <= rect.x[1] && z >= rect.z[0] && z <= rect.z[1];

/** Pulls `pull` (layout hand displacement per frame) `frames` times from `from`. */
function climb(from: Vec3, pull: Vec3, frames: number, at = limits()): Vec3 {
  let point = from;
  for (let index = 0; index < frames; index += 1) point = climbStep(point, pull, at);
  return point;
}

function expectPoint(actual: Vec3, x: number, y: number, z: number): void {
  expect(actual.x).toBeCloseTo(x);
  expect(actual.y).toBeCloseTo(y);
  expect(actual.z).toBeCloseTo(z);
}

describe('climb limits', () => {
  it('confines the body to the ladder footprint and opens the berth side only once the eyes clear the top of the ladder\'s frame', () => {
    const l = limits();
    expect(CLIMB.footprint.x).toEqual([LADDER_X - 0.45, ROOM.bunk.x[0] + 0.35]);
    expect(CLIMB.footprint.z).toEqual([ROOM.bunk.ladder.z[0] - 0.03, ROOM.bunk.ladder.z[1] + 0.035]);
    expect(l.ledge.clearY).toBeCloseTo(ROOM.bunk.railY + 0.035 + 0.12 - 1.6);
    expect(l.ledge.rect.x[0]).toBe(ROOM.bunk.x[0]);
  });

  it('stops each visitor with the eyes at the authored upper-berth height, whatever their posture', () => {
    const top = VIEWPOINTS.find((view) => view.id === 'upper_bed')!.eyes.y;
    for (const eyeHeight of [1.1, 1.6, 1.9]) {
      const l = limits({ y: eyeHeight });
      expect(l.y[1]).toBeCloseTo(top - eyeHeight);
      expect(l.y[0]).toBe(0);
    }
  });

  it('budgets travel as a speed, whatever the frame rate, with a hard cap on a long frame', () => {
    expect(CLIMB.maxSpeed).toBeLessThanOrEqual(1.4);
    expect(limits({}, 0, 1 / 90).maxStep).toBeCloseTo(CLIMB.maxSpeed / 90, 10);
    expect(limits({}, 0, 1 / 36).maxStep).toBeCloseTo(CLIMB.maxSpeed / 36, 10);
    expect(limits({}, 0, 0.5).maxStep).toBe(CLIMB.maxStep);
    expect(limits({}, 0, -1).maxStep).toBe(0);
    expect(limits().maxStep).toBe(CLIMB.maxStep);
  });

  it('gives the ladder foot a standing spot the body fits in, inside the footprint', () => {
    const target = releaseTarget();
    expect(humanFits(target)).toBe(true);
    expect(rectContains(CLIMB.footprint, target.x, target.z)).toBe(true);
    expect(target.y).toBe(0);
    expect(target.x).toBeCloseTo(ROOM.bunk.x[0] - 0.21);
    // Each release gets its own copy: nothing can edit the one authored spot through it.
    expect(releaseTarget()).not.toBe(releaseTarget());
  });

  it('hangs the ladder in the plane of the aisle rails: the upright rises from the floor to the top of the guard rail', () => {
    const [rail] = ladderParts();
    expect(rail.position.x).toBe(ROOM.bunk.x[0] + 0.035);
    expect(rail.position.x - rail.size.x / 2).toBeGreaterThanOrEqual(ROOM.bunk.x[0]);
    expect(rail.position.x + rail.size.x / 2).toBeLessThanOrEqual(ROOM.bunk.x[0] + ROOM.bunk.postSize);
    expect(rail.position.y - rail.size.y / 2).toBe(0);
    expect(rail.position.y + rail.size.y / 2).toBeCloseTo(ROOM.bunk.railY + 0.035, 12);
  });

  it('leaves the bunk open over the ladder: both aisle rails stop at the upright, and the wood about the opening stays below the head that may cross', () => {
    const [upright, post] = ladderParts();
    const opening = { from: upright.position.z + upright.size.z / 2, to: post.position.z - post.size.z / 2 };
    expect(opening.to - opening.from, 'the clear width between the upright and the post').toBeGreaterThan(0.3);
    expect(aisleRailSpans().map((rail) => rail.y)).toEqual([ROOM.bunk.railY, ROOM.bunk.railY - 0.15]);
    for (const rail of aisleRailSpans()) {
      // Each rail comes from the head end and stops 3 mm short of the upright's face there: no shared plane.
      expect(rail.z[1], 'the rail stops 3 mm short of the upright').toBeCloseTo(upright.position.z - upright.size.z / 2 - 0.003, 12);
      expect(rail.z[0]).toBeLessThan(rail.z[1]);
    }
    expect(CLIMB.ledgeClearEyesY).toBeGreaterThan(post.position.y + post.size.y / 2);
    expect(CLIMB.ledgeClearEyesY).toBeGreaterThan(upright.position.y + upright.size.y / 2);
  });
});

describe('one frame of climbing', () => {
  it('raises the origin by an upward pull: the hand goes down, the body goes up', () => {
    expectPoint(climbStep(FOOT, { x: 0, y: -0.03, z: 0 }, limits()), FOOT.x, 0.03, FOOT.z);
  });

  it('moves the body toward the ladder when the hand pulls back toward the chest', () => {
    expectPoint(climbStep(FOOT, { x: 0, y: 0, z: -0.03 }, limits()), FOOT.x, 0, FOOT.z + 0.03);
  });

  it('follows a pull through several frames and never travels more than the frame budget', () => {
    const yank = climbStep(FOOT, { x: 0, y: -0.2, z: 0 }, limits({}, 0, 1 / 90));
    expect(yank.y).toBeCloseTo(CLIMB.maxSpeed / 90, 10);
    expectPoint(climb(FOOT, { x: 0, y: -0.03, z: 0 }, 4), FOOT.x, 0.12, FOOT.z);
  });

  it('keeps a sideways pull inside the ladder footprint', () => {
    const [minX] = CLIMB.footprint.x;
    const [minZ, maxZ] = CLIMB.footprint.z;
    // Along the rungs: the footprint's own edges.
    expect(climb(FOOT, { x: 0, y: 0, z: 0.03 }, 40).z).toBeCloseTo(minZ);
    expect(climb(FOOT, { x: 0, y: 0, z: -0.03 }, 40).z).toBeCloseTo(maxZ);
    // Away from the bunk: the aisle edge of the footprint.
    expect(climb(FOOT, { x: 0.03, y: 0, z: 0 }, 40).x).toBeCloseTo(minX);
    // Toward the bunk, below the rail: the berth line stops the body short of the far edge.
    const toward = climb(FOOT, { x: -0.03, y: 0, z: 0 }, 40).x;
    expect(toward).toBeLessThan(ROOM.bunk.x[0]);
    expect(toward).toBeGreaterThan(ROOM.bunk.x[0] - 0.001);
  });

  it('clamps at the floor: pushing the hand up cannot lower the body', () => {
    expect(climbStep(FOOT, { x: 0, y: 0.03, z: 0 }, limits()).y).toBe(0);
  });

  it('clamps at the top: the eyes never rise past the berth height', () => {
    const l = limits();
    const top = climb(FOOT, { x: 0, y: -0.03, z: 0 }, 40, l);
    expect(top.y).toBeCloseTo(l.y[1]);
    expect(top.y + 1.6).toBeCloseTo(CLIMB.topEyesY);
  });

  it('never snaps an origin that took hold from outside a bound: it may come back in, not go further out', () => {
    // Standing in the aisle beside the rungs, a step along the aisle from them.
    const aisle = { x: 0.93, y: 0, z: CLIMB.footprint.z[0] - 0.1 };
    const l = limits({ x: aisle.x, z: aisle.z });
    expectPoint(climbStep(aisle, { x: 0, y: -0.02, z: 0 }, l), aisle.x, 0.02, aisle.z);
    // Along the rungs, away from the ladder: refused; back toward it: allowed.
    expect(climbStep(aisle, { x: 0, y: 0, z: 0.02 }, l).z).toBe(aisle.z);
    expectPoint(climbStep(aisle, { x: 0, y: 0, z: -0.02 }, l), aisle.x, 0, aisle.z + 0.02);
    // In front of the low x edge of the footprint as well.
    const aside = { x: CLIMB.footprint.x[0] - 0.2, y: 0, z: (CLIMB.footprint.z[0] + CLIMB.footprint.z[1]) / 2 };
    const beside = limits({ x: aside.x });
    expect(climbStep(aside, { x: 0.02, y: 0, z: 0 }, beside).x).toBe(aside.x);
    expectPoint(climbStep(aside, { x: -0.02, y: 0, z: 0 }, beside), aside.x + 0.02, 0, aside.z);
  });
});

describe('the ledge below the top of the ladder\'s frame', () => {
  const berth = limits().ledge.rect;
  const outside = { x: berth.x[0] - 0.1, y: 0.1, z: berth.z[0] - 0.05 };
  const intoBerth = { x: -0.02, y: 0, z: -0.02 };

  it('does not let the body enter the berth below the rail, and keeps it out on later steps', () => {
    const l = limits();
    const first = climbStep(outside, intoBerth, l);
    expect(rectContains(berth, first.x, first.z)).toBe(false);
    expect(first.x).toBeLessThan(berth.x[0]);
    expect(first.z).toBeLessThanOrEqual(berth.z[0]);
    // The regression this guards: a clamp landing on the line itself read as
    // "already inside", and the very next step walked onto the berth.
    const later = climb(outside, intoBerth, 20, l);
    expect(rectContains(berth, later.x, later.z)).toBe(false);
    expect(later.x).toBeLessThan(berth.x[0]);
  });

  it('clamps only the axis that crossed the berth line and leaves the other axis moving', () => {
    const l = limits();
    const near = { x: berth.x[0] - 0.02, y: 0.1, z: berth.z[0] + 0.1 };
    const along = climbStep(near, { x: -0.04, y: 0, z: -0.02 }, l);
    expect(along.x).toBeLessThan(berth.x[0]);
    expect(along.x).toBeGreaterThan(berth.x[0] - 0.001);
    expectPoint(along, along.x, 0.1, berth.z[0] + 0.12);
  });

  it('opens once the eyes clear the rail', () => {
    const l = limits();
    const open = climb({ ...outside, y: l.ledge.clearY }, intoBerth, 8, l);
    expect(rectContains(berth, open.x, open.z)).toBe(true);
  });

  it('always lets a body that came down from above move on the berth', () => {
    const low = { x: berth.x[0] + 0.05, y: 0.1, z: berth.z[0] + 0.05 };
    expectPoint(climbStep(low, { x: -0.02, y: 0, z: -0.02 }, limits()), low.x + 0.02, low.y, low.z + 0.02);
  });
});

describe('the top of the climb', () => {
  it('is reached only with the eyes at the berth height and over the berth', () => {
    const top = CLIMB.topEyesY;
    expect(reachesBerth({ x: 1.4, y: top, z: 0.5 })).toBe(true);
    expect(reachesBerth({ x: 1.4, y: top - CLIMB.topSlack, z: 0.5 })).toBe(true);
    expect(reachesBerth({ x: 1.4, y: top - 0.01, z: 0.5 })).toBe(false);
    // At the height but still beside the berth.
    expect(reachesBerth({ x: ROOM.bunk.x[0] - 0.01, y: top, z: 0.5 })).toBe(false);
    expect(reachesBerth({ x: 1.4, y: top, z: ROOM.bunk.z[0] - 0.01 })).toBe(false);
    expect(reachesBerth({ x: 1.4, y: NaN, z: 0.5 })).toBe(false);
  });

  it('fires at the height the climb clamps the eyes to, float rounding included', () => {
    const l = limits();
    const clamped = climb(FOOT, { x: 0, y: -0.03, z: 0 }, 40, l);
    expect(reachesBerth({ x: 1.4, y: clamped.y + (EYES.y - FOOT.y), z: 0.5 })).toBe(true);
  });
});

describe('release', () => {
  it('eases back to the ladder foot from mid-ladder and converges on the target', () => {
    const target = releaseTarget();
    let point = { x: 1.2, y: 0.9, z: 1.9 };
    let previous = point.y;
    let frames = 0;
    while (point.y > target.y && frames < 600) {
      point = descentStep(point, target, 1 / 72);
      frames += 1;
      // A lowering, never a fall: each frame goes down, by no more than the speed allows.
      expect(point.y).toBeLessThan(previous);
      expect(previous - point.y).toBeLessThanOrEqual(CLIMB.descentSpeed / 72 + 1e-9);
      previous = point.y;
    }
    expect(point).toEqual(target);
    // About a metre at 0.6 m/s, eased over the end.
    expect(frames).toBeGreaterThan(90);
    expect(frames).toBeLessThan(220);
  });

  it('caps a long frame so a hidden tab cannot drop the visitor in one step', () => {
    const from = { x: 1.2, y: 0.9, z: 1.9 };
    expect(from.y - descentStep(from, releaseTarget(), 5).y).toBeLessThanOrEqual(CLIMB.descentSpeed * 0.1 + 1e-9);
    expect(descentStep(from, releaseTarget(), 0)).toEqual(from);
  });
});

describe('which hand drives', () => {
  it('follows the hand that moves and none when both are still', () => {
    expect(climbDriver(null, 0, 0)).toBeNull();
    expect(climbDriver(null, 0.02, 0)).toBe('left');
    expect(climbDriver(null, 0, 0.02)).toBe('right');
  });

  it('keeps the current driver through a near tie and hands over past 1.2x', () => {
    expect(climbDriver('left', 0.02, 0.023)).toBe('left');
    expect(climbDriver('left', 0.02, 0.025)).toBe('right');
    expect(climbDriver('right', 0.023, 0.02)).toBe('right');
    expect(climbDriver('right', 0.025, 0.02)).toBe('left');
  });

  it('hands over as soon as the driver stops pulling', () => {
    expect(climbDriver('left', 0, 0.004)).toBe('right');
    expect(climbDriver('right', 0.004, 0)).toBe('left');
  });
});

describe('the origin travel a hand asks for', () => {
  it('inverts the residual and shortens it to the frame budget', () => {
    const out = { x: 0, y: 0, z: 0 };
    expect(climbPull({ x: 0.01, y: -0.04, z: 0.02 }, 0.05, out)).toBe(out);
    expectPoint(out, -0.01, 0.04, -0.02);
    const long = climbPull({ x: 0, y: -3, z: 4 }, 0.5, out);
    expect(Math.hypot(long.x, long.y, long.z)).toBeCloseTo(0.5);
    expectPoint(long, 0, 0.3, -0.4);
    expectPoint(climbPull({ x: 0, y: 0, z: 0 }, 0.5, out), 0, 0, 0);
  });
});

describe('one hand on a rung', () => {
  const hand = { x: 0.3, y: 1.1, z: -0.4 };
  const moved = (by: Vec3): Vec3 => ({ x: hand.x + by.x, y: hand.y + by.y, z: hand.z + by.z });
  const residual = { x: 0, y: 0, z: 0 };
  const pull = { x: 0, y: 0, z: 0 };

  it('reports nothing inside the tracking play and only the play beyond it', () => {
    const hold = new ClimbHold(hand);
    expect(hold.residual(moved({ x: 0.006, y: -0.006, z: 0 }), residual)).toBe(0);
    expectPoint(residual, 0, 0, 0);
    expect(hold.residual(moved({ x: 0, y: -0.05, z: 0 }), residual)).toBeCloseTo(0.04);
    expectPoint(residual, 0, -0.04, 0);
  });

  it('shifts its anchor by the pull the body answered, so that pull is not asked for again', () => {
    const hold = new ClimbHold(hand);
    const pulled = moved({ x: 0, y: -0.06, z: 0 });
    hold.residual(pulled, residual);
    hold.moved(climbPull(residual, CLIMB.maxStep, pull));
    expectPoint(pull, 0, 0.05, 0);
    expect(hold.residual(pulled, residual)).toBe(0);
    expect(hold.residual(moved({ x: 0, y: -0.09, z: 0 }), residual)).toBeCloseTo(0.03);
  });

  it('keeps what the frame budget postponed owed to the hand', () => {
    const hold = new ClimbHold(hand);
    const yanked = moved({ x: 0, y: -0.2, z: 0 });
    hold.residual(yanked, residual);
    hold.moved(climbPull(residual, 0.02, pull));
    expectPoint(pull, 0, 0.02, 0);
    expect(hold.residual(yanked, residual)).toBeCloseTo(0.17);
  });

  it('consumes a pull a limit refused, so it is not replayed once the limit opens', () => {
    const hold = new ClimbHold(hand);
    // The hand pushed up 6 cm while the floor refused to lower the body.
    const raised = moved({ x: 0, y: 0.06, z: 0 });
    hold.residual(raised, residual);
    hold.moved(climbPull(residual, CLIMB.maxStep, pull));
    expectPoint(pull, 0, -0.05, 0);
    expect(hold.residual(raised, residual)).toBe(0);
  });

  it('starts afresh where a carried hand is, so it does not pull the body back', () => {
    const hold = new ClimbHold(hand);
    const carried = moved({ x: 0.2, y: 0.3, z: 0 });
    hold.reset(carried);
    expect(hold.residual(carried, residual)).toBe(0);
    expect(hold.residual(moved({ x: 0.2, y: 0.27, z: 0 }), residual)).toBeCloseTo(0.02);
  });
});

describe('the ladder parts a hand holds', () => {
  it('are two uprights on the mounted plane and treads that run out into the aisle, inside the climb footprint', () => {
    const parts = ladderParts();
    expect(parts.map((part) => part.name)).toEqual([
      'ladder:rail:0', 'ladder:rail:1',
      ...Array.from({ length: ROOM.bunk.ladder.rungs }, (_, index) => `ladder:rung:${index}`),
    ]);
    for (const part of parts) {
      expect(part.position.x - part.size.x / 2).toBeGreaterThanOrEqual(CLIMB.footprint.x[0]);
      expect(part.position.x + part.size.x / 2).toBeLessThanOrEqual(CLIMB.footprint.x[1]);
      expect(part.position.z - part.size.z / 2).toBeGreaterThanOrEqual(CLIMB.footprint.z[0]);
      expect(part.position.z + part.size.z / 2).toBeLessThanOrEqual(CLIMB.footprint.z[1]);
    }
    for (const rail of parts.filter((part) => part.name.startsWith('ladder:rail'))) expect(rail.position.x).toBe(LADDER_X);
    const rungs = parts.filter((part) => part.name.startsWith('ladder:rung'));
    // Each tread stands a hand's width proud of the frame: a foot finds it from the aisle.
    for (const rung of rungs) {
      expect(LADDER_X - (rung.position.x - rung.size.x / 2)).toBeGreaterThan(0.09);
      expect(rung.position.z - rung.size.z / 2).toBeGreaterThan(ROOM.bunk.ladder.z[0]);
      expect(rung.position.z + rung.size.z / 2).toBeLessThan(ROOM.bunk.ladder.z[1]);
    }
    expect(rungs.map((rung) => rung.position.y.toFixed(3))).toEqual(['0.300', '0.600', '0.900', '1.200']);
    // The top tread is taken from the one below it: chest height, within an arm's reach.
    expect(rungs.at(-1)!.position.y).toBeGreaterThan(1);
    expect(rungs.at(-1)!.position.y).toBeLessThan(1.4);
  });
});

describe('the climb taken with E on the page', () => {
  const foot = CLIMB.foot;
  const upper = VIEWPOINTS.find((view) => view.id === 'upper_bed')!;
  /** The origin that seats the eyes where the upper berth's viewpoint has them. */
  const landing: Vec3 = { x: upper.eyes.x, y: upper.eyes.y - TRAVERSE.eye, z: upper.eyes.z };
  const between = (a: Vec3, b: Vec3, tolerance = 0.005) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= tolerance;
  /** The origin's path over one trip, a frame at a time, until the last corner is reached. */
  function trip(up: boolean, frameSeconds: number, start: Vec3): { path: Vec3[]; done: boolean } {
    let position = start, ahead = ladderTrip(up), done = false;
    const path: Vec3[] = [position];
    for (let frame = 0; frame < 60 * 120 && !done; frame += 1) {
      const step = traverseStep(position, ahead, frameSeconds);
      position = step.position;
      ahead = step.corners;
      done = step.done;
      path.push(position);
    }
    return { path, done };
  }
  /** The longest move any single frame carries the origin. */
  const longest = (path: Vec3[]) => Math.max(...path.slice(1).map((point, index) => Math.hypot(point.x - path[index].x, point.y - path[index].y, point.z - path[index].z)));
  /** The samples spent on the boards: above the floor and below the berth. */
  const boards = (path: Vec3[]) => path.filter((point) => point.y > 0.01 && point.y < landing.y - 0.01);
  /** The samples at which the body crosses the bunk's aisle line: onto the berth (`up`), or back off it. */
  const crossings = (path: Vec3[], up: boolean) =>
    path.slice(1).filter((point, index) => (path[index].x < ROOM.bunk.x[0]) === up && (point.x >= ROOM.bunk.x[0]) === up);
  /** The body came onto the berth, or left it, through the ladder's opening and nowhere else. */
  const throughTheOpening = (path: Vec3[], up: boolean): void => {
    const crossed = crossings(path, up);
    expect(crossed, 'the body crosses the bunk\'s aisle line once').toHaveLength(1);
    for (const point of crossed) {
      expect(point.z, 'between the upright and the foot post').toBeGreaterThanOrEqual(ROOM.bunk.ladder.z[0]);
      expect(point.z).toBeLessThanOrEqual(ROOM.bunk.ladder.z[1]);
      expect(point.y, 'at the height of the berth').toBeCloseTo(landing.y);
    }
  };

  it('up: to the foot, straight up the boards, in through the opening onto the berth, then along it to the seat, at a climber\'s pace', () => {
    const { path, done } = trip(true, 1 / 60, { x: foot.x - 0.23, y: 0, z: foot.z });
    expect(done, 'the trip ends').toBe(true);
    expect(path.at(-1)).toEqual(landing);
    // A deliberate climb of some five seconds, not a cut.
    expect(path.length - 1).toBeGreaterThan(4 * 60);
    expect(path.length - 1).toBeLessThan(8 * 60);
    // No frame carries the origin further than its pace allows: nothing jumps.
    expect(longest(path)).toBeLessThan(TRAVERSE.level / 60 + 1e-6);
    // The boards are climbed straight up over the ladder's foot.
    expect(boards(path).length).toBeGreaterThan(60);
    for (const point of boards(path)) expect(between(point, { x: foot.x, y: point.y, z: foot.z })).toBe(true);
    // The eyes are level with the berth while the body is still over the foot: only then does it cross onto the berth.
    const top = path.findIndex((point) => point.y >= landing.y - 0.005);
    expect(between(path[top], { x: foot.x, y: landing.y, z: foot.z })).toBe(true);
    throughTheOpening(path, true);
  });

  it('down: off the berth to the ladder\'s top at its height, straight down the boards, and out at the foot', () => {
    const { path, done } = trip(false, 1 / 60, landing);
    expect(done, 'the trip ends').toBe(true);
    expect(path.at(-1)).toEqual({ x: foot.x, y: foot.y, z: foot.z });
    expect(longest(path)).toBeLessThan(TRAVERSE.level / 60 + 1e-6);
    expect(boards(path).length).toBeGreaterThan(60);
    for (const point of boards(path)) expect(between(point, { x: foot.x, y: point.y, z: foot.z })).toBe(true);
    // The body keeps the berth's height until it is over the ladder's top.
    const firstDown = path.findIndex((point) => point.y < landing.y - 0.005);
    expect(between(path[firstDown - 1], { x: foot.x, y: landing.y, z: foot.z })).toBe(true);
    throughTheOpening(path, false);
  });

  it('a long frame carries the climb no further than a tenth of a second of it, so a stalled tab cannot finish the climb', () => {
    const { path, done } = trip(true, 5, { x: foot.x - 0.23, y: 0, z: foot.z });
    expect(done, 'the trip still ends').toBe(true);
    expect(path.at(-1)).toEqual(landing);
    expect(longest(path)).toBeLessThanOrEqual(TRAVERSE.level * 0.1 + 1e-9);
    expect(path.length - 1).toBeGreaterThan(40);
  });

  it('is the visitor\'s by proximity only while they look toward it', () => {
    const look = (id: string) => {
      const view = VIEWPOINTS.find((item) => item.id === id)!;
      return ladderInLook(view.eyes, view.yaw, view.pitch ?? 0);
    };
    // Seated on the berth and facing the room, the top of the upright is 69 degrees to the right: in view, and offered.
    expect(look('upper_bed'), 'the berth').toBe(true);
    expect(look('ladder'), 'the ladder\'s own viewpoint').toBe(true);
    // Beside the foot, a look straight down at a nightstand's drawer: the ladder is out of the look, and E there is no climb.
    expect(ladderInLook({ x: 0.95, y: 1.6, z: 2.3 }, 0, -(Math.PI / 2 - 0.01)), 'down at the nightstand').toBe(false);
    // From the foot, turned away from the boards toward the window: not offered until the visitor turns back.
    expect(ladderInLook({ x: 0.86, y: 1.6, z: 2.075 }, 0, 0), 'the foot, facing the window').toBe(false);
  });

  it('counts a stretch as level within a centimetre of rise: the eyes come back from the scene in single precision, and the grounded origin rests a few millimetres up', () => {
    const level = (from: Vec3, to: Vec3) => traverseStep(from, [to], 1 / 60).level;
    expect(level({ x: 1.68, y: 0.4500000119, z: 1.05 }, { x: 1.68, y: 0.45, z: 2.075 }), 'the seat along the berth to the opening').toBe(true);
    expect(level({ x: 0.86, y: 0.00695, z: 2.075 }, { x: 1.09, y: 0, z: 2.075 }), 'the floor to the ladder foot').toBe(true);
    expect(level({ x: 1.09, y: 0.45, z: 2.075 }, { x: 1.09, y: 0, z: 2.075 }), 'down the boards').toBe(false);
  });
});
