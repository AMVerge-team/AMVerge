import type { SceneMotion, ScoreKind } from "../features/sceneScout/types";

export type ClipItem = {
  id: string;
  src: string;
  srcList?: string[];
  thumbnail: string;
  originalName?: string;
  originalPath?: string;
  sceneIndex?: number;
  startSec?: number;
  endSec?: number;
  thumbnailReady?: boolean;
  mergedSrcs?: string[];
  /** ordered constituent leaf clips for an in-grid unified clip (supports range playback & unmerge) */
  mergedClips?: ClipItem[];
  /** relative [in, out] slice inside clipPath (0..clipDuration) for non-destructive trim/split */
  trimStartSec?: number;
  trimEndSec?: number;
  /** original bounds before trim so user can 1-click Reset Trim */
  originalRange?: {
    startSec?: number;
    endSec?: number;
    trimStartSec?: number;
    trimEndSec?: number;
    thumbnail?: string;
  };
  /** shared id linking sibling pieces produced by a split */
  splitGroupId?: string;
  /** snapshot of the original clip before splitting (enables 1-click Restore Original Clip) */
  splitParent?: ClipItem;
  clipPath?: string;
  clipMode?: string;
  episodeId?: string;
  sourceKind?: "video" | "webp";
  score?: number;
  scoreKind?: ScoreKind | null;
  textScore?: number | null;
  imageScore?: number | null;
  database?: string;
  scoutNeedsThumb?: boolean;
  /** scene scout results: how the scene starts and ends moving */
  motion?: SceneMotion | null;
  /** scenepack placeholder tiles: live import percent, null while waiting for the first progress event */
  pendingProgress?: number | null;
};

export type EpisodeFolder = {
  id: string;
  name: string;
  parentId: string | null;
  isExpanded: boolean;
};

export type SkipRangeKind = "op" | "ed" | "preview";

export type SkipRange = {
  kind: SkipRangeKind;
  startSec: number;
  endSec: number;
  title: string;
  source: "chapter" | "manual";
};

export type EpisodeEntry = {
  id: string;
  displayName: string;
  videoPath: string;
  folderId: string | null;
  importedAt: number;
  clips: ClipItem[];
  importMethod?: "video_files" | "webp_files";
  sceneDetectionMethod?: "transnetv2_gpu" | "keyframe_detection" | "none";
  /** cut into the library by a scene scout import: its re-encodes trickle in the background */
  cutsInBackground?: boolean;
  /** detected OP/ED/preview ranges (undefined = not probed yet, [] = probed, none found) */
  skipRanges?: SkipRange[];
};

export type ScenepackClip = {
  episodeId: string;
  sceneIndex: number;
  input: string;
  originalPath?: string;
  startSec?: number;
  endSec?: number;
  clipPath?: string;
  thumbnail: string;
  sourceKind?: "video" | "webp";
};

export type ScenepackFolder = {
  id: string;
  name: string;
  parentId: string | null;
  isExpanded: boolean;
};

export type ScenepackEntry = {
  id: string;
  name: string;
  folderId: string | null;
  createdAt: number;
  clips: ScenepackClip[];
  /** panel cover; unset falls back to the first clip's thumbnail */
  thumbnail?: string | null;
};
