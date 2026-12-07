export type XRPlatformTarget = 'iphone-passthrough' | 'webxr-quest' | 'webxr-visionos';

export type TrackingQuality = 'webxr-6dof' | 'imu-3dof' | 'limited-touch';

export type WindowPositionMode = 'room-anchored' | 'follow-me';

export type SpatialAppType = 'browser' | 'video' | 'ai';

export type SpatialAICommand =
  | { type: 'open-url'; url: string }
  | { type: 'launch-app'; appType: SpatialAppType }
  | { type: 'set-mode'; mode: WindowPositionMode }
  | { type: 'scale-focused'; delta: number }
  | { type: 'recenter' }
  | { type: 'save-layout' }
  | { type: 'restore-layout' }
  | { type: 'cycle-lens' }
  | { type: 'close-app'; appType: SpatialAppType };

export const WINDOW_CONSTRAINTS = {
  minWidth: 300,
  maxWidth: 720,
  minHeight: 240,
  maxHeight: 560,
  minScale: 0.72,
  maxScale: 1.4,
  minDepth: 1.8,
  maxDepth: 4.5,
  defaultDepthMobile: 2.55,
  defaultDepthDesktop: 3.1,
} as const;

export type GestureType =
  | 'none'
  | 'point'
  | 'pinch'
  | 'open-palm'
  | 'fist'
  | 'two-hand-pinch';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface EulerAngles {
  x: number;
  y: number;
  z: number;
}

export interface SpatialWindowState {
  id: string;
  appType: SpatialAppType;
  title: string;
  position: Vec3;
  rotation: EulerAngles;
  /** Width in CSS pixels (mapped to 3D world units via CSS3D scale) */
  width: number;
  /** Height in CSS pixels */
  height: number;
  /** Uniform 3D scale multiplier (e.g. 0.6 to 1.8) */
  scale: number;
  positioningMode: WindowPositionMode;
  /** Relative offset from camera when in follow-me mode */
  followOffset: Vec3;
  zIndexOrder: number;
  appState?: {
    url?: string;
    videoTime?: number;
    videoTitle?: string;
  };
}

export type CameraLensMode = 'rear-ultra' | 'rear-wide' | 'front';

export interface HandLandmark {
  x: number; // Normalized [0, 1] in screen space (mirrored if front camera)
  y: number; // Normalized [0, 1] in screen space
  z: number; // Relative depth
}

export interface TrackedHand {
  id: number;
  handedness: 'Left' | 'Right';
  landmarks: HandLandmark[];
  gesture: GestureType;
  isPinching: boolean;
  pinchStrength: number; // 0..1 continuous closeness of thumb & index
  pinchRatio: number; // Isotropic thumb-index distance / hand-scale
  /** Screen-normalized [0..1] live pointer position */
  pointer: { x: number; y: number };
  /** Screen-normalized [0..1] pre-pinch lookback pointer (prevents pinch-shift miss) */
  stablePointer: { x: number; y: number };
  confidence: number;
}

export interface HandTrackingFrame {
  timestamp: number;
  hands: TrackedHand[];
  primaryGesture: GestureType;
  twoHandPinchDistance: number | null;
  twoHandCenter: { x: number; y: number } | null;
}

export interface WorkspaceLayoutSnapshot {
  version: 1;
  savedAt: string;
  windows: SpatialWindowState[];
}

export interface SpatialSessionCapabilities {
  platform: XRPlatformTarget;
  supportsCameraPassthrough: boolean;
  supportsWebXRImmersiveAR: boolean;
  supportsWebXRHandTracking: boolean;
  supportsDeviceOrientation: boolean;
}

export interface SpatialSessionProvider {
  readonly platform: XRPlatformTarget;
  detectCapabilities(): Promise<SpatialSessionCapabilities>;
  start(): Promise<void>;
  stop(): Promise<void>;
}
