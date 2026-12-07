import type {
  SpatialWindowState,
  WorkspaceLayoutSnapshot,
} from '../xr/types';

const STORAGE_KEY = 'nova-spatial-layout-v1';

export function createDefaultWindows(): SpatialWindowState[] {
  return [
    {
      id: 'win-browser-1',
      appType: 'browser',
      title: 'Spatial Browser',
      position: { x: -1.15, y: 0.12, z: -3.2 },
      rotation: { x: 0, y: 0.24, z: 0 },
      width: 560,
      height: 380,
      scale: 1.0,
      positioningMode: 'room-anchored',
      followOffset: { x: -0.5, y: 0.05, z: -2.9 },
      zIndexOrder: 1,
      appState: {
        url: 'nova://portal',
      },
    },
    {
      id: 'win-video-1',
      appType: 'video',
      title: 'Spatial Cinema',
      position: { x: 1.15, y: 0.12, z: -3.2 },
      rotation: { x: 0, y: -0.24, z: 0 },
      width: 520,
      height: 350,
      scale: 1.0,
      positioningMode: 'room-anchored',
      followOffset: { x: 0.5, y: 0.05, z: -2.9 },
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
