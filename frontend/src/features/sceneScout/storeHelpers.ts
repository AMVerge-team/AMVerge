import { listen } from "@tauri-apps/api/event";

import { scoutDeleteVideo, scoutListVideos } from "./api";
import type { ScoutDatabase, ScoutIndexProgress } from "./types";
import { useAppStateStore } from "../../stores/appStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { t } from "../../i18n";

export type SelectMode = "single" | "toggle" | "range";

export function normPath(p: string): string {
  return p.replace(/\\/g, "/").toLowerCase();
}

export function fileStem(path: string): string {
  return (path.split(/[/\\]/).pop() ?? path).replace(/\.[^.]+$/, "").toLowerCase();
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// paths are the stable database identity; names are display labels
export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normPath(a) === normPath(b);
}

export function isScoutDatabaseReady(db: ScoutDatabase | null | undefined): boolean {
  if (!db) return false;
  if (db.schemaStatus === "needs_upgrade" || db.schemaStatus === "unsupported_newer") return false;
  if (db.schemaVersion !== undefined && db.schemaVersion !== 4) return false;
  return true;
}

export function isUnderRoot(path: string, root: string | null | undefined): boolean {
  if (!root) return false;
  const dir = root.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return path.replace(/\\/g, "/").toLowerCase().startsWith(`${dir}/`);
}

// click, ctrl-click, or shift-click selection over an ordered list
export function nextSelection(current: string[], item: string, mode: SelectMode, all: string[]): string[] {
  if (mode === "toggle") {
    return current.includes(item) ? current.filter((p) => p !== item) : [...current, item];
  }
  if (mode === "range" && current.length > 0 && all.length > 0) {
    const startIdx = all.indexOf(current[current.length - 1]);
    const endIdx = all.indexOf(item);
    if (startIdx >= 0 && endIdx >= 0) {
      const range = all.slice(Math.min(startIdx, endIdx), Math.max(startIdx, endIdx) + 1);
      return Array.from(new Set([...current, ...range]));
    }
  }
  return [item];
}

export function customStoragePath(): string | null {
  return useGeneralSettingsStore.getState().episodesPath;
}

// remove episodes left half-indexed after an aborted add
export async function discardUnfinishedVideos(database: string): Promise<void> {
  try {
    const videos = await scoutListVideos(database, customStoragePath());
    for (const video of videos.filter((v) => v.status === "indexing")) {
      console.log(`SCOUT|queue removing unfinished ${video.name}`);
      await scoutDeleteVideo(database, video.id, customStoragePath());
    }
  } catch (err) {
    console.error("SCOUT|queue could not remove the unfinished episode", err);
  }
}

// run a search and show the loading card only when rust emits downloading_model or loading_model
export async function withModelLoadingCard<T>(search: () => Promise<T>): Promise<T> {
  const appState = useAppStateStore.getState();
  let cardOpened = false;
  const stopListening = await listen<ScoutIndexProgress>("scout_progress", (e) => {
    const { stage, done, total } = e.payload;
    if (stage !== "loading_model" && stage !== "downloading_model") return;
    // avoid hijacking another running job's progress modal
    if (!cardOpened && useAppStateStore.getState().activeOperation) return;
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
    cardOpened = true;
    appState.setActiveOperation("scout_search");
    appState.setLoading(true);
    appState.setProgress(pct);
    appState.setProgressMsg(
      stage === "downloading_model"
        ? pct > 0
          ? t("scout:progress.downloadingModelSizePct", { pct })
          : t("scout:progress.downloadingModelSize")
        : pct > 0
          ? t("scout:progress.loadingModelPct", { pct })
          : t("scout:progress.loadingModel")
    );
  });

  try {
    return await search();
  } finally {
    stopListening();
    if (cardOpened) {
      appState.setActiveOperation(null);
      appState.setLoading(false);
      appState.setProgressMsg("");
    }
  }
}
