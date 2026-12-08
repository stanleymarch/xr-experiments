/**
 * QUIET//HOURS — movement aggregation from (XR or simulated) tracking samples.
 *
 * The hub receives one sample per frame with a layout-space position in
 * metres. Raw positions are never stored as history: exactly the previous
 * position (for the speed delta) and the latest position (for the current
 * zone and nearest-object distances) are kept, everything else lives on as
 * aggregates. `simulated: true` marks desktop WASD/mouselook movement, which
 * must never be presented as physical XR tracking.
 *
 * Documented thresholds:
 * - Speed is smoothed with an exponential moving average, time constant
 *   `speedTauSec = 0.3 s`, so a single tracking jitter spike does not flip
 *   the band.
 * - `still`: smoothed speed < 0.05 m/s (postural drift, head glances).
 * - `small`: 0.05..0.4 m/s (leaning, reaching, stepping in place).
 * - `large`: >= 0.4 m/s (about 24 m/min: room-scale walking).
 * - Frame gaps larger than `gapMs` (occlusion, tab switch, viewpoint
 *   teleport) re-baseline the position without implying speed and without
 *   growing or resetting stillness.
 */
import { COLLIDERS, ZONES, dist, rectContains } from '../environment/room-layout.js';
import { OUTSIDE_ZONE_ID } from '../simulation/types.js';
import type { Vec3 } from '../simulation/types.js';

export const MOVEMENT = {
  speedTauSec: 0.3,
  stillBelowMps: 0.05,
  largeAtMps: 0.4,
  gapMs: 2000,
  windowMs: 2000,
  nearestMax: 5,
} as const;

export type MovementBand = 'still' | 'small' | 'large';

export interface TrackingSample {
  /** Layout metres (X left→right from the door, Y up, Z door→window). */
  position: Vec3;
  /** Monotonic clock (performance.now); the caller owns the clock. */
  nowMs: number;
  /** True for desktop movement, false for physical XR tracking. */
  simulated: boolean;
  /** Cumulative interaction count (grabs, control uses); optional. */
  interactions?: number;
}

export interface AgentPosition {
  actorId: string;
  /** Layout metres. */
  position: Vec3;
}

export interface NearestObjectDistance {
  id: string;
  distanceM: number;
}

export interface MovementDetail {
  band: MovementBand;
  stillnessSec: number;
  zone: string;
  nearest: NearestObjectDistance[];
  interactionsTotal: number;
  /** Interaction deltas within the rolling 2 s window. */
  interactionsWindow: number;
  /** Smoothed speed in m/s (diagnostic for the LAB). */
  speedMps: number;
  /** Flag of the latest sample. */
  simulated: boolean;
  samplesInWindow: number;
  /** Samples marked simulated within the window; > 0 labels the source `desktop-simulated`. */
  simulatedInWindow: number;
}

/** Furniture colliders (walls are occluders, not nearest-object candidates). */
const FURNITURE_COLLIDERS = COLLIDERS.filter((collider) => collider.floor);

function isFinitePoint(p: Vec3): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

/** Point-to-AABB distance; 0 when the point is inside the box. */
function pointToBoxDistance(p: Vec3, box: { min: Vec3; max: Vec3 }): number {
  const dx = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
  const dy = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
  const dz = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
  return Math.hypot(dx, dy, dz);
}

/**
 * The zone containing the position. Among overlapping candidates (the two
 * berths share a footprint, the far bed and window strip overlap) the
 * supporting surface closest below the tracked point wins.
 */
export function zoneAt(position: Vec3): string {
  let best: { id: string; y: number } | null = null;
  let lowest: { id: string; y: number } | null = null;
  for (const zone of ZONES) {
    if (!rectContains(zone.rect, position.x, position.z)) continue;
    if (lowest === null || zone.y < lowest.y) lowest = { id: zone.id, y: zone.y };
    if (zone.y <= position.y && (best === null || zone.y > best.y)) best = { id: zone.id, y: zone.y };
  }
  return (best ?? lowest)?.id ?? OUTSIDE_ZONE_ID;
}

/** The `max` nearest objects: furniture colliders plus provided agents, ascending. */
export function nearestDistances(
  position: Vec3,
  agents: readonly AgentPosition[],
  max: number,
): NearestObjectDistance[] {
  const entries: NearestObjectDistance[] = [];
  for (const collider of FURNITURE_COLLIDERS) {
    entries.push({ id: collider.id, distanceM: pointToBoxDistance(position, collider.box) });
  }
  for (const agent of agents) {
    if (!isFinitePoint(agent.position)) continue;
    entries.push({ id: agent.actorId, distanceM: dist(position, agent.position) });
  }
  entries.sort((a, b) => a.distanceM - b.distanceM || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return entries.slice(0, max);
}

export function bandOfSpeed(speedMps: number): MovementBand {
  if (speedMps < MOVEMENT.stillBelowMps) return 'still';
  if (speedMps < MOVEMENT.largeAtMps) return 'small';
  return 'large';
}

interface InteractionEvent {
  tMs: number;
  count: number;
}

/**
 * Rolling movement state. Callers must feed samples with a monotonic `nowMs`.
 */
export class MovementTracker {
  private lastPos: Vec3 | null = null;
  private lastMs: number | null = null;
  private smoothedSpeed = 0;
  private stillnessMs = 0;
  private latest: TrackingSample | null = null;
  private lastInteractions: number | null = null;
  private interactionEvents: InteractionEvent[] = [];
  private window: Array<{ tMs: number; simulated: boolean }> = [];
  private agents: readonly AgentPosition[] = [];

  setAgents(agents: readonly AgentPosition[]): void {
    this.agents = agents;
  }

  update(sample: TrackingSample): void {
    const { position, nowMs } = sample;
    if (!isFinitePoint(position) || !Number.isFinite(nowMs)) return;

    if (this.lastPos !== null && this.lastMs !== null) {
      const dtMs = nowMs - this.lastMs;
      if (dtMs > 0 && dtMs <= MOVEMENT.gapMs) {
        const speed = dist(position, this.lastPos) / (dtMs / 1000);
        const alpha = Math.min(1, dtMs / 1000 / MOVEMENT.speedTauSec);
        this.smoothedSpeed = this.smoothedSpeed * (1 - alpha) + speed * alpha;
        // Stillness only accrues on observed quiet frames; occlusion gaps
        // neither grow it nor reset it.
        if (bandOfSpeed(this.smoothedSpeed) === 'still') this.stillnessMs += dtMs;
        else this.stillnessMs = 0;
      }
    }

    if (typeof sample.interactions === 'number' && Number.isFinite(sample.interactions)) {
      if (this.lastInteractions !== null) {
        const delta = sample.interactions - this.lastInteractions;
        // A negative delta means the counter was reset upstream: rebaseline.
        if (delta > 0) this.interactionEvents.push({ tMs: nowMs, count: delta });
      }
      this.lastInteractions = sample.interactions;
    }

    this.window.push({ tMs: nowMs, simulated: sample.simulated });
    const cutoff = nowMs - MOVEMENT.windowMs;
    while (this.window.length > 0 && this.window[0].tMs < cutoff) this.window.shift();
    while (this.interactionEvents.length > 0 && this.interactionEvents[0].tMs < cutoff) {
      this.interactionEvents.shift();
    }

    this.lastPos = { x: position.x, y: position.y, z: position.z };
    this.lastMs = nowMs;
    this.latest = { ...sample, position: this.lastPos };
  }

  detail(actorId?: string): MovementDetail | null {
    if (this.latest === null) return null;
    const detail = this.compute(this.latest);
    if (actorId !== undefined) {
      detail.nearest = nearestDistances(
        this.latest.position,
        this.agents.filter((agent) => agent.actorId !== actorId),
        MOVEMENT.nearestMax,
      );
    }
    return detail;
  }

  reset(): void {
    this.lastPos = null;
    this.lastMs = null;
    this.smoothedSpeed = 0;
    this.stillnessMs = 0;
    this.latest = null;
    this.lastInteractions = null;
    this.interactionEvents = [];
    this.window = [];
  }

  private compute(sample: TrackingSample): MovementDetail {
    let simulatedInWindow = 0;
    for (const entry of this.window) {
      if (entry.simulated) simulatedInWindow += 1;
    }
    let interactionsWindow = 0;
    for (const event of this.interactionEvents) interactionsWindow += event.count;
    return {
      band: bandOfSpeed(this.smoothedSpeed),
      stillnessSec: this.stillnessMs / 1000,
      zone: zoneAt(sample.position),
      nearest: nearestDistances(sample.position, this.agents, MOVEMENT.nearestMax),
      interactionsTotal: this.lastInteractions ?? 0,
      interactionsWindow,
      speedMps: this.smoothedSpeed,
      simulated: sample.simulated,
      samplesInWindow: this.window.length,
      simulatedInWindow,
    };
  }
}
