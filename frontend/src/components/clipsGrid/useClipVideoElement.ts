import { RefObject, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ClipItem } from "../../types/domain";

// how long a supposedly playable hevc source gets to show a frame before it is proxied anyway
const HEVC_STALL_TIMEOUT_MS = 1200;
const CLIP_RETRY_DELAY_MS = 300;

type Params = {
  clip: ClipItem;
  isVideoMode: boolean;
  isHovered: boolean;
  gridPreview: boolean;
  staggerReady: boolean;
  showVideo: boolean;
  shouldMountVideo: boolean;
  videoSrcUrl: string | null;
  effectiveSrc: string;
  originalPath: string;
  videoIsHEVC: boolean | null;
  audioPlaybackHover: boolean;
  playbackVolume: number;
  gridPreviewSpeed: number;
  resetKey: unknown;
  videoRef: RefObject<HTMLVideoElement | null>;
  setEffectiveSrc: (src: string) => void;
  ensurePreviewProxyPath: (clipPath: string, priority: boolean, transcodeVideo: boolean) => Promise<string>;
  proxyInFlightRef: RefObject<boolean>;
  restartPlayback: () => void;
  startTime?: number;
  endTime?: number;
};

export function useClipVideoElement({
  clip,
  isVideoMode,
  isHovered,
  gridPreview,
  staggerReady,
  showVideo,
  shouldMountVideo,
  videoSrcUrl,
  effectiveSrc,
  originalPath,
  videoIsHEVC,
  audioPlaybackHover,
  playbackVolume,
  gridPreviewSpeed,
  resetKey,
  videoRef,
  setEffectiveSrc,
  ensurePreviewProxyPath,
  proxyInFlightRef,
  restartPlayback,
  startTime,
  endTime,
}: Params) {
  const hasReportedErrorRef = useRef(false);
  const hasFirstFrameRef = useRef(false);
  const frameCallbackIdRef = useRef<number | null>(null);
  const [isVideoReady, setIsVideoReady] = useState(false);

  const setVideoRef = useCallback(
    (el: HTMLVideoElement | null) => {
      videoRef.current = el;
      if (!el) return;
      el.volume = playbackVolume;
      el.muted = !(isHovered && audioPlaybackHover);
    },
    [playbackVolume, isHovered, audioPlaybackHover]
  );

  const cancelFrameCallback = useCallback((el: HTMLVideoElement | null) => {
    if (!el || frameCallbackIdRef.current === null) return;
    const cancel = (el as any).cancelVideoFrameCallback;
    if (cancel) {
      try {
        cancel.call(el, frameCallbackIdRef.current);
      } catch {}
    }
    frameCallbackIdRef.current = null;
  }, []);

  const requestFirstFrame = useCallback((video: HTMLVideoElement) => {
    if (hasFirstFrameRef.current) return;
    if (!(video as any).requestVideoFrameCallback) return;
    if (frameCallbackIdRef.current) return;
    try {
      frameCallbackIdRef.current = (video as any).requestVideoFrameCallback(() => {
        hasFirstFrameRef.current = true;
        frameCallbackIdRef.current = null;
        setIsVideoReady(true);
      });
    } catch {}
  }, []);

  // keep the poster up until each newly mounted source has a frame
  useEffect(() => {
    cancelFrameCallback(videoRef.current);
    hasReportedErrorRef.current = false;
    hasFirstFrameRef.current = false;
    setIsVideoReady(false);
  }, [effectiveSrc, resetKey, videoSrcUrl, cancelFrameCallback]);

  // cleanup clears src + load() so chromium frees the decoder now (zombies break new videos)
  useEffect(() => {
    if (!shouldMountVideo) return;
    const v = videoRef.current;
    if (!v || !videoSrcUrl) return;

    let active = true;
    let createdBlobUrl: string | null = null;

    // webkitgtk on linux fails range requests over custom asset protocols (code 4)
    // fetching as a blob and using URL.createObjectURL bypasses the webkitgtk limitation
    if (navigator.userAgent.includes("Linux")) {
      fetch(videoSrcUrl)
        .then((res) => res.blob())
        .then((blob) => {
          if (!active || !videoRef.current) return;
          createdBlobUrl = URL.createObjectURL(blob);
          videoRef.current.src = createdBlobUrl;
          try {
            videoRef.current.load();
          } catch {}
        })
        .catch(() => {
          if (active && videoRef.current) {
            videoRef.current.setAttribute("src", videoSrcUrl);
            try { videoRef.current.load(); } catch {}
          }
        });
    } else {
      if (v.getAttribute("src") !== videoSrcUrl) {
        v.setAttribute("src", videoSrcUrl);
        try {
          v.load();
        } catch {}
      }
    }

    return () => {
      active = false;
      cancelFrameCallback(v);
      try {
        v.pause();
        v.removeAttribute("src");
        v.load();
      } catch {}
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [shouldMountVideo, videoSrcUrl, cancelFrameCallback]);

  // play on hover or on this tile's preview-all turn; otherwise pause and rewind
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    const shouldPlay = isVideoMode
      ? isHovered || (gridPreview && staggerReady)
      : showVideo && shouldMountVideo;

    if (!shouldPlay) {
      v.pause();
      v.muted = true;
      try {
        v.currentTime = startTime !== undefined && isFinite(startTime) ? startTime : 0;
      } catch {}
      return;
    }

    // preview-all stays muted unless this tile is the hovered one
    v.muted = !(isHovered && audioPlaybackHover);
    v.volume = playbackVolume;
    v.autoplay = true;
    v.loop = startTime === undefined;
    v.playbackRate = Math.max(0.25, Math.min(3, gridPreviewSpeed));

    if (startTime !== undefined && isFinite(startTime) && startTime > 0) {
      if (Math.abs(v.currentTime - startTime) > 0.5) {
        try {
          v.currentTime = startTime;
        } catch {}
      }
    }

    if (v.readyState === 0) {
      try {
        v.load();
      } catch {}
    }
    v.play().catch(() => {});
  }, [
    isVideoMode,
    gridPreview,
    staggerReady,
    showVideo,
    shouldMountVideo,
    videoSrcUrl,
    effectiveSrc,
    isHovered,
    audioPlaybackHover,
    playbackVolume,
    gridPreviewSpeed,
    startTime,
  ]);

  // some hevc variants claim support but render black, so no early frame forces the proxy (cut clips are H.264)
  useEffect(() => {
    if (isVideoMode) return;
    if (!showVideo || !shouldMountVideo) return;
    if (videoIsHEVC !== true) return;
    if (effectiveSrc !== originalPath) return;

    const timeout = window.setTimeout(async () => {
      const v = videoRef.current;
      if (!v || proxyInFlightRef.current) return;
      if (effectiveSrc !== originalPath) return;
      if (hasFirstFrameRef.current || v.readyState >= 2) return;

      try {
        proxyInFlightRef.current = true;
        const proxyPath = await ensurePreviewProxyPath(originalPath, isHovered, true);
        if (!proxyPath) return;
        setEffectiveSrc(proxyPath);
        restartPlayback();
      } catch {} finally {
        proxyInFlightRef.current = false;
      }
    }, HEVC_STALL_TIMEOUT_MS);

    return () => window.clearTimeout(timeout);
  }, [
    isVideoMode,
    showVideo,
    shouldMountVideo,
    videoIsHEVC,
    effectiveSrc,
    originalPath,
    isHovered,
    ensurePreviewProxyPath,
    setEffectiveSrc,
    proxyInFlightRef,
    restartPlayback,
  ]);

  const handleLoadedMetadata = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      if (!gridPreview && !isHovered) return;
      const v = e.currentTarget;
      v.muted = !(isHovered && audioPlaybackHover);
      v.volume = playbackVolume;
      if (startTime !== undefined && isFinite(startTime) && startTime > 0) {
        try {
          v.currentTime = startTime;
        } catch {}
      }
      v.play().catch(() => {});
    },
    [gridPreview, isHovered, audioPlaybackHover, playbackVolume, startTime]
  );

  const handleLoadedData = useCallback(() => {
    hasFirstFrameRef.current = true;
    setIsVideoReady(true);
  }, []);

  const handleTimeUpdate = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      if (startTime === undefined || endTime === undefined) return;
      const v = e.currentTarget;
      if (v.currentTime >= endTime || v.currentTime < (startTime - 0.2)) {
        try {
          v.currentTime = startTime;
        } catch {}
      }
    },
    [startTime, endTime]
  );

  // frame-accurate loop check for direct-seek fallback (onTimeUpdate fires only every ~150-250ms)
  useEffect(() => {
    const hasRange =
      startTime !== undefined &&
      endTime !== undefined &&
      isFinite(startTime) &&
      isFinite(endTime) &&
      endTime > startTime;
    const shouldPlay = isVideoMode
      ? isHovered || (gridPreview && staggerReady)
      : showVideo && shouldMountVideo;
    if (!hasRange || !shouldMountVideo || !shouldPlay) return;

    const v = videoRef.current;
    if (!v) return;

    let cancelled = false;
    let rvfcId: number | null = null;
    let rafId: number | null = null;
    type RvfcVideo = HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    const rv = v as RvfcVideo;

    const schedule = () => {
      if (cancelled) return;
      if (typeof rv.requestVideoFrameCallback === "function") {
        rvfcId = rv.requestVideoFrameCallback(tick);
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const tick = () => {
      if (cancelled) return;
      if (!v.seeking && !v.paused && (v.currentTime >= endTime! || v.currentTime < startTime! - 0.2)) {
        try {
          v.currentTime = startTime!;
        } catch {}
      }
      schedule();
    };

    schedule();

    return () => {
      cancelled = true;
      if (rvfcId !== null && typeof rv.cancelVideoFrameCallback === "function") {
        try {
          rv.cancelVideoFrameCallback(rvfcId);
        } catch {}
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [
    isVideoMode,
    isHovered,
    gridPreview,
    staggerReady,
    showVideo,
    shouldMountVideo,
    videoSrcUrl,
    startTime,
    endTime,
    videoRef,
  ]);

  const handleEnded = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const v = e.currentTarget;
      if (startTime !== undefined) {
        try {
          v.currentTime = startTime;
          v.play().catch(() => {});
        } catch {}
      }
    },
    [startTime]
  );

  // clear transient error and readiness flags so the next hover can try again
  const resetOnLeave = useCallback(() => {
    hasReportedErrorRef.current = false;
    setIsVideoReady(false);
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.currentTime = startTime !== undefined && isFinite(startTime) ? startTime : 0;
      } catch {}
    }
  }, [startTime]);

  const handleError = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      if (hasReportedErrorRef.current) return;
      hasReportedErrorRef.current = true;

      // already on a proxy: nothing left to fall back to, so stay on the thumbnail
      if (effectiveSrc !== originalPath) return;

      const errorCode = e.currentTarget.error?.code ?? null;
      if (import.meta.env.DEV) console.log(`Error on video -> CODE: ${errorCode}`);

      invoke("hover_preview_error", {
        clipId: clip.id,
        clipPath: isVideoMode ? clip.clipPath ?? originalPath : originalPath,
        errorCode,
      }).catch(() => {});

      // video mode retries the cut clip once; the source proxy below would transcode the whole episode for nothing
      if (isVideoMode) {
        const vid = videoRef.current;
        window.setTimeout(() => {
          if (!vid || !vid.isConnected) return;
          try {
            vid.load();
            vid.play().catch(() => {});
          } catch {}
        }, CLIP_RETRY_DELAY_MS);
        return;
      }

      if (proxyInFlightRef.current) return;
      proxyInFlightRef.current = true;

      void (async () => {
        try {
          const proxyPath = await ensurePreviewProxyPath(originalPath, true, true);
          if (!proxyPath) return;
          setEffectiveSrc(proxyPath);
          setTimeout(() => {
            const vid = videoRef.current;
            if (!vid) return;
            vid.muted = !(isHovered && audioPlaybackHover);
            vid.volume = playbackVolume;
            vid.load();
            vid.play().catch(() => {});
          }, 0);
        } catch {} finally {
          proxyInFlightRef.current = false;
        }
      })();
    },
    [
      clip.id,
      clip.clipPath,
      isVideoMode,
      effectiveSrc,
      originalPath,
      isHovered,
      audioPlaybackHover,
      playbackVolume,
      ensurePreviewProxyPath,
      setEffectiveSrc,
      proxyInFlightRef,
    ]
  );

  return {
    setVideoRef,
    isVideoReady,
    requestFirstFrame,
    handleLoadedMetadata,
    handleLoadedData,
    handleTimeUpdate,
    handleEnded,
    handleError,
    resetOnLeave,
  };
}
