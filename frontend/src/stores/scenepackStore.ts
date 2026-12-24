import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ScenepackEntry, ScenepackFolder, ScenepackClip } from "../types/domain";

export type ScenepacksState = {
  scenepacks: ScenepackEntry[];
  scenepackFolders: ScenepackFolder[];
  selectedScenepackId: string | null;
  selectedScenepackFolderId: string | null;
  openedScenepackId: string | null;
  /** optional pinned pack for 1-click quick-add from Library and Scene Scout */
  activeTargetScenepackId: string | null;
};

export type ScenepacksStore = ScenepacksState & {
  /** runtime-only flag: pauses localStorage writes while the walkthrough sandbox is active */
  tourActive: boolean;
  addScenepack: (name: string, folderId: string | null) => string;
  removeScenepack: (id: string) => void;
  renameScenepack: (id: string, name: string) => void;
  /** pass null to fall back to the first clip's thumbnail */
  setScenepackThumbnail: (id: string, thumbnail: string | null) => void;
  addClipToScenepack: (scenepackId: string, clip: ScenepackClip) => void;
  addClipsToScenepack: (scenepackId: string, clips: ScenepackClip[]) => void;
  removeClipFromScenepack: (scenepackId: string, episodeId: string, sceneIndex: number) => void;
  removeClipFromScenepackByIndex: (scenepackId: string, index: number) => void;
  /** batch form; removes all indexes in one pass since splicing one at a time shifts the rest */
  removeClipsFromScenepackByIndexes: (scenepackId: string, indexes: number[]) => void;
  reorderScenepackClips: (scenepackId: string, fromIndex: number, toIndex: number) => void;
  moveScenepackToFolder: (scenepackId: string, folderId: string | null) => void;
  moveScenepack: (scenepackId: string, folderId: string | null, beforeScenepackId?: string) => void;

  setScenepackFolders: (folders: ScenepackFolder[] | ((prev: ScenepackFolder[]) => ScenepackFolder[])) => void;
  addScenepackFolder: (name: string, parentId: string | null) => string;
  removeScenepackFolder: (folderId: string) => void;
  renameScenepackFolder: (folderId: string, name: string) => void;
  toggleScenepackFolderExpanded: (folderId: string) => void;
  moveScenepackFolder: (folderId: string, parentFolderId: string | null, beforeFolderId?: string) => void;

  setSelectedScenepackId: (id: string | null) => void;
  setSelectedScenepackFolderId: (id: string | null) => void;
  setOpenedScenepackId: (id: string | null) => void;
  setActiveTargetScenepackId: (id: string | null) => void;
  sortScenepacks: (direction: "asc" | "desc") => void;

  resetScenepacks: () => void;
};

const DEFAULT_STATE: ScenepacksState = {
  scenepacks: [],
  scenepackFolders: [],
  selectedScenepackId: null,
  selectedScenepackFolderId: null,
  openedScenepackId: null,
  activeTargetScenepackId: null,
};

// Runtime-only guard: while ScenepacksTour runs in its sandbox, never overwrite
// real persisted packs in localStorage even if the app crashes or reloads mid-tour.
let persistSuspended = false;

const scenepackStorage = createJSONStorage<ScenepacksState>(() => {
  const ls = window.localStorage;
  return {
    getItem: (name) => ls.getItem(name),
    setItem: (name, value) => {
      if (persistSuspended) return;
      ls.setItem(name, value);
    },
    removeItem: (name) => ls.removeItem(name),
  };
});

export const useScenepacksStore = create<ScenepacksStore>()(
  persist(
    (set) => ({
      ...DEFAULT_STATE,
      tourActive: false,

      addScenepack: (name, folderId) => {
        const id = crypto.randomUUID();
        set((s) => ({
          scenepacks: [
            ...s.scenepacks,
            { id, name, folderId, createdAt: Date.now(), clips: [] },
          ],
        }));
        return id;
      },

      removeScenepack: (id) =>
        set((s) => ({
          scenepacks: s.scenepacks.filter((sp) => sp.id !== id),
          selectedScenepackId: s.selectedScenepackId === id ? null : s.selectedScenepackId,
          openedScenepackId: s.openedScenepackId === id ? null : s.openedScenepackId,
          activeTargetScenepackId: s.activeTargetScenepackId === id ? null : s.activeTargetScenepackId,
        })),

      renameScenepack: (id, name) =>
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) =>
            sp.id === id ? { ...sp, name } : sp
          ),
        })),

      setScenepackThumbnail: (id, thumbnail) =>
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) =>
            sp.id === id ? { ...sp, thumbnail } : sp
          ),
        })),

      addClipToScenepack: (scenepackId, clip) =>
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) => {
            if (sp.id !== scenepackId) return sp;
            const exists = sp.clips.some(
              (c) => c.episodeId === clip.episodeId && c.sceneIndex === clip.sceneIndex
            );
            if (exists) return sp;
            return { ...sp, clips: [...sp.clips, clip] };
          }),
        })),

      addClipsToScenepack: (scenepackId, clips) => {
        if (clips.length === 0) return;
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) => {
            if (sp.id !== scenepackId) return sp;
            const seen = new Set(sp.clips.map((c) => `${c.episodeId}\0${c.sceneIndex}`));
            const toAdd: ScenepackClip[] = [];
            for (const clip of clips) {
              const key = `${clip.episodeId}\0${clip.sceneIndex}`;
              if (seen.has(key)) continue;
              seen.add(key);
              toAdd.push(clip);
            }
            if (toAdd.length === 0) return sp;
            return { ...sp, clips: [...sp.clips, ...toAdd] };
          }),
        }));
      },

      removeClipFromScenepack: (scenepackId, episodeId, sceneIndex) =>
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) => {
            if (sp.id !== scenepackId) return sp;
            return {
              ...sp,
              clips: sp.clips.filter(
                (c) => !(c.episodeId === episodeId && c.sceneIndex === sceneIndex)
              ),
            };
          }),
        })),

      removeClipFromScenepackByIndex: (scenepackId, index) =>
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) => {
            if (sp.id !== scenepackId) return sp;
            const clips = [...sp.clips];
            clips.splice(index, 1);
            return { ...sp, clips };
          }),
        })),

      removeClipsFromScenepackByIndexes: (scenepackId, indexes) =>
        set((s) => {
          const drop = new Set(indexes);
          if (drop.size === 0) return s;
          return {
            scenepacks: s.scenepacks.map((sp) =>
              sp.id === scenepackId
                ? { ...sp, clips: sp.clips.filter((_, i) => !drop.has(i)) }
                : sp,
            ),
          };
        }),

      reorderScenepackClips: (scenepackId, fromIndex, toIndex) =>
        set((s) => {
          if (
            !Number.isInteger(fromIndex) ||
            !Number.isInteger(toIndex) ||
            fromIndex < 0 ||
            toIndex < 0 ||
            fromIndex === toIndex
          ) {
            return s;
          }
          let changed = false;
          const scenepacks = s.scenepacks.map((sp) => {
            if (sp.id !== scenepackId) return sp;
            if (fromIndex >= sp.clips.length || toIndex >= sp.clips.length) return sp;
            const clips = [...sp.clips];
            const [moved] = clips.splice(fromIndex, 1);
            if (!moved) return sp;
            clips.splice(toIndex, 0, moved);
            changed = true;
            return { ...sp, clips };
          });
          return changed ? { scenepacks } : s;
        }),

      moveScenepackToFolder: (scenepackId, folderId) =>
        set((s) => ({
          scenepacks: s.scenepacks.map((sp) =>
            sp.id === scenepackId ? { ...sp, folderId } : sp
          ),
        })),

      moveScenepack: (scenepackId, folderId, beforeScenepackId) =>
        set((s) => {
          const fromIndex = s.scenepacks.findIndex((sp) => sp.id === scenepackId);
          if (fromIndex === -1) return s;

          const moving = { ...s.scenepacks[fromIndex], folderId };
          const remaining = s.scenepacks.filter((sp) => sp.id !== scenepackId);

          if (!beforeScenepackId) {
            return { scenepacks: [moving, ...remaining] };
          }

          const toIndex = remaining.findIndex((sp) => sp.id === beforeScenepackId);
          if (toIndex === -1) {
            return { scenepacks: [moving, ...remaining] };
          }

          return {
            scenepacks: [
              ...remaining.slice(0, toIndex),
              moving,
              ...remaining.slice(toIndex),
            ],
          };
        }),

      setScenepackFolders: (folders) =>
        set((s) => ({
          scenepackFolders:
            typeof folders === "function" ? folders(s.scenepackFolders) : folders,
        })),

      addScenepackFolder: (name, parentId) => {
        const id = crypto.randomUUID();
        set((s) => ({
          scenepackFolders: [
            ...s.scenepackFolders,
            { id, name, parentId, isExpanded: true },
          ],
        }));
        return id;
      },

      removeScenepackFolder: (folderId) =>
        set((s) => {
          const idsToRemove = new Set<string>();
          const collect = (pid: string) => {
            if (idsToRemove.has(pid)) return;
            idsToRemove.add(pid);
            for (const f of s.scenepackFolders) {
              if (f.parentId === pid) collect(f.id);
            }
          };
          collect(folderId);
          return {
            scenepackFolders: s.scenepackFolders.filter((f) => !idsToRemove.has(f.id)),
            scenepacks: s.scenepacks.map((sp) =>
              sp.folderId && idsToRemove.has(sp.folderId) ? { ...sp, folderId: null } : sp
            ),
            selectedScenepackFolderId:
              s.selectedScenepackFolderId && idsToRemove.has(s.selectedScenepackFolderId)
                ? null
                : s.selectedScenepackFolderId,
          };
        }),

      renameScenepackFolder: (folderId, name) =>
        set((s) => ({
          scenepackFolders: s.scenepackFolders.map((f) =>
            f.id === folderId ? { ...f, name } : f
          ),
        })),

      toggleScenepackFolderExpanded: (folderId) =>
        set((s) => ({
          scenepackFolders: s.scenepackFolders.map((f) =>
            f.id === folderId ? { ...f, isExpanded: !f.isExpanded } : f
          ),
        })),

      moveScenepackFolder: (folderId, parentFolderId, beforeFolderId) =>
        set((s) => {
          const byId = new Map(s.scenepackFolders.map((f) => [f.id, f] as const));
          if (!byId.has(folderId)) return s;

          // prevent cycles and stale parent references
          if (parentFolderId !== null) {
            if (!byId.has(parentFolderId)) return s;
            let cursor: string | null = parentFolderId;
            const visited = new Set<string>();
            while (cursor !== null) {
              if (cursor === folderId || visited.has(cursor)) return s;
              visited.add(cursor);
              cursor = byId.get(cursor)?.parentId ?? null;
            }
          }

          const folders = s.scenepackFolders.map((f) =>
            f.id === folderId ? { ...f, parentId: parentFolderId } : f
          );
          if (!beforeFolderId) return { scenepackFolders: folders };
          const siblings = folders.filter((f) => f.parentId === parentFolderId);
          const targetIdx = siblings.findIndex((f) => f.id === beforeFolderId);
          const moved = siblings.find((f) => f.id === folderId);
          if (!moved || targetIdx < 0) return { scenepackFolders: folders };
          const reordered = siblings.filter((f) => f.id !== folderId);
          reordered.splice(targetIdx, 0, moved);
          const nonSiblings = folders.filter((f) => f.parentId !== parentFolderId);
          return { scenepackFolders: [...nonSiblings, ...reordered] };
        }),

      setSelectedScenepackId: (id) => set({ selectedScenepackId: id }),
      setSelectedScenepackFolderId: (id) => set({ selectedScenepackFolderId: id }),
      setOpenedScenepackId: (id) => set({ openedScenepackId: id }),
      setActiveTargetScenepackId: (id) => set({ activeTargetScenepackId: id }),

      sortScenepacks: (direction) =>
        set((s) => {
          const sorted = [...s.scenepacks].sort((a, b) => {
            const cmp = a.name.localeCompare(b.name);
            return direction === "asc" ? cmp : -cmp;
          });
          return { scenepacks: sorted };
        }),

      resetScenepacks: () => set({ ...DEFAULT_STATE }),
    }),
    {
      name: "amverge_scenepacks_v1",
      storage: scenepackStorage,
      partialize: (state): ScenepacksState => {
        persistSuspended = Boolean(state.tourActive);
        return {
          scenepacks: state.scenepacks,
          scenepackFolders: state.scenepackFolders,
          selectedScenepackId: state.selectedScenepackId,
          selectedScenepackFolderId: state.selectedScenepackFolderId,
          openedScenepackId: state.openedScenepackId,
          activeTargetScenepackId: state.activeTargetScenepackId,
        };
      },
      merge: (persisted, current) => {
        persistSuspended = false;
        return {
          ...current,
          ...(persisted as Partial<ScenepacksState> | undefined),
          tourActive: false,
        };
      },
    }
  )
);
