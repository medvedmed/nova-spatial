import type { TrackedHand } from '../xr/types';

const FINGER_CHAINS: Array<{ indices: number[]; widthFactor: number }> = [
  { indices: [1, 2, 3, 4], widthFactor: 0.36 }, // Thumb
  { indices: [5, 6, 7, 8], widthFactor: 0.31 }, // Index
  { indices: [9, 10, 11, 12], widthFactor: 0.31 }, // Middle
  { indices: [13, 14, 15, 16], widthFactor: 0.3 }, // Ring
  { indices: [17, 18, 19, 20], widthFactor: 0.27 }, // Pinky
];

const PALM_LOOP = [0, 1, 2, 5, 9, 13, 17];

const BONE_PAIRS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export interface MagneticTetherInfo {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  active: boolean;
}

/**
 * Apple Vision Pro-inspired Real-Hand Occlusion Renderer.
 *
 * Cuts out the user's real live hand from the camera video stream around the 21 tracked
 * landmarks with a soft feathered edge and composites it ON TOP OF floating 3D windows
 * (slightly translucent at ~82% so UI labels underneath remain readable).
 */
export class HandOcclusionRenderer {
  private maskCanvas: HTMLCanvasElement | null = null;
  private maskCtx: CanvasRenderingContext2D | null = null;

  private ensureMaskCanvas(w: number, h: number): CanvasRenderingContext2D | null {
    if (!this.maskCanvas) {
      this.maskCanvas = document.createElement('canvas');
      this.maskCtx = this.maskCanvas.getContext('2d');
    }
    if (this.maskCanvas.width !== w || this.maskCanvas.height !== h) {
      this.maskCanvas.width = w;
      this.maskCanvas.height = h;
    }
    return this.maskCtx;
  }

  public render(
    overlayCanvas: HTMLCanvasElement,
    video: HTMLVideoElement | null,
    hands: TrackedHand[],
    isMirrored: boolean,
    showDebug: boolean,
    tether?: MagneticTetherInfo
  ): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;

    if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
      overlayCanvas.width = w;
      overlayCanvas.height = h;
    }

    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    if (hands.length === 0) return;

    // 1. Cut out real physical hand from live camera feed & composite ON TOP of windows
    if (
      video &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    ) {
      const mCtx = this.ensureMaskCanvas(w, h);
      if (mCtx && this.maskCanvas) {
        mCtx.globalCompositeOperation = 'source-over';
        mCtx.clearRect(0, 0, w, h);

        mCtx.save();
        mCtx.fillStyle = '#ffffff';
        mCtx.strokeStyle = '#ffffff';
        mCtx.lineCap = 'round';
        mCtx.lineJoin = 'round';
        mCtx.shadowColor = '#ffffff';
        mCtx.shadowBlur = 14;

        for (const hand of hands) {
          const lm = hand.landmarks;
          const knuckleSpan = Math.hypot(
            (lm[5].x - lm[17].x) * w,
            (lm[5].y - lm[17].y) * h
          );
          const palmLen = Math.hypot(
            (lm[0].x - lm[9].x) * w,
            (lm[0].y - lm[9].y) * h
          );
          const handScalePx = Math.max(
            30,
            Math.min(220, Math.max(knuckleSpan, palmLen * 0.85))
          );

          // Palm silhouette
          mCtx.beginPath();
          for (let i = 0; i < PALM_LOOP.length; i++) {
            const pt = lm[PALM_LOOP[i]];
            const px = pt.x * w;
            const py = pt.y * h;
            if (i === 0) mCtx.moveTo(px, py);
            else mCtx.lineTo(px, py);
          }
          mCtx.closePath();
          mCtx.lineWidth = handScalePx * 0.42;
          mCtx.fill();
          mCtx.stroke();

          // 5 anatomical finger silhouettes
          for (const chain of FINGER_CHAINS) {
            mCtx.beginPath();
            for (let i = 0; i < chain.indices.length; i++) {
              const pt = lm[chain.indices[i]];
              const px = pt.x * w;
              const py = pt.y * h;
              if (i === 0) mCtx.moveTo(px, py);
              else mCtx.lineTo(px, py);
            }
            mCtx.lineWidth = handScalePx * chain.widthFactor;
            mCtx.stroke();
          }
        }
        mCtx.restore();

        // Composite exact object-fit: cover camera video inside hand mask
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const videoAspect = vw / vh;
        const screenAspect = w / h;

        let sx = 0;
        let sy = 0;
        let sWidth = vw;
        let sHeight = vh;

        if (videoAspect > screenAspect) {
          sHeight = vh;
          sWidth = vh * screenAspect;
          sx = (vw - sWidth) * 0.5;
        } else {
          sWidth = vw;
          sHeight = vw / screenAspect;
          sy = (vh - sHeight) * 0.5;
        }

        mCtx.save();
        mCtx.globalCompositeOperation = 'source-in';
        if (isMirrored) {
          mCtx.translate(w, 0);
          mCtx.scale(-1, 1);
        }
        mCtx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, w, h);
        mCtx.restore();

        // Draw real-hand occlusion layer at 82% opacity so buttons underneath stay visible
        ctx.save();
        ctx.globalAlpha = 0.82;
        ctx.drawImage(this.maskCanvas, 0, 0);
        ctx.restore();
      }
    }

    // 2. Magnetic Tether Line from fingertip to snapped target button
    if (tether?.active) {
      const dist = Math.hypot(
        tether.toX - tether.fromX,
        tether.toY - tether.fromY
      );
      if (dist > 5) {
        ctx.save();
        const grad = ctx.createLinearGradient(
          tether.fromX,
          tether.fromY,
          tether.toX,
          tether.toY
        );
        grad.addColorStop(0, 'rgba(56, 189, 248, 0.25)');
        grad.addColorStop(1, 'rgba(34, 211, 238, 0.85)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(tether.fromX, tether.fromY);
        ctx.lineTo(tether.toX, tether.toY);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Crisp top-layer fingertip pinch indicators & optional 21-landmark debug skeleton
    ctx.save();
    for (const hand of hands) {
      const lm = hand.landmarks;
      const thumbX = lm[4].x * w;
      const thumbY = lm[4].y * h;
      const indexX = lm[8].x * w;
      const indexY = lm[8].y * h;

      if (showDebug) {
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.55)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (const [a, b] of BONE_PAIRS) {
          ctx.moveTo(lm[a].x * w, lm[a].y * h);
          ctx.lineTo(lm[b].x * w, lm[b].y * h);
        }
        ctx.stroke();

        ctx.fillStyle = 'rgba(224, 242, 254, 0.82)';
        for (let i = 0; i < 21; i++) {
          if (i === 4 || i === 8) continue;
          ctx.beginPath();
          ctx.arc(lm[i].x * w, lm[i].y * h, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Pinch bridge line between thumb tip & index tip as they approach
      if (hand.pinchStrength > 0.25) {
        ctx.strokeStyle = hand.isPinching
          ? 'rgba(34, 211, 238, 0.95)'
          : `rgba(56, 189, 248, ${(hand.pinchStrength * 0.7).toFixed(2)})`;
        ctx.lineWidth = hand.isPinching ? 3 : 2;
        ctx.beginPath();
        ctx.moveTo(thumbX, thumbY);
        ctx.lineTo(indexX, indexY);
        ctx.stroke();
      }

      // Thumb & Index tip orbs (always visible on top of the tab!)
      const tipColor = hand.isPinching ? '#22d3ee' : '#38bdf8';
      for (const [tx, ty] of [
        [thumbX, thumbY],
        [indexX, indexY],
      ]) {
        ctx.beginPath();
        ctx.arc(tx, ty, hand.isPinching ? 6 : 5, 0, Math.PI * 2);
        ctx.fillStyle = tipColor;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
