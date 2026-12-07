import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Hand,
  Sparkles,
  Layers,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import {
  CameraPassthrough,
  type CameraFacingMode,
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
} from './spatial/storage/layoutStorage';
import { probeSpatialCapabilities } from './spatial/xr/WebXRSessionProvider';
import type {
  GestureType,
  HandTrackingFrame,
  SpatialAppType,
  SpatialSessionCapabilities,
  SpatialWindowState,
} from './spatial/xr/types';

export function App() {
  const [spatialStarted, setSpatialStarted] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<CameraFacingMode>('environment');
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [handTrackingEnabled, setHandTrackingEnabled] = useState(true);
  const [trackerStatus, setTrackerStatus] = useState<HandTrackerStatus>('idle');
  const [handHud, setHandHud] = useState<{
    count: number;
    gesture: GestureType;
  }>({ count: 0, gesture: 'none' });

  const [gyroEnabled, setGyroEnabled] = useState(false);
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

  // Probe future Meta Quest / Apple Vision Pro WebXR capabilities on mount
  useEffect(() => {
    void probeSpatialCapabilities().then(setXrCapabilities);
  }, []);

  // Initialize MediaPipe Hand Landmarker when spatial mode & hand tracking are active
  useEffect(() => {
    if (!spatialStarted || !handTrackingEnabled) {
      handFrameRef.current = null;
      setHandHud({ count: 0, gesture: 'none' });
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

  // Decoupled hand-tracking loop (runs independently from Three.js render loop)
  useEffect(() => {
    if (!spatialStarted || !handTrackingEnabled || trackerStatus !== 'ready') {
      return;
    }

    let rafId = 0;
    const mirrored = cameraFacing === 'user';

    const tick = () => {
      rafId = requestAnimationFrame(tick);
      const video = videoElRef.current;
      const tracker = handTrackerRef.current;
      if (!video || !tracker) return;

      const frame = tracker.processVideoFrame(video, mirrored);
      if (frame) {
        handFrameRef.current = frame;
        const count = frame.hands.length;
        const gesture = frame.primaryGesture;
        setHandHud((prev) =>
          prev.count === count && prev.gesture === gesture
            ? prev
            : { count, gesture }
        );
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [spatialStarted, handTrackingEnabled, trackerStatus, cameraFacing]);

  const handleVideoReady = useCallback((video: HTMLVideoElement | null) => {
    videoElRef.current = video;
  }, []);

  const handleCameraStatusChange = useCallback(
    (status: CameraStatus, error?: string) => {
      setCameraStatus(status);
      setCameraError(error ?? null);
    },
    []
  );

  const handleStartSpatialMode = async () => {
    setSpatialStarted(true);
    setCameraEnabled(true);
    setHandTrackingEnabled(true);

    // Request iOS DeviceOrientation permission if available
    const devOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOrient?.requestPermission === 'function') {
      try {
        const res = await devOrient.requestPermission();
        if (res === 'granted') setGyroEnabled(true);
      } catch {
        // User can toggle Gyro later from dock
      }
    }
  };

  const handleStartTouchOnly = () => {
    setSpatialStarted(true);
    setCameraEnabled(false);
    setHandTrackingEnabled(false);
    showToast('Entered Spatial Touch Mode');
  };

  const handleLaunchApp = useCallback(
    (appType: SpatialAppType) => {
      const id = `win-${appType}-${Date.now().toString(36)}`;
      const isMobile = window.innerWidth < 640;
      const offset = isMobile
        ? ((windows.length % 3) - 1) * 0.08
        : ((windows.length % 4) - 1.5) * 0.28;
      const newWindow: SpatialWindowState = {
        id,
        appType,
        title: appType === 'browser' ? 'Spatial Browser' : 'Spatial Cinema',
        position: {
          x: offset,
          y: isMobile ? 0.06 + offset : 0.1,
          z: isMobile ? -2.65 : -3.0,
        },
        rotation: { x: 0, y: isMobile ? 0 : -offset * 0.18, z: 0 },
        width: isMobile ? 340 : appType === 'browser' ? 520 : 480,
        height: isMobile
          ? appType === 'browser'
            ? 280
            : 245
          : appType === 'browser'
            ? 360
            : 330,
        scale: 1.0,
        positioningMode: 'room-anchored',
        followOffset: { x: offset * 0.5, y: 0.05, z: -2.6 },
        zIndexOrder: windows.length + 1,
        appState:
          appType === 'browser'
            ? { url: 'nova://portal' }
            : { videoTitle: 'NOVA Spatial Demo Reel' },
      };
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

  const handleToggleWindowMode = useCallback(
    (id: string) => {
      setWindows((prev) =>
        prev.map((w) => {
          if (w.id !== id) return w;
          const nextMode =
            w.positioningMode === 'room-anchored' ? 'follow-me' : 'room-anchored';
          showToast(
            `${w.title}: ${
              nextMode === 'follow-me' ? 'Follow-Me' : 'Room-Anchored'
            }`
          );
          return { ...w, positioningMode: nextMode };
        })
      );
    },
    [showToast]
  );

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

  const handleFlipCamera = useCallback(() => {
    setCameraFacing((prev) => {
      const next = prev === 'environment' ? 'user' : 'environment';
      showToast(`Switched to ${next === 'environment' ? 'Rear' : 'Front'} Camera`);
      return next;
    });
  }, [showToast]);

  const handleToggleGyro = useCallback(async () => {
    if (gyroEnabled) {
      setGyroEnabled(false);
      showToast('Gyroscope disabled');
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
          showToast('Gyroscope room-anchoring enabled');
        } else {
          showToast('Gyroscope permission denied');
        }
      } catch {
        showToast('Gyroscope unavailable');
      }
    } else {
      setGyroEnabled(true);
      showToast('Gyroscope room-anchoring enabled');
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

  const handleToggleLauncher = useCallback(() => {
    setLauncherVisible((v) => !v);
  }, []);

  return (
    <main className="nova-root">
      {/* Layer 0: Live rear/front camera passthrough */}
      <CameraPassthrough
        enabled={cameraEnabled}
        facingMode={cameraFacing}
        onVideoReady={handleVideoReady}
        onStatusChange={handleCameraStatusChange}
      />

      {/* Layer 1 & 2: Three.js WebGL + CSS3D Spatial Windows */}
      {spatialStarted && (
        <SpatialViewport
          windows={windows}
          focusedWindowId={focusedWindowId}
          handFrameRef={handFrameRef}
          gyroEnabled={gyroEnabled}
          recenterSignal={recenterSignal}
          onFocusWindow={setFocusedWindowId}
          onCloseWindow={handleCloseWindow}
          onToggleWindowMode={handleToggleWindowMode}
          onUpdateWindow={handleUpdateWindow}
          onToggleLauncher={handleToggleLauncher}
        />
      )}

      {/* Layer 3: VisionOS-inspired HUD */}
      {spatialStarted && (
        <header className="nova-status-bar">
          <div className="nova-status-pill">
            <span className="nova-brand-dot" />
            <span className="nova-brand-name">NOVA Spatial</span>

            <span className="nova-status-sep" />

            <span className="nova-status-chip">
              <Camera size={12} />
              <span>
                {cameraStatus === 'active'
                  ? cameraFacing === 'environment'
                    ? 'Rear Cam'
                    : 'Front Cam'
                  : cameraStatus === 'requesting'
                    ? 'Starting...'
                    : 'Touch Mode'}
              </span>
            </span>

            {handTrackingEnabled && (
              <span
                className={`nova-status-chip ${
                  handHud.count > 0 ? 'is-tracking' : ''
                }`}
              >
                <Hand size={12} />
                <span>
                  {trackerStatus === 'loading'
                    ? 'Loading Hands...'
                    : trackerStatus === 'error'
                      ? 'Hands Off'
                      : handHud.count > 0
                        ? `${handHud.count}H · ${handHud.gesture}`
                        : 'Show Hand'}
                </span>
              </span>
            )}

            {xrCapabilities?.supportsWebXRImmersiveAR && (
              <span className="nova-status-chip is-xr">
                <Layers size={12} />
                <span>WebXR Ready</span>
              </span>
            )}
          </div>

          <button
            type="button"
            className="nova-launcher-toggle-btn"
            onClick={() => setLauncherVisible((v) => !v)}
            title={launcherVisible ? 'Hide Launcher' : 'Show Launcher'}
          >
            {launcherVisible ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </header>
      )}

      {cameraError && spatialStarted && (
        <div className="nova-camera-notice">
          Camera unavailable ({cameraError}). Drag background to look around, or tap windows directly.
        </div>
      )}

      {toastMessage && <div className="nova-toast">{toastMessage}</div>}

      {/* Floating Spatial Launcher */}
      {spatialStarted && (
        <SpatialLauncher
          visible={launcherVisible}
          handTrackingEnabled={handTrackingEnabled}
          gyroEnabled={gyroEnabled}
          hasSavedLayout={savedLayoutExists}
          cameraFacing={cameraFacing}
          onLaunchApp={handleLaunchApp}
          onSaveLayout={handleSaveLayout}
          onRestoreLayout={handleRestoreLayout}
          onFlipCamera={handleFlipCamera}
          onRecenter={() => {
            setRecenterSignal((s) => s + 1);
            showToast('Recentered spatial room');
          }}
          onToggleHandTracking={handleToggleHandTracking}
          onToggleGyro={() => void handleToggleGyro()}
        />
      )}

      {/* Initial Entry Overlay */}
      {!spatialStarted && (
        <section className="nova-welcome-overlay">
          <div className="nova-welcome-card">
            <div className="nova-welcome-badge">
              <Sparkles size={14} />
              <span>Spatial Computing OS</span>
            </div>
            <h1>NOVA Spatial</h1>
            <p>
              iPhone-first spatial workspace with live rear-camera passthrough,
              real-time MediaPipe hand gestures, and 3D translucent glass windows.
            </p>

            <div className="nova-gesture-hints">
              <div className="nova-hint-item">
                <strong>Pinch</strong>
                <span>Grab &amp; move windows</span>
              </div>
              <div className="nova-hint-item">
                <strong>2-Hand Pinch</strong>
                <span>Resize window</span>
              </div>
              <div className="nova-hint-item">
                <strong>Open Palm</strong>
                <span>Toggle launcher</span>
              </div>
              <div className="nova-hint-item">
                <strong>Pinch Tap</strong>
                <span>Click buttons &amp; links</span>
              </div>
            </div>

            <div className="nova-welcome-actions">
              <button
                type="button"
                className="nova-primary-cta"
                onClick={() => void handleStartSpatialMode()}
              >
                <Camera size={17} />
                <span>Start Spatial Mode</span>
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
