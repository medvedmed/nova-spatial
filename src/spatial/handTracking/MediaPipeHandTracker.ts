import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type {
  GestureType,
  HandLandmark,
  HandTrackingFrame,
  TrackedHand,
} from '../xr/types';
import { LandmarkSmoother } from './smoothing';
import { GestureRecognizer } from './gestureRecognizer';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type HandTrackerStatus = 'idle' | 'loading' | 'ready' | 'error';

export class MediaPipeHandTracker {
  private landmarker: HandLandmarker | null = null;
  private smoother = new LandmarkSmoother(0.24, 0.72, 16);
  private recognizer = new GestureRecognizer();
  private lastVideoTime = -1;
  private lastProcessMs = 0;
  private readonly minIntervalMs = 50; // ~20Hz cap for rock-solid iPhone Safari stability
  public status: HandTrackerStatus = 'idle';
  public errorMessage: string | null = null;

  public async initialize(): Promise<void> {
    if (this.landmarker || this.status === 'loading') return;
    this.status = 'loading';
    this.errorMessage = null;

    try {
      const wasmPath = `${import.meta.env.BASE_URL}mediapipe/wasm`;
      const vision = await FilesetResolver.forVisionTasks(wasmPath);
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_URL,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.55,
        });
      } catch {
        // Fallback to CPU delegate if GPU delegate is unavailable
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.55,
        });
      }
      this.status = 'ready';
    } catch (err) {
      this.status = 'error';
      this.errorMessage =
        err instanceof Error ? err.message : 'Failed to initialize MediaPipe HandLandmarker';
      throw err;
    }
  }

  public processVideoFrame(
    video: HTMLVideoElement,
    mirrored: boolean
  ): HandTrackingFrame | null {
    if (!this.landmarker || this.status !== 'ready') return null;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }

    const now = performance.now();
    if (now - this.lastProcessMs < this.minIntervalMs) {
      return null;
    }
    if (video.currentTime === this.lastVideoTime) {
      return null;
    }

    this.lastVideoTime = video.currentTime;
    this.lastProcessMs = now;

    const result = this.landmarker.detectForVideo(video, now);
    const rawHands = result.landmarks ?? [];

    if (rawHands.length === 0) {
      this.smoother.reset();
      this.recognizer.reset();
      return {
        timestamp: now,
        hands: [],
        primaryGesture: 'none',
        twoHandPinchDistance: null,
        twoHandCenter: null,
      };
    }

    // Compute exact object-fit: cover mapping from raw video frame to viewport
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const sw = window.innerWidth || vw;
    const sh = window.innerHeight || vh;
    const videoAspect = vw / vh;
    const screenAspect = sw / sh;
    const scaleX = videoAspect > screenAspect ? videoAspect / screenAspect : 1;
    const scaleY = videoAspect < screenAspect ? screenAspect / videoAspect : 1;

    const trackedHands: TrackedHand[] = rawHands.map((lms, idx) => {
      const normalized: HandLandmark[] = lms.map((lm) => {
        const rawX = mirrored ? 1 - lm.x : lm.x;
        const mappedX = (rawX - 0.5) * scaleX + 0.5;
        const mappedY = (lm.y - 0.5) * scaleY + 0.5;
        return {
          x: Math.max(-0.1, Math.min(1.1, mappedX)),
          y: Math.max(-0.1, Math.min(1.1, mappedY)),
          z: lm.z,
        };
      });
      const smoothed = this.smoother.smooth(idx, normalized);
      const handednessLabel =
        result.handednesses?.[idx]?.[0]?.categoryName === 'Left' ? 'Left' : 'Right';
      const score = result.handednesses?.[idx]?.[0]?.score ?? 0.9;

      return this.recognizer.classifyHand(idx, handednessLabel, smoothed, score);
    });

    // Two-hand pinch detection for window resizing
    let twoHandPinchDistance: number | null = null;
    let twoHandCenter: { x: number; y: number } | null = null;
    let primaryGesture: GestureType = trackedHands[0]?.gesture ?? 'none';

    if (
      trackedHands.length >= 2 &&
      trackedHands[0].isPinching &&
      trackedHands[1].isPinching
    ) {
      const p0 = trackedHands[0].pointer;
      const p1 = trackedHands[1].pointer;
      twoHandPinchDistance = Math.hypot(p0.x - p1.x, p0.y - p1.y);
      twoHandCenter = {
        x: (p0.x + p1.x) * 0.5,
        y: (p0.y + p1.y) * 0.5,
      };
      primaryGesture = 'two-hand-pinch';
    }

    return {
      timestamp: now,
      hands: trackedHands,
      primaryGesture,
      twoHandPinchDistance,
      twoHandCenter,
    };
  }

  public dispose(): void {
    this.landmarker?.close();
    this.landmarker = null;
    this.smoother.reset();
    this.recognizer.reset();
    this.status = 'idle';
  }
}
