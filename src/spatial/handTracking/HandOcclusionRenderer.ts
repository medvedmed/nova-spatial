import type { TrackedHand } from '../xr/types';

const FINGER_SEGMENTS: Array<{ a: number; b: number; radiusScale: number }> = [
  // Thumb
  { a: 1, b: 2, radiusScale: 0.24 },
  { a: 2, b: 3, radiusScale: 0.21 },
  { a: 3, b: 4, radiusScale: 0.19 },
  // Index
  { a: 5, b: 6, radiusScale: 0.18 },
  { a: 6, b: 7, radiusScale: 0.16 },
  { a: 7, b: 8, radiusScale: 0.15 },
  // Middle
  { a: 9, b: 10, radiusScale: 0.18 },
  { a: 10, b: 11, radiusScale: 0.16 },
  { a: 11, b: 12, radiusScale: 0.15 },
  // Ring
  { a: 13, b: 14, radiusScale: 0.17 },
  { a: 14, b: 15, radiusScale: 0.15 },
  { a: 15, b: 16, radiusScale: 0.14 },
  // Pinky
  { a: 17, b: 18, radiusScale: 0.15 },
  { a: 18, b: 19, radiusScale: 0.13 },
  { a: 19, b: 20, radiusScale: 0.12 },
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
 * Adds a rounded capsule subpath between (x1, y1) and (x2, y2) with radius `r`.
 * Used with standard `ctx.clip()` so iOS Safari NEVER leaks video outside the hand silhouette.
 */
function addCapsuleSubpath(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: number
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) {
    ctx.moveTo(x1 + r, y1);
    ctx.arc(x1, y1, r, 0, Math.PI * 2);
    return;
  }
  const angle = Math.atan2(dy, dx);
  ctx.moveTo(x1 + Math.cos(angle + Math.PI / 2) * r, y1 + Math.sin(angle + Math.PI / 2) * r);
  ctx.arc(x1, y1, r, angle + Math.PI / 2, angle + (Math.PI * 3) / 2);
  ctx.arc(x2, y2, r, angle - Math.PI / 2, angle + Math.PI / 2);
  ctx.closePath();
}

/**
 * Apple Vision Pro-inspired Real-Hand Occlusion Renderer (iOS Safari `ctx.clip()` safe).
 *
 * Uses a pure vector clip path (palm + 15 rounded finger capsules) instead of
 * `globalCompositeOperation = 'source-in'`, completely eliminating the iOS Safari
 * full-screen video washout bug while keeping your real fingers cleanly ON TOP of windows.
 */
export class HandOcclusionRenderer {
  public render(
    overlayCanvas: HTMLCanvasElement,
    video: HTMLVideoElement | null,
    hands: TrackedHand[],
    isMirrored: boolean,
    showDebug: boolean,
    tether?: MagneticTetherInfo,
    stereoMode = false
  ): void {
    const fullW = overlayCanvas.clientWidth || window.innerWidth;
    const h = overlayCanvas.clientHeight || window.innerHeight;
    if (fullW <= 0 || h <= 0) return;

    if (overlayCanvas.width !== fullW || overlayCanvas.height !== h) {
      overlayCanvas.width = fullW;
      overlayCanvas.height = h;
    }

    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, fullW, h);
    if (hands.length === 0) return;

    const passes = stereoMode
      ? [
          { offsetX: 0, w: fullW * 0.5 },
          { offsetX: fullW * 0.5, w: fullW * 0.5 },
        ]
      : [{ offsetX: 0, w: fullW }];

    for (const pass of passes) {
      const { offsetX, w } = pass;

      ctx.save();
      // Clip strictly to this eye's viewport region
      ctx.beginPath();
      ctx.rect(offsetX, 0, w, h);
      ctx.clip();
      ctx.translate(offsetX, 0);

      // 1. Cut out ONLY the real hand via hardware-accelerated `ctx.clip()`
      if (
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      ) {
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

        ctx.save();
        ctx.beginPath();

        for (const hand of hands) {
          const lm = hand.landmarks;
          const knuckleSpan = Math.hypot(
            (lm[5].x - lm[17].x) * w,
            (lm[5].y - lm[17].y) * h
          );
          const indexProx = Math.hypot(
            (lm[5].x - lm[6].x) * w,
            (lm[5].y - lm[6].y) * h
          );
          const handScalePx = Math.max(
            24,
            Math.min(180, Math.max(knuckleSpan, indexProx * 1.6))
          );

          for (let i = 0; i < PALM_LOOP.length; i++) {
            const pt = lm[PALM_LOOP[i]];
            const px = pt.x * w;
            const py = pt.y * h;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();

          for (const seg of FINGER_SEGMENTS) {
            const pa = lm[seg.a];
            const pb = lm[seg.b];
            addCapsuleSubpath(
              ctx,
              pa.x * w,
              pa.y * h,
              pb.x * w,
              pb.y * h,
              handScalePx * seg.radiusScale
            );
          }
        }

        ctx.clip('nonzero');

        ctx.globalAlpha = 0.86;
        if (isMirrored) {
          ctx.translate(w, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, w, h);
        ctx.restore();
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
          grad.addColorStop(1, 'rgba(34, 211, 238, 0.9)');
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

      // 3. Crisp fingertip pinch indicators & optional 21-landmark debug skeleton
      ctx.save();
      for (const hand of hands) {
        const lm = hand.landmarks;
        const thumbX = lm[4].x * w;
        const thumbY = lm[4].y * h;
        const indexX = lm[8].x * w;
        const indexY = lm[8].y * h;

        if (showDebug) {
          ctx.strokeStyle = 'rgba(125, 211, 252, 0.5)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          for (const [a, b] of BONE_PAIRS) {
            ctx.moveTo(lm[a].x * w, lm[a].y * h);
            ctx.lineTo(lm[b].x * w, lm[b].y * h);
          }
          ctx.stroke();

          ctx.fillStyle = 'rgba(224, 242, 254, 0.8)';
          for (let i = 0; i < 21; i++) {
            if (i === 4 || i === 8) continue;
            ctx.beginPath();
            ctx.arc(lm[i].x * w, lm[i].y * h, 2.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (hand.pinchStrength > 0.3) {
          ctx.strokeStyle = hand.isPinching
            ? 'rgba(34, 211, 238, 0.95)'
            : `rgba(56, 189, 248, ${(hand.pinchStrength * 0.7).toFixed(2)})`;
          ctx.lineWidth = hand.isPinching ? 3 : 2;
          ctx.beginPath();
          ctx.moveTo(thumbX, thumbY);
          ctx.lineTo(indexX, indexY);
          ctx.stroke();
        }

        const tipColor = hand.isPinching ? '#22d3ee' : '#38bdf8';
        for (const [tx, ty] of [
          [thumbX, thumbY],
          [indexX, indexY],
        ]) {
          ctx.beginPath();
          ctx.arc(tx, ty, hand.isPinching ? 5.5 : 4.5, 0, Math.PI * 2);
          ctx.fillStyle = tipColor;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.stroke();
        }
      }
      ctx.restore();

      ctx.restore(); // end eye clip
    }
  }
}
