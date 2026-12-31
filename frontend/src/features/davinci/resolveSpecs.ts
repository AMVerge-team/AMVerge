import type { ClipItem, EpisodeEntry, ScenepackEntry } from "../../types/domain";
import { flattenLeafClips, isContiguousSameSource } from "../clips/mergeClips";

/** Matches Rust's `DavinciClipSpec` (`commands/editor_import/davinci_resolve.rs`). */
export type ResolveClipSpec = {
  path: string;
  startSec?: number;
  endSec?: number;
  fallbackPath?: string;
  fallbackStartSec?: number;
  fallbackEndSec?: number;
  fallbackClips?: ResolveClipSpec[];
};

/** Matches Rust's `DavinciTimelineAddResult`. */
export type ResolveTimelineAddResult = {
  placedCount: number;
  requestedCount: number;
  timelineName: string;
  timelineCreated: boolean;
  compoundCreated: boolean;
  compoundName: string | null;
  warning: string | null;
  message: string;
};

function isFinitePositiveRange(startSec?: number, endSec?: number): boolean {
  return (
    typeof startSec === "number" &&
    typeof endSec === "number" &&
    Number.isFinite(startSec) &&
    Number.isFinite(endSec) &&
    startSec >= 0 &&
    endSec > startSec
  );
}

export function isRemoteResolveUrl(path: string): boolean {
  return /^https?:\/\//i.test(path.trim());
}

function isContiguousSameOriginalSource(leaves: ClipItem[]): boolean {
  if (!isContiguousSameSource(leaves)) return false;
  const firstOriginal = leaves[0].originalPath?.trim();
  if (!firstOriginal) return false;
  return leaves.every((leaf) => {
    if (leaf.originalPath?.trim() !== firstOriginal) return false;
    // Only collapse against originalPath when it is the real source (or a standalone source video),
    // never when originalPath is absent or ambiguous with a pre-cut clipPath.
    if (leaf.clipPath && leaf.clipPath === firstOriginal && leaf.clipMode !== "source") {
      return false;
    }
    return isFinitePositiveRange(leaf.startSec, leaf.endSec);
  });
}

function leafFallbackClip(leaf: ClipItem, originalPath: string): ResolveClipSpec | null {
  if (!leaf.clipPath || leaf.clipPath === originalPath) return null;
  const trimmed =
    typeof leaf.trimStartSec === "number" || typeof leaf.trimEndSec === "number";
  return {
    path: leaf.clipPath,
    ...(trimmed ? { startSec: leaf.trimStartSec, endSec: leaf.trimEndSec } : {}),
  };
}

/**
 * Resolves a ClipItem into original-source DaVinci Resolve timeline specs.
 * Prefers the original episode file + [startSec, endSec] so clips stay linked
 * to full source footage without exporting; attaches clipPath as a fallback if
 * the original file was moved/deleted (e.g. standalone Scenepacks).
 */
export function clipResolveSpecs(clip: ClipItem): ResolveClipSpec[] {
  if (clip.mergedClips && clip.mergedClips.length > 0) {
    const leaves = flattenLeafClips(clip);
    if (isContiguousSameOriginalSource(leaves)) {
      const sourcePath = leaves[0].originalPath!.trim();
      const startSec = leaves[0].startSec;
      const endSec = leaves[leaves.length - 1].endSec;
      if (isFinitePositiveRange(startSec, endSec)) {
        const fallbacks = leaves.map((leaf) => leafFallbackClip(leaf, sourcePath));
        const hasAllFallbacks = fallbacks.every((f): f is ResolveClipSpec => f !== null);
        return [
          {
            path: sourcePath,
            startSec,
            endSec,
            ...(hasAllFallbacks ? { fallbackClips: fallbacks } : {}),
          },
        ];
      }
    }
    return leaves.flatMap(clipResolveSpecs);
  }

  if (clip.mergedSrcs && clip.mergedSrcs.length > 0) {
    return clip.mergedSrcs.map((path) => ({ path }));
  }

  const hasTrim =
    typeof clip.trimStartSec === "number" ||
    typeof clip.trimEndSec === "number" ||
    Boolean(clip.originalRange) ||
    Boolean(clip.splitGroupId);

  // Plain no-detection imports reference the whole standalone video file unless trimmed/split.
  if (clip.clipMode === "source") {
    const sourcePath = clip.originalPath || clip.clipPath || clip.src;
    if (!hasTrim) {
      return [{ path: sourcePath }];
    }
    const startSec = typeof clip.trimStartSec === "number" ? clip.trimStartSec : clip.startSec;
    const endSec = typeof clip.trimEndSec === "number" ? clip.trimEndSec : clip.endSec;
    return isFinitePositiveRange(startSec, endSec)
      ? [{ path: sourcePath, startSec, endSec }]
      : [{ path: sourcePath }];
  }

  if (clip.originalPath && isFinitePositiveRange(clip.startSec, clip.endSec)) {
    const spec: ResolveClipSpec = {
      path: clip.originalPath,
      startSec: clip.startSec,
      endSec: clip.endSec,
    };
    if (clip.clipPath && clip.clipPath !== clip.originalPath) {
      spec.fallbackPath = clip.clipPath;
      if (typeof clip.trimStartSec === "number" || typeof clip.trimEndSec === "number") {
        spec.fallbackStartSec = clip.trimStartSec;
        spec.fallbackEndSec = clip.trimEndSec;
      }
    }
    return [spec];
  }

  if (clip.clipPath) {
    const trimmed =
      typeof clip.trimStartSec === "number" || typeof clip.trimEndSec === "number";
    return [
      {
        path: clip.clipPath,
        startSec: trimmed ? clip.trimStartSec : undefined,
        endSec: trimmed ? clip.trimEndSec : undefined,
      },
    ];
  }

  const sourcePath = clip.originalPath || clip.src;
  return isFinitePositiveRange(clip.startSec, clip.endSec)
    ? [{ path: sourcePath, startSec: clip.startSec, endSec: clip.endSec }]
    : [{ path: sourcePath }];
}

export function findRemoteResolveUrl(specs: ResolveClipSpec[]): string | null {
  for (const spec of specs) {
    const primaryRemote = isRemoteResolveUrl(spec.path);
    const hasLocalFallback =
      Boolean(spec.fallbackPath && !isRemoteResolveUrl(spec.fallbackPath)) ||
      Boolean(spec.fallbackClips?.length && spec.fallbackClips.every((fb) => !isRemoteResolveUrl(fb.path)));
    if (primaryRemote && !hasLocalFallback) {
      return spec.path;
    }
  }
  return null;
}

function stripExt(name: string): string {
  return name.replace(/\.[^./\\]+$/, "").trim();
}

export function collectSelectedResolveClips(params: {
  activePage: string;
  clips: ClipItem[];
  selectedClips: Set<string>;
  episodes: EpisodeEntry[];
  selectedClipsByEpisode: Record<string, string[]>;
  openedScenepack?: ScenepackEntry | null;
}): { clips: ClipItem[]; defaultCompoundName: string } {
  const {
    activePage,
    clips,
    selectedClips,
    episodes,
    selectedClipsByEpisode,
    openedScenepack,
  } = params;

  if (activePage === "home") {
    const picked: ClipItem[] = [];
    const matchedEpisodes: EpisodeEntry[] = [];
    for (const ep of episodes) {
      const ids = selectedClipsByEpisode[ep.id];
      if (!ids || ids.length === 0) continue;
      const idSet = new Set(ids);
      const valid = ep.clips.filter((c) => idSet.has(c.id));
      if (valid.length > 0) {
        matchedEpisodes.push(ep);
        picked.push(...valid);
      }
    }
    if (picked.length > 0) {
      const defaultCompoundName =
        matchedEpisodes.length === 1
          ? stripExt(matchedEpisodes[0].displayName) || "AMVerge Clips"
          : "AMVerge Clips";
      return { clips: picked, defaultCompoundName };
    }
  }

  const picked = clips.filter((c) => selectedClips.has(c.id));
  if (activePage === "scenepacks" && openedScenepack?.name?.trim()) {
    return { clips: picked, defaultCompoundName: openedScenepack.name.trim() };
  }
  const firstStem = picked[0]?.originalName ? stripExt(picked[0].originalName) : "";
  const allSameSource =
    picked.length > 0 &&
    picked.every((c) => (c.originalPath || c.src) === (picked[0].originalPath || picked[0].src));
  return {
    clips: picked,
    defaultCompoundName: allSameSource && firstStem ? firstStem : "AMVerge Clips",
  };
}
