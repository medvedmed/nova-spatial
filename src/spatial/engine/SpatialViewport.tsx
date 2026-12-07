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

// Standard W3C DeviceOrientation -> Three.js camera quaternion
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
  const prevHoveredRef = useRef<string | null>(null);
  const prevGestureLabelRef = useRef<string | null>(null);

  // Camera orientation refs: 3DoF IMU quaternion + touch fallback yaw/pitch
  const touchLookRef = useRef({
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
  });
  const gyroQuatRef = useRef<THREE.Quaternion | null>(null);
  const gyroBaselineInvRef = useRef<THREE.Quaternion | null>(null);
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

  // Noise-resistant gesture state
  const gestureStateRef = useRef<{
    pinchStartMs: number | null;
    pinchAnchorScreen: { x: number; y: number } | null;
    pinchClicked: boolean;
    grabbedId: string | null;
    dragStarted: boolean;
    lastPinchScreen: { x: number; y: number } | null;
    twoHandStartDist: number | null;
    twoHandStartScale: number | null;
    twoHandTargetId: string | null;
    openPalmStartMs: number | null;
    lastLauncherToggleMs: number;
  }>({
    pinchStartMs: null,
    pinchAnchorScreen: null,
    pinchClicked: false,
    grabbedId: null,
    dragStarted: false,
    lastPinchScreen: null,
    twoHandStartDist: null,
    twoHandStartScale: null,
    twoHandTargetId: null,
    openPalmStartMs: null,
    lastLauncherToggleMs: 0,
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

  // Compute safe camera-local offset bounds so windows stay inside the visible camera area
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

      // Reserve safe margins for top status bar and bottom launcher dock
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

  // Seamless mode toggle preserving exact world/camera position, orientation, size, and content
  const handleToggleWindowModeSeamless = useCallback(
    (id: string) => {
      const win = windowsRef.current.find((w) => w.id === id);
      const entry = windowObjectsRef.current.get(id);
      const cam = cameraRef.current;
      if (!win || !entry || !cam) return;

      cam.updateMatrixWorld();

      if (win.positioningMode === 'room-anchored') {
        // Convert current world position to camera-local followOffset (no jump!)
        const localPos = cam.worldToLocal(entry.obj.position.clone());
        const safeOffset = clampFollowOffset(
          {
            x: localPos.x,
            y: localPos.y,
            z: localPos.z < -0.5 ? localPos.z : -WINDOW_CONSTRAINTS.defaultDepthMobile,
          },
          win
        );
        callbacksRef.current.onUpdateWindow(id, {
          positioningMode: 'follow-me',
          followOffset: safeOffset,
        });
        callbacksRef.current.onNotify(`${win.title}: Follow-Me`);
      } else {
        // Lock current live world position & orientation into room coordinates (no jump!)
        const p = entry.obj.position;
        const r = entry.obj.rotation;
        callbacksRef.current.onUpdateWindow(id, {
          positioningMode: 'room-anchored',
          position: { x: p.x, y: p.y, z: p.z },
          rotation: { x: r.x, y: r.y, z: r.z },
        });
        callbacksRef.current.onNotify(`${win.title}: Room-Anchored`);
      }
    },
    [clampFollowOffset]
  );

  // Recenter camera baseline (re-zeros IMU baseline & touch look)
  useEffect(() => {
    touchLookRef.current = { yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0 };
    if (gyroQuatRef.current) {
      gyroBaselineInvRef.current = gyroQuatRef.current.clone().invert();
    } else {
      gyroBaselineInvRef.current = null;
    }
  }, [recenterSignal]);

  // Real 3DoF Quaternion DeviceOrientation listener (iPhone IMU)
  useEffect(() => {
    if (!gyroEnabled) {
      gyroQuatRef.current = null;
      gyroBaselineInvRef.current = null;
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

      if (!gyroBaselineInvRef.current) {
        gyroBaselineInvRef.current = tmpQuat.clone().invert();
      }
      if (!gyroQuatRef.current) {
        gyroQuatRef.current = new THREE.Quaternion();
      }
      gyroQuatRef.current.copy(tmpQuat);

      if (!receivedSensorEvent) {
        receivedSensorEvent = true;
        callbacksRef.current.onTrackingQualityChange('imu-3dof');
      }
    };

    window.addEventListener('deviceorientation', handleOrientation);

    // If no gyro data arrives within 1.5s, honestly report limited tracking
    const fallbackTimer = window.setTimeout(() => {
      if (!receivedSensorEvent) {
        callbacksRef.current.onTrackingQualityChange('limited-touch');
      }
    }, 1500);

    return () => {
      window.clearTimeout(fallbackTimer);
      window.removeEventListener('deviceorientation', handleOrientation);
    };
  }, [gyroEnabled]);

  // Persistent Three.js WebGL + CSS3D render loop (never tears down on parent re-renders)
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

    // Subtle world-anchored floor ring so user can verify 3DoF world stability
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

    // 2 reusable 3D hand skeleton groups (full landmarks in Debug mode, subtle fingertips normally)
    const createHandGroup = (): HandMeshGroup => {
      const group = new THREE.Group();
      group.visible = false;

      const jointGeo = new THREE.SphereGeometry(0.006, 8, 8);
      const joints: THREE.Mesh[] = [];
      for (let i = 0; i < 21; i++) {
        const isTip = i === 4 || i === 8;
        const mat = new THREE.MeshBasicMaterial({
          color: isTip ? 0x38bdf8 : 0xe0f2fe,
          transparent: true,
          opacity: isTip ? 0.92 : 0.7,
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
        opacity: 0.55,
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

    // Helper: check if (sx, sy) is inside or within `margin` px of a window element
    const findWindowNearPoint = (sx: number, sy: number, margin = 40): string | null => {
      const els = document.elementsFromPoint(sx, sy);
      const directEl = els.find((el) => (el as HTMLElement).dataset?.windowId) as
        | HTMLElement
        | undefined;
      if (directEl?.dataset.windowId) return directEl.dataset.windowId;

      const winEls = document.querySelectorAll<HTMLElement>('[data-window-id]');
      for (const el of winEls) {
        const rect = el.getBoundingClientRect();
        if (
          sx >= rect.left - margin &&
          sx <= rect.right + margin &&
          sy >= rect.top - margin &&
          sy <= rect.bottom + margin
        ) {
          return el.dataset.windowId ?? null;
        }
      }
      return null;
    };

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);

      // 1. Update camera orientation: true 3DoF IMU quaternion OR touch look
      if (
        gyroEnabledRef.current &&
        gyroQuatRef.current &&
        gyroBaselineInvRef.current
      ) {
        targetQuat
          .copy(gyroBaselineInvRef.current)
          .multiply(gyroQuatRef.current);
        camera.quaternion.slerp(targetQuat, 0.28);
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
          // Room-anchored: strictly fixed in world coordinates (independent of camera)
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

      // 3. Hand tracking visualization & noise-filtered gestures
      const handFrame = handFrameRef.current;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const debugMode = showHandDebugRef.current;

      const validHands = (handFrame?.hands ?? []).filter(
        (hand) => hand.confidence >= 0.65
      );

      if (validHands.length > 0) {
        for (let hi = 0; hi < 2; hi++) {
          const hg = handGroups[hi];
          const hand = validHands[hi];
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
            const z3 = depth - lm.z * 0.4;
            hg.joints[li].position.set(x3, y3, z3);

            const isTip = li === 4 || li === 8;
            hg.joints[li].visible = debugMode || isTip;

            if (isTip) {
              const mat = hg.joints[li].material as THREE.MeshBasicMaterial;
              mat.color.setHex(hand.isPinching ? 0x22d3ee : 0x38bdf8);
              hg.joints[li].scale.setScalar(hand.isPinching ? 1.65 : 1.25);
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

        const primary = validHands[0];
        const sx = primary.pointer.x * w;
        const sy = primary.pointer.y * h;
        const gs = gestureStateRef.current;
        const now = performance.now();

        const els = document.elementsFromPoint(sx, sy);
        const interactiveEl = els.find((el) => {
          const tag = el.tagName;
          return tag === 'BUTTON' || tag === 'A' || tag === 'INPUT';
        }) as HTMLElement | undefined;

        const nearWinId = findWindowNearPoint(sx, sy, 42);
        if (prevHoveredRef.current !== nearWinId) {
          prevHoveredRef.current = nearWinId;
          setHoveredWindowId(nearWinId);
        }

        // Open palm -> toggle launcher (deliberate 950ms hold)
        if (primary.gesture === 'open-palm' && validHands.length === 1) {
          if (!gs.openPalmStartMs) {
            gs.openPalmStartMs = now;
          } else if (
            now - gs.openPalmStartMs > 950 &&
            now - gs.lastLauncherToggleMs > 2200
          ) {
            gs.lastLauncherToggleMs = now;
            gs.openPalmStartMs = null;
            navigator.vibrate?.(12);
            callbacksRef.current.onToggleLauncher();
          }
          reportGesture('Open Palm');
        } else {
          gs.openPalmStartMs = null;
        }

        // Two-hand pinch -> resize focused or hovered window
        if (
          validHands.length >= 2 &&
          validHands[0].isPinching &&
          validHands[1].isPinching &&
          handFrame?.twoHandPinchDistance !== null &&
          handFrame?.twoHandPinchDistance !== undefined
        ) {
          const targetId =
            gs.twoHandTargetId ?? nearWinId ?? focusedRef.current ?? null;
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
          gs.grabbedId = null;
          gs.dragStarted = false;
          gs.pinchStartMs = null;
          gs.lastPinchScreen = null;
          setGrabbedWindowId(null);
        } else {
          if (gs.twoHandTargetId) {
            setResizingWindowId(null);
          }
          gs.twoHandStartDist = null;
          gs.twoHandStartScale = null;
          gs.twoHandTargetId = null;

          // Single-hand pinch with 120ms debounce + 10px drag deadzone
          if (primary.isPinching) {
            if (gs.pinchStartMs === null) {
              gs.pinchStartMs = now;
              gs.pinchAnchorScreen = { x: sx, y: sy };
              gs.pinchClicked = false;
              gs.dragStarted = false;
            } else {
              const heldMs = now - gs.pinchStartMs;
              const anchor = gs.pinchAnchorScreen ?? { x: sx, y: sy };
              const moveDist = Math.hypot(sx - anchor.x, sy - anchor.y);

              // Confirmed pinch (>= 120ms)
              if (heldMs >= 120) {
                if (interactiveEl && !gs.pinchClicked && !gs.dragStarted) {
                  interactiveEl.click();
                  gs.pinchClicked = true;
                  navigator.vibrate?.(12);
                  reportGesture('Pinch · Tap');
                } else if (!gs.pinchClicked && nearWinId && !gs.grabbedId) {
                  // Only start moving after exceeding 10px deadzone (prevents noise drift)
                  if (moveDist >= 10) {
                    gs.grabbedId = nearWinId;
                    gs.dragStarted = true;
                    gs.lastPinchScreen = { x: sx, y: sy };
                    setGrabbedWindowId(nearWinId);
                    callbacksRef.current.onFocusWindow(nearWinId);
                    navigator.vibrate?.(10);
                  } else {
                    reportGesture('Pinch · Hold');
                  }
                } else if (gs.grabbedId && gs.lastPinchScreen) {
                  // Clamp max per-frame delta to reject single-frame tracking spikes
                  const rawDx = (sx - gs.lastPinchScreen.x) / w;
                  const rawDy = (sy - gs.lastPinchScreen.y) / h;
                  const dx = THREE.MathUtils.clamp(rawDx, -0.07, 0.07);
                  const dy = THREE.MathUtils.clamp(rawDy, -0.07, 0.07);
                  gs.lastPinchScreen = { x: sx, y: sy };

                  const win = windowsRef.current.find(
                    (item) => item.id === gs.grabbedId
                  );
                  if (win) {
                    if (win.positioningMode === 'follow-me') {
                      const nextOffset = clampFollowOffset(
                        {
                          x: win.followOffset.x + dx * 2.8,
                          y: win.followOffset.y - dy * 2.2,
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
                        .addScaledVector(moveRight, dx * 2.9)
                        .addScaledVector(moveUp, -dy * 2.3);

                      // Keep world position within comfortable spherical bounds
                      nextPos.x = THREE.MathUtils.clamp(nextPos.x, -4, 4);
                      nextPos.y = THREE.MathUtils.clamp(nextPos.y, -1.6, 1.8);
                      nextPos.z = THREE.MathUtils.clamp(nextPos.z, -4.5, -1.6);

                      callbacksRef.current.onUpdateWindow(win.id, {
                        position: { x: nextPos.x, y: nextPos.y, z: nextPos.z },
                      });
                    }
                    reportGesture('Pinch · Moving');
                  }
                }
              }
            }
          } else {
            if (gs.grabbedId) {
              setGrabbedWindowId(null);
            }
            gs.pinchStartMs = null;
            gs.pinchAnchorScreen = null;
            gs.pinchClicked = false;
            gs.grabbedId = null;
            gs.dragStarted = false;
            gs.lastPinchScreen = null;

            if (primary.gesture === 'point') {
              reportGesture('Pointing');
            } else if (primary.gesture !== 'open-palm') {
              reportGesture(null);
            }
          }
        }

        // Direct DOM cursor update
        const cursorEl = cursorElRef.current;
        if (cursorEl) {
          cursorEl.style.display = 'flex';
          cursorEl.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
          cursorEl.classList.toggle('is-pinching', primary.isPinching);
          cursorEl.classList.toggle('is-interactive', Boolean(interactiveEl));
        }
      } else {
        handGroups[0].group.visible = false;
        handGroups[1].group.visible = false;
        const cursorEl = cursorElRef.current;
        if (cursorEl) {
          cursorEl.style.display = 'none';
        }
        if (prevHoveredRef.current !== null) {
          prevHoveredRef.current = null;
          setHoveredWindowId(null);
        }
        reportGesture(null);
      }

      webglRenderer.render(webglScene, camera);
      cssRenderer.render(cssScene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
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

        if (win.positioningMode === 'follow-me') {
          const nextOffset = clampFollowOffset(
            {
              x: win.followOffset.x + dx * 2.8,
              y: win.followOffset.y - dy * 2.2,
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
            .addScaledVector(right, dx * 3.0)
            .addScaledVector(up, -dy * 2.4);

          nextPos.x = THREE.MathUtils.clamp(nextPos.x, -4, 4);
          nextPos.y = THREE.MathUtils.clamp(nextPos.y, -1.6, 1.8);
          nextPos.z = THREE.MathUtils.clamp(nextPos.z, -4.5, -1.6);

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
          />,
          targetEl,
          win.id
        );
      })}

      {/* Spatial Hand Cursor Reticle */}
      <div
        ref={cursorElRef}
        className="nova-spatial-cursor"
        style={{ display: 'none' }}
      >
        <div className="nova-cursor-core" />
      </div>
    </div>
  );
};
