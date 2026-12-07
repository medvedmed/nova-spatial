import {
  WINDOW_CONSTRAINTS,
  type SpatialWindowState,
  type WorkspaceLayoutSnapshot,
} from '../xr/types';

const STORAGE_KEY = 'nova-spatial-layout-v1';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function sanitizeWindowState(w: SpatialWindowState): SpatialWindowState {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
  const maxW = isMobile
    ? Math.min(WINDOW_CONSTRAINTS.maxWidth, window.innerWidth - 36)
    : WINDOW_CONSTRAINTS.maxWidth;

  return {
    ...w,
    width: clamp(w.width, WINDOW_CONSTRAINTS.minWidth, Math.max(WINDOW_CONSTRAINTS.minWidth, maxW)),
    height: clamp(w.height, WINDOW_CONSTRAINTS.minHeight, WINDOW_CONSTRAINTS.maxHeight),
    scale: clamp(w.scale, WINDOW_CONSTRAINTS.minScale, WINDOW_CONSTRAINTS.maxScale),
    position: {
      x: clamp(w.position.x, -4, 4),
      y: clamp(w.position.y, -1.6, 1.6),
      z: clamp(w.position.z, -WINDOW_CONSTRAINTS.maxDepth, -WINDOW_CONSTRAINTS.minDepth),
    },
    rotation: { ...w.rotation },
    followOffset: {
      x: clamp(w.followOffset.x, -1.6, 1.6),
      y: clamp(w.followOffset.y, -0.8, 0.8),
      z: clamp(w.followOffset.z, -WINDOW_CONSTRAINTS.maxDepth, -WINDOW_CONSTRAINTS.minDepth),
    },
    appState: w.appState ? { ...w.appState } : undefined,
  };
}

export function createDefaultWindows(): SpatialWindowState[] {
  const isPortraitMobile =
    typeof window !== 'undefined' && window.innerWidth < 640;

  if (isPortraitMobile) {
    const safeWidth = clamp(window.innerWidth - 44, WINDOW_CONSTRAINTS.minWidth, 352);
    return [
      {
        id: 'win-browser-1',
        appType: 'browser',
        title: 'Spatial Browser',
        position: { x: 0, y: 0.0, z: -WINDOW_CONSTRAINTS.defaultDepthMobile },
        rotation: { x: 0, y: 0, z: 0 },
        width: safeWidth,
        height: 360,
        scale: 1.0,
        positioningMode: 'room-anchored',
        followOffset: { x: 0, y: 0.0, z: -WINDOW_CONSTRAINTS.defaultDepthMobile },
        zIndexOrder: 1,
        appState: {
          url: 'nova://start',
        },
      },
    ];
  }

  return [
    {
      id: 'win-browser-1',
      appType: 'browser',
      title: 'Spatial Browser',
      position: { x: -1.0, y: 0.04, z: -WINDOW_CONSTRAINTS.defaultDepthDesktop },
      rotation: { x: 0, y: 0.2, z: 0 },
      width: 500,
      height: 360,
      scale: 1.0,
      positioningMode: 'room-anchored',
      followOffset: { x: -0.4, y: 0.04, z: -WINDOW_CONSTRAINTS.defaultDepthDesktop },
      zIndexOrder: 1,
      appState: {
        url: 'nova://start',
      },
    },
    {
      id: 'win-video-1',
      appType: 'video',
      title: 'Spatial Cinema',
      position: { x: 1.0, y: 0.04, z: -WINDOW_CONSTRAINTS.defaultDepthDesktop },
      rotation: { x: 0, y: -0.2, z: 0 },
      width: 460,
      height: 330,
      scale: 1.0,
      positioningMode: 'room-anchored',
      followOffset: { x: 0.4, y: 0.04, z: -WINDOW_CONSTRAINTS.defaultDepthDesktop },
      zIndexOrder: 2,
      appState: {
        videoTitle: 'NOVA Spatial Demo Reel',
      },
    },
  ];
}

export function saveWorkspaceLayout(windows: SpatialWindowState[]): WorkspaceLayoutSnapshot {
  const snapshot: WorkspaceLayoutSnapshot = {
    version: 1,
    savedAt: new Date().toISOString(),
    windows: windows.map(sanitizeWindowState),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  return snapshot;
}

export function loadWorkspaceLayout(): WorkspaceLayoutSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceLayoutSnapshot;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.windows)) {
      return {
        ...parsed,
        windows: parsed.windows.map(sanitizeWindowState),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function hasSavedWorkspaceLayout(): boolean {
  return loadWorkspaceLayout() !== null;
}
