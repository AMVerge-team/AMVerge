import { invoke } from "@tauri-apps/api/core";
import type { ClipItem } from "../../types/domain";
import { useAppStateStore } from "../../stores/appStore";
import { useScenePreviewStore } from "../../stores/scenePreviewStore";
import { syncEpisodeClips } from "./mergeClips";

const MIN_SEGMENT_SEC = 0.1;

export function isTrimmedClip(clip: ClipItem | null | undefined): boolean {
  if (!clip) return false;
  return Boolean(clip.originalRange);
}

export function isSplitClip(clip: ClipItem | null | undefined): boolean {
  if (!clip) return false;
  return Boolean(clip.splitGroupId && clip.splitParent);
}

/**
 * Returns the clip's playable [start, end] window in the coordinate space of its active video file
 * (`clip.clipPath` when materialized, or `clip.src` when uncut/webp).
 */
export function clipPlayWindow(clip: ClipItem, mediaDuration?: number): { start: number; end: number } {
  if (clip.clipPath) {
    const start = typeof clip.trimStartSec === "number" ? Math.max(0, clip.trimStartSec) : 0;
    const end =
      typeof clip.trimEndSec === "number"
        ? clip.trimEndSec
        : typeof mediaDuration === "number" && mediaDuration > 0
          ? mediaDuration
          : typeof clip.startSec === "number" && typeof clip.endSec === "number" && clip.endSec > clip.startSec
            ? clip.endSec - clip.startSec
            : 0;
    return { start, end: Math.max(start, end) };
  }
  const start = typeof clip.startSec === "number" ? Math.max(0, clip.startSec) : 0;
  const end =
    typeof clip.endSec === "number"
      ? clip.endSec
      : typeof mediaDuration === "number" && mediaDuration > 0
        ? mediaDuration
        : start;
  return { start, end: Math.max(start, end) };
}

function makeSlice(
  base: ClipItem,
  relStart: number,
  relEnd: number,
  clipDuration: number,
  opts: {
    newId?: boolean;
    keepOriginalRange?: boolean;
    splitGroupId?: string;
    splitParent?: ClipItem;
  },
): ClipItem {
  const id = opts.newId
    ? `split_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
    : base.id;

  if (base.clipPath) {
    const curStart = typeof base.trimStartSec === "number" ? base.trimStartSec : 0;
    const nextTrimStart = Math.max(0, curStart + relStart);
    const nextTrimEnd = Math.min(curStart + clipDuration, curStart + relEnd);
    const origStartSec = typeof base.startSec === "number" ? base.startSec : undefined;
    const nextStartSec = origStartSec !== undefined ? origStartSec + relStart : undefined;
    const nextEndSec = origStartSec !== undefined ? origStartSec + relEnd : undefined;

    return {
      ...base,
      id,
      trimStartSec: nextTrimStart,
      trimEndSec: nextTrimEnd,
      startSec: nextStartSec,
      endSec: nextEndSec,
      originalRange: opts.keepOriginalRange
        ? base.originalRange ?? {
            startSec: base.startSec,
            endSec: base.endSec,
            trimStartSec: base.trimStartSec,
            trimEndSec: base.trimEndSec,
            thumbnail: base.thumbnail,
          }
        : undefined,
      splitGroupId: opts.splitGroupId,
      splitParent: opts.splitParent,
    };
  }

  // Uncut / webp_files mode: slice directly on source timestamps
  const curStart = typeof base.startSec === "number" ? base.startSec : 0;
  const nextStartSec = Math.max(0, curStart + relStart);
  const nextEndSec = curStart + relEnd;
  return {
    ...base,
    id,
    startSec: nextStartSec,
    endSec: nextEndSec,
    originalRange: opts.keepOriginalRange
      ? base.originalRange ?? {
          startSec: base.startSec,
          endSec: base.endSec,
          thumbnail: base.thumbnail,
        }
      : undefined,
    splitGroupId: opts.splitGroupId,
    splitParent: opts.splitParent,
  };
}

/**
 * Splits a clip at `relSplitSec` (0..clipDuration) into [left, right] in-place.
 */
export function splitClipInList(
  clips: ClipItem[],
  clipId: string,
  relSplitSec: number,
  clipDuration: number,
): { nextClips: ClipItem[]; left: ClipItem; right: ClipItem } | null {
  const idx = clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return null;
  const target = clips[idx];
  if (relSplitSec < MIN_SEGMENT_SEC || clipDuration - relSplitSec < MIN_SEGMENT_SEC) {
    return null;
  }

  const groupId = target.splitGroupId ?? `spgrp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const parentSnapshot = target.splitParent ?? { ...target };

  const left = makeSlice(target, 0, relSplitSec, clipDuration, {
    newId: true,
    splitGroupId: groupId,
    splitParent: parentSnapshot,
  });
  const right = makeSlice(target, relSplitSec, clipDuration, clipDuration, {
    newId: true,
    splitGroupId: groupId,
    splitParent: parentSnapshot,
  });

  const nextClips = [...clips.slice(0, idx), left, right, ...clips.slice(idx + 1)];
  return { nextClips, left, right };
}

/**
 * Trims a clip to [relInSec, relOutSec] (within 0..clipDuration).
 * When `keepCutParts` is true, any discarded left/right piece (>= 0.1s) is also kept as a sibling clip!
 */
export function trimClipInList(
  clips: ClipItem[],
  clipId: string,
  relInSec: number,
  relOutSec: number,
  clipDuration: number,
  keepCutParts: boolean,
): { nextClips: ClipItem[]; kept: ClipItem; created: ClipItem[] } | null {
  const idx = clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return null;
  const target = clips[idx];
  if (relOutSec - relInSec < MIN_SEGMENT_SEC) return null;

  const hasLeftCut = relInSec >= MIN_SEGMENT_SEC;
  const hasRightCut = clipDuration - relOutSec >= MIN_SEGMENT_SEC;
  if (!hasLeftCut && !hasRightCut) return null;

  if (!keepCutParts) {
    const kept = makeSlice(target, relInSec, relOutSec, clipDuration, {
      newId: false,
      keepOriginalRange: true,
      splitGroupId: target.splitGroupId,
      splitParent: target.splitParent,
    });
    const nextClips = [...clips.slice(0, idx), kept, ...clips.slice(idx + 1)];
    return { nextClips, kept, created: [] };
  }

  // Trim & Keep Cut Parts: produce 2 or 3 sibling clips linked by splitGroupId
  const groupId = target.splitGroupId ?? `spgrp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const parentSnapshot = target.splitParent ?? { ...target };
  const pieces: ClipItem[] = [];
  const created: ClipItem[] = [];

  if (hasLeftCut) {
    const left = makeSlice(target, 0, relInSec, clipDuration, {
      newId: true,
      splitGroupId: groupId,
      splitParent: parentSnapshot,
    });
    pieces.push(left);
    created.push(left);
  }

  const kept = makeSlice(target, relInSec, relOutSec, clipDuration, {
    newId: true,
    splitGroupId: groupId,
    splitParent: parentSnapshot,
  });
  pieces.push(kept);

  if (hasRightCut) {
    const right = makeSlice(target, relOutSec, clipDuration, clipDuration, {
      newId: true,
      splitGroupId: groupId,
      splitParent: parentSnapshot,
    });
    pieces.push(right);
    created.push(right);
  }

  const nextClips = [...clips.slice(0, idx), ...pieces, ...clips.slice(idx + 1)];
  return { nextClips, kept, created };
}

/** Restores a trimmed clip back to its pre-trim bounds. */
export function resetTrimInList(clips: ClipItem[], clipId: string): { nextClips: ClipItem[]; restored: ClipItem } | null {
  const idx = clips.findIndex((c) => c.id === clipId);
  if (idx < 0) return null;
  const target = clips[idx];
  if (!target.originalRange) return null;

  const restored: ClipItem = {
    ...target,
    startSec: target.originalRange.startSec,
    endSec: target.originalRange.endSec,
    trimStartSec: target.originalRange.trimStartSec,
    trimEndSec: target.originalRange.trimEndSec,
    thumbnail: target.originalRange.thumbnail ?? target.thumbnail,
    originalRange: undefined,
  };
  const nextClips = [...clips.slice(0, idx), restored, ...clips.slice(idx + 1)];
  return { nextClips, restored };
}

/** Collapses all sibling clips sharing `splitGroupId` back into the original pre-split clip. */
export function restoreSplitGroupInList(
  clips: ClipItem[],
  clipId: string,
): { nextClips: ClipItem[]; restored: ClipItem } | null {
  const target = clips.find((c) => c.id === clipId);
  if (!target || !target.splitGroupId || !target.splitParent) return null;

  const groupId = target.splitGroupId;
  const restored = { ...target.splitParent };
  const firstIdx = clips.findIndex((c) => c.splitGroupId === groupId);
  if (firstIdx < 0) return null;

  const nextClips: ClipItem[] = [];
  let inserted = false;
  for (let i = 0; i < clips.length; i++) {
    if (clips[i].splitGroupId === groupId) {
      if (!inserted && i === firstIdx) {
        nextClips.push(restored);
        inserted = true;
      }
      continue;
    }
    nextClips.push(clips[i]);
  }
  return { nextClips, restored };
}

/** Clears cached WebP preview for a modified clip and asynchronously fetches a real poster frame for its new start time. */
export function refreshClipThumbnailAsync(episodeId: string | null | undefined, clip: ClipItem) {
  useScenePreviewStore.getState().clearClip(clip.id);
  const videoPath = clip.clipPath || clip.originalPath || clip.src;
  const timeSec = clip.clipPath
    ? (typeof clip.trimStartSec === "number" ? clip.trimStartSec : 0)
    : (typeof clip.startSec === "number" ? clip.startSec : 0);
  if (!videoPath || timeSec <= 0.05) return;

  void invoke<string>("extract_clip_thumbnail", { videoPath, timeSec })
    .then((thumbPath) => {
      if (!thumbPath) return;
      const cur = useAppStateStore.getState().clips;
      if (!cur.some((c) => c.id === clip.id)) return;
      const next = cur.map((c) => (c.id === clip.id ? { ...c, thumbnail: thumbPath, thumbnailReady: true } : c));
      syncEpisodeClips(episodeId, next);
    })
    .catch((err) => console.warn("extract_clip_thumbnail failed:", err));
}
