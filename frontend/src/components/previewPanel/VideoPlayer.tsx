/** custom-skinned preview player, rendering the markup the preview css targets */
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  FaPlay,
  FaPause,
  FaStepBackward,
  FaStepForward,
  FaVolumeUp,
  FaVolumeDown,
  FaVolumeMute,
  FaExpand,
} from "react-icons/fa";

import Tooltip from "../common/Tooltip";
import { FaCamera, FaFolderOpen } from "react-icons/fa";
import ContextMenu from "../common/ContextMenu";
import { exportVideoFrameDialog } from "../../utils/exportVideoFrame";

import { useGeneralSettingsStore } from "../../stores/settingsStore.ts";

const POPUP_HIDE_DELAY_MS = 180;
const VOLUME_COMMIT_DELAY_MS = 150;
/** unmuting always comes back this quiet, never at a level that blasts; drag up from there */
const UNMUTE_VOLUME = 0.01;
const PLAYBACK_SPEEDS = [2, 1.5, 1.25, 1, 0.75, 0.5] as const;

/** macOS WKWebView and Linux WebKitGTK switch to I-frame-only trick-play above 2x */
const IS_WEBKIT =
  typeof navigator !== "undefined" &&
  /AppleWebKit/.test(navigator.userAgent) &&
  !/Chrome|Chromium|Edg/.test(navigator.userAgent);

function applyVideoRateAndAudio(
  el: HTMLVideoElement,
  speed: number,
  silent: boolean,
  muted: boolean,
  volume: number
) {
  const highSpeed = speed > 2;
  const nativeRate = IS_WEBKIT && highSpeed ? 1 : speed;
  const v = el as HTMLVideoElement & { webkitPreservesPitch?: boolean };
  v.preservesPitch = !highSpeed;
  if ("webkitPreservesPitch" in v) {
    v.webkitPreservesPitch = !highSpeed;
  }
  el.defaultPlaybackRate = nativeRate;
  el.playbackRate = nativeRate;
  if (silent || highSpeed) {
    el.muted = true;
    return;
  }
  el.volume = volume;
  el.muted = muted || volume === 0;
}

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

type VideoPlayerProps = {
  src: string;
  volume: number;
  clipId?: string;
  startTime?: number;
  endTime?: number;
  onTimeUpdate?: (time: number) => void;
  onDurationChange?: (duration: number) => void;
  /** imperative seek trigger from external scrubbers like ClipFilmstripBar */
  seekRequest?: { time: number; seq: number } | null;
  /** true while dragging playhead or trim handles: pauses playback and skips endTime loop bounce */
  scrubbing?: boolean;
  onError?: () => void;
  /** image shown over the player until the first frame at the scene start is on screen, instead of black */
  poster?: string;
  /** always muted, with no volume control (scene scout flow's input clip) */
  silent?: boolean;
  /** navigate to previous / next clip in the current grid */
  onPrevClip?: () => void;
  onNextClip?: () => void;
  hasPrevClip?: boolean;
  hasNextClip?: boolean;
  /** full-resolution source file path on disk, used for frame export and reveal */
  sourcePath?: string;
  /** offset in seconds added to video.currentTime when mapping back to sourcePath */
  sourceTimeOffset?: number;
};

export default function VideoPlayer({
  src,
  volume,
  clipId,
  startTime,
  endTime,
  onTimeUpdate,
  onDurationChange,
  seekRequest,
  scrubbing = false,
  onError,
  poster,
  silent = false,
  onPrevClip,
  onNextClip,
  hasPrevClip = false,
  hasNextClip = false,
  sourcePath,
  sourceTimeOffset = 0,
}: VideoPlayerProps) {
  const { t } = useTranslation("preview");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef<HTMLDivElement | null>(null);

  // writes straight to the setting the panel reads, so it is the same value as settings > playback volume
  const setPlaybackVolume = useGeneralSettingsStore((s) => s.setPlaybackVolume);
  // in the store because previewcontainer remounts this per clip
  const muted = useGeneralSettingsStore((s) => s.playbackMuted);
  const setMuted = useGeneralSettingsStore((s) => s.setPlaybackMuted);
  const playbackSpeed = Math.min(2, useGeneralSettingsStore((s) => s.playbackSpeed));
  const setPlaybackSpeed = useGeneralSettingsStore((s) => s.setPlaybackSpeed);

  const [playing, setPlaying] = useState(false);
  const useSteppedDriver = IS_WEBKIT && playbackSpeed > 2;
  const virtualTimeRef = useRef(0);
  const prevSteppedRef = useRef(useSteppedDriver);
  // false until a real frame is presented; the poster covers the black gap until then
  const [frameShown, setFrameShown] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const speedRef = useRef<HTMLDivElement | null>(null);
  const speedHideTimerRef = useRef<number | null>(null);
  const speedDraggingRef = useRef(false);
  // the level mid-drag, held locally; null follows the prop
  const [dragVolume, setDragVolume] = useState<number | null>(null);

  const wasPlayingBeforeScrubRef = useRef(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (scrubbing) {
      wasPlayingBeforeScrubRef.current = !v.paused;
      if (!v.paused) v.pause();
    } else if (wasPlayingBeforeScrubRef.current) {
      wasPlayingBeforeScrubRef.current = false;
      v.play().catch(() => {});
    }
  }, [scrubbing]);

  useEffect(() => {
    if (!seekRequest) return;
    const v = videoRef.current;
    if (!v || !Number.isFinite(seekRequest.time)) return;
    const maxSeek = v.duration && Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.02) : seekRequest.time;
    const nextTime = Math.max(0, Math.min(maxSeek, seekRequest.time));
    virtualTimeRef.current = nextTime;
    v.currentTime = nextTime;
    setCurrent(v.currentTime);
    setFrameShown(true);
    onTimeUpdate?.(v.currentTime);
  }, [seekRequest, onTimeUpdate]);

  // WebKit (macOS WKWebView + Linux WebKitGTK) stepped-seek driver for > 2x speeds:
  // keeps native <video> paused at rate 1 and advances currentTime via rAF gated on !v.seeking
  useEffect(() => {
    const v = videoRef.current;
    const wasStepped = prevSteppedRef.current;
    prevSteppedRef.current = useSteppedDriver;

    if (!useSteppedDriver) {
      // Hand back seamlessly to native playback when dropping from >2x to <=2x while playing
      if (wasStepped && playing && v && v.paused && !scrubbing) {
        v.play().catch(() => {});
      }
      return;
    }

    if (!v) return;
    if (!v.paused) v.pause();
    if (!playing || scrubbing) return;

    const floor = startTime !== undefined && Number.isFinite(startTime) ? startTime : 0;
    const hasRange =
      startTime !== undefined &&
      endTime !== undefined &&
      Number.isFinite(startTime) &&
      Number.isFinite(endTime) &&
      endTime > startTime;

    virtualTimeRef.current = Math.max(floor, v.currentTime || floor);
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const vid = videoRef.current;
      if (vid) {
        const ceil = hasRange
          ? endTime!
          : vid.duration && Number.isFinite(vid.duration) && vid.duration > 0
            ? vid.duration
            : 0;
        if (ceil > floor) {
          let next = virtualTimeRef.current + dt * playbackSpeed;
          if (next >= ceil) {
            next = floor + ((next - floor) % Math.max(0.05, ceil - floor));
          }
          virtualTimeRef.current = next;
          if (!vid.seeking) {
            try {
              vid.currentTime = next;
            } catch {}
          }
          setFrameShown(true);
          setCurrent(next);
          onTimeUpdate?.(next);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [useSteppedDriver, playing, scrubbing, playbackSpeed, startTime, endTime, onTimeUpdate]);

  useEffect(() => {
    if (duration > 0 && Number.isFinite(duration)) {
      onDurationChange?.(duration);
    }
  }, [duration, onDurationChange]);

  const hideTimerRef = useRef<number | null>(null);
  const commitTimerRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const displayVolume = dragVolume ?? volume;

  // applied on ref attach too, so autoplay never emits a frame at chromium's 1.0 default
  const setVideoEl = useCallback(
    (el: HTMLVideoElement | null) => {
      videoRef.current = el;
      if (!el) return;
      applyVideoRateAndAudio(el, playbackSpeed, silent, muted, dragVolume ?? volume);
    },
    [silent, volume, muted, dragVolume, playbackSpeed]
  );

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // a drag owns the element until it commits; the store's pre-drag level would jump it
    if (dragVolume !== null) {
      applyVideoRateAndAudio(v, playbackSpeed, silent, muted, dragVolume);
      return;
    }
    applyVideoRateAndAudio(v, playbackSpeed, silent, muted, volume);
  }, [volume, muted, src, dragVolume, silent, playbackSpeed]);

  useEffect(() => {
    if (!speedOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (speedRef.current && !speedRef.current.contains(e.target as Node)) {
        setSpeedOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [speedOpen]);

  // the store is persisted, so skip unchanged writes
  const syncMuted = useCallback((next: boolean) => {
    if (next !== useGeneralSettingsStore.getState().playbackMuted) setMuted(next);
  }, [setMuted]);

  const commitVolume = useCallback((value: number) => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    setPlaybackVolume(value);
    setDragVolume(null);
  }, [setPlaybackVolume]);

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      // a drag that left the slider still owns the pointer
      if (draggingRef.current) return;
      setVolumeOpen(false);
    }, POPUP_HIDE_DELAY_MS);
  }, [cancelHide]);

  const cancelSpeedHide = useCallback(() => {
    if (speedHideTimerRef.current !== null) {
      window.clearTimeout(speedHideTimerRef.current);
      speedHideTimerRef.current = null;
    }
  }, []);

  const showSpeed = useCallback(() => {
    cancelSpeedHide();
    setSpeedOpen(true);
  }, [cancelSpeedHide]);

  const scheduleSpeedHide = useCallback(() => {
    cancelSpeedHide();
    speedHideTimerRef.current = window.setTimeout(() => {
      speedHideTimerRef.current = null;
      if (speedDraggingRef.current) return;
      setSpeedOpen(false);
    }, POPUP_HIDE_DELAY_MS);
  }, [cancelSpeedHide]);

  useEffect(() => cancelHide, [cancelHide]);
  useEffect(() => cancelSpeedHide, [cancelSpeedHide]);

  useEffect(() => () => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
  }, []);

  // a drag released outside the slider still ends it and restarts the dismiss countdown
  useEffect(() => {
    const onPointerUp = () => {
      if (draggingRef.current) {
        draggingRef.current = false;
        // releasing settles the value, so stop deferring and write it through
        if (dragVolume !== null) commitVolume(dragVolume);
        if (!volumeRef.current?.matches(":hover")) scheduleHide();
      }
      if (speedDraggingRef.current) {
        speedDraggingRef.current = false;
        if (!speedRef.current?.matches(":hover")) scheduleSpeedHide();
      }
    };
    document.addEventListener("pointerup", onPointerUp);
    return () => document.removeEventListener("pointerup", onPointerUp);
  }, [scheduleHide, scheduleSpeedHide, commitVolume, dragVolume]);

  // releases the player on unmount like grid tiles (a detached video keeps playing audio)
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !src) return;

    let active = true;
    let createdBlobUrl: string | null = null;

    if (navigator.userAgent.includes("Linux")) {
      fetch(src)
        .then((res) => res.blob())
        .then((blob) => {
          if (!active || !videoRef.current) return;
          createdBlobUrl = URL.createObjectURL(blob);
          videoRef.current.src = createdBlobUrl;
          try {
            videoRef.current.volume = silent ? 0 : (dragVolume ?? volume);
            videoRef.current.muted = silent || muted || (dragVolume ?? volume) === 0;
            videoRef.current.load();
            videoRef.current.play().catch(() => {});
          } catch {}
        })
        .catch(() => {
          if (active && videoRef.current) {
            videoRef.current.setAttribute("src", src);
            try {
              videoRef.current.volume = silent ? 0 : (dragVolume ?? volume);
              videoRef.current.muted = silent || muted || (dragVolume ?? volume) === 0;
              videoRef.current.load();
              videoRef.current.play().catch(() => {});
            } catch {}
          }
        });
    } else {
      if (v.getAttribute("src") !== src) {
        v.setAttribute("src", src);
        try {
          v.volume = silent ? 0 : (dragVolume ?? volume);
          v.muted = silent || muted || (dragVolume ?? volume) === 0;
          v.load();
          v.play().catch(() => {});
        } catch {
        }
      }
    }

    return () => {
      active = false;
      try {
        v.pause();
        v.removeAttribute("src");
        v.load();
      } catch {
      }
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [src]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (useSteppedDriver) {
      setPlaying((prev) => !prev);
      return;
    }
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, [useSteppedDriver]);

  // audio and slider update from local state; the persisted store only hears once the drag settles
  const applyVolume = useCallback((next: number, commit = false) => {
    const clamped = Math.min(1, Math.max(0, next));
    const v = videoRef.current;
    if (v) {
      v.volume = clamped;
      // dragging to the bottom is a mute, and dragging back up undoes it
      v.muted = clamped === 0;
    }
    syncMuted(clamped === 0);

    if (commit) {
      commitVolume(clamped);
      return;
    }

    setDragVolume(clamped);
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null;
      commitVolume(clamped);
    }, VOLUME_COMMIT_DELAY_MS);
  }, [commitVolume, syncMuted]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.muted || displayVolume === 0) {
      // a single click, not a drag - no reason to defer it
      applyVolume(UNMUTE_VOLUME, true);
    } else {
      v.muted = true;
      syncMuted(true);
    }
  }, [applyVolume, displayVolume, syncMuted]);

  const showVolume = useCallback(() => {
    cancelHide();
    setVolumeOpen(true);
  }, [cancelHide]);

  const toggleFullscreen = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  }, []);

  // NLE player shortcuts: Space/K (play/pause), J (-1s), L (speed/play), M (mute), F (fullscreen)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector(".modal-overlay, .command-palette-overlay")) return;

      const key = e.key.toLowerCase();
      if (e.code === "Space" || key === "k") {
        // avoid double-toggling when a button itself has focus
        if (e.code === "Space" && target?.tagName === "BUTTON") return;
        e.preventDefault();
        togglePlay();
      } else if (key === "m" && !silent) {
        e.preventDefault();
        toggleMute();
      } else if (key === "f") {
        e.preventDefault();
        toggleFullscreen();
      } else if (key === "j") {
        const v = videoRef.current;
        if (!v) return;
        e.preventDefault();
        const floor = startTime ?? 0;
        v.currentTime = Math.max(floor, v.currentTime - 1);
        setCurrent(v.currentTime);
        onTimeUpdate?.(v.currentTime);
      } else if (key === "l") {
        const v = videoRef.current;
        if (!v) return;
        e.preventDefault();
        if (v.paused) {
          v.play().catch(() => {});
        } else {
          const speeds = [1, 1.5, 2] as const;
          const idx = speeds.indexOf(playbackSpeed as (typeof speeds)[number]);
          setPlaybackSpeed(speeds[(idx + 1) % speeds.length]);
        }
      } else if (key === "n" && onNextClip && hasNextClip) {
        e.preventDefault();
        onNextClip();
      } else if (key === "p" && onPrevClip && hasPrevClip) {
        e.preventDefault();
        onPrevClip();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    togglePlay,
    toggleMute,
    toggleFullscreen,
    silent,
    startTime,
    onTimeUpdate,
    playbackSpeed,
    setPlaybackSpeed,
    onPrevClip,
    onNextClip,
    hasPrevClip,
    hasNextClip,
  ]);

  const hasSceneRange =
    !scrubbing &&
    startTime !== undefined &&
    endTime !== undefined &&
    isFinite(startTime) &&
    isFinite(endTime) &&
    endTime > startTime;

  const sceneDuration = hasSceneRange ? endTime - startTime : duration;
  const relativeCurrent = hasSceneRange
    ? Math.max(0, Math.min(sceneDuration, current - (startTime ?? 0)))
    : current;

  // jump to the scene start once per clip; canplay also fires after every user seek
  const initialSeekPendingRef = useRef(true);
  useEffect(() => {
    if (scrubbing) return;
    initialSeekPendingRef.current = true;
  }, [clipId, src]);

  // a new clip in the same element (same src, new range) gets its poster back until it has a frame
  useEffect(() => {
    if (scrubbing) return;
    setFrameShown(false);
  }, [clipId, src]);

  // reveals the video on the first composited frame that is not mid-seek, so it never flashes frame 0 or black
  const revealOnNextFrame = useCallback((v: HTMLVideoElement) => {
    const reveal = () => {
      if (videoRef.current !== v) return;
      if (v.seeking) {
        v.addEventListener("seeked", () => revealOnNextFrame(v), { once: true });
        return;
      }
      setFrameShown(true);
    };
    const rvfc = (v as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    }).requestVideoFrameCallback;
    if (typeof rvfc === "function") rvfc.call(v, reveal);
    else reveal();
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const target = startTime !== undefined && isFinite(startTime) ? startTime : 0;
    if (v.readyState >= 1) {
      try {
        v.currentTime = target;
        setCurrent(target);
        v.play().catch(() => {});
        setPlaying(true);
      } catch {}
      // same element, new range: no loadedmetadata comes, so reveal once the seek lands
      revealOnNextFrame(v);
    }
  }, [clipId, startTime, revealOnNextFrame]);

  useEffect(() => {
    if (!hasSceneRange) return;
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
      if (!v.seeking && !v.paused && v.currentTime >= endTime!) {
        const loopTarget = startTime ?? 0;
        try {
          v.currentTime = loopTarget;
          setCurrent(loopTarget);
          onTimeUpdate?.(loopTarget);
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
  }, [hasSceneRange, src, clipId, startTime, endTime, onTimeUpdate]);

  const handleSeek = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current;
    if (!v) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    initialSeekPendingRef.current = false;
    if (hasSceneRange) {
      const target = (startTime ?? 0) + fraction * sceneDuration;
      v.currentTime = target;
      setCurrent(target);
    } else if (isFinite(duration) && duration > 0) {
      const target = fraction * duration;
      v.currentTime = target;
      setCurrent(target);
    }
  }, [hasSceneRange, startTime, sceneDuration, duration]);

  return (
    <div className="video-wrapper">
      <div className="video-frame" ref={frameRef}>
        <video
          ref={setVideoEl}
          src={src}
          autoPlay
          playsInline
          onError={onError}
          muted={silent || muted || volume === 0 || playbackSpeed > 2}
          onClick={togglePlay}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({ x: e.clientX, y: e.clientY });
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            applyVideoRateAndAudio(v, playbackSpeed, silent, muted, dragVolume ?? volume);
            setDuration(v.duration);
            if (startTime !== undefined && isFinite(startTime) && startTime > 0) {
              try {
                v.currentTime = startTime;
                setCurrent(startTime);
              } catch {}
            }
            revealOnNextFrame(v);
          }}
          onCanPlay={(e) => {
            if (!initialSeekPendingRef.current) return;
            initialSeekPendingRef.current = false;
            if (startTime !== undefined && isFinite(startTime) && startTime > 0) {
              const v = e.currentTarget;
              if (Math.abs(v.currentTime - startTime) > 0.5) {
                try {
                  v.currentTime = startTime;
                  setCurrent(startTime);
                } catch {}
              }
            }
          }}
          onDurationChange={(e) => setDuration(e.currentTarget.duration)}
          onPlay={(e) => {
            const v = e.currentTarget;
            applyVideoRateAndAudio(v, playbackSpeed, silent, muted, dragVolume ?? volume);
            if (useSteppedDriver) {
              v.pause();
            }
            setPlaying(true);
          }}
          onPause={() => {
            if (!useSteppedDriver) setPlaying(false);
          }}
          onVolumeChange={(e) => {
            // a silent or >2x auto-muted player's own mute is not the user's setting
            if (!silent && playbackSpeed <= 2) syncMuted(e.currentTarget.muted);
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            const t = v.currentTime;
            if (hasSceneRange && t >= endTime!) {
              const loopTarget = startTime ?? 0;
              v.currentTime = loopTarget;
              setCurrent(loopTarget);
              onTimeUpdate?.(loopTarget);
              return;
            }
            setCurrent(t);
            onTimeUpdate?.(t);
          }}
          onEnded={(e) => {
            const loopTarget = startTime !== undefined && isFinite(startTime) ? startTime : 0;
            const v = e.currentTarget;
            try {
              v.currentTime = loopTarget;
              setCurrent(loopTarget);
              v.play().catch(() => {});
            } catch {}
          }}
        />
        {poster && (
          <img
            className={`video-poster${frameShown ? " is-hidden" : ""}`}
            src={poster}
            alt=""
            draggable={false}
            aria-hidden="true"
          />
        )}
        <div className="controls">
          {onPrevClip && (
            <Tooltip content="Previous clip (P)">
              <button
                onClick={onPrevClip}
                disabled={!hasPrevClip}
                aria-label="Previous clip"
                style={{ opacity: hasPrevClip ? 1 : 0.35 }}
              >
                <FaStepBackward />
              </button>
            </Tooltip>
          )}
          <Tooltip content={playing ? t("player.pause") : t("player.play")}>
            <button onClick={togglePlay} aria-label={playing ? t("player.pause") : t("player.play")}>
              {playing ? <FaPause /> : <FaPlay />}
            </button>
          </Tooltip>
          {onNextClip && (
            <Tooltip content="Next clip (N)">
              <button
                onClick={onNextClip}
                disabled={!hasNextClip}
                aria-label="Next clip"
                style={{ opacity: hasNextClip ? 1 : 0.35 }}
              >
                <FaStepForward />
              </button>
            </Tooltip>
          )}

          <span className="time-display">
            {formatTime(relativeCurrent)} / {formatTime(sceneDuration)}
          </span>

          <div className="progress" onClick={handleSeek}>
            <progress
              value={relativeCurrent}
              max={sceneDuration > 0 ? sceneDuration : 1}
            />
          </div>

          {!silent && (
          <div
            className={`volume-control${volumeOpen ? " open" : ""}`}
            ref={volumeRef}
            onMouseEnter={showVolume}
            onMouseLeave={scheduleHide}
          >
            <Tooltip content={muted ? t("player.unmute") : t("player.mute")}>
            <button
              onClick={toggleMute}
              onFocus={showVolume}
              aria-label={muted ? t("player.unmute") : t("player.mute")}
            >
              {muted || displayVolume === 0
                ? <FaVolumeMute />
                : displayVolume < 0.5 ? <FaVolumeDown /> : <FaVolumeUp />}
            </button>
            </Tooltip>

            <div className="volume-popup" aria-hidden={!volumeOpen}>
              <input
                className="volume-slider"
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={muted ? 0 : displayVolume}
                aria-label={t("player.volume")}
                tabIndex={volumeOpen ? 0 : -1}
                style={{ "--volume-fill": `${(muted ? 0 : displayVolume) * 100}%` } as React.CSSProperties}
                onPointerDown={() => { draggingRef.current = true; cancelHide(); }}
                onChange={(e) => applyVolume(parseFloat(e.target.value))}
              />
            </div>
          </div>
          )}

          <div
            className={`speed-control${speedOpen ? " open" : ""}`}
            ref={speedRef}
            onMouseEnter={showSpeed}
            onMouseLeave={scheduleSpeedHide}
          >
            <Tooltip content={t("player.speed")}>
              <button
                className={`speed-btn${playbackSpeed !== 1 ? " is-active" : ""}`}
                onClick={() => setSpeedOpen((open) => !open)}
                onFocus={showSpeed}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setPlaybackSpeed(1);
                  setSpeedOpen(false);
                }}
                aria-label={t("player.speed")}
                aria-expanded={speedOpen}
              >
                {playbackSpeed}x
              </button>
            </Tooltip>

            <div className="speed-popup" aria-hidden={!speedOpen}>
              {PLAYBACK_SPEEDS.map((speed) => (
                <button
                  key={speed}
                  className={`speed-option${playbackSpeed === speed ? " is-selected" : ""}`}
                  tabIndex={speedOpen ? 0 : -1}
                  onClick={() => {
                    setPlaybackSpeed(speed);
                    setSpeedOpen(false);
                  }}
                >
                  {speed}x
                </button>
              ))}
            </div>
          </div>

          <Tooltip content={t("player.fullscreen")} align="end">
            <button onClick={toggleFullscreen} aria-label={t("player.fullscreen")}>
              <FaExpand />
            </button>
          </Tooltip>
        </div>
      </div>

      {contextMenu && (
        <ContextMenu
          id="video-player"
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
        >
          <button
            className="episode-context-menu-item"
            onClick={() => {
              setContextMenu(null);
              togglePlay();
            }}
          >
            {playing ? <FaPause aria-hidden="true" /> : <FaPlay aria-hidden="true" />}
            {playing ? t("player.pause") : t("player.play")}
          </button>
          {!silent && (
            <button
              className="episode-context-menu-item"
              onClick={() => {
                setContextMenu(null);
                toggleMute();
              }}
            >
              {muted || displayVolume === 0 ? (
                <FaVolumeUp aria-hidden="true" />
              ) : (
                <FaVolumeMute aria-hidden="true" />
              )}
              {muted || displayVolume === 0 ? t("player.unmute") : t("player.mute")}
            </button>
          )}
          {sourcePath && (
            <>
              <div className="episode-context-menu-separator" />
              <button
                className="episode-context-menu-item"
                onClick={() => {
                  const frameTime = (sourceTimeOffset ?? 0) + (videoRef.current?.currentTime ?? current);
                  setContextMenu(null);
                  void exportVideoFrameDialog(sourcePath, frameTime);
                }}
              >
                <FaCamera aria-hidden="true" />
                Export Frame (Full Res PNG)
              </button>
              <button
                className="episode-context-menu-item"
                onClick={() => {
                  setContextMenu(null);
                  void invoke("reveal_in_file_manager", { path: sourcePath }).catch(() => {});
                }}
              >
                <FaFolderOpen aria-hidden="true" />
                Reveal Source File
              </button>
            </>
          )}
        </ContextMenu>
      )}
    </div>
  );
}
