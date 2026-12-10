import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  scopeKeyForEpisodeIds,
  type CharacterEmbedder,
  type CharacterPreviewPayload,
  type CharacterProgressPayload,
  type CharacterScanEpisodeInput,
  type CharacterScanMode,
  type CharacterScanResult,
} from "../types/characters";
import type { EpisodeEntry } from "../types/domain";
import { isFeatureEnabled } from "../features/featureToggles";
import type { JobLine } from "../components/jobs/BackgroundJobCard";

const MAX_LIVE_PREVIEWS = 24;
const MAX_SCAN_LOGS = 200;

function buildEpisodeInputs(episodes: EpisodeEntry[]): CharacterScanEpisodeInput[] {
  return episodes.map((ep) => ({
    episodeId: ep.id,
    episodeName: ep.displayName,
    sourcePath: ep.videoPath,
    scenes: ep.clips.map((clip) => ({
      clipId: clip.id,
      startSec: clip.startSec ?? 0,
      endSec: clip.endSec ?? 0,
      clipPath: clip.clipPath || undefined,
      thumbPath: clip.thumbnail || undefined,
    })),
  }));
}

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

  /** Active background-capable scan state */
  scanning: boolean;
  scanScopeKey: string | null;
  scanEpisodeIds: string[];
  scanMode: CharacterScanMode;
  scanEmbedder: CharacterEmbedder;
  scanProgress: CharacterProgressPayload | null;
  scanPreviews: CharacterPreviewPayload[];
  scanLogs: JobLine[];
  scanError: string | null;
  /** Set when a scan finishes so reopening the modal jumps directly to Review Cast */
  lastCompletedScanScopeKey: string | null;

  openModal: (episodeIds?: string[]) => void;
  closeModal: () => void;
  setResultForScope: (scopeKey: string, result: CharacterScanResult) => void;
  loadCharactersForEpisodes: (episodeIds: string[]) => Promise<CharacterScanResult | null>;
  setEpisodeCharacterFilter: (episodeId: string, characterId: string | null) => void;
  startScan: (
    episodes: EpisodeEntry[],
    mode: CharacterScanMode,
    embedder?: CharacterEmbedder,
    skipOpEd?: boolean
  ) => Promise<CharacterScanResult | null>;
  cancelScan: () => Promise<void>;
  clearScanError: () => void;
  clearLastCompletedScan: () => void;
};

export const useCharacterStore = create<CharacterStore>((set, get) => ({
  resultsByScope: {},
  checkedScopes: {},
  activeCharacterFilterByEpisode: {},
  modalOpen: false,
  modalInitialEpisodeIds: [],

  scanning: false,
  scanScopeKey: null,
  scanEpisodeIds: [],
  scanMode: "fast",
  scanEmbedder: "ccip",
  scanProgress: null,
  scanPreviews: [],
  scanLogs: [],
  scanError: null,
  lastCompletedScanScopeKey: null,

  openModal: (episodeIds = []) => {
    if (!isFeatureEnabled("characterRecognition")) return;
    set({
      modalOpen: true,
      modalInitialEpisodeIds: episodeIds,
    });
  },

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

  startScan: async (episodes, mode, embedder = "ccip", skipOpEd = true) => {
    if (episodes.length === 0 || get().scanning) return null;

    const episodeIds = episodes.map((ep) => ep.id);
    const scopeKey = scopeKeyForEpisodeIds(episodeIds);

    let nextLogId = 1;
    set({
      scanning: true,
      scanScopeKey: scopeKey,
      scanEpisodeIds: episodeIds,
      scanMode: mode,
      scanEmbedder: embedder,
      scanError: null,
      scanPreviews: [],
      scanLogs: [
        {
          id: nextLogId++,
          kind: "cmd",
          text: `amverge characters scan (${episodes.length} ${episodes.length === 1 ? "episode" : "episodes"}, ${mode}, ${embedder})`,
        },
      ],
      lastCompletedScanScopeKey: null,
      scanProgress: {
        stage: "initializing",
        current: 0,
        total: 0,
        percent: 0,
        message: "Starting character scan...",
      },
    });

    const unlistenProgress = await listen<CharacterProgressPayload>(
      "characters_progress",
      (event) => {
        const payload = event.payload;
        set((s) => {
          const msg = payload?.message?.trim();
          const last = s.scanLogs[s.scanLogs.length - 1];
          if (!msg || (last && last.text === msg)) {
            return { scanProgress: payload };
          }
          const nextLogs = [
            ...s.scanLogs,
            { id: nextLogId++, kind: "log" as const, text: msg },
          ];
          return {
            scanProgress: payload,
            scanLogs:
              nextLogs.length > MAX_SCAN_LOGS
                ? nextLogs.slice(nextLogs.length - MAX_SCAN_LOGS)
                : nextLogs,
          };
        });
      }
    );

    const unlistenPreview = await listen<CharacterPreviewPayload>(
      "characters_preview",
      (event) => {
        const nextItem = event.payload;
        if (!nextItem?.thumbPath) return;
        set((s) => {
          const filtered = s.scanPreviews.filter(
            (p) => p.thumbPath !== nextItem.thumbPath
          );
          const next = [...filtered, nextItem];
          return {
            scanPreviews:
              next.length > MAX_LIVE_PREVIEWS
                ? next.slice(next.length - MAX_LIVE_PREVIEWS)
                : next,
          };
        });
      }
    );

    try {
      const inputs = buildEpisodeInputs(episodes);
      const scanResult = await invoke<CharacterScanResult>("scan_episode_characters", {
        episodes: inputs,
        mode,
        embedder,
        skipOpEd,
      });
      set((s) => ({
        resultsByScope: { ...s.resultsByScope, [scopeKey]: scanResult },
        checkedScopes: { ...s.checkedScopes, [scopeKey]: true },
        lastCompletedScanScopeKey: scopeKey,
        scanning: false,
      }));
      return scanResult;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        scanning: false,
        scanError: msg.toLowerCase().includes("canceled") ? null : msg,
      });
      return null;
    } finally {
      unlistenProgress();
      unlistenPreview();
    }
  },

  cancelScan: async () => {
    try {
      await invoke("abort_character_scan");
    } catch (err) {
      console.error("abort_character_scan failed:", err);
    }
  },

  clearScanError: () => set({ scanError: null }),

  clearLastCompletedScan: () => set({ lastCompletedScanScopeKey: null }),
}));
