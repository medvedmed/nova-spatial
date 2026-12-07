import type {
  SpatialSessionCapabilities,
  SpatialSessionProvider,
  XRPlatformTarget,
} from './types';

interface NavigatorXR {
  xr?: {
    isSessionSupported: (mode: string) => Promise<boolean>;
    requestSession: (
      mode: string,
      options?: { optionalFeatures?: string[]; requiredFeatures?: string[] }
    ) => Promise<unknown>;
  };
}

/**
 * Future-ready WebXR session adapter for Meta Quest Browser & Apple Vision Pro Safari.
 * When WebXR `immersive-ar` is available, NOVA Spatial can promote its Three.js scene
 * and spatial windows directly into native headset passthrough + XRHand tracking.
 */
export class WebXRSessionProvider implements SpatialSessionProvider {
  public readonly platform: XRPlatformTarget;
  private activeSession: { end?: () => Promise<void> } | null = null;

  constructor(target: XRPlatformTarget = 'webxr-quest') {
    this.platform = target;
  }

  public async detectCapabilities(): Promise<SpatialSessionCapabilities> {
    const nav = navigator as unknown as NavigatorXR;
    let supportsImmersiveAR = false;

    if (nav.xr && typeof nav.xr.isSessionSupported === 'function') {
      try {
        supportsImmersiveAR = await nav.xr.isSessionSupported('immersive-ar');
      } catch {
        supportsImmersiveAR = false;
      }
    }

    const supportsCameraPassthrough =
      typeof navigator.mediaDevices?.getUserMedia === 'function';
    const supportsDeviceOrientation =
      typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;

    return {
      platform: supportsImmersiveAR ? this.platform : 'iphone-passthrough',
      supportsCameraPassthrough,
      supportsWebXRImmersiveAR: supportsImmersiveAR,
      supportsWebXRHandTracking: supportsImmersiveAR,
      supportsDeviceOrientation,
    };
  }

  public async start(): Promise<void> {
    const nav = navigator as unknown as NavigatorXR;
    if (!nav.xr) {
      throw new Error('WebXR is not supported in this browser.');
    }
    const session = (await nav.xr.requestSession('immersive-ar', {
      optionalFeatures: ['hand-tracking', 'anchors', 'local-floor', 'hit-test'],
    })) as { end?: () => Promise<void> };
    this.activeSession = session;
  }

  public async stop(): Promise<void> {
    if (this.activeSession && typeof this.activeSession.end === 'function') {
      await this.activeSession.end();
    }
    this.activeSession = null;
  }
}

export async function probeSpatialCapabilities(): Promise<SpatialSessionCapabilities> {
  const provider = new WebXRSessionProvider('webxr-quest');
  return provider.detectCapabilities();
}
