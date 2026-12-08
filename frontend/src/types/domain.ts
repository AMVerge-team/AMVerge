import type { SceneMotion } from "../features/sceneScout/types";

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
  clipPath?: string;
  clipMode?: string;
  episodeId?: string;
  sourceKind?: "video" | "webp";
  score?: number;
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
