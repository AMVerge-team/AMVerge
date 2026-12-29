// wire types mirroring `src-tauri/src/commands/scene_scout/types.rs` and the cli's json

export type ScoreKind = "text" | "image" | "hybrid";

/** a reference image attached to the search bar */
export type QueryImage = {
  path: string;
  name: string;
  isTemp?: boolean;
};

/** a search database on disk, and what it holds */
export type ScoutDatabase = {
  name: string;
  path: string;
  videoCount: number;
  sceneCount: number;
  sizeBytes: number;
  modelVersion: string;
  createdAt: string | null;
  databaseId?: string | null;
  schemaVersion?: number;
  schemaStatus?: "ready" | "needs_upgrade" | "unsupported_newer";
  createdByApp?: string | null;
  createdByVersion?: string | null;
  updatedByApp?: string | null;
  updatedByVersion?: string | null;
  updatedAt?: string | null;
  mediaRoots?: string[];
  queuePendingCount?: number;
  queueFailedCount?: number;
};

/** a video indexed into a database */
export type ScoutVideo = {
  id: number;
  filepath: string;
  name: string;
  sceneCount: number;
  /** "indexing" until the run finishes, so a partial row is visibly partial */
  status: string;
  modifiedAt: number;
  modelId?: string | null;
  detector?: string | null;
  samplingStrategy?: string | null;
  samplingConfig?: Record<string, unknown> | null;
  fileSize?: number | null;
  contentFingerprint?: string | null;
  durationMs?: number | null;
  fps?: number | null;
  width?: number | null;
  height?: number | null;
  sceneRanges?: [number, number][];
};

/** subject direction on screen (+y down), or still / unclear */
export type MotionSubject =
  | "right" | "down-right" | "down" | "down-left" | "left" | "up-left" | "up" | "up-right"
  | "still" | "unclear";

/** how one end of a scene moves; derived by the cli from measured optical flow */
export type MotionTags = {
  subject: MotionSubject;
  /** pan-<direction>, zoom-in, zoom-out, static or unclear */
  camera: string;
  /** subject speed when it moves */
  speed: "slow" | "medium" | "fast" | null;
};

export type SceneMotion = { start: MotionTags; end: MotionTags };

/** the clip a flow search continues: a whole file, or a range inside one */
export type FlowSource = {
  path: string;
  startMs?: number;
  endMs?: number;
  /** what the chip calls it */
  label: string;
};

/** one search result: a time range inside an indexed video */
export type ScoutHit = {
  videoPath: string;
  sceneIndex: number;
  startMs: number;
  endMs: number;
  startSec: number;
  endSec: number;
  /** cosine similarity (0..1), or fused sigmoid score (0..1) for hybrid searches */
  score: number;
  scoreKind?: ScoreKind | null;
  textScore?: number | null;
  imageScore?: number | null;
  database: string;
  /** base64 jpeg, absent when thumbnails were turned off in search settings */
  thumbnailB64: string | null;
  /** null for scenes indexed without motion */
  motion?: SceneMotion | null;
};

export type ScoutStatus = {
  modelAvailable: boolean;
  modelVersion: string;
  device: string | null;
  backend?: string | null;
  deviceName?: string | null;
  decodeBackends?: string[];
  root: string;
  databaseCount: number;
};

/** progress from an indexing run, streamed on the `scout_progress` event */
export type ScoutIndexProgress = {
  stage: string;
  done: number;
  total: number;
  video: string | null;
};

/** what the search settings dropdown controls, persisted like every other preference */
export type ScoutSearchSettings = {
  /** how many results a search returns */
  topK: number;
  /** always true. every result tile needs its still, and there is nothing else
   *  to show in its place, so this is not exposed as a user setting */
  includeThumbnails: boolean;
  /** empty means every database. only offered once there is more than one */
  selectedDatabases: string[];
  /** empty means all videos in selected databases */
  selectedVideos: string[];
  /** specific video filepaths excluded from search (e.g. hidden episodes) */
  excludeVideos?: string[];
  /** scene detection last picked when indexing, preselected next time */
  lastIndexDetection?: "transnetv2_gpu" | "keyframe_detection" | "single_scene";
  /** leave scenes near each episode's start and end out of results, where openings and endings usually sit */
  skipEpisodeEdges?: boolean;
  /** hide near-identical repeated shots (e.g. openings/endings) and backfill with unique scenes */
  hideSimilarScenes?: boolean;
  /** full episodes are cut into the library (a folder per database) and indexed on those scenes */
  cutToLibrary?: boolean;
  /** scan subfolders recursively when queueing folders */
  queueRecursive?: boolean;
};

export type QueueDetector = "transnetv2" | "keyframe" | "single_scene" | "reuse_scenes";
export type UiIndexDetector = "transnetv2_gpu" | "keyframe_detection" | "single_scene" | "reuse_scenes";

export function toCanonicalDetector(det?: string | null): QueueDetector | null {
  if (!det) return null;
  const low = det.trim().toLowerCase();
  if (low === "transnetv2" || low === "transnetv2_gpu" || low === "accurate" || low === "ai") return "transnetv2";
  if (low === "keyframe" || low === "keyframe_detection" || low === "fast") return "keyframe";
  if (low === "single_scene" || low === "skip" || low === "skip_detection") return "single_scene";
  if (low === "reuse_scenes" || low === "reuse_cuts" || low === "reuse" || low === "existing_cuts") {
    return "reuse_scenes";
  }
  return null;
}

export function toUiDetector(det?: string | null, fallback: UiIndexDetector = "transnetv2_gpu"): UiIndexDetector {
  const canon = toCanonicalDetector(det);
  if (canon === "transnetv2") return "transnetv2_gpu";
  if (canon === "keyframe") return "keyframe_detection";
  if (canon === "single_scene") return "single_scene";
  if (canon === "reuse_scenes") return "reuse_scenes";
  return fallback;
}

export type ScoutQueueItem = {
  id: number;
  path: string;
  name: string;
  status: "pending" | "processing" | "failed" | string;
  detector: QueueDetector | null;
  position: number;
  sourceFolder: string | null;
  error: string | null;
  forceReprocess: boolean;
  addedAt: string | null;
};

export type ScoutEnqueueResult = {
  added: number;
  skippedAlreadyIndexed: number;
  skippedDuplicates: number;
  skippedUnsupported: number;
  reindexed?: number;
  skippedAlreadyIndexedPaths?: string[];
  items: ScoutQueueItem[];
};

export type QueueRunState = "idle" | "running" | "pausing" | "paused";
export type QueueRunScope = "single" | "all";

export type QueueSessionCompletedItem = {
  path: string;
  name: string;
  database: string;
  durationMs: number;
};

export type QueueSessionStats = {
  startedAt: number | null;
  completedCount: number;
  failedCount: number;
  recentDurationsMs: number[];
  recentCompleted: QueueSessionCompletedItem[];
};

export const EPISODE_EDGE_MS = 150_000;

export const DEFAULT_SEARCH_SETTINGS: ScoutSearchSettings = {
  topK: 24,
  includeThumbnails: true,
  selectedDatabases: [],
  selectedVideos: [],
};

/** sentinel for the custom entry. zero is never a real result count, so it can
 *  stand for "the number is in the box beside this" without a second field. */
export const CUSTOM_TOP_K = 0;

export const MIN_TOP_K = 1;
export const MAX_TOP_K = 500;

/** options offered in the settings dropdown, shaped for the shared `dropdown` */
export const TOP_K_OPTIONS: { value: number; label: string; description: string }[] = [
  { value: 12, label: "Top 12", description: "Quick look" },
  { value: 24, label: "Top 24", description: "Default" },
  { value: 48, label: "Top 48", description: "Wider net" },
  { value: 96, label: "Top 96", description: "Broad, slower" },
  { value: 200, label: "Top 200", description: "Slowest" },
  { value: CUSTOM_TOP_K, label: "Custom", description: "Type your own" },
];

/** true when `topk` is not one of the presets, so the custom box owns it */
export function isCustomTopK(topK: number): boolean {
  return !TOP_K_OPTIONS.some((o) => o.value !== CUSTOM_TOP_K && o.value === topK);
}
