import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import {
  scopeKeyForEpisodeIds,
  type CharacterScanResult,
} from "../types/characters";

export type CharacterStore = {
  /** Cached scan results keyed by `scopeKeyForEpisodeIds(episodeIds)` */
  resultsByScope: Record<string, CharacterScanResult>;
  /** Tracks which single-episode scopes have already been probed on disk */
  checkedScopes: Record<string, boolean>;
  /** Active character filter per episode in the Library clips grid (null = All) */
  activeCharacterFilterByEpisode: Record<string, string | null>;
  /** Global CharacterBuildModal state */
  modalOpen: boolean;
  modalInitialEpisodeIds: string[];

  openModal: (episodeIds?: string[]) => void;
  closeModal: () => void;
  setResultForScope: (scopeKey: string, result: CharacterScanResult) => void;
  loadCharactersForEpisodes: (episodeIds: string[]) => Promise<CharacterScanResult | null>;
  setEpisodeCharacterFilter: (episodeId: string, characterId: string | null) => void;
};

export const useCharacterStore = create<CharacterStore>((set, get) => ({
  resultsByScope: {},
  checkedScopes: {},
  activeCharacterFilterByEpisode: {},
  modalOpen: false,
  modalInitialEpisodeIds: [],

  openModal: (episodeIds = []) =>
    set({
      modalOpen: true,
      modalInitialEpisodeIds: episodeIds,
    }),

  closeModal: () =>
    set({
      modalOpen: false,
    }),

  setResultForScope: (scopeKey, result) =>
    set((s) => ({
      resultsByScope: { ...s.resultsByScope, [scopeKey]: result },
      checkedScopes: { ...s.checkedScopes, [scopeKey]: true },
    })),

  loadCharactersForEpisodes: async (episodeIds) => {
    const scopeKey = scopeKeyForEpisodeIds(episodeIds);
    if (!scopeKey) return null;

    const cached = get().resultsByScope[scopeKey];
    if (cached) return cached;

    try {
      const result = await invoke<CharacterScanResult | null>("list_episode_characters", {
        episodeIds,
      });
      set((s) => ({
        checkedScopes: { ...s.checkedScopes, [scopeKey]: true },
        resultsByScope: result
          ? { ...s.resultsByScope, [scopeKey]: result }
          : s.resultsByScope,
      }));
      return result;
    } catch (err) {
      console.warn("[characters] list_episode_characters failed:", err);
      set((s) => ({
        checkedScopes: { ...s.checkedScopes, [scopeKey]: true },
      }));
      return null;
    }
  },

  setEpisodeCharacterFilter: (episodeId, characterId) =>
    set((s) => ({
      activeCharacterFilterByEpisode: {
        ...s.activeCharacterFilterByEpisode,
        [episodeId]: characterId,
      },
    })),
}));
