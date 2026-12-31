import { create } from "zustand";

/** webp generation progress for the bg bar, counted per burst; its own store so ticks only re-render the bar */
export type WebpLoadingStore = {
  total: number;
  done: number;
  /** queue instance that last published progress, so hiding/unmounting only clears its own counts */
  owner: symbol | null;
  /** the card is hidden: true while generation is paused */
  dismissed: boolean;
  /** the episode whose webp generation was paused by closing the card; no new encodes start while set */
  pausedEpisodeId: string | null;
  setProgress: (total: number, done: number, owner?: symbol | null) => void;
  clearProgressIfOwner: (owner: symbol) => void;
  pause: (episodeId: string | null) => void;
  resume: () => void;
  reset: () => void;
};

export const useWebpLoadingStore = create<WebpLoadingStore>((set) => ({
  total: 0,
  done: 0,
  owner: null,
  dismissed: false,
  pausedEpisodeId: null,
  setProgress: (total, done, owner = null) =>
    set((s) =>
      s.total === total && s.done === done && s.owner === owner
        ? s
        : { total, done, owner },
    ),
  clearProgressIfOwner: (owner) =>
    set((s) => (s.owner === owner ? { total: 0, done: 0, owner: null } : s)),
  pause: (episodeId) => set({ dismissed: true, pausedEpisodeId: episodeId }),
  resume: () => set({ dismissed: false, pausedEpisodeId: null }),
  // called when the queue resets (episode switch / new import): the next episode starts unpaused
  reset: () =>
    set((s) =>
      s.total === 0 && s.done === 0 && s.owner === null && !s.dismissed && s.pausedEpisodeId === null
        ? s
        : { total: 0, done: 0, owner: null, dismissed: false, pausedEpisodeId: null },
    ),
}));
