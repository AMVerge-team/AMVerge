import type { ClipItem } from "../../types/domain";
import { useAppStateStore } from "../../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";

export type MergePreviewSegment = {
  path: string;
  startSec?: number;
  endSec?: number;
};

export function isMergedClip(clip: ClipItem | null | undefined): boolean {
  return Boolean(clip && ((clip.mergedClips && clip.mergedClips.length > 1) || (clip.mergedSrcs && clip.mergedSrcs.length > 1)));
}

export function flattenLeafClips(clip: ClipItem): ClipItem[] {
  if (clip.mergedClips && clip.mergedClips.length > 0) {
    return clip.mergedClips.flatMap(flattenLeafClips);
  }
  return [clip];
}

export function isContiguousSameSource(leaves: ClipItem[]): boolean {
  if (leaves.length < 2) return false;
  const firstSource = leaves[0].originalPath || leaves[0].src;
  if (!firstSource) return false;
  for (let i = 0; i < leaves.length; i++) {
    const c = leaves[i];
    if ((c.originalPath || c.src) !== firstSource) return false;
    if (typeof c.startSec !== "number" || typeof c.endSec !== "number") return false;
    if (i > 0) {
      const prev = leaves[i - 1];
      if (Math.abs((prev.endSec ?? 0) - c.startSec) > 0.08) return false;
    }
  }
  return true;
}

export function mergedDurationSec(clip: ClipItem): number | null {
  const leaves = flattenLeafClips(clip);
  let total = 0;
  for (const c of leaves) {
    if (typeof c.startSec !== "number" || typeof c.endSec !== "number") return null;
    total += Math.max(0, c.endSec - c.startSec);
  }
  return total;
}

export function mergedSceneLabel(clip: ClipItem): string {
  const leaves = flattenLeafClips(clip);
  const nums = leaves
    .map((c) => (typeof c.sceneIndex === "number" ? String(c.sceneIndex + 1) : null))
    .filter((x): x is string => x !== null);
  if (nums.length === 0) return `×${leaves.length}`;
  if (nums.length <= 4) return nums.join("+");
  return `${nums.slice(0, 3).join("+")}+… (${leaves.length})`;
}

export function buildMergeSegments(clip: ClipItem): MergePreviewSegment[] {
  if ((!clip.mergedClips || clip.mergedClips.length === 0) && clip.mergedSrcs && clip.mergedSrcs.length > 0) {
    return clip.mergedSrcs.map((path) => ({ path }));
  }
  const leaves = flattenLeafClips(clip);
  // contiguous scenes from the same source episode: read one continuous range from the source
  // instead of concatenating pre-cut mp4s (eliminates AAC priming/padding audio cuts at joins)
  if (isContiguousSameSource(leaves)) {
    const sourcePath = leaves[0].originalPath || leaves[0].src;
    const startSec = leaves[0].startSec;
    const endSec = leaves[leaves.length - 1].endSec;
    if (sourcePath && typeof startSec === "number" && typeof endSec === "number" && endSec > startSec) {
      return [{ path: sourcePath, startSec, endSec }];
    }
  }
  return leaves.map((c) => {
    if (c.clipPath) {
      const hasTrim = typeof c.trimStartSec === "number" || typeof c.trimEndSec === "number";
      return {
        path: c.clipPath,
        startSec: hasTrim ? c.trimStartSec : undefined,
        endSec: hasTrim ? c.trimEndSec : undefined,
      };
    }
    return {
      path: c.originalPath || c.src,
      startSec: typeof c.startSec === "number" ? c.startSec : undefined,
      endSec: typeof c.endSec === "number" ? c.endSec : undefined,
    };
  });
}

export function mergeClipsInList(
  clips: ClipItem[],
  orderedIds: string[],
): { nextClips: ClipItem[]; unified: ClipItem } | null {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const picked: ClipItem[] = [];
  for (const id of orderedIds) {
    const c = byId.get(id);
    if (c) picked.push(c);
  }
  if (picked.length < 2) return null;

  const pickedIdSet = new Set(picked.map((c) => c.id));
  const earliestIndex = clips.findIndex((c) => pickedIdSet.has(c.id));
  if (earliestIndex < 0) return null;

  const leaves = picked.flatMap(flattenLeafClips);
  const first = leaves[0];
  const last = leaves[leaves.length - 1];
  const allHaveClipPath = leaves.every((c) => Boolean(c.clipPath));
  const contiguous = isContiguousSameSource(leaves);

  const id = `merged_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const unified: ClipItem = {
    id,
    src: first.src,
    thumbnail: first.thumbnail,
    originalName: first.originalName,
    originalPath: first.originalPath,
    sceneIndex: first.sceneIndex,
    startSec: contiguous ? first.startSec : first.startSec,
    endSec: contiguous ? last.endSec : undefined,
    thumbnailReady: leaves.some((c) => c.thumbnailReady),
    mergedClips: leaves,
    mergedSrcs: allHaveClipPath ? leaves.map((c) => c.clipPath as string) : undefined,
    clipMode: allHaveClipPath ? "merged" : first.clipMode,
    episodeId: first.episodeId,
    sourceKind: first.sourceKind,
  };

  const nextClips: ClipItem[] = [];
  let inserted = false;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (pickedIdSet.has(c.id)) {
      if (!inserted && i === earliestIndex) {
        nextClips.push(unified);
        inserted = true;
      }
      continue;
    }
    nextClips.push(c);
  }
  if (!inserted) nextClips.push(unified);

  return { nextClips, unified };
}

export function unmergeClipInList(
  clips: ClipItem[],
  unifiedId: string,
): { nextClips: ClipItem[]; restored: ClipItem[] } | null {
  const idx = clips.findIndex((c) => c.id === unifiedId);
  if (idx < 0) return null;
  const target = clips[idx];
  if (!target.mergedClips || target.mergedClips.length < 2) return null;

  const restored = target.mergedClips;
  const nextClips = [...clips.slice(0, idx), ...restored, ...clips.slice(idx + 1)];
  return { nextClips, restored };
}

/** Update both runtime clip grid and the persisted EpisodeEntry (preserving unchanged episodes' references). */
export function syncEpisodeClips(episodeId: string | null | undefined, nextClips: ClipItem[]) {
  useAppStateStore.getState().setClips(nextClips);
  if (!episodeId) return;
  useEpisodePanelRuntimeStore.setState((s) => ({
    episodes: s.episodes.map((ep) =>
      ep.id === episodeId ? { ...ep, clips: nextClips } : ep,
    ),
  }));
}
