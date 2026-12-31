import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { isMergedClip } from "../clips/mergeClips";
import { isSplitClip, isTrimmedClip } from "../clips/splitTrimClips";
import { claimProcess } from "../processes/singleProcess";
import { errorText, showNotice } from "../notice/notice";
import { logScopedError } from "../../utils/errorHandling";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useAppStateStore } from "../../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { t } from "../../i18n";
import type { ClipItem, EpisodeEntry } from "../../types/domain";
import { episodeSceneRanges } from "./precutEpisodes";
import { scoutAddVideo, scoutListVideos, scoutListVideosBatch } from "./api";
import type { ScoutDatabase, ScoutIndexProgress, ScoutVideo } from "./types";

type SceneRange = [number, number];
export type RedetectMethod = "keyframe_detection" | "transnetv2_gpu";

const RANGE_MATCH_TOLERANCE_MS = 150;
const REDETECT_STORAGE_KEY = "amverge_scout_redetected_videos";

export type RedetectedVideoRecord = {
  method: RedetectMethod;
  updatedAt: number;
};

function readInitialRedetected(): Record<string, RedetectedVideoRecord> {
  try {
    const raw = localStorage.getItem(REDETECT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function persistRedetected(map: Record<string, RedetectedVideoRecord>) {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(REDETECT_STORAGE_KEY);
    else localStorage.setItem(REDETECT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export const useRedetectedSyncStore = create<{
  redetectedByPath: Record<string, RedetectedVideoRecord>;
  markRedetected: (videoPath: string, method: RedetectMethod) => void;
}>((set) => ({
  redetectedByPath: readInitialRedetected(),
  markRedetected: (videoPath, method) =>
    set((state) => {
      const next = {
        ...state.redetectedByPath,
        [videoPath.toLowerCase()]: { method, updatedAt: Date.now() },
      };
      persistRedetected(next);
      return { redetectedByPath: next };
    }),
}));

export function markVideoRedetected(videoPath: string, method: RedetectMethod): void {
  useRedetectedSyncStore.getState().markRedetected(videoPath, method);
}

export type PendingEpisodeSync = {
  episodeName: string;
  videoPath: string;
  ranges: SceneRange[];
  mode: "append" | "replace";
  method?: RedetectMethod;
  updatedAt?: number;
};

export type PendingDatabaseSync = {
  databasePath: string;
  databaseName: string;
  totalNewClips: number;
  hasAppend: boolean;
  hasReplace: boolean;
  episodes: PendingEpisodeSync[];
};

function clipMsRange(clip: ClipItem): SceneRange | null {
  const startSec = typeof clip.trimStartSec === "number" ? clip.trimStartSec : clip.startSec;
  const endSec = typeof clip.trimEndSec === "number" ? clip.trimEndSec : clip.endSec;
  if (typeof startSec !== "number" || typeof endSec !== "number" || !Number.isFinite(startSec) || !Number.isFinite(endSec)) {
    return null;
  }
  const startMs = Math.max(0, Math.round(startSec * 1000));
  const endMs = Math.max(0, Math.round(endSec * 1000));
  return endMs > startMs ? [startMs, endMs] : null;
}

function rangeExists(target: SceneRange, existing: SceneRange[]): boolean {
  const [s, e] = target;
  return existing.some(
    ([es, ee]) => Math.abs(s - es) <= RANGE_MATCH_TOLERANCE_MS && Math.abs(e - ee) <= RANGE_MATCH_TOLERANCE_MS
  );
}

function rangesMatchExactly(a: SceneRange[], b: SceneRange[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((r) => rangeExists(r, b));
}

/** true when any library episode holds merged or split clips */
export function hasMergedOrSplitClips(episodes: EpisodeEntry[]): boolean {
  return episodes.some((ep) => ep.clips.some((c) => isMergedClip(c) || isSplitClip(c) || isTrimmedClip(c)));
}

/** loads uncached video lists for non-empty databases so sync badges update automatically */
export async function ensureScoutVideosLoaded(): Promise<void> {
  const { databases, videosByDatabase } = useSceneScoutStore.getState();
  const missing = databases
    .filter((db) => db.videoCount > 0 && !(videosByDatabase[db.path]?.length === db.videoCount))
    .map((db) => db.path);
  if (missing.length === 0) return;

  const customPath = useGeneralSettingsStore.getState().episodesPath;
  const loaded: Record<string, ScoutVideo[]> = {};
  try {
    const batch = await scoutListVideosBatch(missing, customPath);
    for (const path of missing) loaded[path] = batch[path] ?? [];
  } catch {
    await Promise.all(
      missing.map(async (path) => {
        loaded[path] = await scoutListVideos(path, customPath).catch((err) => {
          logScopedError("clipSync.ts:scoutListVideos", err, { level: "warn", context: { path } });
          return [];
        });
      })
    );
  }
  useSceneScoutStore.setState((state) => ({
    videosByDatabase: { ...state.videosByDatabase, ...loaded },
  }));
}

/** finds databases whose indexed episodes have newly merged/split clips or re-detected scenes not yet embedded */
export function computePendingDatabaseSyncs(
  databases: ScoutDatabase[],
  displayNames: Record<string, string>,
  videosByDatabase: Record<string, ScoutVideo[]>,
  episodes: EpisodeEntry[],
  redetectedByPath: Record<string, RedetectedVideoRecord> = {}
): Record<string, PendingDatabaseSync> {
  const modifiedByVideo = new Map<string, { episodeName: string; videoPath: string; ranges: SceneRange[] }>();
  const redetectCandidates = new Map<
    string,
    { episodeName: string; videoPath: string; ranges: SceneRange[]; method: RedetectMethod; updatedAt: number }
  >();

  for (const ep of episodes) {
    if (!ep.videoPath) continue;
    const key = ep.videoPath.toLowerCase();
    const redetect = redetectedByPath[key];
    if (redetect) {
      const fullRanges = episodeSceneRanges(ep);
      if (fullRanges.length > 0) {
        redetectCandidates.set(key, {
          episodeName: ep.displayName,
          videoPath: ep.videoPath,
          ranges: fullRanges,
          method: redetect.method,
          updatedAt: redetect.updatedAt,
        });
      }
    }

    const rawRanges = ep.clips
      .filter((c) => isMergedClip(c) || isSplitClip(c) || isTrimmedClip(c))
      .map(clipMsRange)
      .filter((r): r is SceneRange => r !== null);
    if (rawRanges.length === 0) continue;

    const existing = modifiedByVideo.get(key) ?? {
      episodeName: ep.displayName,
      videoPath: ep.videoPath,
      ranges: [],
    };
    for (const r of rawRanges) {
      if (!rangeExists(r, existing.ranges)) existing.ranges.push(r);
    }
    modifiedByVideo.set(key, existing);
  }

  if (modifiedByVideo.size === 0 && redetectCandidates.size === 0) return {};

  const result: Record<string, PendingDatabaseSync> = {};
  for (const db of databases) {
    const dbVideos = videosByDatabase[db.path];
    if (!dbVideos || dbVideos.length === 0) continue;

    const epSyncs: PendingEpisodeSync[] = [];
    let totalNewClips = 0;
    let hasAppend = false;
    let hasReplace = false;

    for (const video of dbVideos) {
      const indexedRanges = video.sceneRanges ?? [];
      const redetect = [...redetectCandidates.values()].find((r) => samePath(r.videoPath, video.filepath));
      if (redetect && !rangesMatchExactly(redetect.ranges, indexedRanges)) {
        epSyncs.push({
          episodeName: redetect.episodeName,
          videoPath: video.filepath,
          ranges: redetect.ranges,
          mode: "replace",
          method: redetect.method,
          updatedAt: redetect.updatedAt,
        });
        totalNewClips += redetect.ranges.length;
        hasReplace = true;
        continue;
      }

      const candidate = [...modifiedByVideo.values()].find((m) => samePath(m.videoPath, video.filepath));
      if (!candidate) continue;
      const missingRanges = candidate.ranges.filter((r) => !rangeExists(r, indexedRanges));
      if (missingRanges.length === 0) continue;
      epSyncs.push({
        episodeName: candidate.episodeName,
        videoPath: video.filepath,
        ranges: missingRanges,
        mode: "append",
      });
      totalNewClips += missingRanges.length;
      hasAppend = true;
    }

    if (totalNewClips > 0) {
      result[db.path] = {
        databasePath: db.path,
        databaseName: displayNames[db.path] ?? db.name,
        totalNewClips,
        hasAppend,
        hasReplace,
        episodes: epSyncs,
      };
    }
  }

  return result;
}

export function pendingSyncSignature(sync: PendingDatabaseSync): string {
  return `${sync.totalNewClips}:${sync.episodes
    .map((e) => `${e.videoPath}=${e.mode}:${e.method ?? ""}:${e.updatedAt ?? 0}:${e.ranges.length}`)
    .join("|")}`;
}

/** embeds newly merged/split clip ranges or updated re-detected scenes into the database */
export async function syncDatabaseNewClips(sync: PendingDatabaseSync): Promise<void> {
  if (!(await claimProcess("scout_add"))) return;

  const appState = useAppStateStore.getState();
  const { episodesPath: customPath, scoutComputeDevice: computeDevice, scoutIndexingQuality: indexingQuality } =
    useGeneralSettingsStore.getState();

  appState.setActiveOperation("scout_add");
  appState.setLoading(true);
  appState.setProgress(0);
  appState.setBatchTotal(sync.episodes.length);
  appState.setBatchDone(0);
  appState.setBatchCurrentFile(sync.databaseName);
  appState.setProgressMsg(`Embedding ${sync.totalNewClips} clips into ${sync.databaseName}...`);

  const unlisten = await listen<ScoutIndexProgress>("scout_progress", (e) => {
    const { stage, done, total } = e.payload;
    if (stage === "loading_model" || stage === "downloading_model") {
      const pct = total > 1 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      appState.setProgress(pct);
      appState.setProgressMsg(
        stage === "downloading_model"
          ? t("scout:progress.downloadingModel")
          : t("scout:progress.loadingModel")
      );
    } else if (stage === "sampling") {
      const pct = total > 0 ? Math.round((done / total) * 80) : 0;
      appState.setProgress(pct);
      appState.setProgressMsg(`Reading new clip frames ${done}/${total}...`);
      useAppStateStore.setState({ bgProgress: { done, total } });
    } else if (stage === "embedding") {
      const pct = total > 0 ? 80 + Math.round((done / total) * 20) : 80;
      appState.setProgress(pct);
      appState.setProgressMsg(`Embedding new clips ${done}/${total}...`);
      useAppStateStore.setState({ bgProgress: { done, total } });
    } else if (stage === "done") {
      appState.setProgress(100);
      appState.setProgressMsg("Collection clips updated");
    }
  });

  try {
    for (let i = 0; i < sync.episodes.length; i++) {
      const ep = sync.episodes[i];
      appState.setBatchDone(i);
      appState.setBatchCurrentFile(ep.episodeName);
      if (ep.mode === "replace") {
        await scoutAddVideo(
          sync.databasePath,
          ep.videoPath,
          ep.method ?? "keyframe_detection",
          customPath,
          ep.ranges,
          {
            indexingQuality,
            computeDevice,
            append: false,
          }
        );
      } else {
        await scoutAddVideo(sync.databasePath, ep.videoPath, "keyframe_detection", customPath, ep.ranges, {
          computeDevice,
          append: true,
        });
      }
    }
    appState.setBatchDone(sync.episodes.length);
    const scout = useSceneScoutStore.getState();
    await Promise.all([scout.loadVideos(sync.databasePath), scout.loadDatabases()]);
  } catch (err) {
    void showNotice("Failed to Update Collection", errorText(err));
  } finally {
    unlisten();
    useAppStateStore.setState({
      loading: false,
      activeOperation: null,
      progress: 0,
      progressMsg: "",
      batchTotal: 0,
      batchDone: 0,
      batchCurrentFile: "",
      bgProgress: null,
    });
  }
}

export function useEpisodeListForSync() {
  return useEpisodePanelRuntimeStore((s) => s.episodes);
}

/** re-detects and re-indexes one or more Scene Scout video entries using AI or keyframe detection */
export async function redetectScoutVideos(
  database: ScoutDatabase,
  videos: ScoutVideo[],
  targetMethod: "keyframe_detection" | "transnetv2_gpu"
): Promise<void> {
  if (!videos.length) return;

  if (targetMethod === "transnetv2_gpu") {
    if (!(await useAiDepsStore.getState().ensurePack("ml"))) return;
    if (!useGeneralSettingsStore.getState().aiSceneDetectionEnabled) {
      useGeneralSettingsStore.setState({ aiSceneDetectionEnabled: true });
    }
  }

  const missing: ScoutVideo[] = [];
  const existing: ScoutVideo[] = [];
  for (const v of videos) {
    const exists = await invoke<boolean>("path_exists", { path: v.filepath }).catch(() => false);
    if (exists) existing.push(v);
    else missing.push(v);
  }
  if (existing.length === 0) {
    await showNotice(
      "Source file missing",
      missing.length === 1
        ? `"${missing[0].name}" is no longer at ${missing[0].filepath}.`
        : "The selected video files are no longer on disk."
    );
    return;
  }
  if (missing.length > 0) {
    void showNotice(
      "Some source files missing",
      `Skipping ${missing.length} missing ${missing.length === 1 ? "file" : "files"} and re-detecting ${existing.length}.`
    );
  }

  if (!(await claimProcess("scout_add"))) return;

  const appState = useAppStateStore.getState();
  const { episodesPath: customPath, scoutComputeDevice: computeDevice, scoutIndexingQuality: indexingQuality } =
    useGeneralSettingsStore.getState();
  const runsAi = targetMethod === "transnetv2_gpu";
  const detectShare = runsAi ? 65 : 25;

  appState.setActiveOperation("scout_add");
  appState.setLoading(true);
  appState.setProgress(0);
  appState.setBatchTotal(existing.length);
  appState.setBatchDone(0);
  appState.setBatchCurrentFile(existing[0].name);
  appState.setProgressMsg(
    runsAi ? `Re-detecting ${existing[0].name} with AI…` : `Re-detecting ${existing[0].name} with Keyframe…`
  );

  let highest = 0;
  const advance = (pct: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (clamped > highest) {
      highest = clamped;
      appState.setProgress(clamped);
    }
  };

  const unlisten = await listen<ScoutIndexProgress>("scout_progress", (e) => {
    const { stage, done, total } = e.payload;
    if (stage === "downloading_model" || stage === "loading_model") {
      const pct = total > 1 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      appState.setProgress(pct);
      appState.setProgressMsg(
        stage === "downloading_model"
          ? t("scout:progress.downloadingModel")
          : t("scout:progress.loadingModel")
      );
      useAppStateStore.setState({ bgProgress: null });
    } else if (stage === "detecting") {
      appState.setProgressMsg(runsAi ? "Detecting scenes with AI…" : "Detecting scenes with Keyframe…");
      const frac = total > 0 ? Math.min(1, done / total) : 0;
      advance(frac * detectShare);
    } else if (stage === "sampling") {
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      advance(detectShare + (total > 0 ? (done / total) * (95 - detectShare) : 0));
      appState.setProgressMsg(done > 0 ? `Reading scene frames ${done}/${total} (${pct}%)` : `Reading scene frames…`);
      useAppStateStore.setState({ bgProgress: { done, total } });
    } else if (stage === "embedding") {
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      advance(95 + (total > 0 ? (done / total) * 5 : 0));
      appState.setProgressMsg(`Scanning scenes ${done}/${total} (${pct}%)`);
      useAppStateStore.setState({ bgProgress: { done, total } });
    } else if (stage === "done") {
      appState.setProgress(100);
      appState.setProgressMsg("Scenes ready to search");
    }
  });

  try {
    for (let i = 0; i < existing.length; i++) {
      const video = existing[i];
      highest = 0;
      appState.setProgress(0);
      appState.setBatchDone(i);
      appState.setBatchCurrentFile(video.name);
      await scoutAddVideo(database.path, video.filepath, targetMethod, customPath, null, {
        indexingQuality,
        computeDevice,
        append: false,
      });
    }
    appState.setBatchDone(existing.length);
    const scout = useSceneScoutStore.getState();
    await Promise.all([scout.loadVideos(database.path), scout.loadDatabases()]);
  } catch (err) {
    void showNotice("Failed to Re-detect Video", errorText(err));
  } finally {
    unlisten();
    useAppStateStore.setState({
      loading: false,
      activeOperation: null,
      progress: 0,
      progressMsg: "",
      batchTotal: 0,
      batchDone: 0,
      batchCurrentFile: "",
      bgProgress: null,
    });
  }
}
