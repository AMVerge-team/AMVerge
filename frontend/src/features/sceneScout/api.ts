import { invoke } from "@tauri-apps/api/core";
import type { SceneRange } from "./precutEpisodes";

import {
  EPISODE_EDGE_MS,
  type FlowSource,
  type QueueDetector,
  type ScoutDatabase,
  type ScoutEnqueueResult,
  type ScoutHit,
  type ScoutQueueItem,
  type ScoutSearchSettings,
  type ScoutStatus,
  type ScoutVideo,
} from "./types";

// thin wrappers over the rust commands

export function scoutListDatabases(customPath: string | null): Promise<ScoutDatabase[]> {
  return invoke<ScoutDatabase[]>("scout_list_databases", { customPath });
}

export function scoutDatabaseInfo(
  path: string,
  customPath: string | null
): Promise<ScoutDatabase> {
  return invoke<ScoutDatabase>("scout_database_info", { path, customPath });
}

export function scoutValidateDatabase(path: string): Promise<ScoutDatabase> {
  return invoke<ScoutDatabase>("scout_validate_database", { path });
}

export function scoutCreateDatabase(
  name: string,
  customPath: string | null
): Promise<ScoutDatabase> {
  return invoke<ScoutDatabase>("scout_create_database", { name, customPath });
}

export function scoutDeleteDatabase(name: string, customPath: string | null): Promise<boolean> {
  return invoke<boolean>("scout_delete_database", { name, customPath });
}

export function scoutListVideos(
  database: string,
  customPath: string | null
): Promise<ScoutVideo[]> {
  return invoke<ScoutVideo[]>("scout_list_videos", { database, customPath });
}

export function scoutListVideosBatch(
  databases: string[],
  customPath: string | null
): Promise<Record<string, ScoutVideo[]>> {
  return invoke<Record<string, ScoutVideo[]>>("scout_list_videos_batch", {
    databases,
    customPath,
  });
}

export function scoutDeleteVideo(
  database: string,
  videoId: number,
  customPath: string | null
): Promise<boolean> {
  return invoke<boolean>("scout_delete_video", { database, videoId, customPath });
}

export function scoutStatus(customPath: string | null): Promise<ScoutStatus> {
  return invoke<ScoutStatus>("scout_status", { customPath });
}

export function scoutSearch(
  query: string,
  settings: ScoutSearchSettings,
  customPath: string | null,
  flowFrom: FlowSource | null = null,
  computeDevice: string | null = null,
  imagePath: string | null = null,
  textWeight: number | null = null
): Promise<ScoutHit[]> {
  return invoke<ScoutHit[]>("scout_search", {
    args: {
      query,
      image: imagePath,
      textWeight,
      databases: settings.selectedDatabases,
      videos: settings.selectedVideos,
      excludeVideos: settings.excludeVideos ?? [],
      topK: settings.topK,
      includeThumbnails: settings.includeThumbnails,
      skipEdgesMs: settings.skipEpisodeEdges ? EPISODE_EDGE_MS : 0,
      hideSimilar: settings.hideSimilarScenes !== false,
      // always the warm daemon with idle gpu offload; a cold process per search is just slower
      keepModelInMemory: true,
      gpuStandby: true,
      computeDevice,
      flowFrom: flowFrom
        ? { path: flowFrom.path, startMs: flowFrom.startMs, endMs: flowFrom.endMs }
        : null,
    },
    customPath,
  });
}

/** `scenes` (an episode already cut on home) skips detection and indexes exactly those ranges */
export function scoutAddVideo(
  database: string,
  videoPath: string,
  detector: string,
  customPath: string | null,
  scenes: SceneRange[] | null = null,
  options?: {
    episodeCacheId?: string;
    episodesCustomPath?: string | null;
    mergeShort?: boolean;
    indexingQuality?: string;
    computeDevice?: string | null;
    queueItemId?: number | null;
    sourceFolder?: string | null;
    append?: boolean;
  }
): Promise<number> {
  return invoke<number>("scout_add_video", {
    database,
    videoPath,
    detector,
    customPath,
    keepModelInMemory: true,
    gpuStandby: true,
    scenes,
    episodeCacheId: options?.episodeCacheId ?? null,
    episodesCustomPath: options?.episodesCustomPath ?? null,
    mergeShort: options?.mergeShort ?? false,
    indexingQuality: options?.indexingQuality ?? null,
    computeDevice: options?.computeDevice ?? null,
    queueItemId: options?.queueItemId ?? null,
    sourceFolder: options?.sourceFolder ?? null,
    append: options?.append ?? false,
  });
}

export function scoutUnloadModel(customPath: string | null): Promise<boolean> {
  return invoke<boolean>("scout_unload_model", { customPath });
}

export function scoutPrewarm(
  customPath: string | null,
  computeDevice: string | null = null,
  gpuStandby = true
): Promise<boolean> {
  return invoke<boolean>("scout_prewarm", { customPath, computeDevice, gpuStandby });
}

export function scoutOpenDatabase(
  path: string,
  customPath: string | null
): Promise<ScoutDatabase> {
  return invoke<ScoutDatabase>("scout_open_database", { path, customPath });
}

/** what an aborted add-episode or thumbnail run rejects with (rust `SCOUT_CANCELED`) */
export const SCOUT_CANCELED = "Canceled.";

export function isScoutCanceled(err: unknown): boolean {
  return String(err) === SCOUT_CANCELED;
}

/** fills missing thumbnails and redoes low-resolution ones; `reportprogress` streams
 *  `scout_progress` events and makes the run abortable (the silent backfill passes false) */
export function scoutGenerateThumbnails(
  database: string,
  customPath: string | null,
  reportProgress = false,
  missingOnly = false
): Promise<{ done: boolean; generated: number; database: string }> {
  return invoke<{ done: boolean; generated: number; database: string }>(
    "scout_generate_thumbnails",
    { database, customPath, reportProgress, missingOnly }
  );
}

export function scoutSaveTempQueryImage(bytes: number[], extension: string): Promise<string> {
  return invoke<string>("scout_save_temp_query_image", { bytes, extension });
}

export type ScoutRelinkResult = {
  database: string;
  checked: number;
  missing: number;
  relinked: number;
  unresolved: number;
  updated: { id: number; oldPath: string; newPath: string }[];
};

export function scoutRelinkDatabase(
  database: string,
  searchDirs: string[],
  customPath: string | null,
  verifyHash = true
): Promise<ScoutRelinkResult> {
  return invoke<ScoutRelinkResult>("scout_relink_database", {
    database,
    searchDirs,
    customPath,
    verifyHash,
  });
}

export type ScoutUpgradeResult = {
  database: ScoutDatabase;
  backupPath?: string | null;
};

export function scoutUpgradeDatabase(
  path: string,
  backup: boolean,
  customPath: string | null
): Promise<ScoutUpgradeResult> {
  return invoke<ScoutUpgradeResult>("scout_upgrade_database", {
    path,
    backup,
    customPath,
  });
}

export function scoutQueueList(
  database: string,
  customPath: string | null
): Promise<ScoutQueueItem[]> {
  return invoke<ScoutQueueItem[]>("scout_queue_list", { database, customPath });
}

export function scoutQueueEnqueue(
  database: string,
  paths: string[],
  customPath: string | null,
  options?: {
    recursive?: boolean;
    detector?: QueueDetector | string | null;
    forceReprocess?: boolean;
    libraryPaths?: string[];
  }
): Promise<ScoutEnqueueResult> {
  return invoke<ScoutEnqueueResult>("scout_queue_enqueue", {
    database,
    paths,
    recursive: options?.recursive ?? true,
    detector: options?.detector ?? null,
    forceReprocess: options?.forceReprocess ?? false,
    libraryPaths: options?.libraryPaths ?? null,
    customPath,
  });
}

export function scoutQueueRemove(
  database: string,
  itemIds: number[],
  customPath: string | null
): Promise<number> {
  return invoke<number>("scout_queue_remove", { database, itemIds, customPath });
}

export function scoutQueueClear(
  database: string,
  customPath: string | null,
  failedOnly = false
): Promise<number> {
  return invoke<number>("scout_queue_clear", { database, failedOnly, customPath });
}

export function scoutQueueUpdateDetector(
  database: string,
  itemIds: number[],
  detector: QueueDetector | string | null,
  customPath: string | null
): Promise<number> {
  return invoke<number>("scout_queue_update_detector", {
    database,
    itemIds,
    detector,
    customPath,
  });
}

export function scoutQueueReorder(
  database: string,
  orderedIds: number[],
  customPath: string | null
): Promise<boolean> {
  return invoke<boolean>("scout_queue_reorder", { database, orderedIds, customPath });
}

export function scoutQueueRetryFailed(
  database: string,
  customPath: string | null,
  itemIds?: number[]
): Promise<number> {
  return invoke<number>("scout_queue_retry_failed", {
    database,
    itemIds: itemIds ?? null,
    customPath,
  });
}

export function scoutQueueClaimNext(
  database: string,
  customPath: string | null
): Promise<ScoutQueueItem | null> {
  return invoke<ScoutQueueItem | null>("scout_queue_claim_next", { database, customPath });
}

export function scoutQueueMarkItem(
  database: string,
  itemId: number,
  status: "pending" | "failed" | "completed",
  customPath: string | null,
  error?: string | null
): Promise<boolean> {
  return invoke<boolean>("scout_queue_mark_item", {
    database,
    itemId,
    status,
    error: error ?? null,
    customPath,
  });
}

export function scoutQueueResetStale(
  databases: string[],
  customPath: string | null
): Promise<number> {
  return invoke<number>("scout_queue_reset_stale", { databases, customPath });
}

