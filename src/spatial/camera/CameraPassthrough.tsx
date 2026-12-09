import React, { useEffect, useRef } from 'react';
import type { CameraLensMode } from '../xr/types';

export type CameraStatus = 'idle' | 'requesting' | 'active' | 'denied' | 'unavailable';

interface CameraPassthroughProps {
  enabled: boolean;
  lensMode: CameraLensMode;
  stereoMode?: boolean;
  onVideoReady: (video: HTMLVideoElement | null) => void;
  onStatusChange: (status: CameraStatus, error?: string) => void;
  onLensResolved?: (info: {
    hasUltraWide: boolean;
    activeLabel: string;
    resolution: string;
  }) => void;
}

const ULTRA_WIDE_RE = /ultra|0\.5|grand.?angle|weitwinkel|angolare|gran.?angular/i;
const FRONT_RE = /front|user|facetime|selfie|avant|vorne/i;
const TELE_RE = /tele|macro/i;

function buildVideoConstraints(
  facingOrDevice: { deviceId?: string; facingMode?: 'environment' | 'user' }
): MediaTrackConstraints {
  const isPortrait =
    typeof window !== 'undefined' && window.innerHeight > window.innerWidth;

  const base: MediaTrackConstraints = isPortrait
    ? {
        width: { ideal: 720 },
        height: { ideal: 1280 },
        frameRate: { ideal: 30, max: 60 },
      }
    : {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 60 },
      };

  if (facingOrDevice.deviceId) {
    return { ...base, deviceId: { exact: facingOrDevice.deviceId } };
  }
  return {
    ...base,
    facingMode: { ideal: facingOrDevice.facingMode ?? 'environment' },
  };
}

export const CameraPassthrough: React.FC<CameraPassthroughProps> = ({
  enabled,
  lensMode,
  stereoMode = false,
  onVideoReady,
  onStatusChange,
  onLensResolved,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stereoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ultraWideIdRef = useRef<string | null>(null);
  const mainWideIdRef = useRef<string | null>(null);
  const devicesScannedRef = useRef(false);

  const onVideoReadyRef = useRef(onVideoReady);
  onVideoReadyRef.current = onVideoReady;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const onLensResolvedRef = useRef(onLensResolved);
  onLensResolvedRef.current = onLensResolved;

  // Render synchronized Left + Right eye camera passthrough onto a single GPU canvas in stereoMode.
  // (iOS Safari cannot play the same live camera MediaStream in two <video> elements simultaneously.)
  useEffect(() => {
    if (!stereoMode || !enabled) return;
    let rafId = 0;
    const isMirrored = lensMode === 'front';

    const drawStereoFrame = () => {
      rafId = requestAnimationFrame(drawStereoFrame);
      const video = videoRef.current;
      const canvas = stereoCanvasRef.current;
      if (
        !video ||
        !canvas ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        return;
      }

      const fullW = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      if (fullW <= 0 || h <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const cw = Math.round(fullW * dpr);
      const ch = Math.round(h * dpr);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const eyeW = cw * 0.5;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const videoAspect = vw / vh;
      const eyeAspect = eyeW / ch;

      let sx = 0;
      let sy = 0;
      let sWidth = vw;
      let sHeight = vh;
      if (videoAspect > eyeAspect) {
        sHeight = vh;
        sWidth = vh * eyeAspect;
        sx = (vw - sWidth) * 0.5;
      } else {
        sWidth = vw;
        sHeight = vw / eyeAspect;
        sy = (vh - sHeight) * 0.5;
      }

      for (let eye = 0; eye < 2; eye++) {
        const dx = eye === 0 ? 0 : eyeW;
        ctx.save();
        ctx.beginPath();
        ctx.rect(dx, 0, eyeW, ch);
        ctx.clip();
        if (isMirrored) {
          ctx.translate(dx + eyeW, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, eyeW, ch);
        } else {
          ctx.drawImage(video, sx, sy, sWidth, sHeight, dx, 0, eyeW, ch);
        }
        ctx.restore();
      }
    };

    rafId = requestAnimationFrame(drawStereoFrame);
    return () => cancelAnimationFrame(rafId);
  }, [stereoMode, enabled, lensMode]);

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
      onVideoReadyRef.current(null);
    };

    if (!enabled) {
      stopStream();
      onStatusChangeRef.current('idle');
      return;
    }

    const scanRearLenses = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === 'videoinput');
        const ultra = videoInputs.find(
          (d) => ULTRA_WIDE_RE.test(d.label) && !FRONT_RE.test(d.label)
        );
        const wide = videoInputs.find(
          (d) =>
            !FRONT_RE.test(d.label) &&
            !ULTRA_WIDE_RE.test(d.label) &&
            !TELE_RE.test(d.label) &&
            d.label.length > 0
        );
        ultraWideIdRef.current = ultra?.deviceId ?? null;
        mainWideIdRef.current = wide?.deviceId ?? null;
        devicesScannedRef.current = true;
      } catch {
        // Ignore enumerate errors
      }
    };

    const startCamera = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        onStatusChangeRef.current(
          'unavailable',
          'Camera API unavailable in this browser.'
        );
        return;
      }

      onStatusChangeRef.current('requesting');
      stopStream();

      try {
        const desiredFacing = lensMode === 'front' ? 'user' : 'environment';
        let stream: MediaStream;

        if (lensMode === 'rear-ultra' && ultraWideIdRef.current) {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildVideoConstraints({ deviceId: ultraWideIdRef.current }),
          });
        } else if (lensMode === 'rear-wide' && mainWideIdRef.current) {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildVideoConstraints({ deviceId: mainWideIdRef.current }),
          });
        } else {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildVideoConstraints({ facingMode: desiredFacing }),
          });

          if (!devicesScannedRef.current) {
            await scanRearLenses();
            if (
              !cancelled &&
              lensMode === 'rear-ultra' &&
              ultraWideIdRef.current
            ) {
              const currentId = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
              if (currentId !== ultraWideIdRef.current) {
                stream.getTracks().forEach((t) => t.stop());
                try {
                  stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: buildVideoConstraints({
                      deviceId: ultraWideIdRef.current,
                    }),
                  });
                } catch {
                  stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: buildVideoConstraints({ facingMode: 'environment' }),
                  });
                }
              }
            }
          }
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const videoTrack = stream.getVideoTracks()[0];
        if (lensMode === 'rear-ultra' && videoTrack?.getCapabilities) {
          try {
            const caps = videoTrack.getCapabilities() as {
              zoom?: { min?: number; max?: number };
            };
            if (caps.zoom && typeof caps.zoom.min === 'number' && caps.zoom.min < 1) {
              await videoTrack.applyConstraints({
                advanced: [{ zoom: caps.zoom.min } as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Zoom constraint optional
          }
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
          onVideoReadyRef.current(video);
          onStatusChangeRef.current('active');

          const activeLabel =
            lensMode === 'front'
              ? 'Front'
              : ultraWideIdRef.current && lensMode === 'rear-ultra'
                ? '0.5x Ultra'
                : '1x Wide';

          onLensResolvedRef.current?.({
            hasUltraWide: Boolean(ultraWideIdRef.current),
            activeLabel,
            resolution: `${video.videoWidth}×${video.videoHeight}`,
          });
        }
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Camera permission denied or unavailable.';
        onStatusChangeRef.current('denied', msg);
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [enabled, lensMode]);

  const isMirrored = lensMode === 'front';

  return (
    <div
      className={`nova-passthrough-layer ${stereoMode ? 'is-stereo' : ''}`}
      aria-hidden="true"
    >
      <div className="nova-fallback-environment" />
      <video
        ref={videoRef}
        className={`nova-camera-video ${isMirrored ? 'is-mirrored' : ''} ${
          stereoMode ? 'is-stereo-source' : ''
        }`}
        playsInline
        muted
        autoPlay
      />
      {stereoMode && enabled && (
        <canvas ref={stereoCanvasRef} className="nova-stereo-video-canvas" />
      )}
      <div className="nova-passthrough-vignette" />
    </div>
  );
};
