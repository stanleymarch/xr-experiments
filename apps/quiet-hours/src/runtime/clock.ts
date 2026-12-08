/**
 * Simulation clock of QUIET//HOURS.
 *
 * Time advances from `performance.now()` only while the session is running;
 * a pause excludes the elapsed wall time, a restore continues from the saved
 * value, and playback scales recorded time without driving any scheduler.
 */
export class SimulationClock {
  private accumulatedMs: number;
  private lastWallMs = 0;
  private running = false;
  private rate = 1;

  constructor(
    initialMs = 0,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.accumulatedMs = Math.max(0, initialMs);
  }

  /** Starts or resumes accumulating from now. */
  start(): void {
    if (this.running) return;
    this.lastWallMs = this.now();
    this.running = true;
  }

  /** Stops accumulating; the elapsed wall time is excluded. */
  pause(): void {
    if (!this.running) return;
    this.accumulatedMs = this.read();
    this.running = false;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Playback rate for recordings (1 for live sessions). */
  setRate(rate: number): void {
    if (this.running) this.accumulatedMs = this.read();
    this.lastWallMs = this.now();
    this.rate = rate > 0 && Number.isFinite(rate) ? rate : 1;
  }

  /** Continues from a saved value; never moves backwards while running. */
  restore(simulationTimeMs: number): void {
    this.accumulatedMs = Math.max(0, simulationTimeMs);
    this.lastWallMs = this.now();
  }

  /** Current simulation time in milliseconds. */
  read(): number {
    if (!this.running) return this.accumulatedMs;
    const wall = this.now();
    // Wall clocks can jump (suspend, tab restore): never run backwards.
    const delta = Math.max(0, wall - this.lastWallMs);
    return this.accumulatedMs + delta * this.rate;
  }

  /** Adds a delta directly (fake clocks in tests, exact stepping). */
  advanceBy(deltaMs: number): void {
    if (this.running) this.accumulatedMs = this.read();
    this.lastWallMs = this.now();
    this.accumulatedMs += Math.max(0, deltaMs) * this.rate;
  }
}
