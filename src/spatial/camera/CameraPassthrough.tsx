import React, { useEffect, useRef } from 'react';

export type CameraFacingMode = 'environment' | 'user';
export type CameraStatus = 'idle' | 'requesting' | 'active' | 'denied' | 'unavailable';

interface CameraPassthroughProps {
  enabled: boolean;
  facingMode: CameraFacingMode;
  onVideoReady: (video: HTMLVideoElement | null) => void;
  onStatusChange: (status: CameraStatus, error?: string) => void;
}

export const CameraPassthrough: React.FC<CameraPassthroughProps> = ({
  enabled,
  facingMode,
  onVideoReady,
  onStatusChange,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    let cancelled = false;

    const stopStream = () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      onVideoReady(null);
    };

    if (!enabled) {
      stopStream();
      onStatusChange('idle');
      return;
    }

    const startCamera = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        onStatusChange('unavailable', 'Camera API unavailable in this browser.');
        return;
      }

      onStatusChange('requesting');
      stopStream();

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30, max: 60 },
          },
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
          onVideoReady(video);
          onStatusChange('active');
        }
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof Error ? err.message : 'Camera permission denied or unavailable.';
        onStatusChange('denied', msg);
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [enabled, facingMode, onStatusChange, onVideoReady]);

  const isMirrored = facingMode === 'user';

  return (
    <div className="nova-passthrough-layer" aria-hidden="true">
      <div className="nova-fallback-environment" />
      <video
        ref={videoRef}
        className={`nova-camera-video ${isMirrored ? 'is-mirrored' : ''}`}
        playsInline
        muted
        autoPlay
      />
      <div className="nova-passthrough-vignette" />
    </div>
  );
};
