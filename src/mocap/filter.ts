/**
 * One Euro Filter — the smoothing filter named in the brief.
 *
 * Raw landmarks shake every frame; without smoothing the character looks
 * nervous. This filter is built for noisy tracking data: it smooths hard when
 * the signal is still (killing jitter) and opens up when the signal moves fast
 * (avoiding lag).
 *
 * Reference: Casiez, Roussel & Vogel, "1€ Filter" (CHI 2012).
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Cutoff frequency for the derivative estimate: kept fixed, as in the paper. */
const DERIVATIVE_CUTOFF = 1.0;

class LowPass {
  private hasPrev = false;
  private prev = 0;

  filter(value: number, alpha: number): number {
    if (!this.hasPrev) {
      this.prev = value;
      this.hasPrev = true;
      return value;
    }
    const out = alpha * value + (1 - alpha) * this.prev;
    this.prev = out;
    return out;
  }

  get last(): number {
    return this.prev;
  }

  get ready(): boolean {
    return this.hasPrev;
  }

  reset(): void {
    this.hasPrev = false;
    this.prev = 0;
  }
}

/** Smooths a single scalar signal. */
export class OneEuroFilter {
  private readonly xFilter = new LowPass();
  private readonly dxFilter = new LowPass();

  constructor(
    /** Baseline cutoff (Hz). Lower = smoother but laggier. */
    public minCutoff = 1.0,
    /** Speed coefficient. Higher = tracks fast motion more closely. */
    public beta = 0.007,
  ) {}

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
  }

  /** @param dt seconds since the previous sample (must be > 0). */
  filter(value: number, dt: number): number {
    const safeDt = Math.max(dt, 1e-4);
    // Avoid a fake velocity spike on the first sample when last is still 0.
    const dValue = this.xFilter.ready ? (value - this.xFilter.last) / safeDt : 0;
    const edValue = this.dxFilter.filter(dValue, alpha(DERIVATIVE_CUTOFF, safeDt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edValue);
    return this.xFilter.filter(value, alpha(cutoff, safeDt));
  }
}

/** Smooths a 3D point (a landmark) with one filter per axis. */
export class Vec3Filter {
  private readonly fx: OneEuroFilter;
  private readonly fy: OneEuroFilter;
  private readonly fz: OneEuroFilter;

  constructor(minCutoff = 1.0, beta = 0.007) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
    this.fz = new OneEuroFilter(minCutoff, beta);
  }

  filter(p: Vec3, dt: number): Vec3 {
    return {
      x: this.fx.filter(p.x, dt),
      y: this.fy.filter(p.y, dt),
      z: this.fz.filter(p.z, dt),
    };
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }
}

function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}
