import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { FaUndo, SplitClipIcon } from "../icons/animated";
import Tooltip from "../common/Tooltip";
import type { ClipItem } from "../../types/domain";
import { isMergedClip } from "../../features/clips/mergeClips";
import { isSplitClip, isTrimmedClip } from "../../features/clips/splitTrimClips";

const MIN_TRIM_SEC = 0.1;
const FRAME_STEP_SEC = 1 / 24;

function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

type ClipFilmstripBarProps = {
  clip: ClipItem;
  /** absolute path of the video currently playing in VideoPlayer */
  videoPath: string | null;
  /** window [start, end] inside `videoPath` corresponding to 0..clipDuration of this clip */
  windowStart: number;
  windowEnd: number;
  /** current VideoPlayer time (in `videoPath` coordinates) */
  currentTime: number;
  /** seek VideoPlayer to an absolute time inside `videoPath` */
  onSeek: (absTime: number) => void;
  /** called while dragging trim handles so VideoPlayer can loop inside [absIn, absOut] */
  onDraftRangeChange?: (range: { start: number; end: number } | null) => void;
  /** true while pointer-dragging playhead or In/Out brackets so player holds the exact frame */
  onScrubbingChange?: (scrubbing: boolean) => void;
  onSplitAt: (relSplitSec: number, clipDuration: number) => void;
  onTrimCommit: (relIn: number, relOut: number, clipDuration: number, keepCutParts: boolean) => void;
  onResetTrim: () => void;
  onRestoreSplit: () => void;
};

export function ClipFilmstripBar({
  clip,
  videoPath,
  windowStart,
  windowEnd,
  currentTime,
  onSeek,
  onDraftRangeChange,
  onScrubbingChange,
  onSplitAt,
  onTrimCommit,
  onResetTrim,
  onRestoreSplit,
}: ClipFilmstripBarProps) {
  const duration = Math.max(0, windowEnd - windowStart);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const [filmstripUrl, setFilmstripUrl] = useState<string | null>(null);
  const [draftIn, setDraftIn] = useState(0);
  const [draftOut, setDraftOut] = useState(duration);
  const [dragging, setDragging] = useState<"playhead" | "in" | "out" | null>(null);

  // reset handles whenever the focused clip or its bounds change
  useEffect(() => {
    setDraftIn(0);
    setDraftOut(duration);
    onDraftRangeChange?.(null);
  }, [clip.id, windowStart, windowEnd, duration, onDraftRangeChange]);

  // load tiled filmstrip image in the background
  useEffect(() => {
    if (!videoPath || duration <= 0.05 || isMergedClip(clip)) {
      setFilmstripUrl(null);
      return;
    }
    let cancelled = false;
    setFilmstripUrl(null);
    invoke<string>("generate_clip_filmstrip", {
      videoPath,
      startSec: windowStart > 0 ? windowStart : undefined,
      endSec: windowEnd > 0 ? windowEnd : undefined,
      frameCount: 10,
    })
      .then((path) => {
        if (!cancelled && path) setFilmstripUrl(convertFileSrc(path));
      })
      .catch(() => {
        if (!cancelled) setFilmstripUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [videoPath, windowStart, windowEnd, duration, clip]);

  const relTime = Math.max(0, Math.min(duration, currentTime - windowStart));
  const hasPendingTrim = duration > MIN_TRIM_SEC && (draftIn >= 0.05 || duration - draftOut >= 0.05);
  const canSplit = duration > MIN_TRIM_SEC * 2 && relTime >= MIN_TRIM_SEC && duration - relTime >= MIN_TRIM_SEC;

  const clientXToRel = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || duration <= 0) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return ratio * duration;
    },
    [duration],
  );

  useEffect(() => {
    onScrubbingChange?.(dragging !== null);
    return () => {
      if (dragging !== null) onScrubbingChange?.(false);
    };
  }, [dragging, onScrubbingChange]);

  // pointer drag handling for playhead & left/right trim brackets
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const t = clientXToRel(e.clientX);
      if (dragging === "playhead") {
        const clamped = Math.max(draftIn, Math.min(draftOut, t));
        onSeek(windowStart + clamped);
      } else if (dragging === "in") {
        const nextIn = Math.max(0, Math.min(draftOut - MIN_TRIM_SEC, t));
        setDraftIn(nextIn);
        onDraftRangeChange?.({ start: windowStart + nextIn, end: windowStart + draftOut });
        onSeek(windowStart + nextIn);
      } else if (dragging === "out") {
        const nextOut = Math.min(duration, Math.max(draftIn + MIN_TRIM_SEC, t));
        setDraftOut(nextOut);
        onDraftRangeChange?.({ start: windowStart + draftIn, end: windowStart + nextOut });
        onSeek(windowStart + nextOut);
      }
    };
    const onUp = () => setDragging(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging, clientXToRel, draftIn, draftOut, duration, windowStart, onSeek, onDraftRangeChange]);

  // After Effects / Premiere / LosslessCut keyboard shortcuts when preview clip is focused
  useEffect(() => {
    if (isMergedClip(clip) || duration <= MIN_TRIM_SEC) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (document.querySelector(".modal-overlay, .command-palette-overlay")) return;

      const key = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;

      // Frame step backward: PageUp, Left, comma (Shift = 10 frames, AE PageUp/Cmd+Left)
      if (e.key === "PageUp" || e.key === "ArrowLeft" || (!mod && e.key === ",")) {
        e.preventDefault();
        const step = e.shiftKey ? FRAME_STEP_SEC * 10 : FRAME_STEP_SEC;
        onSeek(windowStart + Math.max(draftIn, relTime - step));
      } else if (e.key === "PageDown" || e.key === "ArrowRight" || (!mod && e.key === ".")) {
        e.preventDefault();
        const step = e.shiftKey ? FRAME_STEP_SEC * 10 : FRAME_STEP_SEC;
        onSeek(windowStart + Math.min(draftOut, relTime + step));
      } else if (e.key === "Home") {
        e.preventDefault();
        onSeek(windowStart + draftIn);
      } else if (e.key === "End") {
        e.preventDefault();
        onSeek(windowStart + draftOut);
      } else if (
        // Set In handle: I, B (AE work area start), or Alt+[ (AE trim in)
        (!mod && !e.altKey && (key === "i" || key === "b")) ||
        (e.altKey && e.key === "[")
      ) {
        e.preventDefault();
        const nextIn = Math.max(0, Math.min(draftOut - MIN_TRIM_SEC, relTime));
        setDraftIn(nextIn);
        onDraftRangeChange?.({ start: windowStart + nextIn, end: windowStart + draftOut });
      } else if (
        // Set Out handle: O, N (AE work area end), or Alt+] (AE trim out)
        (!mod && !e.altKey && (key === "o" || key === "n")) ||
        (e.altKey && e.key === "]")
      ) {
        e.preventDefault();
        const nextOut = Math.min(duration, Math.max(draftIn + MIN_TRIM_SEC, relTime));
        setDraftOut(nextOut);
        onDraftRangeChange?.({ start: windowStart + draftIn, end: windowStart + nextOut });
      } else if (
        // Split at playhead: S, Cmd/Ctrl+Shift+D (AE Split Layer), or Cmd/Ctrl+Shift+K (Premiere)
        (!mod && !e.altKey && key === "s") ||
        (mod && e.shiftKey && (key === "d" || key === "k"))
      ) {
        if (!canSplit) return;
        e.preventDefault();
        onSplitAt(relTime, duration);
      } else if (e.key === "Enter" && hasPendingTrim) {
        e.preventDefault();
        onTrimCommit(draftIn, draftOut, duration, e.shiftKey);
      } else if (e.key === "Escape" && hasPendingTrim) {
        e.preventDefault();
        setDraftIn(0);
        setDraftOut(duration);
        onDraftRangeChange?.(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    clip,
    duration,
    draftIn,
    draftOut,
    relTime,
    windowStart,
    canSplit,
    hasPendingTrim,
    onSeek,
    onDraftRangeChange,
    onSplitAt,
    onTrimCommit,
  ]);

  if (isMergedClip(clip) || duration <= 0.05) return null;

  const inPct = (draftIn / duration) * 100;
  const outPct = (draftOut / duration) * 100;
  const playheadPct = (relTime / duration) * 100;
  const trimmed = isTrimmedClip(clip);
  const split = isSplitClip(clip);

  return (
    <div className="clip-filmstrip-bar">
      <div
        ref={trackRef}
        className="clip-filmstrip-track"
        onPointerDown={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("[data-trim-handle]")) return;
          e.preventDefault();
          const t = clientXToRel(e.clientX);
          onSeek(windowStart + Math.max(draftIn, Math.min(draftOut, t)));
          setDragging("playhead");
        }}
      >
        {filmstripUrl && (
          <img className="clip-filmstrip-img" src={filmstripUrl} alt="" draggable={false} />
        )}

        {/* Dimmed cut-off masks outside [draftIn, draftOut] */}
        {inPct > 0.2 && (
          <div className="clip-filmstrip-mask left" style={{ width: `${inPct}%` }} />
        )}
        {outPct < 99.8 && (
          <div className="clip-filmstrip-mask right" style={{ width: `${100 - outPct}%` }} />
        )}

        {/* Active kept region border */}
        <div
          className={`clip-filmstrip-window${hasPendingTrim ? " is-trimming" : ""}`}
          style={{ left: `${inPct}%`, width: `${Math.max(0, outPct - inPct)}%` }}
        />

        {/* Left In trim bracket */}
        <div
          data-trim-handle="in"
          className="clip-trim-handle left"
          style={{ left: `${inPct}%` }}
          title="Drag to trim start (or press I at playhead)"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragging("in");
          }}
        >
          <span className="clip-trim-grip" />
        </div>

        {/* Right Out trim bracket */}
        <div
          data-trim-handle="out"
          className="clip-trim-handle right"
          style={{ left: `${outPct}%` }}
          title="Drag to trim end (or press O at playhead)"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragging("out");
          }}
        >
          <span className="clip-trim-grip" />
        </div>

        {/* Playhead needle */}
        <div
          className="clip-filmstrip-playhead"
          style={{ left: `${playheadPct}%` }}
        />
      </div>

      <div className="clip-filmstrip-controls">
        <span className="clip-filmstrip-time">
          {hasPendingTrim
            ? `${fmtSec(draftIn)} → ${fmtSec(draftOut)} (${(draftOut - draftIn).toFixed(1)}s)`
            : `${fmtSec(relTime)} / ${fmtSec(duration)}`}
        </span>

        <div className="clip-filmstrip-actions">
          {hasPendingTrim ? (
            <>
              <Tooltip content="Keep only the selected range (Enter)">
                <button
                  type="button"
                  className="clip-edit-btn primary"
                  onClick={() => onTrimCommit(draftIn, draftOut, duration, false)}
                >
                  Trim
                </button>
              </Tooltip>
              <Tooltip content="Trim and keep the cut-off side(s) as separate clips (Shift+Enter)">
                <button
                  type="button"
                  className="clip-edit-btn"
                  onClick={() => onTrimCommit(draftIn, draftOut, duration, true)}
                >
                  <SplitClipIcon />
                  <span>Trim &amp; Keep Parts</span>
                </button>
              </Tooltip>
              <Tooltip content="Reset trim handles (Esc)">
                <button
                  type="button"
                  className="clip-edit-btn icon-only"
                  onClick={() => {
                    setDraftIn(0);
                    setDraftOut(duration);
                    onDraftRangeChange?.(null);
                  }}
                  aria-label="Reset handles"
                >
                  <FaUndo />
                </button>
              </Tooltip>
            </>
          ) : (
            <>
              <Tooltip content="Split clip at playhead into 2 clips (Press S)">
                <button
                  type="button"
                  className="clip-edit-btn primary"
                  disabled={!canSplit}
                  onClick={() => onSplitAt(relTime, duration)}
                >
                  <SplitClipIcon />
                  <span>Split</span>
                </button>
              </Tooltip>
              {trimmed && (
                <Tooltip content="Restore original pre-trim bounds">
                  <button type="button" className="clip-edit-btn" onClick={onResetTrim}>
                    <FaUndo />
                    <span>Reset Trim</span>
                  </button>
                </Tooltip>
              )}
              {split && (
                <Tooltip content="Collapse split pieces back into the original clip">
                  <button type="button" className="clip-edit-btn" onClick={onRestoreSplit}>
                    <FaUndo />
                    <span>Restore</span>
                  </button>
                </Tooltip>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
