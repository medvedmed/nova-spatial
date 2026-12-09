import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type {
  GestureType,
  HandLandmark,
  HandTrackingFrame,
  TrackedHand,
} from '../xr/types';
import { HandLandmarkOneEuroFilter } from './OneEuroFilter';
import { GestureRecognizer } from './gestureRecognizer';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type HandTrackerStatus = 'idle' | 'loading' | 'ready' | 'error';

export class MediaPipeHandTracker {
  private landmarker: HandLandmarker | null = null;
  private screenFilter = new HandLandmarkOneEuroFilter(1.7, 0.055);
  private isoFilter = new HandLandmarkOneEuroFilter(1.9, 0.05);
  private recognizer = new GestureRecognizer();
  private lastVideoTime = -1;
  private lastProcessMs = 0;
  private lastValidFrame: HandTrackingFrame | null = null;
  private lastValidFrameMs = 0;
  private readonly minIntervalMs = 36; // ~28Hz smooth & responsive on iPhone Safari
  private readonly occlusionGraceMs = 170; // Hold state briefly through 1-2 blurry frames
  public status: HandTrackerStatus = 'idle';
  public errorMessage: string | null = null;

  public async initialize(): Promise<void> {
    if (this.landmarker || this.status === 'loading') return;
    this.status = 'loading';
    this.errorMessage = null;

    try {
      const wasmPath = `${import.meta.env.BASE_URL}mediapipe/wasm`;
      const vision = await FilesetResolver.forVisionTasks(wasmPath);
      // Lower thresholds significantly improve rear-camera back-of-hand & indoor lighting lock
      const baseConfig = {
        runningMode: 'VIDEO' as const,
        numHands: 2,
        minHandDetectionConfidence: 0.35,
        minHandPresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
      };
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_URL,
            delegate: 'GPU',
          },
          ...baseConfig,
        });
      } catch {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_URL,
            delegate: 'CPU',
          },
          ...baseConfig,
        });
      }
      this.status = 'ready';
    } catch (err) {
      this.status = 'error';
      this.errorMessage =
        err instanceof Error
          ? err.message
          : 'Failed to initialize MediaPipe HandLandmarker';
      throw err;
    }
  }

  public processVideoFrame(
    video: HTMLVideoElement,
    mirrored: boolean,
    stereoMode = false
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
      // Short occlusion grace period prevents mid-drag drops on fast iPhone motion blur
      if (
        this.lastValidFrame &&
        now - this.lastValidFrameMs < this.occlusionGraceMs
      ) {
        return { ...this.lastValidFrame, timestamp: now };
      }

      this.screenFilter.reset();
      this.isoFilter.reset();
      this.recognizer.reset();
      this.lastValidFrame = null;
      return {
        timestamp: now,
        hands: [],
        primaryGesture: 'none',
        twoHandPinchDistance: null,
        twoHandCenter: null,
      };
    }

    // Exact object-fit: cover mapping from raw camera frame to eye viewport (half-width in stereo VR)
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const sw =
      (stereoMode ? window.innerWidth : video.clientWidth || window.innerWidth) ||
      vw;
    const sh =
      (stereoMode ? window.innerHeight : video.clientHeight || window.innerHeight) ||
      vh;
    const eyeW = stereoMode ? sw * 0.5 : sw;
    const videoAspect = vw / vh;
    const screenAspect = eyeW / sh;
    const scaleX = videoAspect > screenAspect ? videoAspect / screenAspect : 1;
    const scaleY = videoAspect < screenAspect ? screenAspect / videoAspect : 1;

    const trackedHands: TrackedHand[] = rawHands.map((lms, idx) => {
      const screenRaw: HandLandmark[] = new Array(lms.length);
      const isoRaw: HandLandmark[] = new Array(lms.length);

      for (let i = 0; i < lms.length; i++) {
        const lm = lms[i];
        const rawX = mirrored ? 1 - lm.x : lm.x;
        const mappedX = (rawX - 0.5) * scaleX + 0.5;
        const mappedY = (lm.y - 0.5) * scaleY + 0.5;

        screenRaw[i] = {
          x: Math.max(-0.15, Math.min(1.15, mappedX)),
          y: Math.max(-0.15, Math.min(1.15, mappedY)),
          z: lm.z,
        };

        // True square-pixel isotropic coordinates (rotation-invariant!)
        isoRaw[i] = {
          x: rawX * videoAspect,
          y: lm.y,
          z: lm.z * videoAspect,
        };
      }

      const smoothedScreen = this.screenFilter.filter(idx, screenRaw, now);
      const smoothedIso = this.isoFilter.filter(idx, isoRaw, now);

      const handednessLabel =
        result.handednesses?.[idx]?.[0]?.categoryName === 'Left'
          ? 'Left'
          : 'Right';
      const score = result.handednesses?.[idx]?.[0]?.score ?? 0.9;

      return this.recognizer.classifyHand(
        idx,
        handednessLabel,
        smoothedScreen,
        smoothedIso,
        score,
        now
      );
    });

    // Two-hand pinch distance in aspect-corrected isotropic screen space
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
      twoHandPinchDistance = Math.hypot(
        (p0.x - p1.x) * screenAspect,
        p0.y - p1.y
      );
      twoHandCenter = {
        x: (p0.x + p1.x) * 0.5,
        y: (p0.y + p1.y) * 0.5,
      };
      primaryGesture = 'two-hand-pinch';
    }

    const frame: HandTrackingFrame = {
      timestamp: now,
      hands: trackedHands,
      primaryGesture,
      twoHandPinchDistance,
      twoHandCenter,
    };
    this.lastValidFrame = frame;
    this.lastValidFrameMs = now;
    return frame;
  }

  public dispose(): void {
    this.landmarker?.close();
    this.landmarker = null;
    this.screenFilter.reset();
    this.isoFilter.reset();
    this.recognizer.reset();
    this.lastValidFrame = null;
    this.status = 'idle';
  }
}
