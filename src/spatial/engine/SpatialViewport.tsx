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
  type SpatialAICommand,
  type SpatialWindowState,
  type TrackingQuality,
} from '../xr/types';
import { SpatialWindowFrame } from '../windows/SpatialWindowFrame';

// Standard MediaPipe 21-landmark bone connections
const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const CSS3D_BASE_SCALE = 0.003;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const ZEE = new THREE.Vector3(0, 0, 1);
const Q_SCREEN_ADJUST = new THREE.Quaternion(
  -Math.sqrt(0.5),
  0,
  0,
  Math.sqrt(0.5)
);

/**
 * Standard W3C DeviceOrientation -> Three.js world-space camera quaternion
 * where World +Y is strictly aligned to physical gravity (up).
 */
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

/**
 * Computes a yaw-only quaternion around World +Y that centers the initial heading
 * forward along -Z WITHOUT tilting the gravity axis (eliminates diagonal roll).
 */
function computeYawZeroQuaternion(q: THREE.Quaternion): THREE.Quaternion {
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  const yaw = Math.atan2(-fwd.x, -fwd.z);
  return new THREE.Quaternion().setFromAxisAngle(WORLD_UP, -yaw);
}

interface SpatialViewportProps {
  windows: SpatialWindowState[];
  focusedWindowId: string | null;
  handFrameRef: React.MutableRefObject<HandTrackingFrame | null>;
  gyroEnabled: boolean;
  showHandDebug: boolean;
  recenterSignal: number;
  onFocusWindow: (id: string) => void;
  onCloseWindow: (id: string) => void;
  onUpdateWindow: (id: string, patch: Partial<SpatialWindowState>) => void;
  onToggleLauncher: () => void;
  onTrackingQualityChange: (quality: TrackingQuality) => void;
  onActiveGestureChange: (label: string | null) => void;
  onNotify: (msg: string) => void;
  onAICommand: (cmd: SpatialAICommand) => void;
}

interface HandMeshGroup {
  group: THREE.Group;
  joints: THREE.Mesh[];
  bones: THREE.LineSegments;
  bonePositions: Float32Array;
}

export const SpatialViewport: React.FC<SpatialViewportProps> = ({
  windows,
  focusedWindowId,
  handFrameRef,
  gyroEnabled,
  showHandDebug,
  recenterSignal,
  onFocusWindow,
  onCloseWindow,
  onUpdateWindow,
  onToggleLauncher,
  onTrackingQualityChange,
  onActiveGestureChange,
  onNotify,
  onAICommand,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const webglHostRef = useRef<HTMLDivElement | null>(null);
  const css3dHostRef = useRef<HTMLDivElement | null>(null);

  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const cssSceneRef = useRef<THREE.Scene | null>(null);
  const windowObjectsRef = useRef<
    Map<string, { obj: CSS3DObject; el: HTMLDivElement }>
  >(new Map());

  const [portalTargets, setPortalTargets] = useState<
    Record<string, HTMLDivElement>
  >({});

  const [hoveredWindowId, setHoveredWindowId] = useState<string | null>(null);
  const [grabbedWindowId, setGrabbedWindowId] = useState<string | null>(null);
  const [resizingWindowId, setResizingWindowId] = useState<string | null>(null);

  const cursorElRef = useRef<HTMLDivElement | null>(null);
  const cursorRingRef = useRef<SVGCircleElement | null>(null);
  const prevHoveredRef = useRef<string | null>(null);
  const prevHoveredBtnRef = useRef<HTMLElement | null>(null);
  const prevGestureLabelRef = useRef<string | null>(null);

  // Camera orientation refs: gravity-aligned 3DoF IMU + touch look fallback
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
    onTrackingQualityChange,
    onActiveGestureChange,
    onNotify,
  });
  callbacksRef.current = {
    onFocusWindow,
    onCloseWindow,
    onUpdateWindow,
    onToggleLauncher,
    onTrackingQualityChange,
    onActiveGestureChange,
    onNotify,
  };

  // Vision Pro-style Pinch Tap vs Pinch Drag state machine
  const gestureStateRef = useRef<{
    isPinchDown: boolean;
    pinchStartMs: number;
    pinchStartScreen: { x: number; y: number };
    pendingClickEl: HTMLElement | null;
    pendingGrabWinId: string | null;
    grabbedId: string | null;
    dragStarted: boolean;
    lastPinchScreen: { x: number; y: number } | null;
    twoHandStartDist: number | null;
    twoHandStartScale: number | null;
    twoHandTargetId: string | null;
    openPalmStartMs: number | null;
    lastLauncherToggleMs: number;
    transientLabelUntilMs: number;
    transientLabel: string | null;
  }>({
    isPinchDown: false,
    pinchStartMs: 0,
    pinchStartScreen: { x: 0, y: 0 },
    pendingClickEl: null,
    pendingGrabWinId: null,
    grabbedId: null,
    dragStarted: false,
    lastPinchScreen: null,
    twoHandStartDist: null,
    twoHandStartScale: null,
    twoHandTargetId: null,
    openPalmStartMs: null,
    lastLauncherToggleMs: 0,
    transientLabelUntilMs: 0,
    transientLabel: null,
  });

  // Pointer drag state (touch/mouse fallback)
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

  // Clamp Follow-Me offset inside visible camera frustum with safe top/bottom HUD margins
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

  // Place room-anchored windows cleanly in front of current camera gaze (upright to gravity)
  const placeAnchoredWindowsInFront = useCallback(() => {
    const cam = cameraRef.current;
    if (!cam) return;
    cam.updateMatrixWorld();

    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);

    // Horizontal facing yaw so windows stand upright against gravity
    const facingYaw = Math.atan2(-fwd.x, -fwd.z);
    const right = new THREE.Vector3()
      .crossVectors(fwd, WORLD_UP)
      .normalize();

    const anchored = windowsRef.current.filter(
      (w) => w.positioningMode === 'room-anchored'
    );
    const isMobile = window.innerWidth < 640;

    anchored.forEach((win, i) => {
      const depth = isMobile
        ? WINDOW_CONSTRAINTS.defaultDepthMobile
        : WINDOW_CONSTRAINTS.defaultDepthDesktop;
      const spread =
        anchored.length === 1 ? 0 : (i - (anchored.length - 1) / 2) * (isMobile ? 0.14 : 1.05);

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

  // Seamless Anchored <-> Follow-Me mode toggle preserving exact 3D position, scale & content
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

  // Recenter room on demand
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
        // Align initial anchored windows to user's comfortable starting phone tilt once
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

  // Persistent Three.js WebGL + CSS3D render loop
  useEffect(() => {
    const webglHost = webglHostRef.current;
    const css3dHost = css3dHostRef.current;
    if (!webglHost || !css3dHost) return;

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

    const webglScene = new THREE.Scene();
    const cssScene = new THREE.Scene();
    cssSceneRef.current = cssScene;

    const webglRenderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    webglRenderer.setSize(width, height);
    webglRenderer.setClearColor(0x000000, 0);
    webglHost.appendChild(webglRenderer.domElement);

    const cssRenderer = new CSS3DRenderer();
    cssRenderer.setSize(width, height);
    cssRenderer.domElement.style.position = 'absolute';
    cssRenderer.domElement.style.inset = '0';
    cssRenderer.domElement.style.pointerEvents = 'none';
    const camEl = cssRenderer.domElement.firstElementChild as HTMLElement | null;
    if (camEl) {
      camEl.style.pointerEvents = 'none';
    }
    css3dHost.appendChild(cssRenderer.domElement);

    // Subtle world-anchored floor ring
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

    const createHandGroup = (): HandMeshGroup => {
      const group = new THREE.Group();
      group.visible = false;

      const jointGeo = new THREE.SphereGeometry(0.0055, 8, 8);
      const joints: THREE.Mesh[] = [];
      for (let i = 0; i < 21; i++) {
        const isTip = i === 4 || i === 8;
        const mat = new THREE.MeshBasicMaterial({
          color: isTip ? 0x38bdf8 : 0xe0f2fe,
          transparent: true,
          opacity: isTip ? 0.94 : 0.72,
        });
        const mesh = new THREE.Mesh(jointGeo, mat);
        if (isTip) mesh.scale.setScalar(1.35);
        joints.push(mesh);
        group.add(mesh);
      }

      const bonePositions = new Float32Array(HAND_CONNECTIONS.length * 2 * 3);
      const boneGeo = new THREE.BufferGeometry();
      boneGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(bonePositions, 3)
      );
      const boneMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.5,
      });
      const bones = new THREE.LineSegments(boneGeo, boneMat);
      group.add(bones);

      webglScene.add(group);
      return { group, joints, bones, bonePositions };
    };

    const handGroups = [createHandGroup(), createHandGroup()];

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
      camera.fov = camera.aspect < 0.75 ? 64 : 54;
      camera.updateProjectionMatrix();
      webglRenderer.setSize(w, h);
      cssRenderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();
    const upVec = new THREE.Vector3();
    const targetPos = new THREE.Vector3();
    const targetQuat = new THREE.Quaternion();
    const touchEuler = new THREE.Euler(0, 0, 0, 'YXZ');

    const reportGesture = (label: string | null) => {
      if (prevGestureLabelRef.current !== label) {
        prevGestureLabelRef.current = label;
        callbacksRef.current.onActiveGestureChange(label);
      }
    };

    const clearHoveredButton = () => {
      if (prevHoveredBtnRef.current) {
        prevHoveredBtnRef.current.removeAttribute('data-hand-hover');
        prevHoveredBtnRef.current = null;
      }
    };

    /**
     * Accurate iOS-Safari-safe bounding-rect hit-tester for interactive buttons/links/inputs.
     * Avoids buggy `elementsFromPoint` behavior over Three.js `CSS3DRenderer` `matrix3d` elements.
     */
    const findInteractiveAtPoint = (sx: number, sy: number): HTMLElement | null => {
      const sheetOpen = Boolean(document.querySelector('.nova-search-sheet'));
      const selector = sheetOpen
        ? '.nova-search-sheet button, .nova-search-sheet input'
        : '.nova-launcher-dock button, .nova-status-bar button, .nova-glass-window button, .nova-glass-window a, .nova-glass-window input';
      const candidates = document.querySelectorAll<HTMLElement>(selector);
      let best: HTMLElement | null = null;
      let bestArea = Infinity;
      const pad = sheetOpen ? 4 : 6;

      for (const el of candidates) {
        if ((el as HTMLButtonElement).disabled) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (
          sx >= rect.left - pad &&
          sx <= rect.right + pad &&
          sy >= rect.top - pad &&
          sy <= rect.bottom + pad
        ) {
          const area = rect.width * rect.height;
          if (area < bestArea) {
            bestArea = area;
            best = el;
          }
        }
      }
      return best;
    };

    const findGrabBarAtPoint = (
      sx: number,
      sy: number
    ): { el: HTMLElement; windowId: string } | null => {
      if (document.querySelector('.nova-search-sheet')) return null;
      const grabEls = document.querySelectorAll<HTMLElement>('[data-grab-window-id]');
      const padX = 18;
      const padY = 18;
      for (const el of grabEls) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (
          sx >= rect.left - padX &&
          sx <= rect.right + padX &&
          sy >= rect.top - padY &&
          sy <= rect.bottom + padY
        ) {
          const windowId = el.dataset.grabWindowId;
          if (windowId) return { el, windowId };
        }
      }
      return null;
    };

    const findWindowNearPoint = (
      sx: number,
      sy: number,
      margin = 54
    ): string | null => {
      const winEls = document.querySelectorAll<HTMLElement>('[data-window-id]');
      let bestId: string | null = null;
      let bestDist = Infinity;

      for (const el of winEls) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (
          sx >= rect.left - margin &&
          sx <= rect.right + margin &&
          sy >= rect.top - margin &&
          sy <= rect.bottom + margin
        ) {
          const cx = (rect.left + rect.right) * 0.5;
          const cy = (rect.top + rect.bottom) * 0.5;
          const d = Math.hypot(sx - cx, sy - cy);
          if (d < bestDist) {
            bestDist = d;
            bestId = el.dataset.windowId ?? null;
          }
        }
      }
      return bestId;
    };

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);

      // 1. Update camera orientation: gravity-aligned 3DoF IMU OR touch fallback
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

      // 2. Position windows strictly according to mode
      camera.getWorldDirection(forwardVec);
      rightVec.crossVectors(forwardVec, camera.up).normalize();
      upVec.crossVectors(rightVec, forwardVec).normalize();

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
          // Room-anchored: strictly fixed in world space independent of camera motion
          obj.position.set(win.position.x, win.position.y, win.position.z);
          obj.rotation.set(win.rotation.x, win.rotation.y, win.rotation.z);
        }

        const clampedScale = THREE.MathUtils.clamp(
          win.scale,
          WINDOW_CONSTRAINTS.minScale,
          WINDOW_CONSTRAINTS.maxScale
        );
        const s = CSS3D_BASE_SCALE * clampedScale;
        obj.scale.set(s, s, s);
      }

      // 3. Hand tracking visualization + Vision Pro-style Tap / Bottom-Bar-Only Move
      const handFrame = handFrameRef.current;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const debugMode = showHandDebugRef.current;
      const now = performance.now();

      const hands = handFrame?.hands ?? [];

      if (hands.length > 0) {
        for (let hi = 0; hi < 2; hi++) {
          const hg = handGroups[hi];
          const hand = hands[hi];
          if (!hand) {
            hg.group.visible = false;
            continue;
          }
          hg.group.visible = true;
          hg.group.position.copy(camera.position);
          hg.group.quaternion.copy(camera.quaternion);

          const depth = -1.05;
          const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
          const halfH = Math.abs(depth) * tanHalfFov;
          const halfW = halfH * camera.aspect;

          hg.bones.visible = debugMode;

          for (let li = 0; li < 21; li++) {
            const lm = hand.landmarks[li];
            const x3 = (lm.x - 0.5) * 2 * halfW;
            const y3 = -(lm.y - 0.5) * 2 * halfH;
            const z3 = depth - lm.z * 0.35;
            hg.joints[li].position.set(x3, y3, z3);

            const isTip = li === 4 || li === 8;
            hg.joints[li].visible = debugMode || isTip;

            if (isTip) {
              const mat = hg.joints[li].material as THREE.MeshBasicMaterial;
              mat.color.setHex(hand.isPinching ? 0x22d3ee : 0x38bdf8);
              hg.joints[li].scale.setScalar(
                hand.isPinching ? 1.7 : 1.15 + hand.pinchStrength * 0.45
              );
            }
          }

          if (debugMode) {
            let ptr = 0;
            for (const [a, b] of HAND_CONNECTIONS) {
              const pa = hg.joints[a].position;
              const pb = hg.joints[b].position;
              hg.bonePositions[ptr++] = pa.x;
              hg.bonePositions[ptr++] = pa.y;
              hg.bonePositions[ptr++] = pa.z;
              hg.bonePositions[ptr++] = pb.x;
              hg.bonePositions[ptr++] = pb.y;
              hg.bonePositions[ptr++] = pb.z;
            }
            hg.bones.geometry.attributes.position.needsUpdate = true;
          }
        }

        const primary = hands[0];
        const sx = primary.pointer.x * w;
        const sy = primary.pointer.y * h;
        const stableX = primary.stablePointer.x * w;
        const stableY = primary.stablePointer.y * h;
        const gs = gestureStateRef.current;

        // Check bottom-middle grab bar FIRST (exclusive window move zone), then interactive controls
        const hoveredGrab = gs.dragStarted ? null : findGrabBarAtPoint(sx, sy);
        const hoveredBtn =
          gs.dragStarted || hoveredGrab ? null : findInteractiveAtPoint(sx, sy);
        const hoverVisualEl = hoveredGrab?.el ?? hoveredBtn;

        if (prevHoveredBtnRef.current !== hoverVisualEl) {
          clearHoveredButton();
          if (hoverVisualEl) {
            hoverVisualEl.setAttribute('data-hand-hover', 'true');
            prevHoveredBtnRef.current = hoverVisualEl;
          }
        }

        const nearWinId = findWindowNearPoint(sx, sy, 44);
        if (prevHoveredRef.current !== nearWinId) {
          prevHoveredRef.current = nearWinId;
          setHoveredWindowId(nearWinId);
        }

        // A. Open palm -> toggle launcher (deliberate 1s hold)
        if (primary.gesture === 'open-palm' && hands.length === 1) {
          if (!gs.openPalmStartMs) {
            gs.openPalmStartMs = now;
          } else if (
            now - gs.openPalmStartMs > 1000 &&
            now - gs.lastLauncherToggleMs > 2200
          ) {
            gs.lastLauncherToggleMs = now;
            gs.openPalmStartMs = null;
            navigator.vibrate?.(12);
            callbacksRef.current.onToggleLauncher();
          }
        } else {
          gs.openPalmStartMs = null;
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
            gs.twoHandTargetId ??
            nearWinId ??
            focusedRef.current ??
            windowsRef.current[0]?.id ??
            null;
          if (targetId) {
            const win = windowsRef.current.find((item) => item.id === targetId);
            if (win) {
              if (gs.twoHandStartDist === null) {
                gs.twoHandStartDist = handFrame.twoHandPinchDistance;
                gs.twoHandStartScale = win.scale;
                gs.twoHandTargetId = targetId;
                setResizingWindowId(targetId);
                navigator.vibrate?.(10);
              } else if (
                gs.twoHandStartScale !== null &&
                gs.twoHandStartDist > 0.05
              ) {
                const ratio =
                  handFrame.twoHandPinchDistance / gs.twoHandStartDist;
                const nextScale = THREE.MathUtils.clamp(
                  gs.twoHandStartScale * ratio,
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
          gs.isPinchDown = false;
          gs.grabbedId = null;
          gs.dragStarted = false;
          gs.lastPinchScreen = null;
          setGrabbedWindowId(null);
        } else {
          if (gs.twoHandTargetId) {
            setResizingWindowId(null);
          }
          gs.twoHandStartDist = null;
          gs.twoHandStartScale = null;
          gs.twoHandTargetId = null;

          // C. Single-hand Pinch: Move ONLY via bottom-middle grab bar; otherwise Tap buttons/search!
          if (primary.isPinching) {
            if (!gs.isPinchDown) {
              gs.isPinchDown = true;
              gs.pinchStartMs = now;
              gs.pinchStartScreen = { x: sx, y: sy };
              gs.dragStarted = false;
              gs.grabbedId = null;
              gs.lastPinchScreen = { x: sx, y: sy };

              const grabTarget =
                findGrabBarAtPoint(stableX, stableY) ?? hoveredGrab;
              if (grabTarget) {
                // Caught the bottom-middle bar -> immediately lock for 1:1 3D moving!
                gs.pendingGrabWinId = grabTarget.windowId;
                gs.pendingClickEl = null;
                gs.dragStarted = true;
                gs.grabbedId = grabTarget.windowId;
                setGrabbedWindowId(grabTarget.windowId);
                callbacksRef.current.onFocusWindow(grabTarget.windowId);
                navigator.vibrate?.(12);
              } else {
                // Anywhere else -> NEVER move the window; prepare clean button/search click!
                gs.pendingGrabWinId = null;
                gs.pendingClickEl =
                  findInteractiveAtPoint(stableX, stableY) ?? hoveredBtn;
                navigator.vibrate?.(8);
              }
            } else if (gs.dragStarted && gs.grabbedId && gs.lastPinchScreen) {
              const rawDx = (sx - gs.lastPinchScreen.x) / w;
              const rawDy = (sy - gs.lastPinchScreen.y) / h;
              const dx = THREE.MathUtils.clamp(rawDx, -0.09, 0.09);
              const dy = THREE.MathUtils.clamp(rawDy, -0.09, 0.09);
              gs.lastPinchScreen = { x: sx, y: sy };

              const win = windowsRef.current.find(
                (item) => item.id === gs.grabbedId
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
              reportGesture('Bottom Bar · Moving');
            } else {
              reportGesture(
                gs.pendingClickEl ? 'Release Pinch to Click' : 'Pinch'
              );
            }
          } else {
            // Falling edge: fire button/search click cleanly on release
            if (gs.isPinchDown) {
              const heldMs = now - gs.pinchStartMs;
              if (
                !gs.dragStarted &&
                heldMs >= 30 &&
                heldMs <= 850 &&
                gs.pendingClickEl
              ) {
                const target = gs.pendingClickEl;
                if (target.tagName === 'INPUT') {
                  target.focus();
                } else {
                  target.click();
                }
                navigator.vibrate?.(14);
                gs.transientLabel = 'Clicked';
                gs.transientLabelUntilMs = now + 650;
              }
              if (gs.grabbedId) {
                setGrabbedWindowId(null);
              }
              gs.isPinchDown = false;
              gs.pendingClickEl = null;
              gs.pendingGrabWinId = null;
              gs.grabbedId = null;
              gs.dragStarted = false;
              gs.lastPinchScreen = null;
            }

            if (now < gs.transientLabelUntilMs && gs.transientLabel) {
              reportGesture(gs.transientLabel);
            } else if (hoveredGrab) {
              reportGesture('Pinch Bottom Bar to Move');
            } else if (primary.gesture === 'open-palm') {
              reportGesture('Open Palm · Hold for Dock');
            } else if (hoveredBtn) {
              reportGesture('Pinch to Click');
            } else {
              reportGesture(null);
            }
          }
        }

        // Direct DOM cursor + live pinch ring meter update
        const cursorEl = cursorElRef.current;
        if (cursorEl) {
          cursorEl.style.display = 'flex';
          cursorEl.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
          cursorEl.classList.toggle('is-pinching', primary.isPinching);
          cursorEl.classList.toggle('is-interactive', Boolean(hoverVisualEl));
        }
        const ringEl = cursorRingRef.current;
        if (ringEl) {
          const circumference = 94.25;
          ringEl.style.strokeDashoffset = `${
            circumference * (1 - primary.pinchStrength)
          }`;
        }
      } else {
        handGroups[0].group.visible = false;
        handGroups[1].group.visible = false;
        const cursorEl = cursorElRef.current;
        if (cursorEl) {
          cursorEl.style.display = 'none';
        }
        clearHoveredButton();
        if (prevHoveredRef.current !== null) {
          prevHoveredRef.current = null;
          setHoveredWindowId(null);
        }
        if (gestureStateRef.current.grabbedId) {
          setGrabbedWindowId(null);
          gestureStateRef.current.grabbedId = null;
          gestureStateRef.current.isPinchDown = false;
          gestureStateRef.current.dragStarted = false;
        }
        reportGesture(null);
      }

      webglRenderer.render(webglScene, camera);
      cssRenderer.render(cssScene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      clearHoveredButton();
      window.removeEventListener('resize', handleResize);
      webglRenderer.dispose();
      webglHost.removeChild(webglRenderer.domElement);
      css3dHost.removeChild(cssRenderer.domElement);
    };
  }, [handFrameRef, clampFollowOffset]);

  // Synchronize CSS3DObject nodes with `windows` prop
  useEffect(() => {
    const cssScene = cssSceneRef.current;
    if (!cssScene) return;

    const existingMap = windowObjectsRef.current;
    const activeIds = new Set(windows.map((w) => w.id));
    let changed = false;

    for (const [id, entry] of existingMap.entries()) {
      if (!activeIds.has(id)) {
        cssScene.remove(entry.obj);
        existingMap.delete(id);
        changed = true;
      }
    }

    for (const win of windows) {
      if (!existingMap.has(win.id)) {
        const el = document.createElement('div');
        el.style.pointerEvents = 'auto';
        const obj = new CSS3DObject(el);
        obj.position.set(win.position.x, win.position.y, win.position.z);
        obj.rotation.set(win.rotation.x, win.rotation.y, win.rotation.z);
        const s = CSS3D_BASE_SCALE * win.scale;
        obj.scale.set(s, s, s);
        cssScene.add(obj);
        existingMap.set(win.id, { obj, el });
        changed = true;
      }
    }

    if (changed) {
      const nextTargets: Record<string, HTMLDivElement> = {};
      for (const [id, entry] of existingMap.entries()) {
        nextTargets[id] = entry.el;
      }
      setPortalTargets(nextTargets);
    }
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
      className="nova-spatial-viewport"
      onPointerDown={handleBackgroundPointerDown}
    >
      <div ref={webglHostRef} className="nova-webgl-host" />
      <div ref={css3dHostRef} className="nova-css3d-host" />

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
            onFocus={onFocusWindow}
            onClose={onCloseWindow}
            onToggleMode={handleToggleWindowModeSeamless}
            onPointerMoveStart={handleWindowPointerMoveStart}
            onPointerResizeStart={handleWindowPointerResizeStart}
            onAppStateChange={(id, appState) => onUpdateWindow(id, { appState })}
            onAICommand={onAICommand}
          />,
          targetEl,
          win.id
        );
      })}

      {/* Spatial Hand Cursor Reticle + Continuous Pinch Meter Ring (always top layer) */}
      {createPortal(
        <div
          ref={cursorElRef}
          className="nova-spatial-cursor"
          style={{ display: 'none' }}
        >
          <svg className="nova-pinch-ring" viewBox="0 0 36 36">
            <circle className="nova-pinch-ring-bg" cx="18" cy="18" r="15" />
            <circle
              ref={cursorRingRef}
              className="nova-pinch-ring-fill"
              cx="18"
              cy="18"
              r="15"
              strokeDasharray="94.25"
              strokeDashoffset="94.25"
            />
          </svg>
          <div className="nova-cursor-core" />
        </div>,
        document.body
      )}
    </div>
  );
};
