import type { GestureType, HandLandmark, TrackedHand } from '../xr/types';

function dist2D(a: HandLandmark, b: HandLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

interface PointerSample {
  t: number;
  x: number;
  y: number;
  pinchStrength: number;
}

/**
 * Rotation-invariant, aspect-corrected gesture recognizer built specifically
 * for iPhone rear-camera (egocentric back-of-hand) & front-camera interaction.
 *
 * Key properties:
 * 1. Computes all distances in isotropic (square-pixel) coordinates so sideways
 *    hands in portrait iPhone frames do not distort pinch ratios by 2-4x.
 * 2. Uses multi-anchor hand scale (palm length, knuckle width, index proximal)
 *    so foreshortening or partial wrist occlusion never collapses pinch thresholds.
 * 3. Maintains a 220ms pre-pinch lookback buffer (`stablePointer`) so closing your
 *    fingers to pinch-tap doesn't yank the cursor off the button you aimed at.
 */
export class GestureRecognizer {
  private prevPinchState: Map<number, boolean> = new Map();
  private pointerHistory: Map<number, PointerSample[]> = new Map();

  public classifyHand(
    handId: number,
    handedness: 'Left' | 'Right',
    screenLandmarks: HandLandmark[],
    isoLandmarks: HandLandmark[],
    confidence: number,
    timestampMs: number
  ): TrackedHand {
    const wrist = isoLandmarks[0];
    const thumbIp = isoLandmarks[3];
    const thumbTip = isoLandmarks[4];
    const indexMcp = isoLandmarks[5];
    const indexPip = isoLandmarks[6];
    const indexTip = isoLandmarks[8];
    const middleMcp = isoLandmarks[9];
    const middlePip = isoLandmarks[10];
    const middleTip = isoLandmarks[12];
    const ringPip = isoLandmarks[14];
    const ringTip = isoLandmarks[16];
    const pinkyMcp = isoLandmarks[17];
    const pinkyPip = isoLandmarks[18];
    const pinkyTip = isoLandmarks[20];

    // Multi-anchor isotropic hand scale (robust to wrist clipping / camera tilt)
    const palmLength = dist2D(wrist, middleMcp);
    const knuckleSpan = dist2D(indexMcp, pinkyMcp) * 1.28;
    const indexProxSpan = dist2D(indexMcp, indexPip) * 2.15;
    const handScale = Math.max(0.035, palmLength, knuckleSpan, indexProxSpan);

    // Isotropic thumb-tip to index-tip pinch ratio
    const pinchDist = dist2D(thumbTip, indexTip);
    const pinchRatio = pinchDist / handScale;

    const wasPinching = this.prevPinchState.get(handId) ?? false;
    // MediaPipe landmarks 4 & 8 are phalanx centers (~0.40-0.48 apart when finger pads touch)
    const pinchEnterThreshold = 0.48;
    const pinchExitThreshold = 0.60;

    const isPinching = wasPinching
      ? pinchRatio < pinchExitThreshold
      : pinchRatio < pinchEnterThreshold;

    this.prevPinchState.set(handId, isPinching);

    // Continuous 0..1 pinch approach gauge (reaches 1.0 when pinched)
    const rawStrength = 1 - (pinchRatio - 0.44) / 0.42;
    const pinchStrength = isPinching
      ? 1
      : Math.max(0, Math.min(0.95, rawStrength));

    // Finger extension checks in isotropic space
    const indexExtended =
      dist2D(wrist, indexTip) > dist2D(wrist, indexPip) * 1.1;
    const middleExtended =
      dist2D(wrist, middleTip) > dist2D(wrist, middlePip) * 1.1;
    const ringExtended =
      dist2D(wrist, ringTip) > dist2D(wrist, ringPip) * 1.1;
    const pinkyExtended =
      dist2D(wrist, pinkyTip) > dist2D(wrist, pinkyPip) * 1.1;
    const thumbExtended =
      dist2D(indexMcp, thumbTip) > dist2D(indexMcp, thumbIp) * 1.12;

    let gesture: GestureType = 'none';
    if (isPinching) {
      gesture = 'pinch';
    } else if (
      indexExtended &&
      middleExtended &&
      ringExtended &&
      pinkyExtended &&
      thumbExtended
    ) {
      gesture = 'open-palm';
    } else if (
      indexExtended &&
      !middleExtended &&
      !ringExtended &&
      !pinkyExtended
    ) {
      gesture = 'point';
    } else if (
      !indexExtended &&
      !middleExtended &&
      !ringExtended &&
      !pinkyExtended
    ) {
      gesture = 'fist';
    }

    // Screen-space pointer: smoothly blend index tip -> pinch midpoint as fingers close
    const sThumb = screenLandmarks[4];
    const sIndex = screenLandmarks[8];
    const midWeight = isPinching ? 0.5 : Math.max(0, (pinchStrength - 0.45) * 0.65);
    const pointer = {
      x: sIndex.x * (1 - midWeight) + sThumb.x * midWeight,
      y: sIndex.y * (1 - midWeight) + sThumb.y * midWeight,
    };

    // Update rolling 280ms pointer history for pre-pinch click stabilization
    let hist = this.pointerHistory.get(handId);
    if (!hist) {
      hist = [];
      this.pointerHistory.set(handId, hist);
    }
    hist.push({ t: timestampMs, x: pointer.x, y: pointer.y, pinchStrength });
    const cutoff = timestampMs - 280;
    while (hist.length > 1 && hist[0].t < cutoff) {
      hist.shift();
    }

    // Pre-pinch lookback: find most recent sample ~110-240ms ago before fingers began closing
    let stablePointer = pointer;
    if (isPinching || pinchStrength > 0.55) {
      const targetTime = timestampMs - 140;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].pinchStrength < 0.52 && hist[i].t <= targetTime) {
          stablePointer = { x: hist[i].x, y: hist[i].y };
          break;
        }
      }
      if (stablePointer === pointer) {
        const calmSample = hist.find((s) => s.pinchStrength < 0.52);
        if (calmSample) {
          stablePointer = { x: calmSample.x, y: calmSample.y };
        }
      }
    }

    return {
      id: handId,
      handedness,
      landmarks: screenLandmarks,
      gesture,
      isPinching,
      pinchStrength,
      pinchRatio,
      pointer,
      stablePointer,
      confidence,
    };
  }

  public reset(): void {
    this.prevPinchState.clear();
    this.pointerHistory.clear();
  }
}
