import type { GestureType, HandLandmark, TrackedHand } from '../xr/types';

function dist2D(a: HandLandmark, b: HandLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Classifies MediaPipe 21-landmark hand poses into NOVA Spatial gestures
 * with pinch hysteresis to avoid rapid chatter on iPhone cameras.
 */
export class GestureRecognizer {
  private prevPinchState: Map<number, boolean> = new Map();

  public classifyHand(
    handId: number,
    handedness: 'Left' | 'Right',
    landmarks: HandLandmark[],
    confidence: number
  ): TrackedHand {
    const wrist = landmarks[0];
    const thumbTip = landmarks[4];
    const thumbIp = landmarks[3];
    const indexMcp = landmarks[5];
    const indexPip = landmarks[6];
    const indexTip = landmarks[8];
    const middleMcp = landmarks[9];
    const middlePip = landmarks[10];
    const middleTip = landmarks[12];
    const ringPip = landmarks[14];
    const ringTip = landmarks[16];
    const pinkyPip = landmarks[18];
    const pinkyTip = landmarks[20];

    // Palm reference scale (wrist to middle MCP)
    const palmSize = Math.max(0.04, dist2D(wrist, middleMcp));

    // Pinch ratio normalized by palm size
    const pinchDist = dist2D(thumbTip, indexTip);
    const pinchRatio = pinchDist / palmSize;

    const wasPinching = this.prevPinchState.get(handId) ?? false;
    const pinchEnterThreshold = 0.38;
    const pinchExitThreshold = 0.52;

    const isPinching = wasPinching
      ? pinchRatio < pinchExitThreshold
      : pinchRatio < pinchEnterThreshold;

    this.prevPinchState.set(handId, isPinching);

    const pinchStrength = Math.max(0, Math.min(1, 1 - (pinchRatio - 0.2) / 0.6));

    // Finger extension checks (tip further from wrist than PIP joint)
    const indexExtended = dist2D(wrist, indexTip) > dist2D(wrist, indexPip) * 1.08;
    const middleExtended = dist2D(wrist, middleTip) > dist2D(wrist, middlePip) * 1.08;
    const ringExtended = dist2D(wrist, ringTip) > dist2D(wrist, ringPip) * 1.08;
    const pinkyExtended = dist2D(wrist, pinkyTip) > dist2D(wrist, pinkyPip) * 1.08;
    const thumbExtended = dist2D(indexMcp, thumbTip) > dist2D(indexMcp, thumbIp) * 1.1;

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

    // Pointer uses pinch midpoint when pinching, otherwise index fingertip
    const pointer = isPinching
      ? {
          x: (thumbTip.x + indexTip.x) * 0.5,
          y: (thumbTip.y + indexTip.y) * 0.5,
        }
      : {
          x: indexTip.x,
          y: indexTip.y,
        };

    return {
      id: handId,
      handedness,
      landmarks,
      gesture,
      isPinching,
      pinchStrength,
      pointer,
      confidence,
    };
  }

  public reset(): void {
    this.prevPinchState.clear();
  }
}
