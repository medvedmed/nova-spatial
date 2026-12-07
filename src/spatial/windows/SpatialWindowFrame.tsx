import React from 'react';
import {
  Anchor,
  Compass,
  Globe,
  Film,
  Sparkles,
  X,
  Maximize2,
} from 'lucide-react';
import type { SpatialAICommand, SpatialWindowState } from '../xr/types';
import { BrowserWindow } from './BrowserWindow';
import { VideoWindow } from './VideoWindow';
import { NovaAIWindow } from './NovaAIWindow';

interface SpatialWindowFrameProps {
  win: SpatialWindowState;
  isFocused: boolean;
  isHandHovered: boolean;
  isHandGrabbed: boolean;
  isHandResizing: boolean;
  onFocus: (id: string) => void;
  onClose: (id: string) => void;
  onToggleMode: (id: string) => void;
  onPointerMoveStart: (id: string, e: React.PointerEvent) => void;
  onPointerResizeStart: (id: string, e: React.PointerEvent) => void;
  onAppStateChange: (
    id: string,
    appState: SpatialWindowState['appState']
  ) => void;
  onAICommand: (cmd: SpatialAICommand) => void;
}

export const SpatialWindowFrame: React.FC<SpatialWindowFrameProps> = ({
  win,
  isFocused,
  isHandHovered,
  isHandGrabbed,
  isHandResizing,
  onFocus,
  onClose,
  onToggleMode,
  onPointerMoveStart,
  onPointerResizeStart,
  onAppStateChange,
  onAICommand,
}) => {
  const isFollow = win.positioningMode === 'follow-me';

  const AppIcon =
    win.appType === 'browser'
      ? Globe
      : win.appType === 'ai'
        ? Sparkles
        : Film;

  return (
    <div
      data-window-id={win.id}
      className={[
        'nova-glass-window',
        isFocused ? 'is-focused' : '',
        isHandHovered ? 'is-hand-hovered' : '',
        isHandGrabbed ? 'is-hand-grabbed' : '',
        isHandResizing ? 'is-hand-resizing' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{
        width: `${win.width}px`,
        height: `${win.height}px`,
      }}
      onPointerDown={() => onFocus(win.id)}
    >
      {/* Top translucent glass chrome (non-draggable so buttons & search never slip) */}
      <div className="nova-window-header">
        <div className="nova-window-title-group">
          <span className="nova-window-app-icon">
            <AppIcon size={14} />
          </span>
          <span className="nova-window-title">{win.title}</span>
        </div>

        <div className="nova-window-actions">
          <button
            type="button"
            className={`nova-mode-pill ${isFollow ? 'is-follow' : 'is-anchored'}`}
            onClick={() => onToggleMode(win.id)}
            title={
              isFollow
                ? 'Follow-Me Mode (tap to switch to Room-Anchored)'
                : 'Room-Anchored Mode (tap to switch to Follow-Me)'
            }
          >
            {isFollow ? <Compass size={12} /> : <Anchor size={12} />}
            <span>{isFollow ? 'Follow-Me' : 'Anchored'}</span>
          </button>

          <button
            type="button"
            className="nova-close-orb"
            data-close-window-id={win.id}
            onClick={() => onClose(win.id)}
            aria-label={`Close ${win.title}`}
            title="Close window"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* App Content */}
      <div className="nova-window-body">
        {win.appType === 'browser' ? (
          <BrowserWindow
            initialUrl={win.appState?.url}
            onUrlChange={(url) =>
              onAppStateChange(win.id, { ...win.appState, url })
            }
          />
        ) : win.appType === 'ai' ? (
          <NovaAIWindow onCommand={onAICommand} />
        ) : (
          <VideoWindow initialTitle={win.appState?.videoTitle} />
        )}
      </div>

      {/* Bottom VisionOS Spatial Move Bar — ONLY moving handle (middle bottom line) */}
      <div className="nova-window-footer">
        <div
          className={`nova-grab-bar-zone ${isHandGrabbed ? 'is-grabbed' : ''}`}
          data-grab-window-id={win.id}
          onPointerDown={(e) => onPointerMoveStart(win.id, e)}
          title="Grab middle bottom bar to move window"
          aria-label={`Move ${win.title}`}
        >
          <div className="nova-grab-pill" />
        </div>

        <button
          type="button"
          className="nova-resize-handle"
          onPointerDown={(e) => {
            e.stopPropagation();
            onPointerResizeStart(win.id, e);
          }}
          aria-label="Resize window"
          title="Drag corner or two-hand pinch to resize"
        >
          <Maximize2 size={12} />
        </button>
      </div>
    </div>
  );
};
