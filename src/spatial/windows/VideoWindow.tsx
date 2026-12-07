import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, Volume2, VolumeX, FolderOpen, Film } from 'lucide-react';

interface VideoWindowProps {
  initialTitle?: string;
}

export const VideoWindow: React.FC<VideoWindowProps> = ({
  initialTitle = 'NOVA Spatial Demo Reel',
}) => {
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(true);
  const [progress, setProgress] = useState(0);
  const [localSrc, setLocalSrc] = useState<string | null>(null);
  const [title, setTitle] = useState(initialTitle);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const demoTimeRef = useRef(0);

  // Procedural spatial cinema demo reel when no local file is loaded
  useEffect(() => {
    if (localSrc) return;
    let rafId = 0;
    let last = performance.now();
    const duration = 20; // 20s loop

    const renderFrame = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      if (isPlaying) {
        demoTimeRef.current = (demoTimeRef.current + dt) % duration;
        setProgress((demoTimeRef.current / duration) * 100);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          const t = demoTimeRef.current;

          // Deep atmospheric cinema backdrop
          const grad = ctx.createRadialGradient(
            w * (0.5 + 0.18 * Math.sin(t * 0.4)),
            h * (0.48 + 0.14 * Math.cos(t * 0.3)),
            20,
            w * 0.5,
            h * 0.5,
            w * 0.72
          );
          grad.addColorStop(0, 'rgba(56, 189, 248, 0.42)');
          grad.addColorStop(0.45, 'rgba(14, 116, 144, 0.28)');
          grad.addColorStop(1, 'rgba(6, 10, 18, 0.95)');

          ctx.fillStyle = '#060a12';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, w, h);

          // Flowing spatial horizon rings
          for (let i = 0; i < 4; i++) {
            const phase = t * 0.6 + i * 1.4;
            const radius = 38 + ((phase * 28) % 130);
            const alpha = Math.max(0, 1 - radius / 170) * 0.45;
            ctx.beginPath();
            ctx.ellipse(
              w * 0.5,
              h * 0.52,
              radius * 1.45,
              radius * 0.52,
              Math.sin(t * 0.2) * 0.12,
              0,
              Math.PI * 2
            );
            ctx.strokeStyle = `rgba(186, 230, 253, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }

          // Subtle timecode & Spatial Cinema label
          ctx.fillStyle = 'rgba(240, 249, 255, 0.88)';
          ctx.font = '600 13px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText('NOVA SPATIAL CINEMA', 18, 28);

          ctx.fillStyle = 'rgba(186, 230, 253, 0.65)';
          ctx.font = '500 11px ui-monospace, SFMono-Regular, monospace';
          ctx.fillText(`00:${Math.floor(t).toString().padStart(2, '0')} / 00:20`, 18, 46);
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, localSrc]);

  useEffect(() => {
    return () => {
      if (localSrc) URL.revokeObjectURL(localSrc);
    };
  }, [localSrc]);

  const togglePlay = () => {
    if (localSrc && videoRef.current) {
      if (videoRef.current.paused) {
        void videoRef.current.play();
        setIsPlaying(true);
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
      }
    } else {
      setIsPlaying((p) => !p);
    }
  };

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localSrc) URL.revokeObjectURL(localSrc);
    const url = URL.createObjectURL(file);
    setLocalSrc(url);
    setTitle(file.name);
    setIsPlaying(true);
    setProgress(0);
  };

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const pct = Number(e.target.value);
    setProgress(pct);
    if (localSrc && videoRef.current && videoRef.current.duration) {
      videoRef.current.currentTime = (pct / 100) * videoRef.current.duration;
    } else {
      demoTimeRef.current = (pct / 100) * 20;
    }
  };

  return (
    <div className="nova-video-app">
      <div className="nova-video-stage" onClick={togglePlay}>
        {localSrc ? (
          <video
            ref={videoRef}
            src={localSrc}
            className="nova-video-element"
            playsInline
            autoPlay
            loop
            muted={isMuted}
            onTimeUpdate={() => {
              const v = videoRef.current;
              if (v && v.duration) {
                setProgress((v.currentTime / v.duration) * 100);
              }
            }}
          />
        ) : (
          <canvas
            ref={canvasRef}
            width={560}
            height={300}
            className="nova-video-canvas"
          />
        )}

        {!isPlaying && (
          <div className="nova-video-pause-badge">
            <Play size={22} fill="currentColor" />
          </div>
        )}
      </div>

      <div className="nova-video-controls">
        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={togglePlay}
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause size={14} /> : <Play size={14} />}
        </button>

        <input
          type="range"
          min={0}
          max={100}
          step={0.5}
          value={progress}
          onChange={handleScrub}
          className="nova-video-scrubber"
          aria-label="Video timeline"
        />

        <button
          type="button"
          className="nova-glass-icon-btn"
          onClick={toggleMute}
          title={isMuted ? 'Unmute' : 'Mute'}
        >
          {isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
        </button>

        <button
          type="button"
          className="nova-glass-pill-btn"
          onClick={() => fileInputRef.current?.click()}
          title="Load local video"
        >
          <FolderOpen size={13} />
          <span>Open</span>
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          hidden
          onChange={handleFileChange}
        />
      </div>

      <div className="nova-video-meta">
        <Film size={12} />
        <span>{title}</span>
      </div>
    </div>
  );
};
