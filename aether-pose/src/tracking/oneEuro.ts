/**
 * Zero-GC One-Euro Filter (Casiez et al. 2012) for ultra-smooth,
 * low-latency 1-to-1 pose and finger tracking.
 * High smoothness when holding still, instant response when moving fast.
 */
export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xPrev = 0;
  private dxPrev = 0;
  private initialized = false;

  constructor(minCutoff = 1.6, beta = 0.045, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const r = 2 * Math.PI * cutoff * dt;
    return r / (r + 1);
  }

  filter(value: number, dt: number): number {
    const safeDt = Math.max(0.004, Math.min(0.1, dt));
    if (!this.initialized) {
      this.xPrev = value;
      this.dxPrev = 0;
      this.initialized = true;
      return value;
    }

    const dx = (value - this.xPrev) / safeDt;
    const aD = this.alpha(this.dCutoff, safeDt);
    const edx = aD * dx + (1 - aD) * this.dxPrev;
    this.dxPrev = edx;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(cutoff, safeDt);
    const out = a * value + (1 - a) * this.xPrev;
    this.xPrev = out;
    return out;
  }

  reset(): void {
    this.initialized = false;
  }
}

export class Vec3EuroFilter {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  private fz: OneEuroFilter;

  constructor(minCutoff = 1.6, beta = 0.045) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
    this.fz = new OneEuroFilter(minCutoff, beta);
  }

  filter(x: number, y: number, z: number, dt: number, out: { x: number; y: number; z: number }): void {
    out.x = this.fx.filter(x, dt);
    out.y = this.fy.filter(y, dt);
    out.z = this.fz.filter(z, dt);
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }
}

export class QuatEuroFilter {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  private fz: OneEuroFilter;
  private fw: OneEuroFilter;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private prevW = 1;
  private hasPrev = false;

  constructor(minCutoff = 2.1, beta = 0.06) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
    this.fz = new OneEuroFilter(minCutoff, beta);
    this.fw = new OneEuroFilter(minCutoff, beta);
  }

  filter(
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    dt: number,
    out: { x: number; y: number; z: number; w: number },
  ): void {
    // Ensure shortest-arc hemisphere continuity before filtering
    let tx = qx;
    let ty = qy;
    let tz = qz;
    let tw = qw;
    if (this.hasPrev) {
      const dot = tx * this.prevX + ty * this.prevY + tz * this.prevZ + tw * this.prevW;
      if (dot < 0) {
        tx = -tx;
        ty = -ty;
        tz = -tz;
        tw = -tw;
      }
    }
    let rx = this.fx.filter(tx, dt);
    let ry = this.fy.filter(ty, dt);
    let rz = this.fz.filter(tz, dt);
    let rw = this.fw.filter(tw, dt);
    const len = Math.hypot(rx, ry, rz, rw) || 1;
    rx /= len;
    ry /= len;
    rz /= len;
    rw /= len;
    this.prevX = rx;
    this.prevY = ry;
    this.prevZ = rz;
    this.prevW = rw;
    this.hasPrev = true;
    out.x = rx;
    out.y = ry;
    out.z = rz;
    out.w = rw;
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
    this.fw.reset();
    this.hasPrev = false;
  }
}
