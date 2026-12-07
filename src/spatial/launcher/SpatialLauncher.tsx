import React from 'react';
import {
  Globe,
  Film,
  Sparkles,
  BookmarkCheck,
  FolderSync,
  SwitchCamera,
  Crosshair,
  Hand,
  Compass,
  Bug,
} from 'lucide-react';
import type { SpatialAppType } from '../xr/types';

interface SpatialLauncherProps {
  visible: boolean;
  handTrackingEnabled: boolean;
  showHandDebug: boolean;
  gyroEnabled: boolean;
  hasSavedLayout: boolean;
  cameraLensLabel: string;
  onLaunchApp: (appType: SpatialAppType) => void;
  onSaveLayout: () => void;
  onRestoreLayout: () => void;
  onCycleLens: () => void;
  onRecenter: () => void;
  onToggleHandTracking: () => void;
  onToggleHandDebug: () => void;
  onToggleGyro: () => void;
}

export const SpatialLauncher: React.FC<SpatialLauncherProps> = ({
  visible,
  handTrackingEnabled,
  showHandDebug,
  gyroEnabled,
  hasSavedLayout,
  cameraLensLabel,
  onLaunchApp,
  onSaveLayout,
  onRestoreLayout,
  onCycleLens,
  onRecenter,
  onToggleHandTracking,
  onToggleHandDebug,
  onToggleGyro,
}) => {
  return (
    <nav
      className={`nova-launcher-dock ${visible ? 'is-visible' : 'is-hidden'}`}
      aria-label="NOVA Spatial Launcher"
    >
      <div className="nova-launcher-group">
        <button
          type="button"
          className="nova-dock-item"
          onClick={() => onLaunchApp('ai')}
          title="Open NOVA AI Assistant"
        >
          <span className="nova-dock-icon is-ai">
            <Sparkles size={18} />
          </span>
          <span className="nova-dock-label">NOVA AI</span>
        </button>

        <button
          type="button"
          className="nova-dock-item"
          onClick={() => onLaunchApp('browser')}
          title="Open Spatial Browser"
        >
          <span className="nova-dock-icon is-sky">
            <Globe size={18} />
          </span>
          <span className="nova-dock-label">Browser</span>
        </button>

        <button
          type="button"
          className="nova-dock-item"
          onClick={() => onLaunchApp('video')}
          title="Open Spatial Cinema"
        >
          <span className="nova-dock-icon is-cyan">
            <Film size={18} />
          </span>
          <span className="nova-dock-label">Video</span>
        </button>
      </div>

      <div className="nova-dock-divider" />

      <div className="nova-launcher-group">
        <button
          type="button"
          className="nova-dock-item"
          onClick={onSaveLayout}
          title="Save Workspace Layout"
        >
          <span className="nova-dock-icon">
            <BookmarkCheck size={17} />
          </span>
          <span className="nova-dock-label">Save</span>
        </button>

        <button
          type="button"
          className="nova-dock-item"
          onClick={onRestoreLayout}
          disabled={!hasSavedLayout}
          title="Restore Saved Layout"
        >
          <span className="nova-dock-icon">
            <FolderSync size={17} />
          </span>
          <span className="nova-dock-label">Restore</span>
        </button>
      </div>

      <div className="nova-dock-divider" />

      <div className="nova-launcher-group">
        <button
          type="button"
          className={`nova-dock-item ${handTrackingEnabled ? 'is-active' : ''}`}
          onClick={onToggleHandTracking}
          title="Toggle MediaPipe Hand Tracking"
        >
          <span className="nova-dock-icon">
            <Hand size={17} />
          </span>
          <span className="nova-dock-label">Hands</span>
        </button>

        <button
          type="button"
          className={`nova-dock-item ${showHandDebug ? 'is-active' : ''}`}
          onClick={onToggleHandDebug}
          title="Show/Hide Hand Landmarks Debug Overlay"
        >
          <span className="nova-dock-icon">
            <Bug size={17} />
          </span>
          <span className="nova-dock-label">Debug</span>
        </button>

        <button
          type="button"
          className={`nova-dock-item ${gyroEnabled ? 'is-active' : ''}`}
          onClick={onToggleGyro}
          title="Toggle iPhone 3DoF Gyroscope Room Anchoring"
        >
          <span className="nova-dock-icon">
            <Compass size={17} />
          </span>
          <span className="nova-dock-label">Gyro</span>
        </button>

        <button
          type="button"
          className="nova-dock-item"
          onClick={onCycleLens}
          title={`Switch Camera Lens (currently ${cameraLensLabel})`}
        >
          <span className="nova-dock-icon">
            <SwitchCamera size={17} />
          </span>
          <span className="nova-dock-label">{cameraLensLabel}</span>
        </button>

        <button
          type="button"
          className="nova-dock-item"
          onClick={onRecenter}
          title="Recenter Spatial Room"
        >
          <span className="nova-dock-icon">
            <Crosshair size={17} />
          </span>
          <span className="nova-dock-label">Center</span>
        </button>
      </div>
    </nav>
  );
};
