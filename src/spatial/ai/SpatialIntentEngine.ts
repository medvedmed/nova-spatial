import type { TrackedHand } from '../xr/types';

export interface SpatialTargetCandidate {
  id: string;
  kind: 'grab-bar' | 'interactive';
  el: HTMLElement;
  windowId?: string;
  /** Exact screen-space center of target */
  screenCenterX: number;
  screenCenterY: number;
  /** Exact screen-space hit bounds */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  label: string;
}

export interface SpatialIntentOutput {
  /** Magnetically stabilized visual cursor position in screen px */
  cursorX: number;
  cursorY: number;
  /** True smoothed 1:1 fingertip position in screen px (for tether line) */
  rawFingerX: number;
  rawFingerY: number;
  /** Adaptive AI pinch state */
  isPinching: boolean;
  /** Continuous 0..1 pinch closeness adapted to this user's hand */
  pinchConfidence: number;
  /** Continuous 0..1 Smart Dwell progress (auto-clicks interactive buttons at 1.0) */
  dwellProgress: number;
  /** The target the AI predicts the user intends to interact with */
  lockedTarget: SpatialTargetCandidate | null;
  /** True on the exact frame a deliberate click/activation should fire (via Pinch OR Smart Dwell) */
  triggerClick: boolean;
  /** True while holding the middle bottom grab bar to move a window */
  isGrabbingWindow: boolean;
  grabWindowId: string | null;
  /** Human-readable HUD status describing what the AI understands */
  intentLabel: string | null;
}

const DWELL_DURATION_MS = 850;
const DWELL_FLICKER_GRACE_MS = 180;

/**
 * On-Device Spatial Interaction AI Engine.
 *
 * Combines:
 * 1. Self-calibrating light-pinch detection (no fist-pose blocking; accounts for phalanx-center geometry).
 * 2. Smart Dwell Auto-Click (~0.85s hold on any button clicks hands-free without pinching).
 * 3. Magnetic Target Snapping (46px halo) + Pinch-Approach Lock so finger motion never misses buttons.
 * 4. Strict Middle-Bottom-Bar Window Moving (nothing else ever drags a window).
 */
export class SpatialIntentEngine {
  // Adaptive pinch distribution (local finger-bone scale: ~1.2 open, ~0.30 pinched)
  private observedOpenRatio = 1.22;
  private observedClosedRatio = 0.30;
  private prevRatio: number | null = null;
  private prevTimeMs: number | null = null;
  private pinchState = false;
  private pinchLockStartMs = 0;

  // Cursor smoothing & target lock state
  private smoothFingerX: number | null = null;
  private smoothFingerY: number | null = null;
  private lockedTargetId: string | null = null;
  private lockedTargetHoldUntilMs = 0;

  // Smart Dwell state
  private dwellTargetId: string | null = null;
  private dwellStartMs = 0;
  private dwellLostSinceMs: number | null = null;
  private dwellFiredForTarget = false;

  // Click / Grab state machine
  private lastClickMs = 0;
  private clickFiredThisPinch = false;
  private grabbingWindowId: string | null = null;
  private transientLabel: string | null = null;
  private transientLabelUntilMs = 0;

  public update(
    hand: TrackedHand,
    candidates: SpatialTargetCandidate[],
    viewportW: number,
    viewportH: number,
    nowMs: number
  ): SpatialIntentOutput {
    const inX = hand.pointer.x * viewportW;
    const inY = hand.pointer.y * viewportH;

    // 1. Frame-edge occlusion guard
    const nearEdge =
      hand.pointer.x < 0.015 ||
      hand.pointer.x > 0.985 ||
      hand.pointer.y < 0.015 ||
      hand.pointer.y > 0.985;

    // 2. Online Adaptive Light-Pinch Classifier (never blocked by curled other fingers!)
    const ratio = hand.pinchRatio;
    const dtSec =
      this.prevTimeMs !== null
        ? Math.max(0.012, (nowMs - this.prevTimeMs) / 1000)
        : 0.033;
    const closureVelocity =
      this.prevRatio !== null ? (ratio - this.prevRatio) / dtSec : 0;
    this.prevRatio = ratio;
    this.prevTimeMs = nowMs;

    if (!nearEdge && ratio > 0.85 && ratio < 2.2) {
      this.observedOpenRatio = this.observedOpenRatio * 0.985 + ratio * 0.015;
    }
    if (!nearEdge && ratio < 0.45 && ratio > 0.08) {
      this.observedClosedRatio =
        this.observedClosedRatio * 0.96 + ratio * 0.04;
    }

    const span = Math.max(0.45, this.observedOpenRatio - this.observedClosedRatio);
    // Local finger-bone scale: clearly open is >0.95, touching pads is 0.22-0.48
    const baseEnter = Math.min(
      0.52,
      Math.max(0.42, this.observedClosedRatio + span * 0.24)
    );
    const fastCloseBonus = closureVelocity < -1.1 ? 0.05 : 0;
    const enterThreshold = baseEnter + fastCloseBonus;
    const exitThreshold = Math.min(0.68, baseEnter + 0.16);

    if (!nearEdge) {
      if (this.pinchState) {
        this.pinchState = ratio < exitThreshold;
      } else if (ratio < enterThreshold) {
        this.pinchState = true;
        this.pinchLockStartMs = nowMs;
        this.clickFiredThisPinch = false;
      }
    }

    const normalizedProgress =
      1 - (ratio - (baseEnter - 0.03)) / Math.max(0.45, span * 0.72);
    const pinchConfidence = this.pinchState
      ? 1
      : Math.max(0, Math.min(0.96, normalizedProgress));

    // 3. Smooth raw fingertip
    if (this.smoothFingerX === null || this.smoothFingerY === null) {
      this.smoothFingerX = inX;
      this.smoothFingerY = inY;
    } else {
      const prevX = this.smoothFingerX;
      const prevY = this.smoothFingerY;
      const alpha = this.grabbingWindowId
        ? 0.55
        : pinchConfidence > 0.55
          ? 0.25
          : 0.4;
      this.smoothFingerX = prevX + (inX - prevX) * alpha;
      this.smoothFingerY = prevY + (inY - prevY) * alpha;
    }

    const rawFingerX = this.smoothFingerX;
    const rawFingerY = this.smoothFingerY;
    let cursorX = rawFingerX;
    let cursorY = rawFingerY;

    // 4. Precision Target Selection (Direct Hit First, Gentle Magnetic Halo Second)
    let bestTarget: SpatialTargetCandidate | null = null;

    if (!this.grabbingWindowId) {
      if (
        (this.pinchState || pinchConfidence > 0.62) &&
        this.lockedTargetId &&
        nowMs < this.lockedTargetHoldUntilMs
      ) {
        bestTarget =
          candidates.find((c) => c.id === this.lockedTargetId) ?? null;
      }

      if (!bestTarget) {
        let bestDirect: SpatialTargetCandidate | null = null;
        let bestDirectDist = Infinity;
        let bestHalo: SpatialTargetCandidate | null = null;
        let bestHaloScore = Infinity;

        for (const c of candidates) {
          const dxBox = Math.max(c.minX - rawFingerX, 0, rawFingerX - c.maxX);
          const dyBox = Math.max(c.minY - rawFingerY, 0, rawFingerY - c.maxY);
          const edgeDist = Math.hypot(dxBox, dyBox);

          const centerDist = Math.hypot(
            rawFingerX - c.screenCenterX,
            rawFingerY - c.screenCenterY
          );

          // Priority 1: Fingertip is DIRECTLY inside this exact button's box
          if (edgeDist === 0) {
            if (centerDist < bestDirectDist) {
              bestDirectDist = centerDist;
              bestDirect = c;
            }
            continue;
          }

          // Priority 2: Gentle magnetic halo (16px for buttons so neighbors never steal clicks, 28px for Move bar)
          const magnetRadius = c.kind === 'grab-bar' ? 28 : 16;
          if (edgeDist > magnetRadius) continue;

          const hysteresisBonus = c.id === this.lockedTargetId ? -5 : 0;
          const score = edgeDist * 2.4 + centerDist * 0.15 + hysteresisBonus;

          if (score < bestHaloScore) {
            bestHaloScore = score;
            bestHalo = c;
          }
        }

        bestTarget = bestDirect ?? bestHalo;
      }

      if (bestTarget) {
        this.lockedTargetId = bestTarget.id;
        if (pinchConfidence < 0.62) {
          this.lockedTargetHoldUntilMs = nowMs + 180;
        }
        // Keep cursor closely aligned to actual fingertip while gently centering on target
        const dxBox = Math.max(
          bestTarget.minX - rawFingerX,
          0,
          rawFingerX - bestTarget.maxX
        );
        const dyBox = Math.max(
          bestTarget.minY - rawFingerY,
          0,
          rawFingerY - bestTarget.maxY
        );
        const isInside = dxBox === 0 && dyBox === 0;
        const pull = isInside ? 0.35 : 0.55;
        cursorX = rawFingerX + (bestTarget.screenCenterX - rawFingerX) * pull;
        cursorY = rawFingerY + (bestTarget.screenCenterY - rawFingerY) * pull;
      } else {
        this.lockedTargetId = null;
      }
    }

    // 5. Smart Dwell Auto-Click (~0.85s hold on any interactive button) + Instant Light-Pinch Click + Bottom-Bar Move
    let triggerClick = false;
    let dwellProgress = 0;
    let intentLabel: string | null = null;

    if (
      !this.grabbingWindowId &&
      !this.pinchState &&
      bestTarget?.kind === 'interactive'
    ) {
      if (this.dwellTargetId !== bestTarget.id) {
        this.dwellTargetId = bestTarget.id;
        this.dwellStartMs = nowMs;
        this.dwellLostSinceMs = null;
        this.dwellFiredForTarget = false;
      } else {
        this.dwellLostSinceMs = null;
        if (!this.dwellFiredForTarget) {
          const elapsed = nowMs - this.dwellStartMs;
          dwellProgress = Math.max(0, Math.min(1, elapsed / DWELL_DURATION_MS));
          if (
            elapsed >= DWELL_DURATION_MS &&
            nowMs - this.lastClickMs > 380
          ) {
            triggerClick = true;
            this.dwellFiredForTarget = true;
            this.lastClickMs = nowMs;
            this.transientLabel = `Clicked · ${bestTarget.label}`;
            this.transientLabelUntilMs = nowMs + 850;
            dwellProgress = 0;
          }
        }
      }
    } else if (!bestTarget && this.dwellTargetId !== null) {
      // Short 180ms grace period so 1-frame tracking jitter doesn't wipe dwell progress
      if (this.dwellLostSinceMs === null) {
        this.dwellLostSinceMs = nowMs;
      } else if (nowMs - this.dwellLostSinceMs > DWELL_FLICKER_GRACE_MS) {
        this.dwellTargetId = null;
        this.dwellLostSinceMs = null;
        this.dwellFiredForTarget = false;
      }
    } else if (bestTarget?.kind === 'grab-bar') {
      this.dwellTargetId = null;
      this.dwellLostSinceMs = null;
      this.dwellFiredForTarget = false;
    }

    // 6. Pinch actions (Instant Click on buttons OR Exclusive 3D Drag on middle bottom bar)
    if (this.pinchState) {
      if (this.grabbingWindowId) {
        intentLabel = 'Moving Window';
      } else if (bestTarget?.kind === 'grab-bar' && bestTarget.windowId) {
        this.grabbingWindowId = bestTarget.windowId;
        intentLabel = 'Moving Window';
      } else if (
        bestTarget?.kind === 'interactive' &&
        !this.clickFiredThisPinch &&
        !triggerClick &&
        nowMs - this.lastClickMs > 340 &&
        nowMs - this.pinchLockStartMs >= 16
      ) {
        triggerClick = true;
        this.clickFiredThisPinch = true;
        this.dwellFiredForTarget = true; // prevent dwell double-click right after pinch
        this.lastClickMs = nowMs;
        this.transientLabel = `Clicked · ${bestTarget.label}`;
        this.transientLabelUntilMs = nowMs + 850;
        intentLabel = this.transientLabel;
      } else if (nowMs < this.transientLabelUntilMs && this.transientLabel) {
        intentLabel = this.transientLabel;
      } else {
        intentLabel = 'Pinch Active';
      }
    } else {
      this.grabbingWindowId = null;
      this.clickFiredThisPinch = false;

      if (nowMs < this.transientLabelUntilMs && this.transientLabel) {
        intentLabel = this.transientLabel;
      } else if (bestTarget?.kind === 'grab-bar') {
        intentLabel = 'Pinch Bottom Bar to Move';
      } else if (bestTarget?.kind === 'interactive') {
        intentLabel = this.dwellFiredForTarget
          ? bestTarget.label
          : `Pinch or Hold · ${bestTarget.label}`;
      }
    }

    return {
      cursorX,
      cursorY,
      rawFingerX,
      rawFingerY,
      isPinching: this.pinchState,
      pinchConfidence,
      dwellProgress,
      lockedTarget: bestTarget,
      triggerClick,
      isGrabbingWindow: Boolean(this.grabbingWindowId),
      grabWindowId: this.grabbingWindowId,
      intentLabel,
    };
  }

  public reset(): void {
    this.prevRatio = null;
    this.prevTimeMs = null;
    this.pinchState = false;
    this.smoothFingerX = null;
    this.smoothFingerY = null;
    this.lockedTargetId = null;
    this.dwellTargetId = null;
    this.dwellLostSinceMs = null;
    this.dwellFiredForTarget = false;
    this.grabbingWindowId = null;
    this.clickFiredThisPinch = false;
  }
}
