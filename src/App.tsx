import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Hand,
  Sparkles,
  Layers,
  ChevronUp,
  ChevronDown,
  Compass,
  AlertTriangle,
  Glasses,
  X,
  RotateCw,
  Gamepad2,
  Globe,
  Film,
  Crosshair,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  CameraPassthrough,
  type CameraStatus,
} from './spatial/camera/CameraPassthrough';
import {
  MediaPipeHandTracker,
  type HandTrackerStatus,
} from './spatial/handTracking/MediaPipeHandTracker';
import { SpatialViewport } from './spatial/engine/SpatialViewport';
import { SpatialLauncher } from './spatial/launcher/SpatialLauncher';
import {
  createDefaultWindows,
  hasSavedWorkspaceLayout,
  loadWorkspaceLayout,
  saveWorkspaceLayout,
  sanitizeWindowState,
} from './spatial/storage/layoutStorage';
import { probeSpatialCapabilities } from './spatial/xr/WebXRSessionProvider';
import {
  WINDOW_CONSTRAINTS,
  type CameraLensMode,
  type GestureType,
  type HandTrackingFrame,
  type SpatialAppType,
  type SpatialSessionCapabilities,
  type SpatialWindowState,
  type TrackingQuality,
} from './spatial/xr/types';

export function App() {
  const [spatialStarted, setSpatialStarted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [lensMode, setLensMode] = useState<CameraLensMode>('rear-ultra');
  const [lensInfo, setLensInfo] = useState<{
    hasUltraWide: boolean;
    activeLabel: string;
    resolution: string;
  }>({
    hasUltraWide: false,
    activeLabel: '0.5x Ultra',
    resolution: '',
  });
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [handTrackingEnabled, setHandTrackingEnabled] = useState(true);
  const [showHandDebug, setShowHandDebug] = useState(true);
  const [trackerStatus, setTrackerStatus] = useState<HandTrackerStatus>('idle');
  const [handHud, setHandHud] = useState<{
    count: number;
    gesture: GestureType;
    pinchRatio: number | null;
  }>({ count: 0, gesture: 'none', pinchRatio: null });
  const [activeGestureLabel, setActiveGestureLabel] = useState<string | null>(null);
  const [showHandCoach, setShowHandCoach] = useState(false);

  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [stereoMode, setStereoMode] = useState(false);
  const [vrZoom, setVrZoom] = useState(1.0);
  const [remoteConnected, setRemoteConnected] = useState(false);
  const [isPortrait, setIsPortrait] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false
  );
  const [trackingQuality, setTrackingQuality] =
    useState<TrackingQuality>('limited-touch');
  const [launcherVisible, setLauncherVisible] = useState(true);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [xrCapabilities, setXrCapabilities] =
    useState<SpatialSessionCapabilities | null>(null);

  const [windows, setWindows] = useState<SpatialWindowState[]>(() => {
    const saved = loadWorkspaceLayout();
    return saved ? saved.windows : createDefaultWindows();
  });
  const [focusedWindowId, setFocusedWindowId] = useState<string | null>(
    'win-browser-1'
  );
  const [savedLayoutExists, setSavedLayoutExists] = useState<boolean>(() =>
    hasSavedWorkspaceLayout()
  );

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const handTrackerRef = useRef<MediaPipeHandTracker | null>(null);
  const handFrameRef = useRef<HandTrackingFrame | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 2400);
  }, []);

  useEffect(() => {
    void probeSpatialCapabilities().then((caps) => {
      setXrCapabilities(caps);
      if (caps.supportsWebXRImmersiveAR) {
        setTrackingQuality('webxr-6dof');
      }
    });
  }, []);

  useEffect(() => {
    const checkOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth);
    };
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
    };
  }, []);

  useEffect(() => {
    if (
      !spatialStarted ||
      !cameraEnabled ||
      !handTrackingEnabled ||
      trackerStatus !== 'ready' ||
      handHud.count > 0
    ) {
      setShowHandCoach(false);
      return;
    }

    const timer = window.setTimeout(() => {
      setShowHandCoach(true);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [
    spatialStarted,
    cameraEnabled,
    handTrackingEnabled,
    trackerStatus,
    handHud.count,
  ]);

  useEffect(() => {
    if (!spatialStarted || !handTrackingEnabled) {
      handFrameRef.current = null;
      setHandHud({ count: 0, gesture: 'none', pinchRatio: null });
      return;
    }

    let cancelled = false;
    if (!handTrackerRef.current) {
      handTrackerRef.current = new MediaPipeHandTracker();
    }
    const tracker = handTrackerRef.current;

    if (tracker.status === 'idle' || tracker.status === 'error') {
      setTrackerStatus('loading');
      tracker
        .initialize()
        .then(() => {
          if (!cancelled) setTrackerStatus('ready');
        })
        .catch(() => {
          if (!cancelled) {
            setTrackerStatus('error');
            showToast('Hand tracking unavailable — touch mode active');
          }
        });
    } else {
      setTrackerStatus(tracker.status);
    }

    return () => {
      cancelled = true;
    };
  }, [spatialStarted, handTrackingEnabled, showToast]);

  useEffect(() => {
    if (!spatialStarted || !handTrackingEnabled || trackerStatus !== 'ready') {
      return;
    }

    let rafId = 0;
    const mirrored = lensMode === 'front';

    const tick = () => {
      rafId = requestAnimationFrame(tick);
      const video = videoElRef.current;
      const tracker = handTrackerRef.current;
      if (!video || !tracker) return;

      const frame = tracker.processVideoFrame(video, mirrored, stereoMode);
      if (frame) {
        handFrameRef.current = frame;
        const count = frame.hands.length;
        const gesture = frame.primaryGesture;
        const rawRatio = frame.hands[0]?.pinchRatio ?? null;
        const roundedRatio =
          rawRatio !== null ? Math.round(rawRatio * 20) / 20 : null;
        setHandHud((prev) =>
          prev.count === count &&
          prev.gesture === gesture &&
          prev.pinchRatio === roundedRatio
            ? prev
            : { count, gesture, pinchRatio: roundedRatio }
        );
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [spatialStarted, handTrackingEnabled, trackerStatus, lensMode, stereoMode]);

  const handleVideoReady = useCallback((video: HTMLVideoElement | null) => {
    videoElRef.current = video;
  }, []);

  const handleCameraStatusChange = useCallback(
    (_status: CameraStatus, error?: string) => {
      setCameraError(error ?? null);
    },
    []
  );

  const handleLensResolved = useCallback(
    (info: { hasUltraWide: boolean; activeLabel: string; resolution: string }) => {
      setLensInfo(info);
    },
    []
  );

  const handleStartSpatialMode = async (enableStereo = false) => {
    setSpatialStarted(true);
    setCameraEnabled(true);
    setHandTrackingEnabled(true);
    setStereoMode(enableStereo);
    if (enableStereo) {
      setLauncherVisible(false);
    }

    const devOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOrient?.requestPermission === 'function') {
      try {
        const res = await devOrient.requestPermission();
        if (res === 'granted') {
          setGyroEnabled(true);
        } else {
          setGyroEnabled(false);
          setTrackingQuality('limited-touch');
          showToast('Gyroscope denied — room anchoring limited to touch');
        }
      } catch {
        setGyroEnabled(false);
        setTrackingQuality('limited-touch');
      }
    } else if ('DeviceOrientationEvent' in window) {
      setGyroEnabled(true);
    }

    if (enableStereo && document.documentElement.requestFullscreen) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        // iOS Safari may ignore requestFullscreen; standalone PWA or landscape works fine
      }
    }
  };

  const handleStartTouchOnly = () => {
    setSpatialStarted(true);
    setCameraEnabled(false);
    setHandTrackingEnabled(false);
    setTrackingQuality('limited-touch');
    showToast('Entered Touch-Only Mode (Limited Anchoring)');
  };

  const handleLaunchApp = useCallback(
    (appType: SpatialAppType) => {
      const id = `win-${appType}-${Date.now().toString(36)}`;
      const isMobile = window.innerWidth < 640;
      const offset = isMobile
        ? ((windows.length % 3) - 1) * 0.06
        : ((windows.length % 4) - 1.5) * 0.25;
      const safeWidth = isMobile
        ? Math.max(
            WINDOW_CONSTRAINTS.minWidth,
            Math.min(352, window.innerWidth - 44)
          )
        : appType === 'browser'
          ? 500
          : 460;
      const depth = isMobile
        ? WINDOW_CONSTRAINTS.defaultDepthMobile
        : WINDOW_CONSTRAINTS.defaultDepthDesktop;

      const newWindow = sanitizeWindowState({
        id,
        appType,
        title: appType === 'browser' ? 'Spatial Browser' : 'Spatial Cinema',
        position: {
          x: offset,
          y: isMobile ? 0.0 : 0.04,
          z: -depth,
        },
        rotation: { x: 0, y: isMobile ? 0 : -offset * 0.16, z: 0 },
        width: safeWidth,
        height: isMobile
          ? appType === 'browser'
            ? 360
            : 280
          : appType === 'browser'
            ? 360
            : 330,
        scale: 1.0,
        positioningMode: 'room-anchored',
        followOffset: { x: offset * 0.4, y: 0.0, z: -depth },
        zIndexOrder: windows.length + 1,
        appState:
          appType === 'browser'
            ? { url: 'nova://start' }
            : { videoTitle: 'NOVA Spatial Demo Reel' },
      });
      setWindows((prev) => [...prev, newWindow]);
      setFocusedWindowId(id);
      showToast(`Opened ${newWindow.title}`);
    },
    [windows.length, showToast]
  );

  const handleCloseWindow = useCallback((id: string) => {
    setWindows((prev) => prev.filter((w) => w.id !== id));
    setFocusedWindowId((prev) => (prev === id ? null : prev));
  }, []);

  const handleUpdateWindow = useCallback(
    (id: string, patch: Partial<SpatialWindowState>) => {
      setWindows((prev) =>
        prev.map((w) => (w.id === id ? { ...w, ...patch } : w))
      );
    },
    []
  );

  const handleSaveLayout = useCallback(() => {
    saveWorkspaceLayout(windows);
    setSavedLayoutExists(true);
    showToast(`Saved ${windows.length} window(s) to workspace`);
  }, [windows, showToast]);

  const handleRestoreLayout = useCallback(() => {
    const snapshot = loadWorkspaceLayout();
    if (!snapshot) {
      showToast('No saved layout found');
      return;
    }
    setWindows(snapshot.windows);
    setFocusedWindowId(snapshot.windows[0]?.id ?? null);
    showToast(`Restored ${snapshot.windows.length} window(s)`);
  }, [showToast]);

  const handleCycleLens = useCallback(() => {
    setLensMode((prev) => {
      let next: CameraLensMode;
      if (lensInfo.hasUltraWide) {
        next =
          prev === 'rear-ultra'
            ? 'rear-wide'
            : prev === 'rear-wide'
              ? 'front'
              : 'rear-ultra';
      } else {
        next = prev === 'front' ? 'rear-wide' : 'front';
      }
      const label =
        next === 'rear-ultra'
          ? '0.5x Ultra-Wide'
          : next === 'rear-wide'
            ? '1x Rear Wide'
            : 'Front Camera';
      showToast(`Camera: ${label}`);
      return next;
    });
  }, [lensInfo.hasUltraWide, showToast]);

  const handleToggleGyro = useCallback(async () => {
    if (gyroEnabled) {
      setGyroEnabled(false);
      setTrackingQuality('limited-touch');
      showToast('Gyroscope off — limited anchoring');
      return;
    }
    const devOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOrient?.requestPermission === 'function') {
      try {
        const res = await devOrient.requestPermission();
        if (res === 'granted') {
          setGyroEnabled(true);
          showToast('3DoF Gyroscope anchoring enabled');
        } else {
          setTrackingQuality('limited-touch');
          showToast('Gyroscope permission denied');
        }
      } catch {
        setTrackingQuality('limited-touch');
        showToast('Gyroscope unavailable');
      }
    } else {
      setGyroEnabled(true);
      showToast('3DoF Gyroscope anchoring enabled');
    }
  }, [gyroEnabled, showToast]);

  const handleToggleHandTracking = useCallback(() => {
    setHandTrackingEnabled((prev) => {
      const next = !prev;
      if (next && !cameraEnabled) {
        setCameraEnabled(true);
      }
      showToast(next ? 'Hand tracking enabled' : 'Hand tracking paused');
      return next;
    });
  }, [cameraEnabled, showToast]);

  const handleToggleHandDebug = useCallback(() => {
    setShowHandDebug((prev) => {
      const next = !prev;
      showToast(next ? 'Hand landmark debug ON' : 'Hand landmark debug OFF');
      return next;
    });
  }, [showToast]);

  const handleToggleLauncher = useCallback(() => {
    setLauncherVisible((v) => !v);
  }, []);

  const handleToggleStereo = useCallback(() => {
    setStereoMode((prev) => {
      const next = !prev;
      setLauncherVisible(!next);
      showToast(
        next
          ? 'VR Split-Screen ON — rotate to landscape & place in headset'
          : 'Exited VR Split-Screen'
      );
      return next;
    });
  }, [showToast]);

  const dockLensLabel =
    lensMode === 'front'
      ? 'Front'
      : lensInfo.hasUltraWide && lensMode === 'rear-ultra'
        ? '0.5x'
        : '1x';

  return (
    <main className="nova-root">
      {/* Layer 0: Live rear (0.5x Ultra-Wide / 1x Wide) or front camera passthrough */}
      <CameraPassthrough
        enabled={cameraEnabled}
        lensMode={lensMode}
        stereoMode={stereoMode}
        onVideoReady={handleVideoReady}
        onStatusChange={handleCameraStatusChange}
        onLensResolved={handleLensResolved}
      />

      {/* Layer 1 & 2: Three.js WebGL + CSS3D Spatial Windows + On-Device Intent AI */}
      {spatialStarted && (
        <SpatialViewport
          windows={windows}
          focusedWindowId={focusedWindowId}
          handFrameRef={handFrameRef}
          videoElRef={videoElRef}
          isMirrored={lensMode === 'front'}
          stereoMode={stereoMode}
          vrZoom={vrZoom}
          gyroEnabled={gyroEnabled}
          showHandDebug={showHandDebug}
          recenterSignal={recenterSignal}
          onFocusWindow={setFocusedWindowId}
          onCloseWindow={handleCloseWindow}
          onUpdateWindow={handleUpdateWindow}
          onToggleLauncher={handleToggleLauncher}
          onToggleStereo={handleToggleStereo}
          onRecenter={() => {
            setRecenterSignal((s) => s + 1);
            showToast('Recentered spatial room');
          }}
          onRemoteStatusChange={(connected) => setRemoteConnected(connected)}
          onTrackingQualityChange={setTrackingQuality}
          onActiveGestureChange={setActiveGestureLabel}
          onNotify={showToast}
        />
      )}

      {/* Layer 3: VisionOS-inspired HUD (hidden in Stereo VR mode to avoid eye split) */}
      {spatialStarted && !stereoMode && (
        <header className="nova-status-bar">
          <div className="nova-status-pill">
            <span className="nova-brand-dot" />
            <span className="nova-brand-name">NOVA</span>

            <span className="nova-status-sep" />

            <span
              className={`nova-status-chip ${
                trackingQuality === 'limited-touch'
                  ? 'is-limited'
                  : 'is-tracking'
              }`}
              title={
                trackingQuality === 'webxr-6dof'
                  ? 'Full 6DoF WebXR Spatial Tracking'
                  : trackingQuality === 'imu-3dof'
                    ? '3DoF Gyroscope Rotation Anchoring (gravity-aligned)'
                    : 'Anchoring Limited: Gyroscope inactive (drag background to look)'
              }
            >
              {trackingQuality === 'limited-touch' ? (
                <AlertTriangle size={12} />
              ) : (
                <Compass size={12} />
              )}
              <span>
                {trackingQuality === 'webxr-6dof'
                  ? '6DoF XR'
                  : trackingQuality === 'imu-3dof'
                    ? '3DoF Gyro'
                    : 'Limited'}
              </span>
            </span>

            {remoteConnected && (
              <>
                <span className="nova-status-sep" />
                <span
                  className="nova-status-chip is-tracking"
                  title="VR Bluetooth Remote Connected"
                >
                  <Gamepad2 size={12} />
                  <span>Remote</span>
                </span>
              </>
            )}

            {handTrackingEnabled && (
              <>
                <span className="nova-status-sep" />
                <span
                  className={`nova-status-chip ${
                    handHud.count > 0 ? 'is-tracking' : ''
                  }`}
                >
                  <Hand size={12} />
                  <span>
                    {trackerStatus === 'loading'
                      ? 'Loading...'
                      : trackerStatus === 'error'
                        ? 'No Hands'
                        : handHud.count > 0
                          ? showHandDebug && handHud.pinchRatio !== null
                            ? `${handHud.count}H · P:${handHud.pinchRatio.toFixed(2)}`
                            : `${handHud.count}H`
                          : 'No Hand'}
                  </span>
                </span>
              </>
            )}

            {xrCapabilities?.supportsWebXRImmersiveAR && (
              <span className="nova-status-chip is-xr">
                <Layers size={12} />
                <span>XR</span>
              </span>
            )}
          </div>

          <button
            type="button"
            className="nova-launcher-toggle-btn"
            onClick={handleToggleLauncher}
            title={launcherVisible ? 'Hide Launcher' : 'Show Launcher'}
            aria-label={launcherVisible ? 'Hide Launcher' : 'Show Launcher'}
          >
            {launcherVisible ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
          </button>
        </header>
      )}

      {/* Stereo VR Headset Controls: unobtrusive Exit VR pill on top seam + Dual-Eye Quick Dock */}
      {spatialStarted && stereoMode && (
        <>
          <button
            type="button"
            className="nova-vr-exit-btn"
            onClick={handleToggleStereo}
            title="Exit VR Split-Screen"
          >
            <X size={13} />
            <span>Exit VR</span>
          </button>

          {(['left', 'right'] as const).map((eye) => (
            <div
              key={eye}
              className={`nova-vr-dock is-${eye}-eye`}
              aria-hidden={eye === 'right'}
            >
              <button
                type="button"
                className="nova-vr-dock-btn"
                data-spatial-label="Browser"
                onClick={() => handleLaunchApp('browser')}
              >
                <Globe size={12} />
                <span>Browser</span>
              </button>
              <button
                type="button"
                className="nova-vr-dock-btn"
                data-spatial-label="Video"
                onClick={() => handleLaunchApp('video')}
              >
                <Film size={12} />
                <span>Video</span>
              </button>
              <button
                type="button"
                className="nova-vr-dock-btn is-icon-only"
                data-spatial-label="Smaller"
                title="Zoom Out (Magnifying Lens)"
                onClick={() =>
                  setVrZoom((z) => Math.max(0.65, Math.round((z - 0.1) * 10) / 10))
                }
              >
                <ZoomOut size={13} />
              </button>
              <button
                type="button"
                className="nova-vr-dock-btn is-icon-only"
                data-spatial-label="Larger"
                title="Zoom In (Magnifying Lens)"
                onClick={() =>
                  setVrZoom((z) => Math.min(1.35, Math.round((z + 0.1) * 10) / 10))
                }
              >
                <ZoomIn size={13} />
              </button>
              <button
                type="button"
                className="nova-vr-dock-btn is-icon-only"
                data-spatial-label="Center"
                title="Recenter 3D Room"
                onClick={() => setRecenterSignal((s) => s + 1)}
              >
                <Crosshair size={13} />
              </button>
              <button
                type="button"
                className="nova-vr-dock-btn is-icon-only is-danger"
                data-spatial-label="Exit VR"
                title="Exit VR Mode"
                onClick={handleToggleStereo}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </>
      )}

      {spatialStarted && stereoMode && isPortrait && (
        <div className="nova-vr-rotate-banner" role="status">
          <RotateCw size={15} />
          <span>Rotate iPhone to Landscape for VR Headset</span>
        </div>
      )}

      {/* Visible AI Intent & Gesture Indicator */}
      {spatialStarted && !stereoMode && activeGestureLabel && (
        <div className="nova-gesture-badge" role="status" aria-live="polite">
          <Hand size={13} />
          <span>{activeGestureLabel}</span>
        </div>
      )}

      {showHandCoach && !stereoMode && !activeGestureLabel && (
        <div className="nova-hand-coach">
          Hold your open hand <strong>25–45 cm</strong> behind the{' '}
          <strong>{lensInfo.activeLabel}</strong> camera (keep palm visible)
        </div>
      )}

      {cameraError && spatialStarted && (
        <div className="nova-camera-notice">
          Camera unavailable ({cameraError}). Touch controls remain active.
        </div>
      )}

      {toastMessage && !stereoMode && (
        <div className="nova-toast">{toastMessage}</div>
      )}

      {/* Floating Spatial Launcher */}
      {spatialStarted && (
        <SpatialLauncher
          visible={launcherVisible && !stereoMode}
          stereoMode={stereoMode}
          handTrackingEnabled={handTrackingEnabled}
          showHandDebug={showHandDebug}
          gyroEnabled={gyroEnabled}
          hasSavedLayout={savedLayoutExists}
          cameraLensLabel={dockLensLabel}
          onLaunchApp={handleLaunchApp}
          onSaveLayout={handleSaveLayout}
          onRestoreLayout={handleRestoreLayout}
          onCycleLens={handleCycleLens}
          onRecenter={() => {
            setRecenterSignal((s) => s + 1);
            showToast('Recentered spatial room');
          }}
          onToggleStereo={handleToggleStereo}
          onToggleHandTracking={handleToggleHandTracking}
          onToggleHandDebug={handleToggleHandDebug}
          onToggleGyro={() => void handleToggleGyro()}
        />
      )}

      {/* Initial Entry Overlay */}
      {!spatialStarted && (
        <section className="nova-welcome-overlay">
          <div className="nova-welcome-card">
            <div className="nova-welcome-badge">
              <Sparkles size={14} />
              <span>Adaptive Spatial Intent Engine</span>
            </div>
            <h1>NOVA Spatial</h1>
            <p>
              Vision Pro-inspired hand occlusion keeps your real hand visible
              on top of floating windows with magnetic aim, light-pinch,
              Smart Dwell auto-click, and stereoscopic VR headset mode.
            </p>

            <div className="nova-gesture-hints">
              <div className="nova-hint-item">
                <strong>Hand On Top</strong>
                <span>Your real fingers appear over windows</span>
              </div>
              <div className="nova-hint-item">
                <strong>Pinch or Hold</strong>
                <span>Light pinch or hold 0.8s to click</span>
              </div>
              <div className="nova-hint-item">
                <strong>Bottom Bar Move</strong>
                <span>Pinch middle bottom line to move</span>
              </div>
              <div className="nova-hint-item">
                <strong>VR Split-Screen</strong>
                <span>Stereoscopic 3D for phone VR headsets</span>
              </div>
            </div>

            <div className="nova-welcome-actions">
              <button
                type="button"
                className="nova-primary-cta"
                onClick={() => void handleStartSpatialMode(false)}
              >
                <Camera size={17} />
                <span>Start Spatial Mode</span>
              </button>
              <button
                type="button"
                className="nova-vr-cta"
                onClick={() => void handleStartSpatialMode(true)}
              >
                <Glasses size={17} />
                <span>Start VR Headset Mode (Split-Screen)</span>
              </button>
              <button
                type="button"
                className="nova-secondary-cta"
                onClick={handleStartTouchOnly}
              >
                <span>Touch-Only Preview</span>
              </button>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}

export default App;
