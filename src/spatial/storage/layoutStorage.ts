import type {
  SpatialWindowState,
  WorkspaceLayoutSnapshot,
} from '../xr/types';

const STORAGE_KEY = 'nova-spatial-layout-v1';

export function createDefaultWindows(): SpatialWindowState[] {
  const isPortraitMobile =
    typeof window !== 'undefined' && window.innerWidth < 640;

  if (isPortraitMobile) {
    return [
      {
        id: 'win-browser-1',
        appType: 'browser',
        title: 'Spatial Browser',
        position: { x: 0, y: 0.42, z: -2.75 },
        rotation: { x: 0.06, y: 0, z: 0 },
        width: 340,
        height: 280,
        scale: 1.0,
        positioningMode: 'room-anchored',
        followOffset: { x: 0, y: 0.25, z: -2.6 },
        zIndexOrder: 1,
        appState: {
          url: 'nova://portal',
        },
      },
      {
        id: 'win-video-1',
        appType: 'video',
        title: 'Spatial Cinema',
        position: { x: 0, y: -0.42, z: -2.75 },
        rotation: { x: -0.06, y: 0, z: 0 },
        width: 340,
        height: 245,
        scale: 1.0,
        positioningMode: 'room-anchored',
        followOffset: { x: 0, y: -0.25, z: -2.6 },
        zIndexOrder: 2,
        appState: {
          videoTitle: 'NOVA Spatial Demo Reel',
        },
      },
    ];
  }

  return [
    {
      id: 'win-browser-1',
      appType: 'browser',
      title: 'Spatial Browser',
      position: { x: -1.05, y: 0.1, z: -3.1 },
      rotation: { x: 0, y: 0.22, z: 0 },
      width: 520,
      height: 360,
      scale: 1.0,
      positioningMode: 'room-anchored',
      followOffset: { x: -0.45, y: 0.05, z: -2.8 },
      zIndexOrder: 1,
      appState: {
        url: 'nova://portal',
      },
    },
    {
      id: 'win-video-1',
      appType: 'video',
      title: 'Spatial Cinema',
      position: { x: 1.05, y: 0.1, z: -3.1 },
      rotation: { x: 0, y: -0.22, z: 0 },
      width: 480,
      height: 330,
      scale: 1.0,
      positioningMode: 'room-anchored',
      followOffset: { x: 0.45, y: 0.05, z: -2.8 },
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
    windows: windows.map((w) => ({
      ...w,
      position: { ...w.position },
      rotation: { ...w.rotation },
      followOffset: { ...w.followOffset },
      appState: w.appState ? { ...w.appState } : undefined,
    })),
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
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function hasSavedWorkspaceLayout(): boolean {
  return loadWorkspaceLayout() !== null;
}
