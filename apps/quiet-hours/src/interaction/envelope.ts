import { UPPER_SEATED_ENVELOPE, ceilingY } from '../environment/room-layout.js';
import type { Vec3 } from '../simulation/types.js';

export function isInsideUpperEnvelope(point: Vec3): boolean {
  const envelope = UPPER_SEATED_ENVELOPE;
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)
    && point.x >= envelope.x[0] && point.x <= envelope.x[1]
    && point.z >= envelope.z[0] && point.z <= envelope.z[1]
    && point.y >= envelope.eyesYMin && point.y <= ceilingY(point.x, point.z) - envelope.ceilingMargin;
}
/** Real frame time, not the pausable simulation clock, drives safety visibility. */
export class VeilFade {
  opacity = 0;
  active = false;
  update(outside: boolean, deltaSec: number): number {
    this.active = outside;
    const step = Math.max(0, deltaSec);
    this.opacity = outside ? Math.min(1, this.opacity + step) : Math.max(0, this.opacity - step);
    return this.opacity;
  }
  reset(): void { this.opacity = 0; this.active = false; }
}
