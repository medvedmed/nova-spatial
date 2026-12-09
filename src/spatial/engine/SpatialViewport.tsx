import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import {
  CSS3DRenderer,
  CSS3DObject,
} from 'three/examples/jsm/renderers/CSS3DRenderer.js';
import {
  WINDOW_CONSTRAINTS,
  type HandTrackingFrame,
  type SpatialWindowState,
  type TrackingQuality,
} from '../xr/types';
import {
  SpatialIntentEngine,
  type SpatialTargetCandidate,
} from '../ai/SpatialIntentEngine';
import { HandOcclusionRenderer } from '../handTracking/HandOcclusionRenderer';
import { VRRemoteController } from '../input/VRRemoteController';
import { SpatialWindowFrame } from '../windows/SpatialWindowFrame';

const CSS3D_BASE_SCALE = 0.003;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const ZEE = new THREE.Vector3(0, 0, 1);
const Q_SCREEN_ADJUST = new THREE.Quaternion(
  -Math.sqrt(0.5),
  0,
  0,
  Math.sqrt(0.5)
);

function deviceOrientationToQuaternion(
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
  screenOrientDeg: number,
  out: THREE.Quaternion
): THREE.Quaternion {
  const alpha = THREE.MathUtils.degToRad(alphaDeg);
  const beta = THREE.MathUtils.degToRad(betaDeg);
  const gamma = THREE.MathUtils.degToRad(gammaDeg);
  const orient = THREE.MathUtils.degToRad(screenOrientDeg);

  const euler = new THREE.Euler(beta, alpha, -gamma, 'YXZ');
  out.setFromEuler(euler);
  out.multiply(Q_SCREEN_ADJUST);
  const q0 = new THREE.Quaternion().setFromAxisAngle(ZEE, -orient);
  out.multiply(q0);
  return out;
}

function computeYawZeroQuaternion(q: THREE.Quaternion): THREE.Quaternion {
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  const yaw = Math.atan2(-fwd.x, -fwd.z);
  return new THREE.Quaternion().setFromAxisAngle(WORLD_UP, -yaw);
}

/**
 * Computes exact un-transformed CSS layout bounds of `el` relative to `winRoot`
 * (`.nova-glass-window`, which has `position: relative`).
 * Completely immune to iOS Safari's broken `getBoundingClientRect()` inside 3D `matrix3d` CSS transforms.
 */
function getElementLayoutBoxInWindow(
  el: HTMLElement,
  winRoot: HTMLElement
): { left: number; top: number; right: number; bottom: number } | null {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (w <= 0 || h <= 0) return null;

  let left = 0;
  let top = 0;
  let cur: HTMLElement | null = el;
  let guard = 0;

  while (cur && cur !== winRoot && guard < 24) {
    left += cur.offsetLeft;
    top += cur.offsetTop;
    cur = cur.offsetParent as HTMLElement | null;
    guard++;
  }

  // Subtract scroll offsets of any intermediate scrollable container (e.g. tab strip, start page)
  let scrollParent: HTMLElement | null = el.parentElement;
  guard = 0;
  while (scrollParent && scrollParent !== winRoot && guard < 24) {
    if (scrollParent.scrollLeft) left -= scrollParent.scrollLeft;
    if (scrollParent.scrollTop) top -= scrollParent.scrollTop;
    scrollParent = scrollParent.parentElement;
    guard++;
  }

  return { left, top, right: left + w, bottom: top + h };
}

function labelForControl(el: HTMLElement): string {
  const custom = el.dataset.spatialLabel;
  if (custom) return custom;
  const aria = el.getAttribute('aria-label');
  if (aria && aria.length <= 22) return aria;
  const title = el.getAttribute('title');
  if (title && title.length <= 22) return title;
  const txt = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
  if (txt.length > 0) return txt.length > 18 ? `${txt.slice(0, 16)}…` : txt;
  return 'Button';
}

interface SpatialViewportProps {
  windows: SpatialWindowState[];
  focusedWindowId: string | null;
  handFrameRef: React.MutableRefObject<HandTrackingFrame | null>;
  videoElRef: React.MutableRefObject<HTMLVideoElement | null>;
  isMirrored: boolean;
  stereoMode: boolean;
  vrZoom?: number;
  gyroEnabled: boolean;
  showHandDebug: boolean;
  recenterSignal: number;
  onFocusWindow: (id: string) => void;
  onCloseWindow: (id: string) => void;
  onUpdateWindow: (id: string, patch: Partial<SpatialWindowState>) => void;
  onToggleLauncher: () => void;
  onToggleStereo?: () => void;
  onRecenter?: () => void;
  onRemoteStatusChange?: (connected: boolean, name: string | null) => void;
  onTrackingQualityChange: (quality: TrackingQuality) => void;
  onActiveGestureChange: (label: string | null) => void;
  onNotify: (msg: string) => void;
}

export const SpatialViewport: React.FC<SpatialViewportProps> = ({
  windows,
  focusedWindowId,
  handFrameRef,
  videoElRef,
  isMirrored,
  stereoMode,
  vrZoom = 1,
  gyroEnabled,
  showHandDebug,
  recenterSignal,
  onFocusWindow,
  onCloseWindow,
  onUpdateWindow,
  onToggleLauncher,
  onToggleStereo,
  onRecenter,
  onRemoteStatusChange,
  onTrackingQualityChange,
  onActiveGestureChange,
  onNotify,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const webglHostRef = useRef<HTMLDivElement | null>(null);
  const css3dHostRef = useRef<HTMLDivElement | null>(null);
  const css3dRightHostRef = useRef<HTMLDivElement | null>(null);
  const handCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const cssSceneRef = useRef<THREE.Scene | null>(null);
  const cssSceneRightRef = useRef<THREE.Scene | null>(null);
  const windowObjectsRef = useRef<
    Map<string, { obj: CSS3DObject; el: HTMLDivElement }>
  >(new Map());
  const rightWindowObjectsRef = useRef<
    Map<string, { obj: CSS3DObject; el: HTMLDivElement }>
  >(new Map());

  const [portalTargets, setPortalTargets] = useState<
    Record<string, HTMLDivElement>
  >({});
  const [rightPortalTargets, setRightPortalTargets] = useState<
    Record<string, HTMLDivElement>
  >({});

  const [hoveredWindowId, setHoveredWindowId] = useState<string | null>(null);
  const [grabbedWindowId, setGrabbedWindowId] = useState<string | null>(null);
  const [resizingWindowId, setResizingWindowId] = useState<string | null>(null);

  const cursorElRef = useRef<HTMLDivElement | null>(null);
  const cursorRingRef = useRef<SVGCircleElement | null>(null);
  const dwellRingRef = useRef<SVGCircleElement | null>(null);
  const rightCursorElRef = useRef<HTMLDivElement | null>(null);
  const rightCursorRingRef = useRef<SVGCircleElement | null>(null);
  const rightDwellRingRef = useRef<SVGCircleElement | null>(null);
  const prevHoveredWinRef = useRef<string | null>(null);
  const prevHoveredElRef = useRef<HTMLElement | null>(null);
  const prevGestureLabelRef = useRef<string | null>(null);

  // On-device Spatial Interaction AI Engine + Real-Hand Top-Layer Occlusion Renderer
  const intentEngineRef = useRef<SpatialIntentEngine>(new SpatialIntentEngine());
  const handOcclusionRef = useRef<HandOcclusionRenderer>(
    new HandOcclusionRenderer()
  );

  const isMirroredRef = useRef(isMirrored);
  isMirroredRef.current = isMirrored;
  const stereoModeRef = useRef(stereoMode);
  stereoModeRef.current = stereoMode;
  const vrZoomRef = useRef(vrZoom);
  vrZoomRef.current = vrZoom;

  // Camera orientation refs
  const touchLookRef = useRef({
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
  });
  const gyroQuatRef = useRef<THREE.Quaternion | null>(null);
  const gyroYawOffsetRef = useRef<THREE.Quaternion | null>(null);
  const initialPitchAlignedRef = useRef(false);
  const gyroEnabledRef = useRef(gyroEnabled);
  gyroEnabledRef.current = gyroEnabled;

  const showHandDebugRef = useRef(showHandDebug);
  showHandDebugRef.current = showHandDebug;

  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const focusedRef = useRef(focusedWindowId);
  focusedRef.current = focusedWindowId;

  const callbacksRef = useRef({
    onFocusWindow,
    onCloseWindow,
    onUpdateWindow,
    onToggleLauncher,
    onToggleStereo,
    onRecenter,
    onRemoteStatusChange,
    onTrackingQualityChange,
    onActiveGestureChange,
    onNotify,
  });
  callbacksRef.current = {
    onFocusWindow,
    onCloseWindow,
    onUpdateWindow,
    onToggleLauncher,
    onToggleStereo,
    onRecenter,
    onRemoteStatusChange,
    onTrackingQualityChange,
    onActiveGestureChange,
    onNotify,
  };

  // Drag / multi-hand auxiliary state
  const auxGestureRef = useRef<{
    lastDragScreen: { x: number; y: number } | null;
    activeGrabId: string | null;
    twoHandStartDist: number | null;
    twoHandStartScale: number | null;
    twoHandTargetId: string | null;
    openPalmStartMs: number | null;
    lastLauncherToggleMs: number;
  }>({
    lastDragScreen: null,
    activeGrabId: null,
    twoHandStartDist: null,
    twoHandStartScale: null,
    twoHandTargetId: null,
    openPalmStartMs: null,
    lastLauncherToggleMs: 0,
  });

  // Touch / Mouse fallback drag state
  const pointerDragRef = useRef<
    | { mode: 'look'; lastX: number; lastY: number }
    | { mode: 'move-window'; windowId: string; lastX: number; lastY: number }
    | {
        mode: 'resize-window';
        windowId: string;
        startX: number;
        startY: number;
        startWidth: number;
        startHeight: number;
      }
    | null
  >(null);

  const clampFollowOffset = useCallback(
    (
      offset: { x: number; y: number; z: number },
      win: SpatialWindowState
    ): { x: number; y: number; z: number } => {
      const cam = cameraRef.current;
      const depth = THREE.MathUtils.clamp(
        Math.abs(offset.z),
        WINDOW_CONSTRAINTS.minDepth,
        WINDOW_CONSTRAINTS.maxDepth
      );
      if (!cam) return { x: offset.x, y: offset.y, z: -depth };

      const halfH = depth * Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5));
      const halfW = halfH * cam.aspect;
      const winHalfW = win.width * CSS3D_BASE_SCALE * win.scale * 0.5;
      const winHalfH = win.height * CSS3D_BASE_SCALE * win.scale * 0.5;

      const maxX = Math.max(0.06, halfW * 0.9 - winHalfW);
      const maxY = Math.max(0.04, halfH * 0.62 - winHalfH);
      const minY = -Math.max(0.04, halfH * 0.56 - winHalfH);

      return {
        x: THREE.MathUtils.clamp(offset.x, -maxX, maxX),
        y: THREE.MathUtils.clamp(offset.y, minY, maxY),
        z: -depth,
      };
    },
    []
  );

  const placeAnchoredWindowsInFront = useCallback(() => {
    const cam = cameraRef.current;
    if (!cam) return;
    cam.updateMatrixWorld();

    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);

    const facingYaw = Math.atan2(-fwd.x, -fwd.z);
    const right = new THREE.Vector3().crossVectors(fwd, WORLD_UP).normalize();

    const anchored = windowsRef.current.filter(
      (w) => w.positioningMode === 'room-anchored'
    );
    const isMobile = window.innerWidth < 640;

    anchored.forEach((win, i) => {
      const depth = isMobile
        ? WINDOW_CONSTRAINTS.defaultDepthMobile
        : WINDOW_CONSTRAINTS.defaultDepthDesktop;
      const spread =
        anchored.length === 1
          ? 0
          : (i - (anchored.length - 1) / 2) * (isMobile ? 0.14 : 1.05);

      const pos = new THREE.Vector3()
        .copy(cam.position)
        .addScaledVector(fwd, depth)
        .addScaledVector(right, spread);

      callbacksRef.current.onUpdateWindow(win.id, {
        position: { x: pos.x, y: pos.y, z: pos.z },
        rotation: { x: 0, y: facingYaw, z: 0 },
      });
    });
  }, []);

  const handleToggleWindowModeSeamless = useCallback(
    (id: string) => {
      const win = windowsRef.current.find((w) => w.id === id);
      const entry = windowObjectsRef.current.get(id);
      const cam = cameraRef.current;
      if (!win || !entry || !cam) return;

      cam.updateMatrixWorld();

      if (win.positioningMode === 'room-anchored') {
        const localPos = cam.worldToLocal(entry.obj.position.clone());
        const safeOffset = clampFollowOffset(
          {
            x: localPos.x,
            y: localPos.y,
            z:
              localPos.z < -0.5
                ? localPos.z
                : -WINDOW_CONSTRAINTS.defaultDepthMobile,
          },
          win
        );
        callbacksRef.current.onUpdateWindow(id, {
          positioningMode: 'follow-me',
          followOffset: safeOffset,
        });
        callbacksRef.current.onNotify(`${win.title}: Follow-Me`);
      } else {
        const p = entry.obj.position;
        const fwd = new THREE.Vector3();
        cam.getWorldDirection(fwd);
        const uprightYaw = Math.atan2(-fwd.x, -fwd.z);
        callbacksRef.current.onUpdateWindow(id, {
          positioningMode: 'room-anchored',
          position: { x: p.x, y: p.y, z: p.z },
          rotation: { x: 0, y: uprightYaw, z: 0 },
        });
        callbacksRef.current.onNotify(`${win.title}: Room-Anchored`);
      }
    },
    [clampFollowOffset]
  );

  useEffect(() => {
    if (recenterSignal === 0) return;
    touchLookRef.current = { yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0 };
    if (gyroQuatRef.current) {
      gyroYawOffsetRef.current = computeYawZeroQuaternion(gyroQuatRef.current);
    }
    window.setTimeout(() => {
      placeAnchoredWindowsInFront();
    }, 60);
  }, [recenterSignal, placeAnchoredWindowsInFront]);

  // Gravity-aligned 3DoF IMU orientation listener
  useEffect(() => {
    if (!gyroEnabled) {
      gyroQuatRef.current = null;
      gyroYawOffsetRef.current = null;
      initialPitchAlignedRef.current = false;
      callbacksRef.current.onTrackingQualityChange('limited-touch');
      return;
    }

    let receivedSensorEvent = false;
    const tmpQuat = new THREE.Quaternion();

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.alpha === null || e.beta === null || e.gamma === null) return;

      const screenOrient =
        typeof screen.orientation?.angle === 'number'
          ? screen.orientation.angle
          : (window as unknown as { orientation?: number }).orientation ?? 0;

      deviceOrientationToQuaternion(
        e.alpha,
        e.beta,
        e.gamma,
        screenOrient,
        tmpQuat
      );

      if (!gyroYawOffsetRef.current) {
        gyroYawOffsetRef.current = computeYawZeroQuaternion(tmpQuat);
      }
      if (!gyroQuatRef.current) {
        gyroQuatRef.current = new THREE.Quaternion();
      }
      gyroQuatRef.current.copy(tmpQuat);

      if (!receivedSensorEvent) {
        receivedSensorEvent = true;
        callbacksRef.current.onTrackingQualityChange('imu-3dof');
        if (!initialPitchAlignedRef.current) {
          initialPitchAlignedRef.current = true;
          window.setTimeout(() => {
            placeAnchoredWindowsInFront();
          }, 120);
        }
      }
    };

    window.addEventListener('deviceorientation', handleOrientation);

    const fallbackTimer = window.setTimeout(() => {
      if (!receivedSensorEvent) {
        callbacksRef.current.onTrackingQualityChange('limited-touch');
      }
    }, 1500);

    return () => {
      window.clearTimeout(fallbackTimer);
      window.removeEventListener('deviceorientation', handleOrientation);
    };
  }, [gyroEnabled, placeAnchoredWindowsInFront]);

  // Persistent Three.js WebGL + CSS3D render loop with 3D-Projected Spatial Intent AI
  useEffect(() => {
    const webglHost = webglHostRef.current;
    const css3dHost = css3dHostRef.current;
    const css3dRightHost = css3dRightHostRef.current;
    if (!webglHost || !css3dHost || !css3dRightHost) return;

    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;

    const camera = new THREE.PerspectiveCamera(
      aspect < 0.75 ? 64 : 54,
      aspect,
      0.05,
      50
    );
    camera.position.set(0, 0, 0);
    cameraRef.current = camera;

    const leftEyeCamera = new THREE.PerspectiveCamera(62, aspect * 0.5, 0.05, 50);
    const rightEyeCamera = new THREE.PerspectiveCamera(62, aspect * 0.5, 0.05, 50);

    const webglScene = new THREE.Scene();
    const cssScene = new THREE.Scene();
    const cssSceneRight = new THREE.Scene();
    cssSceneRef.current = cssScene;
    cssSceneRightRef.current = cssSceneRight;

    const webglRenderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    webglRenderer.setSize(width, height);
    webglRenderer.setClearColor(0x000000, 0);
    webglHost.appendChild(webglRenderer.domElement);

    const initCSSRenderer = (host: HTMLDivElement): CSS3DRenderer => {
      const r = new CSS3DRenderer();
      r.setSize(width, height);
      r.domElement.style.position = 'absolute';
      r.domElement.style.inset = '0';
      r.domElement.style.pointerEvents = 'none';
      const vEl = r.domElement.firstElementChild as HTMLElement | null;
      if (vEl) {
        vEl.style.pointerEvents = 'none';
        const cEl = vEl.firstElementChild as HTMLElement | null;
        if (cEl) cEl.style.pointerEvents = 'none';
      }
      host.appendChild(r.domElement);
      return r;
    };

    const cssRenderer = initCSSRenderer(css3dHost);
    const cssRendererRight = initCSSRenderer(css3dRightHost);

    const ringGeo = new THREE.RingGeometry(2.6, 2.62, 72);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
    });
    const horizonRing = new THREE.Mesh(ringGeo, ringMat);
    horizonRing.rotation.x = -Math.PI / 2;
    horizonRing.position.set(0, -1.15, 0);
    webglScene.add(horizonRing);

    let lastLayoutW = 0;
    let lastLayoutH = 0;
    let lastLayoutStereo: boolean | null = null;

    const syncViewportSizes = (w: number, h: number, isStereo: boolean) => {
      if (
        w === lastLayoutW &&
        h === lastLayoutH &&
        isStereo === lastLayoutStereo
      ) {
        return;
      }
      lastLayoutW = w;
      lastLayoutH = h;
      lastLayoutStereo = isStereo;

      webglRenderer.setSize(w, h);
      if (isStereo) {
        const eyeW = Math.max(1, Math.floor(w * 0.5));
        const eyeAspect = eyeW / Math.max(1, h);
        // 84° FOV matches smartphone VR magnifying lenses (e.g. VR SHINECON)
        const stereoFov = 84;

        camera.aspect = eyeAspect;
        camera.fov = stereoFov;
        camera.updateProjectionMatrix();

        leftEyeCamera.aspect = eyeAspect;
        leftEyeCamera.fov = stereoFov;
        leftEyeCamera.updateProjectionMatrix();

        rightEyeCamera.aspect = eyeAspect;
        rightEyeCamera.fov = stereoFov;
        rightEyeCamera.updateProjectionMatrix();

        cssRenderer.setSize(eyeW, h);
        cssRendererRight.setSize(eyeW, h);
      } else {
        const fullAspect = w / Math.max(1, h);
        camera.aspect = fullAspect;
        camera.fov = fullAspect < 0.75 ? 64 : 54;
        camera.updateProjectionMatrix();
        webglRenderer.setScissorTest(false);
        webglRenderer.setViewport(0, 0, w, h);
        cssRenderer.setSize(w, h);
      }
    };

    const handleResize = () => {
      syncViewportSizes(
        window.innerWidth,
        window.innerHeight,
        stereoModeRef.current
      );
    };
    window.addEventListener('resize', handleResize);
    syncViewportSizes(width, height, stereoModeRef.current);

    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();
    const upVec = new THREE.Vector3();
    const targetPos = new THREE.Vector3();
    const targetQuat = new THREE.Quaternion();
    const touchEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    const projCorner = new THREE.Vector3();

    const reportGesture = (label: string | null) => {
      if (prevGestureLabelRef.current !== label) {
        prevGestureLabelRef.current = label;
        callbacksRef.current.onActiveGestureChange(label);
      }
    };

    const clearHoveredElement = () => {
      if (prevHoveredElRef.current) {
        prevHoveredElRef.current.removeAttribute('data-hand-hover');
        prevHoveredElRef.current = null;
      }
    };

    /**
     * Collects ALL interactive controls + middle bottom grab bars in EXACT 2D screen coordinates:
     * - For 3D CSS3D windows: uses exact Three.js matrixWorld + PerspectiveCamera projection
     *   (100% immune to iOS Safari's broken getBoundingClientRect on CSS matrix3d elements!).
     * - For flat screen-space HUD / VR Quick Dock / Search Sheet: uses standard getBoundingClientRect().
     */
    const collectSpatialTargets = (
      viewportW: number,
      viewportH: number,
      projCamera: THREE.PerspectiveCamera
    ): SpatialTargetCandidate[] => {
      const results: SpatialTargetCandidate[] = [];
      const searchSheet =
        document.querySelector<HTMLElement>(
          '.nova-search-sheet-eye.is-left-eye .nova-search-sheet'
        ) ?? document.querySelector<HTMLElement>('.nova-search-sheet');

      // When floating Search Sheet is open, ONLY target its flat screen-space controls
      if (searchSheet) {
        const sheetEls = searchSheet.querySelectorAll<HTMLElement>('button, input');
        let idx = 0;
        for (const el of sheetEls) {
          if ((el as HTMLButtonElement).disabled) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          results.push({
            id: `sheet-${idx++}`,
            kind: 'interactive',
            el,
            screenCenterX: (r.left + r.right) * 0.5,
            screenCenterY: (r.top + r.bottom) * 0.5,
            minX: r.left,
            maxX: r.right,
            minY: r.top,
            maxY: r.bottom,
            label: labelForControl(el),
          });
        }
        return results;
      }

      // 1. Flat fixed HUD controls (Mono Dock / Status Bar + Dual-Eye VR Quick Dock)
      const hudEls = document.querySelectorAll<HTMLElement>(
        '.nova-launcher-dock.is-visible button, .nova-status-bar button, .nova-vr-dock.is-left-eye button'
      );
      let hudIdx = 0;
      for (const el of hudEls) {
        if ((el as HTMLButtonElement).disabled) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        results.push({
          id: `hud-${hudIdx++}`,
          kind: 'interactive',
          el,
          screenCenterX: (r.left + r.right) * 0.5,
          screenCenterY: (r.top + r.bottom) * 0.5,
          minX: r.left,
          maxX: r.right,
          minY: r.top,
          maxY: r.bottom,
          label: labelForControl(el),
        });
      }

      // 2. 3D CSS3D Windows: project exact un-transformed CSS layout boxes through Three.js!
      const projectWindowRect = (
        obj: CSS3DObject,
        winW: number,
        winH: number,
        box: { left: number; top: number; right: number; bottom: number }
      ): {
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
        cx: number;
        cy: number;
      } | null => {
        const corners: Array<[number, number]> = [
          [box.left, box.top],
          [box.right, box.top],
          [box.right, box.bottom],
          [box.left, box.bottom],
        ];
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;

        for (const [px, py] of corners) {
          projCorner
            .set(px - winW * 0.5, winH * 0.5 - py, 0)
            .applyMatrix4(obj.matrixWorld)
            .project(projCamera);
          if (projCorner.z > 1 || projCorner.z < -1) return null;
          const sx = (projCorner.x * 0.5 + 0.5) * viewportW;
          const sy = (-projCorner.y * 0.5 + 0.5) * viewportH;
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
        }

        // Exact projected center
        projCorner
          .set(
            (box.left + box.right) * 0.5 - winW * 0.5,
            winH * 0.5 - (box.top + box.bottom) * 0.5,
            0
          )
          .applyMatrix4(obj.matrixWorld)
          .project(projCamera);

        return {
          minX,
          maxX,
          minY,
          maxY,
          cx: (projCorner.x * 0.5 + 0.5) * viewportW,
          cy: (-projCorner.y * 0.5 + 0.5) * viewportH,
        };
      };

      for (const win of windowsRef.current) {
        const entry = windowObjectsRef.current.get(win.id);
        if (!entry) continue;
        entry.obj.updateMatrixWorld();

        const winRoot = entry.el.querySelector<HTMLElement>('[data-window-id]');
        if (!winRoot) continue;

        // A. Middle bottom grab bar (EXCLUSIVE window move handle)
        const grabEl = winRoot.querySelector<HTMLElement>('[data-grab-window-id]');
        if (grabEl) {
          const box = getElementLayoutBoxInWindow(grabEl, winRoot);
          if (box) {
            const proj = projectWindowRect(entry.obj, win.width, win.height, box);
            if (proj) {
              results.push({
                id: `grab-${win.id}`,
                kind: 'grab-bar',
                el: grabEl,
                windowId: win.id,
                screenCenterX: proj.cx,
                screenCenterY: proj.cy,
                minX: proj.minX,
                maxX: proj.maxX,
                minY: proj.minY,
                maxY: proj.maxY,
                label: 'Move Bar',
              });
            }
          }
        }

        // B. Interactive buttons, links & inputs inside this window
        const controls = winRoot.querySelectorAll<HTMLElement>('button, a, input');
        let cIdx = 0;
        for (const el of controls) {
          if ((el as HTMLButtonElement).disabled) continue;
          // Skip tiny resize corner for hand clicks (two-hand pinch resizes cleanly)
          if (el.classList.contains('nova-resize-handle')) continue;
          const box = getElementLayoutBoxInWindow(el, winRoot);
          if (!box) continue;
          // Clip controls scrolled outside the window body
          if (box.bottom < 0 || box.top > win.height || box.right < 0 || box.left > win.width) {
            continue;
          }
          const proj = projectWindowRect(entry.obj, win.width, win.height, box);
          if (!proj) continue;
          results.push({
            id: `win-${win.id}-ctl-${cIdx++}`,
            kind: 'interactive',
            el,
            windowId: win.id,
            screenCenterX: proj.cx,
            screenCenterY: proj.cy,
            minX: proj.minX,
            maxX: proj.maxX,
            minY: proj.minY,
            maxY: proj.maxY,
            label: labelForControl(el),
          });
        }
      }

      return results;
    };

    const remoteCtrl = new VRRemoteController((name) => {
      callbacksRef.current.onNotify(`VR Remote connected: ${name}`);
    });
    remoteCtrl.attach();
    let lastFrameMs = performance.now();
    let prevRemoteConnected = false;
    let lastHandPointer: { x: number; y: number } | null = null;

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);

      // 1. Camera orientation (Gravity-aligned 3DoF IMU or touch fallback)
      const fullW = containerRef.current?.clientWidth || window.innerWidth;
      const h = containerRef.current?.clientHeight || window.innerHeight;
      const isStereo = stereoModeRef.current;
      syncViewportSizes(fullW, h, isStereo);
      const w = isStereo ? Math.max(1, Math.floor(fullW * 0.5)) : fullW;

      if (
        gyroEnabledRef.current &&
        gyroQuatRef.current &&
        gyroYawOffsetRef.current
      ) {
        targetQuat
          .copy(gyroYawOffsetRef.current)
          .multiply(gyroQuatRef.current);
        camera.quaternion.slerp(targetQuat, 0.32);
      } else {
        touchLookRef.current.yaw +=
          (touchLookRef.current.targetYaw - touchLookRef.current.yaw) * 0.16;
        touchLookRef.current.pitch +=
          (touchLookRef.current.targetPitch - touchLookRef.current.pitch) * 0.16;
        touchEuler.set(
          touchLookRef.current.pitch,
          touchLookRef.current.yaw,
          0,
          'YXZ'
        );
        camera.quaternion.setFromEuler(touchEuler);
      }
      camera.updateMatrixWorld();

      // 2. Position windows strictly according to mode (and mirror to right eye in stereo)
      camera.getWorldDirection(forwardVec);
      rightVec.crossVectors(forwardVec, camera.up).normalize();
      upVec.crossVectors(rightVec, forwardVec).normalize();

      if (isStereo) {
        const halfIpd = 0.032;
        leftEyeCamera.position
          .copy(camera.position)
          .addScaledVector(rightVec, -halfIpd);
        leftEyeCamera.quaternion.copy(camera.quaternion);
        leftEyeCamera.updateMatrixWorld();

        rightEyeCamera.position
          .copy(camera.position)
          .addScaledVector(rightVec, halfIpd);
        rightEyeCamera.quaternion.copy(camera.quaternion);
        rightEyeCamera.updateMatrixWorld();
      }

      for (const win of windowsRef.current) {
        const entry = windowObjectsRef.current.get(win.id);
        if (!entry) continue;
        const { obj } = entry;

        if (win.positioningMode === 'follow-me') {
          const dist = THREE.MathUtils.clamp(
            Math.abs(win.followOffset.z),
            WINDOW_CONSTRAINTS.minDepth,
            WINDOW_CONSTRAINTS.maxDepth
          );
          targetPos
            .copy(camera.position)
            .addScaledVector(forwardVec, dist)
            .addScaledVector(rightVec, win.followOffset.x)
            .addScaledVector(upVec, win.followOffset.y);

          obj.position.lerp(targetPos, 0.14);
          obj.quaternion.slerp(camera.quaternion, 0.14);
        } else {
          obj.position.set(win.position.x, win.position.y, win.position.z);
          obj.rotation.set(win.rotation.x, win.rotation.y, win.rotation.z);
        }

        const clampedScale = THREE.MathUtils.clamp(
          win.scale,
          WINDOW_CONSTRAINTS.minScale,
          WINDOW_CONSTRAINTS.maxScale
        );
        const lensFactor = isStereo ? 0.82 * vrZoomRef.current : 1;
        const s = CSS3D_BASE_SCALE * clampedScale * lensFactor;
        obj.scale.set(s, s, s);

        if (isStereo) {
          const rEntry = rightWindowObjectsRef.current.get(win.id);
          if (rEntry) {
            rEntry.obj.position.copy(obj.position);
            rEntry.obj.quaternion.copy(obj.quaternion);
            rEntry.obj.scale.copy(obj.scale);
          }
        }
      }

      // 3. VR Bluetooth Remote + Real-Hand Occlusion + On-Device Spatial Intent AI Engine
      const handFrame = handFrameRef.current;
      const debugMode = showHandDebugRef.current;
      const now = performance.now();
      const dtSec = Math.min(0.05, Math.max(0.004, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      const hands = handFrame?.hands ?? [];
      const aux = auxGestureRef.current;
      const handCanvas = handCanvasRef.current;

      const remote = remoteCtrl.update(dtSec, w, h, isStereo);
      if (remote.connected !== prevRemoteConnected) {
        prevRemoteConnected = remote.connected;
        callbacksRef.current.onRemoteStatusChange?.(
          remote.connected,
          remote.deviceName
        );
      }

      // Global VR Remote button shortcuts (work anytime, even while hand tracking)
      if (remote.recenterJustPressed) {
        callbacksRef.current.onRecenter?.();
      }
      if (remote.toggleStereoJustPressed) {
        callbacksRef.current.onToggleStereo?.();
      }
      if (remote.backJustPressed) {
        const closeSheetBtn = document.querySelector<HTMLButtonElement>(
          '.nova-search-sheet [aria-label="Close search bar"]'
        );
        if (closeSheetBtn) {
          closeSheetBtn.click();
        } else {
          const focusId = focusedRef.current ?? windowsRef.current[0]?.id;
          const winEntry = focusId ? windowObjectsRef.current.get(focusId) : null;
          const backBtn = winEntry?.el.querySelector<HTMLButtonElement>(
            'button[title="Back"]:not(:disabled)'
          );
          if (backBtn) backBtn.click();
        }
      }

      // Seamless handover: joystick/button activates VR Remote; moving hand resumes Hand Tracking
      let useRemote = remote.active;
      if (hands.length > 0) {
        const hp = hands[0].pointer;
        if (remote.hadInputThisFrame || (remote.active && remote.isPrimaryDown)) {
          useRemote = true;
        } else if (
          lastHandPointer &&
          Math.hypot(hp.x - lastHandPointer.x, hp.y - lastHandPointer.y) > 0.024
        ) {
          remoteCtrl.setInactive();
          useRemote = false;
        }
        lastHandPointer = { x: hp.x, y: hp.y };
      } else {
        lastHandPointer = null;
      }

      if (!useRemote && hands.length > 0) {
        const primary = hands[0];
        let tether = {
          fromX: primary.pointer.x * w,
          fromY: primary.pointer.y * h,
          toX: primary.pointer.x * w,
          toY: primary.pointer.y * h,
          active: false,
        };

        // A. Open palm -> toggle dock (deliberate 1s hold)
        if (primary.gesture === 'open-palm' && hands.length === 1) {
          if (!aux.openPalmStartMs) {
            aux.openPalmStartMs = now;
          } else if (
            now - aux.openPalmStartMs > 1000 &&
            now - aux.lastLauncherToggleMs > 2200
          ) {
            aux.lastLauncherToggleMs = now;
            aux.openPalmStartMs = null;
            navigator.vibrate?.(12);
            callbacksRef.current.onToggleLauncher();
          }
        } else {
          aux.openPalmStartMs = null;
        }

        // B. Two-hand pinch -> resize window
        if (
          hands.length >= 2 &&
          hands[0].isPinching &&
          hands[1].isPinching &&
          handFrame?.twoHandPinchDistance !== null &&
          handFrame?.twoHandPinchDistance !== undefined
        ) {
          const targetId =
            aux.twoHandTargetId ??
            focusedRef.current ??
            windowsRef.current[0]?.id ??
            null;
          if (targetId) {
            const win = windowsRef.current.find((item) => item.id === targetId);
            if (win) {
              if (aux.twoHandStartDist === null) {
                aux.twoHandStartDist = handFrame.twoHandPinchDistance;
                aux.twoHandStartScale = win.scale;
                aux.twoHandTargetId = targetId;
                setResizingWindowId(targetId);
                navigator.vibrate?.(10);
              } else if (
                aux.twoHandStartScale !== null &&
                aux.twoHandStartDist > 0.05
              ) {
                const ratio =
                  handFrame.twoHandPinchDistance / aux.twoHandStartDist;
                const nextScale = THREE.MathUtils.clamp(
                  aux.twoHandStartScale * ratio,
                  WINDOW_CONSTRAINTS.minScale,
                  WINDOW_CONSTRAINTS.maxScale
                );
                callbacksRef.current.onUpdateWindow(targetId, {
                  scale: nextScale,
                });
              }
              reportGesture('2-Hand Resize');
            }
          }
          aux.lastDragScreen = null;
          if (aux.activeGrabId) {
            aux.activeGrabId = null;
            setGrabbedWindowId(null);
          }
        } else {
          if (aux.twoHandTargetId) {
            setResizingWindowId(null);
          }
          aux.twoHandStartDist = null;
          aux.twoHandStartScale = null;
          aux.twoHandTargetId = null;

          // C. Collect pixel-exact 3D projected targets & run Spatial Intent AI
          const targets = collectSpatialTargets(
            w,
            h,
            isStereo ? leftEyeCamera : camera
          );
          const intent = intentEngineRef.current.update(
            primary,
            targets,
            w,
            h,
            now
          );

          tether = {
            fromX: intent.rawFingerX,
            fromY: intent.rawFingerY,
            toX: intent.cursorX,
            toY: intent.cursorY,
            active: Boolean(intent.lockedTarget && !intent.isGrabbingWindow),
          };

          // Highlight magnetically locked element (button or middle bottom bar)
          const targetEl = intent.isGrabbingWindow
            ? null
            : (intent.lockedTarget?.el ?? null);
          if (prevHoveredElRef.current !== targetEl) {
            clearHoveredElement();
            if (targetEl) {
              targetEl.setAttribute('data-hand-hover', 'true');
              prevHoveredElRef.current = targetEl;
            }
          }

          const hoveredWin = intent.lockedTarget?.windowId ?? null;
          if (prevHoveredWinRef.current !== hoveredWin) {
            prevHoveredWinRef.current = hoveredWin;
            setHoveredWindowId(hoveredWin);
          }

          // Execute AI-confirmed click (via Light Pinch OR Smart Dwell)
          if (intent.triggerClick && intent.lockedTarget?.el) {
            const el = intent.lockedTarget.el;
            if (el.tagName === 'INPUT') {
              el.focus();
            } else {
              el.click();
            }
            navigator.vibrate?.(14);
          }

          // Execute 1:1 3D window move STRICTLY when grabbing the middle bottom bar
          if (intent.isGrabbingWindow && intent.grabWindowId) {
            if (aux.activeGrabId !== intent.grabWindowId) {
              aux.activeGrabId = intent.grabWindowId;
              aux.lastDragScreen = { x: intent.cursorX, y: intent.cursorY };
              setGrabbedWindowId(intent.grabWindowId);
              callbacksRef.current.onFocusWindow(intent.grabWindowId);
              navigator.vibrate?.(12);
            } else if (aux.lastDragScreen) {
              const rawDx = (intent.cursorX - aux.lastDragScreen.x) / w;
              const rawDy = (intent.cursorY - aux.lastDragScreen.y) / h;
              const dx = THREE.MathUtils.clamp(rawDx, -0.09, 0.09);
              const dy = THREE.MathUtils.clamp(rawDy, -0.09, 0.09);
              aux.lastDragScreen = { x: intent.cursorX, y: intent.cursorY };

              const win = windowsRef.current.find(
                (item) => item.id === intent.grabWindowId
              );
              if (win) {
                const depth =
                  win.positioningMode === 'follow-me'
                    ? Math.abs(win.followOffset.z)
                    : Math.max(
                        WINDOW_CONSTRAINTS.minDepth,
                        new THREE.Vector3(
                          win.position.x,
                          win.position.y,
                          win.position.z
                        ).distanceTo(camera.position)
                      );
                const visibleH =
                  2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
                const visibleW = visibleH * camera.aspect;

                if (win.positioningMode === 'follow-me') {
                  const nextOffset = clampFollowOffset(
                    {
                      x: win.followOffset.x + dx * visibleW,
                      y: win.followOffset.y - dy * visibleH,
                      z: win.followOffset.z,
                    },
                    win
                  );
                  callbacksRef.current.onUpdateWindow(win.id, {
                    followOffset: nextOffset,
                  });
                } else {
                  const moveRight = new THREE.Vector3();
                  const moveUp = new THREE.Vector3();
                  camera.getWorldDirection(forwardVec);
                  moveRight.crossVectors(forwardVec, camera.up).normalize();
                  moveUp.crossVectors(moveRight, forwardVec).normalize();

                  const nextPos = new THREE.Vector3(
                    win.position.x,
                    win.position.y,
                    win.position.z
                  )
                    .addScaledVector(moveRight, dx * visibleW)
                    .addScaledVector(moveUp, -dy * visibleH);

                  nextPos.x = THREE.MathUtils.clamp(nextPos.x, -4, 4);
                  nextPos.y = THREE.MathUtils.clamp(nextPos.y, -1.8, 1.8);
                  nextPos.z = THREE.MathUtils.clamp(nextPos.z, -4.5, -1.5);

                  callbacksRef.current.onUpdateWindow(win.id, {
                    position: { x: nextPos.x, y: nextPos.y, z: nextPos.z },
                  });
                }
              }
            }
          } else {
            if (aux.activeGrabId) {
              aux.activeGrabId = null;
              aux.lastDragScreen = null;
              setGrabbedWindowId(null);
            }
          }

          reportGesture(
            primary.gesture === 'open-palm' && !intent.isPinching
              ? 'Open Palm · Hold for Dock'
              : intent.intentLabel
          );

          // Direct DOM cursor + Pinch Ring + Smart Dwell Ring update (Left + Right Eye in Stereo)
          const pinchOffset = `${87.96 * (1 - intent.pinchConfidence)}`;
          const dwellOffset = `${116.24 * (1 - intent.dwellProgress)}`;
          const isInteractive = Boolean(intent.lockedTarget);

          const cursorEl = cursorElRef.current;
          if (cursorEl) {
            cursorEl.style.display = 'flex';
            cursorEl.style.transform = `translate3d(${intent.cursorX}px, ${intent.cursorY}px, 0)`;
            cursorEl.classList.toggle('is-pinching', intent.isPinching);
            cursorEl.classList.toggle('is-interactive', isInteractive);
          }
          if (cursorRingRef.current) {
            cursorRingRef.current.style.strokeDashoffset = pinchOffset;
          }
          if (dwellRingRef.current) {
            dwellRingRef.current.style.strokeDashoffset = dwellOffset;
          }

          const rightCursorEl = rightCursorElRef.current;
          if (rightCursorEl) {
            if (isStereo) {
              rightCursorEl.style.display = 'flex';
              rightCursorEl.style.transform = `translate3d(${w + intent.cursorX}px, ${intent.cursorY}px, 0)`;
              rightCursorEl.classList.toggle('is-pinching', intent.isPinching);
              rightCursorEl.classList.toggle('is-interactive', isInteractive);
              if (rightCursorRingRef.current) {
                rightCursorRingRef.current.style.strokeDashoffset = pinchOffset;
              }
              if (rightDwellRingRef.current) {
                rightDwellRingRef.current.style.strokeDashoffset = dwellOffset;
              }
            } else {
              rightCursorEl.style.display = 'none';
            }
          }
        }

        // Composite real camera hand ON TOP OF floating Browser/Video windows (both eyes in stereo!)
        if (handCanvas) {
          handOcclusionRef.current.render(
            handCanvas,
            videoElRef.current,
            hands,
            isMirroredRef.current,
            debugMode,
            tether,
            isStereo
          );
        }
      } else if (useRemote) {
        // VR SHINECON / Bluetooth Remote Joystick & Trigger Mode (Synced Left + Right Eyes)
        const targets = collectSpatialTargets(
          w,
          h,
          isStereo ? leftEyeCamera : camera
        );
        const rawX = remote.x * w;
        const rawY = remote.y * h;

        let bestTarget: SpatialTargetCandidate | null = null;
        if (!aux.activeGrabId) {
          let bestDirect: SpatialTargetCandidate | null = null;
          let bestDirectDist = Infinity;
          let bestHalo: SpatialTargetCandidate | null = null;
          let bestHaloScore = Infinity;

          for (const c of targets) {
            const dxBox = Math.max(c.minX - rawX, 0, rawX - c.maxX);
            const dyBox = Math.max(c.minY - rawY, 0, rawY - c.maxY);
            const edgeDist = Math.hypot(dxBox, dyBox);
            const centerDist = Math.hypot(
              rawX - c.screenCenterX,
              rawY - c.screenCenterY
            );

            if (edgeDist === 0) {
              if (centerDist < bestDirectDist) {
                bestDirectDist = centerDist;
                bestDirect = c;
              }
              continue;
            }
            const magnetRadius = c.kind === 'grab-bar' ? 28 : 18;
            if (edgeDist > magnetRadius) continue;
            const score = edgeDist * 2.2 + centerDist * 0.15;
            if (score < bestHaloScore) {
              bestHaloScore = score;
              bestHalo = c;
            }
          }
          bestTarget = bestDirect ?? bestHalo;
        }

        const cursorX = bestTarget
          ? rawX + (bestTarget.screenCenterX - rawX) * 0.4
          : rawX;
        const cursorY = bestTarget
          ? rawY + (bestTarget.screenCenterY - rawY) * 0.4
          : rawY;

        // Highlight targeted control
        const targetEl = aux.activeGrabId ? null : (bestTarget?.el ?? null);
        if (prevHoveredElRef.current !== targetEl) {
          clearHoveredElement();
          if (targetEl) {
            targetEl.setAttribute('data-hand-hover', 'true');
            prevHoveredElRef.current = targetEl;
          }
        }
        const hoveredWin = bestTarget?.windowId ?? null;
        if (prevHoveredWinRef.current !== hoveredWin) {
          prevHoveredWinRef.current = hoveredWin;
          setHoveredWindowId(hoveredWin);
        }

        // Primary trigger press -> Click interactive button OR grab middle-bottom Move bar
        if (remote.primaryJustPressed && bestTarget) {
          if (bestTarget.kind === 'grab-bar' && bestTarget.windowId) {
            aux.activeGrabId = bestTarget.windowId;
            aux.lastDragScreen = { x: cursorX, y: cursorY };
            setGrabbedWindowId(bestTarget.windowId);
            callbacksRef.current.onFocusWindow(bestTarget.windowId);
            navigator.vibrate?.(12);
          } else if (bestTarget.el) {
            if (bestTarget.el.tagName === 'INPUT') {
              bestTarget.el.focus();
            } else {
              bestTarget.el.click();
            }
            navigator.vibrate?.(12);
          }
        }

        // Hold primary trigger + steer joystick to move 3D window
        if (remote.isPrimaryDown && aux.activeGrabId && aux.lastDragScreen) {
          const dx = THREE.MathUtils.clamp(
            (cursorX - aux.lastDragScreen.x) / w,
            -0.09,
            0.09
          );
          const dy = THREE.MathUtils.clamp(
            (cursorY - aux.lastDragScreen.y) / h,
            -0.09,
            0.09
          );
          aux.lastDragScreen = { x: cursorX, y: cursorY };

          const win = windowsRef.current.find(
            (item) => item.id === aux.activeGrabId
          );
          if (win) {
            const depth =
              win.positioningMode === 'follow-me'
                ? Math.abs(win.followOffset.z)
                : Math.max(
                    WINDOW_CONSTRAINTS.minDepth,
                    new THREE.Vector3(
                      win.position.x,
                      win.position.y,
                      win.position.z
                    ).distanceTo(camera.position)
                  );
            const visibleH =
              2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
            const visibleW = visibleH * camera.aspect;

            if (win.positioningMode === 'follow-me') {
              const nextOffset = clampFollowOffset(
                {
                  x: win.followOffset.x + dx * visibleW,
                  y: win.followOffset.y - dy * visibleH,
                  z: win.followOffset.z,
                },
                win
              );
              callbacksRef.current.onUpdateWindow(win.id, {
                followOffset: nextOffset,
              });
            } else {
              const moveRight = new THREE.Vector3();
              const moveUp = new THREE.Vector3();
              camera.getWorldDirection(forwardVec);
              moveRight.crossVectors(forwardVec, camera.up).normalize();
              moveUp.crossVectors(moveRight, forwardVec).normalize();

              const nextPos = new THREE.Vector3(
                win.position.x,
                win.position.y,
                win.position.z
              )
                .addScaledVector(moveRight, dx * visibleW)
                .addScaledVector(moveUp, -dy * visibleH);

              nextPos.x = THREE.MathUtils.clamp(nextPos.x, -4, 4);
              nextPos.y = THREE.MathUtils.clamp(nextPos.y, -1.8, 1.8);
              nextPos.z = THREE.MathUtils.clamp(nextPos.z, -4.5, -1.5);

              callbacksRef.current.onUpdateWindow(win.id, {
                position: { x: nextPos.x, y: nextPos.y, z: nextPos.z },
              });
            }
          }
        } else if (!remote.isPrimaryDown && aux.activeGrabId) {
          aux.activeGrabId = null;
          aux.lastDragScreen = null;
          setGrabbedWindowId(null);
        }

        // Update Left + Right Eye Spatial Cursors
        const pinchOffset = remote.isPrimaryDown ? '0' : '87.96';
        const isInteractive = Boolean(bestTarget);
        const cursorEl = cursorElRef.current;
        if (cursorEl) {
          cursorEl.style.display = 'flex';
          cursorEl.style.transform = `translate3d(${cursorX}px, ${cursorY}px, 0)`;
          cursorEl.classList.toggle('is-pinching', remote.isPrimaryDown);
          cursorEl.classList.toggle('is-interactive', isInteractive);
        }
        if (cursorRingRef.current) {
          cursorRingRef.current.style.strokeDashoffset = pinchOffset;
        }
        if (dwellRingRef.current) {
          dwellRingRef.current.style.strokeDashoffset = '116.24';
        }

        const rightCursorEl = rightCursorElRef.current;
        if (rightCursorEl) {
          if (isStereo) {
            rightCursorEl.style.display = 'flex';
            rightCursorEl.style.transform = `translate3d(${w + cursorX}px, ${cursorY}px, 0)`;
            rightCursorEl.classList.toggle('is-pinching', remote.isPrimaryDown);
            rightCursorEl.classList.toggle('is-interactive', isInteractive);
            if (rightCursorRingRef.current) {
              rightCursorRingRef.current.style.strokeDashoffset = pinchOffset;
            }
            if (rightDwellRingRef.current) {
              rightDwellRingRef.current.style.strokeDashoffset = '116.24';
            }
          } else {
            rightCursorEl.style.display = 'none';
          }
        }

        if (handCanvas) {
          handOcclusionRef.current.render(
            handCanvas,
            hands.length > 0 ? videoElRef.current : null,
            hands,
            isMirroredRef.current,
            debugMode,
            undefined,
            isStereo
          );
        }

        reportGesture(
          aux.activeGrabId
            ? 'Remote · Moving Window'
            : bestTarget
              ? `Remote · ${bestTarget.label}`
              : null
        );
      } else {
        if (handCanvas) {
          handOcclusionRef.current.render(
            handCanvas,
            null,
            [],
            isMirroredRef.current,
            false,
            undefined,
            isStereo
          );
        }
        intentEngineRef.current.reset();
        if (cursorElRef.current) {
          cursorElRef.current.style.display = 'none';
        }
        if (rightCursorElRef.current) {
          rightCursorElRef.current.style.display = 'none';
        }
        clearHoveredElement();
        if (prevHoveredWinRef.current !== null) {
          prevHoveredWinRef.current = null;
          setHoveredWindowId(null);
        }
        if (aux.activeGrabId) {
          aux.activeGrabId = null;
          aux.lastDragScreen = null;
          setGrabbedWindowId(null);
        }
        reportGesture(null);
      }

      if (isStereo) {
        webglRenderer.setScissorTest(true);
        webglRenderer.setScissor(0, 0, w, h);
        webglRenderer.setViewport(0, 0, w, h);
        webglRenderer.render(webglScene, leftEyeCamera);

        webglRenderer.setScissor(w, 0, fullW - w, h);
        webglRenderer.setViewport(w, 0, fullW - w, h);
        webglRenderer.render(webglScene, rightEyeCamera);

        cssRenderer.render(cssScene, leftEyeCamera);
        cssRendererRight.render(cssSceneRight, rightEyeCamera);
      } else {
        webglRenderer.render(webglScene, camera);
        cssRenderer.render(cssScene, camera);
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      remoteCtrl.detach();
      clearHoveredElement();
      window.removeEventListener('resize', handleResize);
      webglRenderer.dispose();
      webglHost.removeChild(webglRenderer.domElement);
      css3dHost.removeChild(cssRenderer.domElement);
      css3dRightHost.removeChild(cssRendererRight.domElement);
    };
  }, [handFrameRef, videoElRef, clampFollowOffset]);

  // Synchronize CSS3DObject nodes with `windows` prop (for both Mono/Left & Right Stereo scenes)
  useEffect(() => {
    const cssScene = cssSceneRef.current;
    const cssSceneRight = cssSceneRightRef.current;
    if (!cssScene || !cssSceneRight) return;

    const syncSceneMap = (
      scene: THREE.Scene,
      map: Map<string, { obj: CSS3DObject; el: HTMLDivElement }>,
      setTargets: React.Dispatch<React.SetStateAction<Record<string, HTMLDivElement>>>
    ) => {
      const activeIds = new Set(windows.map((w) => w.id));
      let changed = false;

      for (const [id, entry] of map.entries()) {
        if (!activeIds.has(id)) {
          scene.remove(entry.obj);
          map.delete(id);
          changed = true;
        }
      }

      for (const win of windows) {
        if (!map.has(win.id)) {
          const el = document.createElement('div');
          el.style.pointerEvents = 'auto';
          const obj = new CSS3DObject(el);
          obj.position.set(win.position.x, win.position.y, win.position.z);
          obj.rotation.set(win.rotation.x, win.rotation.y, win.rotation.z);
          const s = CSS3D_BASE_SCALE * win.scale;
          obj.scale.set(s, s, s);
          scene.add(obj);
          map.set(win.id, { obj, el });
          changed = true;
        }
      }

      if (changed) {
        const nextTargets: Record<string, HTMLDivElement> = {};
        for (const [id, entry] of map.entries()) {
          nextTargets[id] = entry.el;
        }
        setTargets(nextTargets);
      }
    };

    syncSceneMap(cssScene, windowObjectsRef.current, setPortalTargets);
    syncSceneMap(cssSceneRight, rightWindowObjectsRef.current, setRightPortalTargets);
  }, [windows]);

  // Touch / Mouse fallback handlers
  const handleBackgroundPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.nova-glass-window')) return;
    pointerDragRef.current = {
      mode: 'look',
      lastX: e.clientX,
      lastY: e.clientY,
    };
  };

  const handleWindowPointerMoveStart = useCallback(
    (id: string, e: React.PointerEvent) => {
      e.stopPropagation();
      onFocusWindow(id);
      pointerDragRef.current = {
        mode: 'move-window',
        windowId: id,
        lastX: e.clientX,
        lastY: e.clientY,
      };
    },
    [onFocusWindow]
  );

  const handleWindowPointerResizeStart = useCallback(
    (id: string, e: React.PointerEvent) => {
      e.stopPropagation();
      const win = windowsRef.current.find((w) => w.id === id);
      if (!win) return;
      onFocusWindow(id);
      pointerDragRef.current = {
        mode: 'resize-window',
        windowId: id,
        startX: e.clientX,
        startY: e.clientY,
        startWidth: win.width,
        startHeight: win.height,
      };
    },
    [onFocusWindow]
  );

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = pointerDragRef.current;
      if (!drag) return;

      if (drag.mode === 'look') {
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        touchLookRef.current.targetYaw += dx * 0.0032;
        touchLookRef.current.targetPitch = THREE.MathUtils.clamp(
          touchLookRef.current.targetPitch + dy * 0.0025,
          -0.8,
          0.8
        );
      } else if (drag.mode === 'move-window') {
        const dx = (e.clientX - drag.lastX) / window.innerWidth;
        const dy = (e.clientY - drag.lastY) / window.innerHeight;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;

        const win = windowsRef.current.find((w) => w.id === drag.windowId);
        const cam = cameraRef.current;
        if (!win || !cam) return;

        const depth =
          win.positioningMode === 'follow-me'
            ? Math.abs(win.followOffset.z)
            : Math.max(
                WINDOW_CONSTRAINTS.minDepth,
                new THREE.Vector3(
                  win.position.x,
                  win.position.y,
                  win.position.z
                ).distanceTo(cam.position)
              );
        const visibleH =
          2 * depth * Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5));
        const visibleW = visibleH * cam.aspect;

        if (win.positioningMode === 'follow-me') {
          const nextOffset = clampFollowOffset(
            {
              x: win.followOffset.x + dx * visibleW,
              y: win.followOffset.y - dy * visibleH,
              z: win.followOffset.z,
            },
            win
          );
          callbacksRef.current.onUpdateWindow(win.id, {
            followOffset: nextOffset,
          });
        } else {
          const fwd = new THREE.Vector3();
          const right = new THREE.Vector3();
          const up = new THREE.Vector3();
          cam.getWorldDirection(fwd);
          right.crossVectors(fwd, cam.up).normalize();
          up.crossVectors(right, fwd).normalize();

          const nextPos = new THREE.Vector3(
            win.position.x,
            win.position.y,
            win.position.z
          )
            .addScaledVector(right, dx * visibleW)
            .addScaledVector(up, -dy * visibleH);

          nextPos.x = THREE.MathUtils.clamp(nextPos.x, -4, 4);
          nextPos.y = THREE.MathUtils.clamp(nextPos.y, -1.8, 1.8);
          nextPos.z = THREE.MathUtils.clamp(nextPos.z, -4.5, -1.5);

          callbacksRef.current.onUpdateWindow(win.id, {
            position: { x: nextPos.x, y: nextPos.y, z: nextPos.z },
          });
        }
      } else if (drag.mode === 'resize-window') {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        const maxW = Math.min(
          WINDOW_CONSTRAINTS.maxWidth,
          Math.max(WINDOW_CONSTRAINTS.minWidth, window.innerWidth - 28)
        );
        const maxH = Math.min(
          WINDOW_CONSTRAINTS.maxHeight,
          Math.max(WINDOW_CONSTRAINTS.minHeight, window.innerHeight - 180)
        );
        callbacksRef.current.onUpdateWindow(drag.windowId, {
          width: THREE.MathUtils.clamp(
            drag.startWidth + dx,
            WINDOW_CONSTRAINTS.minWidth,
            maxW
          ),
          height: THREE.MathUtils.clamp(
            drag.startHeight + dy,
            WINDOW_CONSTRAINTS.minHeight,
            maxH
          ),
        });
      }
    };

    const onPointerUp = () => {
      pointerDragRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [clampFollowOffset]);

  return (
    <div
      ref={containerRef}
      className={`nova-spatial-viewport ${stereoMode ? 'is-stereo' : ''}`}
      onPointerDown={handleBackgroundPointerDown}
    >
      <div ref={webglHostRef} className="nova-webgl-host" />
      <div
        ref={css3dHostRef}
        className={`nova-css3d-host ${stereoMode ? 'is-left-eye' : ''}`}
      />
      <div
        ref={css3dRightHostRef}
        className={`nova-css3d-host is-right-eye ${stereoMode ? '' : 'is-stereo-hidden'}`}
      />
      {stereoMode && <div className="nova-stereo-divider" aria-hidden="true" />}

      {/* Left / Mono Eye Window Portals */}
      {windows.map((win) => {
        const targetEl = portalTargets[win.id];
        if (!targetEl) return null;
        return createPortal(
          <SpatialWindowFrame
            win={win}
            isFocused={focusedWindowId === win.id}
            isHandHovered={hoveredWindowId === win.id}
            isHandGrabbed={grabbedWindowId === win.id}
            isHandResizing={resizingWindowId === win.id}
            stereoMode={stereoMode}
            onFocus={onFocusWindow}
            onClose={onCloseWindow}
            onToggleMode={handleToggleWindowModeSeamless}
            onPointerMoveStart={handleWindowPointerMoveStart}
            onPointerResizeStart={handleWindowPointerResizeStart}
            onAppStateChange={(id, appState) => onUpdateWindow(id, { appState })}
          />,
          targetEl,
          win.id
        );
      })}

      {/* Right Eye Window Portals (rendered only when VR Stereo Split-Screen is active) */}
      {stereoMode &&
        windows.map((win) => {
          const targetEl = rightPortalTargets[win.id];
          if (!targetEl) return null;
          return createPortal(
            <SpatialWindowFrame
              win={win}
              isFocused={focusedWindowId === win.id}
              isHandHovered={hoveredWindowId === win.id}
              isHandGrabbed={grabbedWindowId === win.id}
              isHandResizing={resizingWindowId === win.id}
              onFocus={onFocusWindow}
              onClose={onCloseWindow}
              onToggleMode={handleToggleWindowModeSeamless}
              onPointerMoveStart={handleWindowPointerMoveStart}
              onPointerResizeStart={handleWindowPointerResizeStart}
              onAppStateChange={(id, appState) => onUpdateWindow(id, { appState })}
            />,
            targetEl,
            `${win.id}-right`
          );
        })}

      {/* Top-Layer Real-Hand Occlusion Canvas (renders real camera hand ON TOP OF windows!) */}
      {createPortal(
        <canvas
          ref={handCanvasRef}
          className="nova-hand-occlusion-canvas"
          aria-hidden="true"
        />,
        document.body
      )}

      {/* Left / Mono Spatial Hand Cursor Reticle */}
      {createPortal(
        <div
          ref={cursorElRef}
          className="nova-spatial-cursor"
          style={{ display: 'none' }}
        >
          <svg className="nova-pinch-ring" viewBox="0 0 44 44">
            <circle
              ref={dwellRingRef}
              className="nova-dwell-ring-fill"
              cx="22"
              cy="22"
              r="18.5"
              strokeDasharray="116.24"
              strokeDashoffset="116.24"
            />
            <circle className="nova-pinch-ring-bg" cx="22" cy="22" r="14" />
            <circle
              ref={cursorRingRef}
              className="nova-pinch-ring-fill"
              cx="22"
              cy="22"
              r="14"
              strokeDasharray="87.96"
              strokeDashoffset="87.96"
            />
          </svg>
          <div className="nova-cursor-core" />
        </div>,
        document.body
      )}

      {/* Right Eye Spatial Hand Cursor Reticle (Stereo VR Mode) */}
      {createPortal(
        <div
          ref={rightCursorElRef}
          className="nova-spatial-cursor"
          style={{ display: 'none' }}
        >
          <svg className="nova-pinch-ring" viewBox="0 0 44 44">
            <circle
              ref={rightDwellRingRef}
              className="nova-dwell-ring-fill"
              cx="22"
              cy="22"
              r="18.5"
              strokeDasharray="116.24"
              strokeDashoffset="116.24"
            />
            <circle className="nova-pinch-ring-bg" cx="22" cy="22" r="14" />
            <circle
              ref={rightCursorRingRef}
              className="nova-pinch-ring-fill"
              cx="22"
              cy="22"
              r="14"
              strokeDasharray="87.96"
              strokeDashoffset="87.96"
            />
          </svg>
          <div className="nova-cursor-core" />
        </div>,
        document.body
      )}
    </div>
  );
};
