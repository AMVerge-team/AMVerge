import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { ClipItem, SkipRange, SkipRangeKind } from "../../types/domain";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";

type SkipFilterState = {
  /** when true (default), clips inside detected OP/ED/preview ranges are hidden in Library */
  hideSkipRanges: boolean;
  toggleHideSkipRanges: () => void;
};

export const useSkipFilterStore = create<SkipFilterState>((set) => ({
  hideSkipRanges: true,
  toggleHideSkipRanges: () => set((s) => ({ hideSkipRanges: !s.hideSkipRanges })),
}));

/** Returns the skip kind if >= 50% of the clip's duration falls inside a detected skip range. */
export function clipSkipKind(
  clip: Pick<ClipItem, "startSec" | "endSec">,
  ranges: SkipRange[] | undefined,
): SkipRangeKind | null {
  if (!ranges || ranges.length === 0) return null;
  const start = clip.startSec;
  const end = clip.endSec;
  if (typeof start !== "number" || typeof end !== "number" || !(end > start)) return null;
  const dur = end - start;
  for (const r of ranges) {
    const overlap = Math.min(end, r.endSec) - Math.max(start, r.startSec);
    if (overlap > 0 && overlap / dur >= 0.5) {
      return r.kind;
    }
  }
  return null;
}

const inFlightProbes = new Set<string>();

/** Probes MKV/MP4 chapters once per episode and persists `skipRanges` onto the EpisodeEntry. */
export async function ensureEpisodeSkipRanges(episodeId: string, videoPath: string): Promise<void> {
  if (!episodeId || !videoPath || inFlightProbes.has(episodeId)) return;
  const current = useEpisodePanelRuntimeStore.getState().episodes.find((e) => e.id === episodeId);
  if (!current || current.skipRanges !== undefined) return;

  inFlightProbes.add(episodeId);
  try {
    const ranges = await invoke<SkipRange[]>("detect_skip_ranges", { videoPath });
    useEpisodePanelRuntimeStore.setState((s) => ({
      episodes: s.episodes.map((ep) =>
        ep.id === episodeId ? { ...ep, skipRanges: ranges } : ep,
      ),
    }));
  } catch (err) {
    console.warn("detect_skip_ranges failed:", err);
  } finally {
    inFlightProbes.delete(episodeId);
  }
}
