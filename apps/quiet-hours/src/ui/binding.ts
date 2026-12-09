import type { AppSnapshot } from '../runtime/contracts.js';

/** A UI surface that renders from bridge snapshots only and never owns world state. */
export interface UiBinding {
  update(snapshot: AppSnapshot): void;
  destroy(): void;
}
