import type { HandLandmark } from '../xr/types';

function smoothingFactor(te: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * te;
  return r / (r + 1);
}

function exponentialSmoothing(a: number, x: number, xPrev: number): number {
  return a * x + (1 - a) * xPrev;
}

/**
 * 1€ (One Euro) low-pass filter (Casiez et al., CHI 2012).
 * Eliminates high-frequency jitter while holding still with virtually zero lag during fast motion.
 */
export class OneEuroFilter1D {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev: number | null = null;

  constructor(minCutoff = 1.4, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  public filter(value: number, timestampSec: number): number {
    if (this.xPrev === null || this.tPrev === null) {
      this.xPrev = value;
      this.dxPrev = 0;
      this.tPrev = timestampSec;
      return value;
    }

    const te = Math.max(1 / 240, timestampSec - this.tPrev);
    const aD = smoothingFactor(te, this.dCutoff);
    const dx = (value - this.xPrev) / te;
    const dxHat = exponentialSmoothing(aD, dx, this.dxPrev);

    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = smoothingFactor(te, cutoff);
    const xHat = exponentialSmoothing(a, value, this.xPrev);

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = timestampSec;
    return xHat;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }
}

interface LandmarkFilterTriplet {
  x: OneEuroFilter1D;
  y: OneEuroFilter1D;
  z: OneEuroFilter1D;
}

/**
 * Per-hand 21-landmark One Euro Filter bank.
 */
export class HandLandmarkOneEuroFilter {
  private hands: Map<number, LandmarkFilterTriplet[]> = new Map();
  private readonly minCutoff: number;
  private readonly beta: number;

  constructor(minCutoff = 1.6, beta = 0.05) {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  public filter(
    handIndex: number,
    raw: HandLandmark[],
    timestampMs: number
  ): HandLandmark[] {
    let bank = this.hands.get(handIndex);
    if (!bank || bank.length !== raw.length) {
      bank = raw.map(() => ({
        x: new OneEuroFilter1D(this.minCutoff, this.beta, 1.0),
        y: new OneEuroFilter1D(this.minCutoff, this.beta, 1.0),
        z: new OneEuroFilter1D(this.minCutoff, this.beta, 1.0),
      }));
      this.hands.set(handIndex, bank);
    }

    const tSec = timestampMs / 1000;
    return raw.map((lm, i) => ({
      x: bank![i].x.filter(lm.x, tSec),
      y: bank![i].y.filter(lm.y, tSec),
      z: bank![i].z.filter(lm.z, tSec),
    }));
  }

  public reset(handIndex?: number): void {
    if (typeof handIndex === 'number') {
      this.hands.delete(handIndex);
    } else {
      this.hands.clear();
    }
  }
}
