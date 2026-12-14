/**
 * Hand climbing of the bunk ladder, immersive XR only.
 *
 * Meta's Interaction SDK models climbing as a *climbable* grab interactable:
 * the grabbed surface never moves itself; the grab delta is inverted and
 * routed to the player locomotor, so the hand stays on the rung while the body
 * travels the other way (`unity-isdk-locomotion-climbing`: "the Climbable
 * component inverts the interaction and routes the grab deltas back to the
 * player locomotor"). IWSDK 1.2.0 has no Climbable, so this module is the pure
 * half of that inversion and `controller.ts` is the locomotor half. ISDK's
 * pull-up target is the authored upper-berth viewpoint; its "teleport the
 * player to a safe spot near the top or bottom" guidance is the top transition
 * and the eased release descent below.
 *
 * Layout metres throughout (X right of the door, Y up, Z door→window); the
 * controller converts to/from the player-local and native scene bases. Pure
 * data and pure functions, no Three, no IWSDK.
 */
import { ROOM, UPPER_SEATED_ENVELOPE, VIEWPOINTS, ceilingY, rectContains } from '../environment/room-layout.js';
import type { Rect } from '../environment/room-layout.js';
import type { Vec3 } from '../simulation/types.js';
import { LADDER_X } from '../environment/room/ladder.js';

const ladder = ROOM.bunk.ladder;
/** The upper berth's own footprint: the ladder is hung on its aisle side. */
const BERTH: Rect = { x: ROOM.bunk.x, z: ROOM.bunk.z };

/** A tracked hand. The index into per-hand state is its position in `CLIMB_HANDS`. */
export type ClimbHand = 'left' | 'right';
export const CLIMB_HANDS: readonly ClimbHand[] = ['left', 'right'];

export const CLIMB = {
  /**
   * Horizontal rectangle the body may travel in while hanging on the ladder:
   * the aisle in front of the rungs plus the strip over the berth where they
   * arrive. It is deliberately narrow across the rungs, so a sideways pull
   * cannot carry the body off the ladder.
   */
  footprint: {
    x: [LADDER_X - 0.45, ROOM.bunk.x[0] + 0.35] as [number, number],
    z: [ladder.z[0] - 0.03, ladder.z[1] + 0.03] as [number, number],
  },
  /** Eye height that clears the guard rail (rail top + head margin) before the head may cross onto the berth. */
  ledgeClearEyesY: ROOM.bunk.railY + 0.035 + 0.12,
  /** Eye height at which the climb is done: the authored seated eye height on the upper berth. */
  topEyesY: VIEWPOINTS.find((item) => item.id === 'upper_bed')!.eyes.y,
  /**
   * The eyes count as at the top this close to `topEyesY` (m). The climb
   * clamps the eyes at exactly that height, and float rounding of the clamp
   * must not decide whether the pull-up fires.
   */
  topSlack: 0.002,
  /**
   * Standing spot at the ladder foot, on its approach side, that a release eases back to: 21 cm
   * off the bunk's aisle face, so the body clears the frame wherever the ladder's plane is.
   */
  foot: { x: ROOM.bunk.x[0] - 0.21, y: 0, z: (ladder.z[0] + ladder.z[1]) / 2 } as Vec3,
  /** The origin counts as off the floor above this height (m): the grounded origin itself rests a centimetre up. */
  offFloor: 0.05,
  /** Per-frame origin travel cap (m), on top of `maxSpeed`: a tracking jump cannot throw the visitor across the room on a long frame. */
  maxStep: 0.05,
  /**
   * Origin travel speed cap (m/s), a brisk pull's pace. A faster yank or a
   * tracking jump is followed at this speed over the next frames, never in
   * one: ISDK's dynamic body alignment ("the body gradually aligns with the
   * hand's new position ... less prone to causing disorientation").
   */
  maxSpeed: 1,
  /** Hand-tracking play (m): sub-centimetre jitter holds the body still instead of integrating a drift. */
  handPlay: 0.01,
  /** A hand may hold a ladder part from this far outside its wood (m): a pinching hand's grip pose sits several centimetres behind the fingertips. */
  grabPlay: 0.05,
  /** Release descent speed (m/s): a bounded lowering, never a fall. */
  descentSpeed: 0.6,
  /** A release from higher than this (origin metres) earns a short veil while lowering. */
  veilDescent: 0.6,
} as const;

export interface ClimbLimits {
  footprint: Rect;
  /** Origin height from which the berth side of the footprint may be entered. */
  ledge: { rect: Rect; clearY: number };
  /** Origin height range: the floor and the height at which the eyes reach the top. */
  y: [number, number];
  /** Origin travel allowed this frame (m). */
  maxStep: number;
}

/**
 * Per-frame limits from the actual tracked eyes. Because the thresholds are
 * eye heights and the body height above the origin is the visitor's own
 * posture, a tall and a short visitor both stop with their eyes at the top,
 * and neither can be pushed through the sloping ceiling. `deltaSec` is the
 * frame time: the travel budget is a speed, not a per-frame distance, so the
 * body moves the same on a 90 Hz headset and on a slow frame.
 */
export function climbLimits(eyes: Vec3, originY: number, deltaSec = 0.1): ClimbLimits {
  const headAbove = eyes.y - originY;
  return {
    footprint: CLIMB.footprint,
    ledge: {
      rect: { x: [BERTH.x[0], CLIMB.footprint.x[1]], z: [CLIMB.footprint.z[0], CLIMB.footprint.z[1]] },
      clearY: CLIMB.ledgeClearEyesY - headAbove,
    },
    y: [0, Math.max(0, Math.min(CLIMB.topEyesY, ceilingY(eyes.x, eyes.z) - UPPER_SEATED_ENVELOPE.ceilingMargin) - headAbove)],
    maxStep: Math.min(CLIMB.maxStep, CLIMB.maxSpeed * Math.min(Math.max(deltaSec, 0), 0.1)),
  };
}

/** The climb is finished once the eyes are at the top *and* over the berth. */
export function reachesBerth(eyes: Vec3): boolean {
  return Number.isFinite(eyes.y) && eyes.y >= CLIMB.topEyesY - CLIMB.topSlack && rectContains(BERTH, eyes.x, eyes.z);
}

/**
 * The part of `travel` that stays within `[min, max]`, measured from `from`.
 * An origin already outside a bound (a visitor who took hold from the aisle)
 * may move back in, never further out: a clamp may shorten a step, it may
 * never add one.
 */
function clampTravel(travel: number, from: number, min: number, max: number): number {
  const next = from + travel;
  return Math.min(Math.max(max, from), Math.max(Math.min(min, from), next)) - from;
}

/** How far the ledge clamp stops short of the berth line (m). */
const LEDGE_EDGE = 1e-6;

/**
 * One frame of climbing: the origin moves opposite to the hand displacement,
 * rate-limited, then clamped to the vertical travel and the ladder footprint.
 * The berth side of the footprint opens only once the eyes clear the rail;
 * below it the body stays on the approach side instead of entering the bunk.
 * Returning from above the rail down onto the berth is always allowed.
 */
export function climbStep(from: Vec3, handDelta: Vec3, limits: ClimbLimits): Vec3 {
  let dx = -handDelta.x, dy = -handDelta.y, dz = -handDelta.z;
  const length = Math.hypot(dx, dy, dz);
  if (length > limits.maxStep && length > 0) {
    const scale = limits.maxStep / length;
    dx *= scale; dy *= scale; dz *= scale;
  }
  const y = from.y + clampTravel(dy, from.y, limits.y[0], limits.y[1]);
  let x = from.x + clampTravel(dx, from.x, limits.footprint.x[0], limits.footprint.x[1]);
  let z = from.z + clampTravel(dz, from.z, limits.footprint.z[0], limits.footprint.z[1]);
  const ledge = limits.ledge;
  if (y < ledge.clearY && !rectContains(ledge.rect, from.x, from.z) && rectContains(ledge.rect, x, z)) {
    // Clamp only the axis whose boundary the step crossed, and only back to
    // that boundary: a clamp may reduce travel, never add a sideways jump.
    // The berth line itself already counts as the berth, so the clamp stops a
    // hair short of it: a body left on the line would walk on with the next step.
    const crossX = from.x < ledge.rect.x[0] && x >= ledge.rect.x[0];
    const crossZ = from.z < ledge.rect.z[0] && z >= ledge.rect.z[0];
    if (crossX && crossZ) {
      if (x - ledge.rect.x[0] <= z - ledge.rect.z[0]) x = ledge.rect.x[0] - LEDGE_EDGE;
      else z = ledge.rect.z[0] - LEDGE_EDGE;
    } else if (crossX) x = ledge.rect.x[0] - LEDGE_EDGE;
    else if (crossZ) z = ledge.rect.z[0] - LEDGE_EDGE;
  }
  return { x, y, z };
}

/** Where a release takes the visitor: the floor at the ladder foot. */
export function releaseTarget(): Vec3 {
  return { ...CLIMB.foot };
}

/**
 * One frame of the release descent: straight toward the ladder foot at a
 * bounded speed, easing out over the last 12 cm. The final 4 mm snap is below
 * perception; a hidden tab's long frame is capped at 0.1 s so it cannot leap.
 */
export function descentStep(from: Vec3, to: Vec3, deltaSec: number): Vec3 {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const remaining = Math.hypot(dx, dy, dz);
  if (remaining <= 0.004) return { ...to };
  const speed = CLIMB.descentSpeed * Math.min(1, Math.max(0.3, remaining / 0.12));
  const travel = Math.min(remaining, speed * Math.min(Math.max(deltaSec, 0), 0.1));
  const scale = travel / remaining;
  return { x: from.x + dx * scale, y: from.y + dy * scale, z: from.z + dz * scale };
}

/**
 * Which hand drives the body this frame. The hand that moves most relative to
 * the body is the one pulling; a hand held still in the world has the same
 * local delta as the driver's, so a 1.2x hysteresis keeps near-ties from
 * flapping between hands. Both hands still means no motion.
 */
export function climbDriver(current: ClimbHand | null, left: number, right: number): ClimbHand | null {
  if (left <= 0 && right <= 0) return null;
  if (current === 'left' && left > 0 && right < left * 1.2) return 'left';
  if (current === 'right' && right > 0 && left < right * 1.2) return 'right';
  return left >= right ? 'left' : 'right';
}

/**
 * The origin travel one hand asks for this frame, in player-local metres: the
 * inverse of its residual, shortened to the frame budget. Written into `out`.
 */
export function climbPull(residual: Vec3, maxStep: number, out: Vec3): Vec3 {
  out.x = -residual.x; out.y = -residual.y; out.z = -residual.z;
  const length = Math.hypot(out.x, out.y, out.z);
  if (length > maxStep && length > 0) {
    const scale = maxStep / length;
    out.x *= scale; out.y *= scale; out.z *= scale;
  }
  return out;
}

/**
 * One hand's hold on a rung or rail: where that hand last pulled from, in
 * player-local metres. `moved` and `reset` keep it current, so a residual is
 * always motion the body has not answered yet and nothing is replayed later:
 * a pull a limit refused is not stored until the limit opens, and a hand another
 * hand's pull carried along does not pull back. That last rule is also what
 * makes a snap turn free of phantom pulls (local poses do not change).
 */
export class ClimbHold {
  private readonly anchor: Vec3;
  constructor(hand: Vec3) {
    this.anchor = { ...hand };
  }
  /**
   * Residual hand displacement beyond the tracking play, in player-local
   * metres, written into `out`. Zero while the hand stays inside the play.
   */
  residual(hand: Vec3, out: Vec3): number {
    const dx = hand.x - this.anchor.x, dy = hand.y - this.anchor.y, dz = hand.z - this.anchor.z;
    const length = Math.hypot(dx, dy, dz);
    // A hair of slack on the play: an answered pull leaves exactly the play
    // behind, and rounding must not turn that remainder into motion.
    if (length <= CLIMB.handPlay + 1e-9 || length === 0) {
      out.x = 0; out.y = 0; out.z = 0;
      return 0;
    }
    const scale = (length - CLIMB.handPlay) / length;
    out.x = dx * scale; out.y = dy * scale; out.z = dz * scale;
    return length - CLIMB.handPlay;
  }
  /**
   * The hand pulled the origin by `delta` this frame (player-local): the hold
   * starts from where the hand is now relative to the body. What a limit
   * refused is part of `delta` too, so it is not pulled again later; only
   * travel the frame budget postponed stays owed to the hand.
   */
  moved(delta: Vec3): void {
    this.anchor.x -= delta.x;
    this.anchor.y -= delta.y;
    this.anchor.z -= delta.z;
  }
  /** The body carried this hand along without following it (another hand drove): its hold starts again where the hand is. */
  reset(hand: Vec3): void {
    this.anchor.x = hand.x;
    this.anchor.y = hand.y;
    this.anchor.z = hand.z;
  }
}
