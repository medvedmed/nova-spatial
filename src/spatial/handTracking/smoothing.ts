import type { HandLandmark } from '../xr/types';

/**
 * Velocity-adaptive Exponential Moving Average (EMA) landmark smoother.
 * Keeps steady hands rock-solid while staying responsive during fast movements.
 */
export class LandmarkSmoother {
  private prevLandmarks: Map<number, HandLandmark[]> = new Map();
  private readonly minAlpha: number;
  private readonly maxAlpha: number;
  private readonly speedScale: number;

  constructor(minAlpha = 0.22, maxAlpha = 0.72, speedScale = 18) {
    this.minAlpha = minAlpha;
    this.maxAlpha = maxAlpha;
    this.speedScale = speedScale;
  }

  public smooth(handIndex: number, raw: HandLandmark[]): HandLandmark[] {
    const prev = this.prevLandmarks.get(handIndex);
    if (!prev || prev.length !== raw.length) {
      const cloned = raw.map((lm) => ({ ...lm }));
      this.prevLandmarks.set(handIndex, cloned);
      return cloned;
    }

    const smoothed: HandLandmark[] = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const curr = raw[i];
      const p = prev[i];
      const dx = curr.x - p.x;
      const dy = curr.y - p.y;
      const speed = Math.hypot(dx, dy);
      const alpha = Math.min(
        this.maxAlpha,
        this.minAlpha + speed * this.speedScale
      );

      smoothed[i] = {
        x: p.x + alpha * (curr.x - p.x),
        y: p.y + alpha * (curr.y - p.y),
        z: p.z + alpha * (curr.z - p.z),
      };
    }

    this.prevLandmarks.set(handIndex, smoothed);
    return smoothed;
  }

  public reset(handIndex?: number): void {
    if (typeof handIndex === 'number') {
      this.prevLandmarks.delete(handIndex);
    } else {
      this.prevLandmarks.clear();
    }
  }
}
