import { create } from "zustand";

/** animated webp previews by clip id, filled by the grid's queue and read by tiles and the preview panel */
export type ScenePreviewStore = {
  animatedByClipId: Record<string, string>;
  /** bumped when preview caches are cleared on disk so in-memory queues drop deleted paths */
  cacheGeneration: number;
  setAnimated: (clipId: string, path: string) => void;
  /** merges many entries in one commit, so a cache prime renders once */
  setAnimatedMany: (entries: Array<[string, string]>) => void;
  clearClip: (clipId: string) => void;
  reset: () => void;
  invalidateCache: () => void;
};

export const useScenePreviewStore = create<ScenePreviewStore>((set) => ({
  animatedByClipId: {},
  cacheGeneration: 0,
  setAnimated: (clipId, path) =>
    set((s) =>
      s.animatedByClipId[clipId] === path
        ? s
        : { animatedByClipId: { ...s.animatedByClipId, [clipId]: path } }
    ),
  setAnimatedMany: (entries) =>
    set((s) => {
      let next = s.animatedByClipId;
      let changed = false;
      for (const [clipId, path] of entries) {
        if (next[clipId] === path) continue;
        if (!changed) {
          next = { ...s.animatedByClipId };
          changed = true;
        }
        next[clipId] = path;
      }
      return changed ? { animatedByClipId: next } : s;
    }),
  clearClip: (clipId) =>
    set((s) => {
      if (!(clipId in s.animatedByClipId)) return s;
      const next = { ...s.animatedByClipId };
      delete next[clipId];
      return { animatedByClipId: next };
    }),
  reset: () => set({ animatedByClipId: {} }),
  invalidateCache: () =>
    set((s) => ({
      animatedByClipId: {},
      cacheGeneration: s.cacheGeneration + 1,
    })),
}));
