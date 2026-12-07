import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import {
  CSS3DRenderer,
  CSS3DObject,
} from 'three/examples/jsm/renderers/CSS3DRenderer.js';
import type {
  HandTrackingFrame,
  SpatialWindowState,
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

const CSS3D_BASE_SCALE = 0.0032;

interface SpatialViewportProps {
  windows: SpatialWindowState[];
  focusedWindowId: string | null;
  handFrameRef: React.MutableRefObject<HandTrackingFrame | null>;
  gyroEnabled: boolean;
  recenterSignal: number;
  onFocusWindow: (id: string) => void;
  onCloseWindow: (id: string) => void;
  onToggleWindowMode: (id: string) => void;
  onUpdateWindow: (id: string, patch: Partial<SpatialWindowState>) => void;
  onToggleLauncher: () => void;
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
  recenterSignal,
  onFocusWindow,
  onCloseWindow,
  onToggleWindowMode,
  onUpdateWindow,
  onToggleLauncher,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const webglHostRef = useRef<HTMLDivElement | null>(null);
  const css3dHostRef = useRef<HTMLDivElement | null>(null);

  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const cssSceneRef = useRef<THREE.Scene | null>(null);
  const windowObjectsRef = useRef<Map<string, { obj: CSS3DObject; el: HTMLDivElement }>>(
    new Map()
  );

  // React portal targets for each CSS3D window
  const [portalTargets, setPortalTargets] = useState<Record<string, HTMLDivElement>>({});

  // Live interaction states
  const [hoveredWindowId, setHoveredWindowId] = useState<string | null>(null);
  const [grabbedWindowId, setGrabbedWindowId] = useState<string | null>(null);
  const [resizingWindowId, setResizingWindowId] = useState<string | null>(null);
  const [cursorState, setCursorState] = useState<{
    visible: boolean;
    x: number;
    y: number;
    isPinching: boolean;
    gesture: string;
    fistProgress: number;
  }>({
    visible: false,
    x: 0,
    y: 0,
    isPinching: false,
    gesture: 'none',
    fistProgress: 0,
  });

  // Camera look orientation (yaw/pitch from touch drag + optional gyro)
  const lookRef = useRef({ yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0 });
  const gyroBaselineRef = useRef<{ alpha: number; beta: number } | null>(null);
  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const focusedRef = useRef(focusedWindowId);
  focusedRef.current = focusedWindowId;

  // Gesture tracking state
  const gestureStateRef = useRef<{
    grabbedId: string | null;
    lastPinchScreen: { x: number; y: number } | null;
    twoHandStartDist: number | null;
    twoHandStartScale: number | null;
    twoHandTargetId: string | null;
    openPalmStartMs: number | null;
    lastLauncherToggleMs: number;
    fistStartMs: number | null;
    fistTargetId: string | null;
  }>({
    grabbedId: null,
    lastPinchScreen: null,
    twoHandStartDist: null,
    twoHandStartScale: null,
    twoHandTargetId: null,
    openPalmStartMs: null,
    lastLauncherToggleMs: 0,
    fistStartMs: null,
    fistTargetId: null,
  });

  // Pointer drag state (touch/mouse fallback)
  const pointerDragRef = useRef<
    | {
        mode: 'look';
        lastX: number;
        lastY: number;
      }
    | {
        mode: 'move-window';
        windowId: string;
        lastX: number;
        lastY: number;
      }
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

  // Recenter room camera
  useEffect(() => {
    lookRef.current = { yaw: 0, pitch: 0, targetYaw: 0, targetPitch: 0 };
    gyroBaselineRef.current = null;
  }, [recenterSignal]);

  // DeviceOrientation listener for iPhone gyroscope room-anchoring
  useEffect(() => {
    if (!gyroEnabled) {
      gyroBaselineRef.current = null;
      return;
    }

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.alpha === null || e.beta === null) return;
      if (!gyroBaselineRef.current) {
        gyroBaselineRef.current = { alpha: e.alpha, beta: e.beta };
      }
      const base = gyroBaselineRef.current;
      let dAlpha = e.alpha - base.alpha;
      if (dAlpha > 180) dAlpha -= 360;
      if (dAlpha < -180) dAlpha += 360;
      const dBeta = e.beta - base.beta;

      lookRef.current.targetYaw = THREE.MathUtils.degToRad(dAlpha) * 0.85;
      lookRef.current.targetPitch = THREE.MathUtils.clamp(
        THREE.MathUtils.degToRad(dBeta) * 0.65,
        -0.75,
        0.75
      );
    };

    window.addEventListener('deviceorientation', handleOrientation);
    return () => window.removeEventListener('deviceorientation', handleOrientation);
  }, [gyroEnabled]);

  // Initialize Three.js WebGL + CSS3D dual-renderer loop
  useEffect(() => {
    const webglHost = webglHostRef.current;
    const css3dHost = css3dHostRef.current;
    if (!webglHost || !css3dHost) return;

    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;

    const camera = new THREE.PerspectiveCamera(
      aspect < 0.75 ? 68 : 55,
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
    webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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

    // Subtle spatial room-anchor horizon ring in WebGL
    const ringGeo = new THREE.RingGeometry(2.8, 2.82, 72);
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

    // Create 2 reusable 3D hand skeleton groups
    const createHandGroup = (): HandMeshGroup => {
      const group = new THREE.Group();
      group.visible = false;

      const jointGeo = new THREE.SphereGeometry(0.011, 10, 10);
      const joints: THREE.Mesh[] = [];
      for (let i = 0; i < 21; i++) {
        const isTip = i === 4 || i === 8;
        const mat = new THREE.MeshBasicMaterial({
          color: isTip ? 0x38bdf8 : 0xe0f2fe,
          transparent: true,
          opacity: isTip ? 0.95 : 0.72,
        });
        const mesh = new THREE.Mesh(jointGeo, mat);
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
        color: 0xbae6fd,
        transparent: true,
        opacity: 0.45,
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
      camera.fov = camera.aspect < 0.75 ? 68 : 55;
      camera.updateProjectionMatrix();
      webglRenderer.setSize(w, h);
      cssRenderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();
    const upVec = new THREE.Vector3();
    const targetPos = new THREE.Vector3();

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);

      // Smooth camera look orientation
      lookRef.current.yaw += (lookRef.current.targetYaw - lookRef.current.yaw) * 0.14;
      lookRef.current.pitch += (lookRef.current.targetPitch - lookRef.current.pitch) * 0.14;
      camera.rotation.order = 'YXZ';
      camera.rotation.y = lookRef.current.yaw;
      camera.rotation.x = lookRef.current.pitch;
      camera.updateMatrixWorld();

      // Update CSS3D window positions (Room-Anchored vs Follow-Me)
      camera.getWorldDirection(forwardVec);
      rightVec.crossVectors(forwardVec, camera.up).normalize();
      upVec.crossVectors(rightVec, forwardVec).normalize();

      for (const win of windowsRef.current) {
        const entry = windowObjectsRef.current.get(win.id);
        if (!entry) continue;
        const { obj } = entry;

        if (win.positioningMode === 'follow-me') {
          const dist = Math.abs(win.followOffset.z);
          targetPos
            .copy(camera.position)
            .addScaledVector(forwardVec, dist)
            .addScaledVector(rightVec, win.followOffset.x)
            .addScaledVector(upVec, win.followOffset.y);

          obj.position.lerp(targetPos, 0.1);
          obj.quaternion.slerp(camera.quaternion, 0.1);
        } else {
          obj.position.lerp(
            new THREE.Vector3(win.position.x, win.position.y, win.position.z),
            0.22
          );
          obj.rotation.set(win.rotation.x, win.rotation.y, win.rotation.z);
        }

        const s = CSS3D_BASE_SCALE * win.scale;
        obj.scale.set(s, s, s);
      }

      // Project tracked hands into 3D space & drive gesture interaction
      const handFrame = handFrameRef.current;
      const w = window.innerWidth;
      const h = window.innerHeight;

      if (handFrame && handFrame.hands.length > 0) {
        for (let hi = 0; hi < 2; hi++) {
          const hg = handGroups[hi];
          const hand = handFrame.hands[hi];
          if (!hand) {
            hg.group.visible = false;
            continue;
          }
          hg.group.visible = true;

          // Position hand group in front of camera
          hg.group.position.copy(camera.position);
          hg.group.quaternion.copy(camera.quaternion);

          const depth = -1.05;
          const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
          const halfH = Math.abs(depth) * tanHalfFov;
          const halfW = halfH * camera.aspect;

          for (let li = 0; li < 21; li++) {
            const lm = hand.landmarks[li];
            const x3 = (lm.x - 0.5) * 2 * halfW;
            const y3 = -(lm.y - 0.5) * 2 * halfH;
            const z3 = depth - lm.z * 0.45;
            hg.joints[li].position.set(x3, y3, z3);

            if (li === 4 || li === 8) {
              const mat = hg.joints[li].material as THREE.MeshBasicMaterial;
              mat.color.setHex(hand.isPinching ? 0x22d3ee : 0x38bdf8);
              hg.joints[li].scale.setScalar(hand.isPinching ? 1.45 : 1.0);
            }
          }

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

        // Process gestures for primary hand & two-hand pinch
        const primary = handFrame.hands[0];
        const sx = primary.pointer.x * w;
        const sy = primary.pointer.y * h;
        const gs = gestureStateRef.current;
        const now = performance.now();

        // Hit-test DOM elements under spatial cursor
        const els = document.elementsFromPoint(sx, sy);
        const closeEl = els.find((el) =>
          (el as HTMLElement).dataset?.closeWindowId
        ) as HTMLElement | undefined;
        const winEl = els.find((el) =>
          (el as HTMLElement).dataset?.windowId
        ) as HTMLElement | undefined;
        const hitWinId = winEl?.dataset.windowId ?? null;
        setHoveredWindowId(hitWinId);

        // 1. Open palm -> toggle launcher (450ms hold, 1.5s cooldown)
        if (primary.gesture === 'open-palm' && handFrame.hands.length === 1) {
          if (!gs.openPalmStartMs) {
            gs.openPalmStartMs = now;
          } else if (
            now - gs.openPalmStartMs > 450 &&
            now - gs.lastLauncherToggleMs > 1500
          ) {
            gs.lastLauncherToggleMs = now;
            gs.openPalmStartMs = null;
            navigator.vibrate?.(12);
            onToggleLauncher();
          }
        } else {
          gs.openPalmStartMs = null;
        }

        // 2. Two-hand pinch -> resize focused or hovered window
        if (
          handFrame.primaryGesture === 'two-hand-pinch' &&
          handFrame.twoHandPinchDistance !== null
        ) {
          const targetId =
            gs.twoHandTargetId ?? hitWinId ?? focusedRef.current ?? null;
          if (targetId) {
            const win = windowsRef.current.find((item) => item.id === targetId);
            if (win) {
              if (gs.twoHandStartDist === null) {
                gs.twoHandStartDist = handFrame.twoHandPinchDistance;
                gs.twoHandStartScale = win.scale;
                gs.twoHandTargetId = targetId;
                setResizingWindowId(targetId);
                navigator.vibrate?.(10);
              } else if (gs.twoHandStartScale !== null && gs.twoHandStartDist > 0.04) {
                const ratio = handFrame.twoHandPinchDistance / gs.twoHandStartDist;
                const nextScale = THREE.MathUtils.clamp(
                  gs.twoHandStartScale * ratio,
                  0.55,
                  1.85
                );
                onUpdateWindow(targetId, { scale: nextScale });
              }
            }
          }
          gs.grabbedId = null;
          gs.lastPinchScreen = null;
          setGrabbedWindowId(null);
        } else {
          if (gs.twoHandTargetId) {
            setResizingWindowId(null);
          }
          gs.twoHandStartDist = null;
          gs.twoHandStartScale = null;
          gs.twoHandTargetId = null;

          // 3. Single-hand pinch -> close orb OR grab & move window
          if (primary.isPinching) {
            if (closeEl?.dataset.closeWindowId && !gs.grabbedId) {
              const closeId = closeEl.dataset.closeWindowId;
              navigator.vibrate?.(15);
              onCloseWindow(closeId);
            } else {
              if (!gs.grabbedId && hitWinId) {
                gs.grabbedId = hitWinId;
                gs.lastPinchScreen = { x: sx, y: sy };
                setGrabbedWindowId(hitWinId);
                onFocusWindow(hitWinId);
                navigator.vibrate?.(10);
              } else if (gs.grabbedId && gs.lastPinchScreen) {
                const dx = (sx - gs.lastPinchScreen.x) / w;
                const dy = (sy - gs.lastPinchScreen.y) / h;
                gs.lastPinchScreen = { x: sx, y: sy };

                const win = windowsRef.current.find((item) => item.id === gs.grabbedId);
                if (win) {
                  if (win.positioningMode === 'follow-me') {
                    onUpdateWindow(win.id, {
                      followOffset: {
                        x: THREE.MathUtils.clamp(win.followOffset.x + dx * 3.4, -2.2, 2.2),
                        y: THREE.MathUtils.clamp(win.followOffset.y - dy * 2.4, -1.3, 1.3),
                        z: win.followOffset.z,
                      },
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
                      .addScaledVector(moveRight, dx * 3.8)
                      .addScaledVector(moveUp, -dy * 2.6);

                    onUpdateWindow(win.id, {
                      position: { x: nextPos.x, y: nextPos.y, z: nextPos.z },
                    });
                  }
                }
              }
            }
          } else {
            if (gs.grabbedId) {
              setGrabbedWindowId(null);
            }
            gs.grabbedId = null;
            gs.lastPinchScreen = null;
          }
        }

        // 4. Fist hold -> close hovered window (700ms hold)
        let fistProgress = 0;
        if (primary.gesture === 'fist' && hitWinId && !gs.grabbedId) {
          if (gs.fistTargetId !== hitWinId) {
            gs.fistTargetId = hitWinId;
            gs.fistStartMs = now;
          } else if (gs.fistStartMs) {
            const elapsed = now - gs.fistStartMs;
            fistProgress = Math.min(1, elapsed / 700);
            if (elapsed >= 700) {
              navigator.vibrate?.(18);
              onCloseWindow(hitWinId);
              gs.fistStartMs = null;
              gs.fistTargetId = null;
              fistProgress = 0;
            }
          }
        } else {
          gs.fistStartMs = null;
          gs.fistTargetId = null;
        }

        setCursorState({
          visible: true,
          x: sx,
          y: sy,
          isPinching: primary.isPinching,
          gesture: handFrame.primaryGesture,
          fistProgress,
        });
      } else {
        handGroups[0].group.visible = false;
        handGroups[1].group.visible = false;
        setCursorState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        setHoveredWindowId(null);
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
  }, [
    handFrameRef,
    onCloseWindow,
    onFocusWindow,
    onToggleLauncher,
    onUpdateWindow,
  ]);

  // Synchronize CSS3DObject nodes with `windows` prop
  useEffect(() => {
    const cssScene = cssSceneRef.current;
    if (!cssScene) return;

    const existingMap = windowObjectsRef.current;
    const activeIds = new Set(windows.map((w) => w.id));
    let changed = false;

    // Remove closed windows
    for (const [id, entry] of existingMap.entries()) {
      if (!activeIds.has(id)) {
        cssScene.remove(entry.obj);
        existingMap.delete(id);
        changed = true;
      }
    }

    // Add newly opened windows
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

  // Pointer fallback handlers (touch / mouse drag for look, move, resize)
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
        lookRef.current.targetYaw += dx * 0.0032;
        lookRef.current.targetPitch = THREE.MathUtils.clamp(
          lookRef.current.targetPitch + dy * 0.0025,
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
          onUpdateWindow(win.id, {
            followOffset: {
              x: THREE.MathUtils.clamp(win.followOffset.x + dx * 3.5, -2.2, 2.2),
              y: THREE.MathUtils.clamp(win.followOffset.y - dy * 2.5, -1.3, 1.3),
              z: win.followOffset.z,
            },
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
            .addScaledVector(right, dx * 3.8)
            .addScaledVector(up, -dy * 2.6);

          onUpdateWindow(win.id, {
            position: { x: nextPos.x, y: nextPos.y, z: nextPos.z },
          });
        }
      } else if (drag.mode === 'resize-window') {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        onUpdateWindow(drag.windowId, {
          width: THREE.MathUtils.clamp(drag.startWidth + dx, 320, 840),
          height: THREE.MathUtils.clamp(drag.startHeight + dy, 240, 620),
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
  }, [onUpdateWindow]);

  return (
    <div
      ref={containerRef}
      className="nova-spatial-viewport"
      onPointerDown={handleBackgroundPointerDown}
    >
      <div ref={webglHostRef} className="nova-webgl-host" />
      <div ref={css3dHostRef} className="nova-css3d-host" />

      {/* Portal React UI into each CSS3DObject */}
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
            onToggleMode={onToggleWindowMode}
            onPointerMoveStart={handleWindowPointerMoveStart}
            onPointerResizeStart={handleWindowPointerResizeStart}
            onAppStateChange={(id, appState) => onUpdateWindow(id, { appState })}
          />,
          targetEl,
          win.id
        );
      })}

      {/* Spatial Hand Cursor Reticle */}
      {cursorState.visible && (
        <div
          className={`nova-spatial-cursor ${
            cursorState.isPinching ? 'is-pinching' : ''
          }`}
          style={{
            transform: `translate3d(${cursorState.x}px, ${cursorState.y}px, 0)`,
          }}
        >
          <div className="nova-cursor-core" />
          {cursorState.fistProgress > 0 && (
            <svg className="nova-cursor-progress" viewBox="0 0 36 36">
              <circle
                cx="18"
                cy="18"
                r="15"
                strokeDasharray="94.2"
                strokeDashoffset={94.2 * (1 - cursorState.fistProgress)}
              />
            </svg>
          )}
        </div>
      )}
    </div>
  );
};
