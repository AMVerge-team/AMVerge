import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isMergedClip } from "../clips/mergeClips";
import { isSplitClip, isTrimmedClip } from "../clips/splitTrimClips";
import { claimProcess } from "../processes/singleProcess";
import { errorText, showNotice } from "../notice/notice";
import { logScopedError } from "../../utils/errorHandling";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useAppStateStore } from "../../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { samePath, useSceneScoutStore, isScoutDatabaseReady } from "../../stores/sceneScoutStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import type { ClipItem, EpisodeEntry } from "../../types/domain";
import { scoutAddVideo, scoutListVideos, scoutListVideosBatch } from "./api";
import type { ScoutDatabase, ScoutIndexProgress, ScoutVideo } from "./types";

type SceneRange = [number, number];

const RANGE_MATCH_TOLERANCE_MS = 150;

export type PendingEpisodeSync = {
  episodeName: string;
  videoPath: string;
  ranges: SceneRange[];
};

export type PendingDatabaseSync = {
  databasePath: string;
  databaseName: string;
  totalNewClips: number;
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

/** finds databases whose indexed episodes have newly merged or split clips not yet embedded */
export function computePendingDatabaseSyncs(
  databases: ScoutDatabase[],
  displayNames: Record<string, string>,
  videosByDatabase: Record<string, ScoutVideo[]>,
  episodes: EpisodeEntry[]
): Record<string, PendingDatabaseSync> {
  const modifiedByVideo = new Map<string, { episodeName: string; videoPath: string; ranges: SceneRange[] }>();
  for (const ep of episodes) {
    if (!ep.videoPath) continue;
    const rawRanges = ep.clips
      .filter((c) => isMergedClip(c) || isSplitClip(c) || isTrimmedClip(c))
      .map(clipMsRange)
      .filter((r): r is SceneRange => r !== null);
    if (rawRanges.length === 0) continue;

    const existing = modifiedByVideo.get(ep.videoPath.toLowerCase()) ?? {
      episodeName: ep.displayName,
      videoPath: ep.videoPath,
      ranges: [],
    };
    for (const r of rawRanges) {
      if (!rangeExists(r, existing.ranges)) existing.ranges.push(r);
    }
    modifiedByVideo.set(ep.videoPath.toLowerCase(), existing);
  }

  if (modifiedByVideo.size === 0) return {};

  const result: Record<string, PendingDatabaseSync> = {};
  for (const db of databases) {
    const dbVideos = videosByDatabase[db.path];
    if (!dbVideos || dbVideos.length === 0) continue;

    const epSyncs: PendingEpisodeSync[] = [];
    let totalNewClips = 0;

    for (const video of dbVideos) {
      const candidate = [...modifiedByVideo.values()].find((m) => samePath(m.videoPath, video.filepath));
      if (!candidate) continue;
      const indexedRanges = video.sceneRanges ?? [];
      const missingRanges = candidate.ranges.filter((r) => !rangeExists(r, indexedRanges));
      if (missingRanges.length === 0) continue;
      epSyncs.push({
        episodeName: candidate.episodeName,
        videoPath: video.filepath,
        ranges: missingRanges,
      });
      totalNewClips += missingRanges.length;
    }

    if (totalNewClips > 0) {
      result[db.path] = {
        databasePath: db.path,
        databaseName: displayNames[db.path] ?? db.name,
        totalNewClips,
        episodes: epSyncs,
      };
    }
  }

  return result;
}

export function pendingSyncSignature(sync: PendingDatabaseSync): string {
  return `${sync.totalNewClips}:${sync.episodes.map((e) => `${e.videoPath}=${e.ranges.length}`).join("|")}`;
}

/** embeds only newly merged/split clip ranges into the database using its original method */
export async function syncDatabaseNewClips(sync: PendingDatabaseSync): Promise<void> {
  if (!(await claimProcess("scout_add"))) return;

  const appState = useAppStateStore.getState();
  const customPath = useGeneralSettingsStore.getState().episodesPath;
  const computeDevice = useGeneralSettingsStore.getState().scoutComputeDevice;

  appState.setActiveOperation("scout_add");
  appState.setLoading(true);
  appState.setProgress(0);
  appState.setBatchTotal(sync.episodes.length);
  appState.setBatchDone(0);
  appState.setBatchCurrentFile(sync.databaseName);
  appState.setProgressMsg(`Embedding ${sync.totalNewClips} new clips into ${sync.databaseName}...`);

  const unlisten = await listen<ScoutIndexProgress>("scout_progress", (e) => {
    const { stage, done, total } = e.payload;
    if (stage === "loading_model" || stage === "downloading_model") {
      const pct = total > 1 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      appState.setProgress(pct);
      appState.setProgressMsg(stage === "downloading_model" ? "Downloading AI model..." : "Loading AI model...");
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
      await scoutAddVideo(sync.databasePath, ep.videoPath, "keyframe_detection", customPath, ep.ranges, {
        computeDevice,
        append: true,
      });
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

/** returns ready Scene Scout collections that already index `videoPath` */
export async function findDatabasesForVideo(videoPath: string): Promise<ScoutDatabase[]> {
  await ensureScoutVideosLoaded();
  const { databases, videosByDatabase } = useSceneScoutStore.getState();
  return databases.filter((db) => {
    if (!isScoutDatabaseReady(db)) return false;
    const list = videosByDatabase[db.path] ?? [];
    return list.some((v) => samePath(v.filepath, videoPath));
  });
}

/** re-embeds a library episode in every Scene Scout collection using its updated scenes */
export async function syncRedetectedEpisodeToDatabases(
  databases: ScoutDatabase[],
  videoPath: string,
  episodeName: string,
  method: "keyframe_detection" | "transnetv2_gpu",
  ranges: SceneRange[]
): Promise<void> {
  if (!databases.length || !ranges.length) return;
  if (!(await claimProcess("scout_add"))) return;

  const appState = useAppStateStore.getState();
  const { episodesPath: customPath, scoutComputeDevice: computeDevice, scoutIndexingQuality: indexingQuality } =
    useGeneralSettingsStore.getState();
  const { displayNames } = useSceneScoutStore.getState();

  appState.setActiveOperation("scout_add");
  appState.setLoading(true);
  appState.setProgress(0);
  appState.setBatchTotal(databases.length);
  appState.setBatchDone(0);
  appState.setBatchCurrentFile(episodeName);
  appState.setProgressMsg(`Updating ${episodeName} in Scene Scout…`);

  const unlisten = await listen<ScoutIndexProgress>("scout_progress", (e) => {
    const { stage, done, total } = e.payload;
    if (stage === "loading_model" || stage === "downloading_model") {
      const pct = total > 1 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
      appState.setProgress(pct);
      appState.setProgressMsg(stage === "downloading_model" ? "Downloading AI model..." : "Loading AI model...");
    } else if (stage === "sampling") {
      const pct = total > 0 ? Math.round((done / total) * 80) : 0;
      appState.setProgress(pct);
      appState.setProgressMsg(`Reading updated scene frames ${done}/${total}...`);
      useAppStateStore.setState({ bgProgress: { done, total } });
    } else if (stage === "embedding") {
      const pct = total > 0 ? 80 + Math.round((done / total) * 20) : 80;
      appState.setProgress(pct);
      appState.setProgressMsg(`Embedding updated scenes ${done}/${total}...`);
      useAppStateStore.setState({ bgProgress: { done, total } });
    } else if (stage === "done") {
      appState.setProgress(100);
      appState.setProgressMsg("Collection scenes updated");
    }
  });

  try {
    for (let i = 0; i < databases.length; i++) {
      const db = databases[i];
      appState.setBatchDone(i);
      appState.setBatchCurrentFile(displayNames[db.path] ?? db.name);
      await scoutAddVideo(db.path, videoPath, method, customPath, ranges, {
        indexingQuality,
        computeDevice,
        append: false,
      });
      await useSceneScoutStore.getState().loadVideos(db.path);
    }
    appState.setBatchDone(databases.length);
    await useSceneScoutStore.getState().loadDatabases();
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
      appState.setProgressMsg(stage === "downloading_model" ? "Downloading AI model…" : "Loading AI model…");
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
