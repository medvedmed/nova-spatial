import type { TrackedHand } from '../xr/types';

export interface SpatialTargetCandidate {
  id: string;
  kind: 'grab-bar' | 'interactive';
  el: HTMLElement;
  windowId?: string;
  /** Exact screen-space center of target (computed via 3D projection for CSS3D, rect for fixed HUD) */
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
  /** Adaptive AI pinch state (accounts for user's hand geometry + closure velocity + occlusion) */
  isPinching: boolean;
  /** Continuous 0..1 pinch progress adapted to this user's hand */
  pinchConfidence: number;
  /** The target the AI predicts the user intends to interact with */
  lockedTarget: SpatialTargetCandidate | null;
  /** True on the exact frame a deliberate click/activation should fire */
  triggerClick: boolean;
  /** True while holding the bottom grab bar to move a window */
  isGrabbingWindow: boolean;
  grabWindowId: string | null;
  /** Human-readable HUD status describing what the AI understands */
  intentLabel: string | null;
}

/**
 * On-Device Spatial Interaction AI Engine.
 *
 * Makes mid-air rear-camera hand control smooth and predictable without requiring
 * manual calibration or a chatbot:
 * 1. Online Self-Calibrating Pinch Model: adapts continuously to the user's open/closed
 *    hand ratio + finger closure velocity so pinch never fails on different hands/angles.
 * 2. Occlusion & Edge Guard: freezes gesture state transitions when a hand flickers near
 *    camera edges or turns sideways, eliminating phantom taps.
 * 3. Magnetic Target Snapping + Trajectory Scoring: smoothly attracts the cursor toward
 *    nearby buttons or the bottom-middle move bar to cancel human mid-air hand tremor.
 * 4. Pinch-Approach Lock: locks onto the intended button as thumb & index start closing,
 *    preventing downward index-finger shift from missing the target.
 */
export class SpatialIntentEngine {
  // Adaptive pinch distribution (continuously tuned to the user's hand)
  private observedOpenRatio = 0.78;
  private observedClosedRatio = 0.24;
  private prevRatio: number | null = null;
  private prevTimeMs: number | null = null;
  private pinchState = false;
  private pinchLockStartMs = 0;

  // Cursor velocity & magnetic target state
  private smoothCursorX: number | null = null;
  private smoothCursorY: number | null = null;
  private velX = 0;
  private velY = 0;
  private lockedTargetId: string | null = null;
  private lockedTargetHoldUntilMs = 0;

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
    const rawX = hand.pointer.x * viewportW;
    const rawY = hand.pointer.y * viewportH;

    // 1. Frame-edge occlusion guard (if fingertips are nearly off-screen, hold steady)
    const nearEdge =
      hand.pointer.x < 0.02 ||
      hand.pointer.x > 0.98 ||
      hand.pointer.y < 0.02 ||
      hand.pointer.y > 0.98;

    // 2. Online Adaptive Pinch Classifier (distance + closure velocity + hysteresis)
    const ratio = hand.pinchRatio;
    const dtSec =
      this.prevTimeMs !== null
        ? Math.max(0.012, (nowMs - this.prevTimeMs) / 1000)
        : 0.033;
    const closureVelocity =
      this.prevRatio !== null ? (ratio - this.prevRatio) / dtSec : 0; // negative = closing fast
    this.prevRatio = ratio;
    this.prevTimeMs = nowMs;

    // Continuously adapt open/closed bounds cleanly without drifting too far
    if (!nearEdge && ratio > 0.56 && ratio < 1.35) {
      this.observedOpenRatio = this.observedOpenRatio * 0.985 + ratio * 0.015;
    }
    if (!nearEdge && ratio < 0.34 && ratio > 0.05) {
      this.observedClosedRatio =
        this.observedClosedRatio * 0.96 + ratio * 0.04;
    }

    const span = Math.max(0.24, this.observedOpenRatio - this.observedClosedRatio);
    // Adaptive enter/exit thresholds — generous enough for back-of-hand rear camera
    const baseEnter = Math.min(
      0.47,
      Math.max(0.36, this.observedClosedRatio + span * 0.36)
    );
    const fastCloseBonus = closureVelocity < -0.85 ? 0.05 : 0;
    const enterThreshold = baseEnter + fastCloseBonus;
    const exitThreshold = Math.min(0.62, baseEnter + 0.14);

    if (!nearEdge) {
      const wasPinching = this.pinchState;
      if (wasPinching) {
        // Stay pinched until clearly opened past exitThreshold
        this.pinchState = ratio < exitThreshold;
      } else {
        // Enter pinch if below adaptive threshold (and not a closed fist unless already targeting grab)
        const isDeliberateShape = hand.gesture !== 'fist' || ratio < 0.34;
        if (isDeliberateShape && ratio < enterThreshold) {
          this.pinchState = true;
          this.pinchLockStartMs = nowMs;
          this.clickFiredThisPinch = false;
        }
      }
    }

    const normalizedProgress =
      1 - (ratio - (baseEnter - 0.04)) / Math.max(0.25, span * 0.85);
    const pinchConfidence = this.pinchState
      ? 1
      : Math.max(0, Math.min(0.95, normalizedProgress));

    // 3. Smooth raw cursor & track velocity
    if (this.smoothCursorX === null || this.smoothCursorY === null) {
      this.smoothCursorX = rawX;
      this.smoothCursorY = rawY;
      this.velX = 0;
      this.velY = 0;
    } else {
      const prevX = this.smoothCursorX;
      const prevY = this.smoothCursorY;
      // More calm when approaching a pinch or hovering, more responsive while dragging
      const alpha = this.grabbingWindowId
        ? 0.52
        : pinchConfidence > 0.55
          ? 0.24
          : 0.38;
      this.smoothCursorX = prevX + (rawX - prevX) * alpha;
      this.smoothCursorY = prevY + (rawY - prevY) * alpha;
      this.velX = (this.smoothCursorX - prevX) / dtSec;
      this.velY = (this.smoothCursorY - prevY) / dtSec;
    }

    let cursorX = this.smoothCursorX;
    let cursorY = this.smoothCursorY;

    // 4. Magnetic Target Prediction & Pinch-Approach Lock
    let bestTarget: SpatialTargetCandidate | null = null;

    if (!this.grabbingWindowId) {
      // If thumb & index are closing on a recently locked target, freeze lock briefly so click never slips
      if (
        (this.pinchState || pinchConfidence > 0.58) &&
        this.lockedTargetId &&
        nowMs < this.lockedTargetHoldUntilMs
      ) {
        bestTarget =
          candidates.find((c) => c.id === this.lockedTargetId) ?? null;
      }

      if (!bestTarget) {
        let bestScore = Infinity;

        for (const c of candidates) {
          // Distance from cursor to target's exact bounding box (0 if inside!)
          const dxBox = Math.max(c.minX - cursorX, 0, cursorX - c.maxX);
          const dyBox = Math.max(c.minY - cursorY, 0, cursorY - c.maxY);
          const edgeDist = Math.hypot(dxBox, dyBox);

          // Generous magnetic halo: 44px around middle bottom move bar, 30px around buttons
          const magnetRadius = c.kind === 'grab-bar' ? 44 : 30;
          if (edgeDist > magnetRadius) continue;

          // Center tie-breaker + hysteresis bonus for keeping currently locked target steady
          const centerDist = Math.hypot(
            cursorX - c.screenCenterX,
            cursorY - c.screenCenterY
          );
          const hysteresisBonus = c.id === this.lockedTargetId ? -14 : 0;

          // Trajectory bonus: favor targets the hand is moving toward
          let trajectoryBonus = 0;
          const speed = Math.hypot(this.velX, this.velY);
          if (speed > 40 && centerDist > 4) {
            const dot =
              ((c.screenCenterX - cursorX) * this.velX +
                (c.screenCenterY - cursorY) * this.velY) /
              (centerDist * speed);
            if (dot > 0.4) trajectoryBonus = -8 * dot;
          }

          // Bottom grab bar gets slight priority when directly inside its zone
          const grabPriority = c.kind === 'grab-bar' && edgeDist < 12 ? -10 : 0;

          const score =
            edgeDist * 2.2 +
            centerDist * 0.28 +
            hysteresisBonus +
            trajectoryBonus +
            grabPriority;

          if (score < bestScore) {
            bestScore = score;
            bestTarget = c;
          }
        }
      }

      if (bestTarget) {
        this.lockedTargetId = bestTarget.id;
        // Keep target frozen for 300ms while user completes pinch closure
        if (pinchConfidence < 0.6) {
          this.lockedTargetHoldUntilMs = nowMs + 300;
        }
        // Soft magnetic pull toward target center (cancels mid-air hand tremor)
        const pull = bestTarget.kind === 'grab-bar' ? 0.55 : 0.62;
        cursorX = cursorX + (bestTarget.screenCenterX - cursorX) * pull;
        cursorY = cursorY + (bestTarget.screenCenterY - cursorY) * pull;
      } else {
        this.lockedTargetId = null;
      }
    }

    // 5. Execute Instant Click (for buttons/search) OR Bottom-Bar Move (strictly for grab-bar!)
    let triggerClick = false;
    let intentLabel: string | null = null;

    if (this.pinchState) {
      if (this.grabbingWindowId) {
        intentLabel = 'Moving Window';
      } else if (bestTarget?.kind === 'grab-bar' && bestTarget.windowId) {
        // Strictly move ONLY when grabbing the middle bottom line!
        this.grabbingWindowId = bestTarget.windowId;
        intentLabel = 'Moving Window';
      } else if (
        bestTarget?.kind === 'interactive' &&
        !this.clickFiredThisPinch &&
        nowMs - this.lastClickMs > 360 &&
        nowMs - this.pinchLockStartMs >= 25
      ) {
        // Instant responsive click on confirmed pinch (no waiting for release!)
        triggerClick = true;
        this.clickFiredThisPinch = true;
        this.lastClickMs = nowMs;
        this.transientLabel = `Clicked · ${bestTarget.label}`;
        this.transientLabelUntilMs = nowMs + 850;
        intentLabel = this.transientLabel;
      } else if (nowMs < this.transientLabelUntilMs && this.transientLabel) {
        intentLabel = this.transientLabel;
      } else {
        intentLabel = 'Pinch';
      }
    } else {
      // Unpinched
      this.grabbingWindowId = null;
      this.clickFiredThisPinch = false;

      if (nowMs < this.transientLabelUntilMs && this.transientLabel) {
        intentLabel = this.transientLabel;
      } else if (bestTarget?.kind === 'grab-bar') {
        intentLabel = 'Pinch Bar to Move';
      } else if (bestTarget?.kind === 'interactive') {
        intentLabel = `Pinch · ${bestTarget.label}`;
      }
    }

    return {
      cursorX,
      cursorY,
      isPinching: this.pinchState,
      pinchConfidence,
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
    this.smoothCursorX = null;
    this.smoothCursorY = null;
    this.velX = 0;
    this.velY = 0;
    this.lockedTargetId = null;
    this.grabbingWindowId = null;
    this.clickFiredThisPinch = false;
  }
}
