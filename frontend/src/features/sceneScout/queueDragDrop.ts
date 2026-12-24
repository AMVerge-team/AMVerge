import { isScoutDatabaseReady, samePath } from "../../stores/sceneScoutStore";
import { VIDEO_EXTENSIONS } from "../../utils/videoExtensions";
import type { ScoutDatabase, ScoutEnqueueResult } from "./types";

/** Unified list of video extensions accepted by the Scene Scout Collection Queue (matches queue.rs). */
export const QUEUE_VIDEO_EXTENSIONS = Array.from(
  new Set([
    ...VIDEO_EXTENSIONS,
    "flv",
    "wmv",
    "m2ts",
    "mts",
    "mpg",
    "mpeg",
    "vob",
    "f4v",
    "3gp",
    "ogv",
    "mxf",
  ])
);

const QUEUE_VIDEO_EXTENSION_SET = new Set(QUEUE_VIDEO_EXTENSIONS);

export function isQueueVideoPath(path: string): boolean {
  const name = path.split(/[/\\]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return QUEUE_VIDEO_EXTENSION_SET.has(ext);
}

export type QueueDropTargetState = {
  databases: ScoutDatabase[];
  queueModalOpen: boolean;
  queueActiveTab: string | null;
  highlightedDatabases: string[];
  openedDatabase: string | null;
  selectedDatabases: string[];
};

/**
 * Resolve which ready v4 collection should receive dropped videos/folders.
 * - When the Queue modal is open: hovered row -> active tab -> last highlighted -> opened -> first selected -> first ready.
 * - When the Queue modal is closed: hovered row -> last highlighted; otherwise null (triggers Create Collection).
 */
export function resolveQueueDropTarget(
  state: QueueDropTargetState,
  hoveredDbPath?: string | null
): string | null {
  const readyDbs = state.databases.filter(isScoutDatabaseReady);
  if (readyDbs.length === 0) return null;

  const isReady = (p: string | null | undefined): p is string =>
    Boolean(p) && readyDbs.some((d) => samePath(d.path, p!));

  if (isReady(hoveredDbPath)) return hoveredDbPath;
  if (state.queueModalOpen && isReady(state.queueActiveTab)) return state.queueActiveTab;

  for (let i = state.highlightedDatabases.length - 1; i >= 0; i -= 1) {
    const candidate = state.highlightedDatabases[i];
    if (isReady(candidate)) return candidate;
  }

  if (!state.queueModalOpen) {
    return null;
  }

  if (isReady(state.openedDatabase)) return state.openedDatabase;

  for (const candidate of state.selectedDatabases) {
    if (isReady(candidate)) return candidate;
  }

  return readyDbs[0]?.path ?? null;
}

/** Unified list of Scene Scout database extensions accepted for drop and import. */
export const SCOUT_DB_EXTENSIONS = ["scoutdb", "db", "scdb", "sqlite", "sqlite3"] as const;

const SCOUT_DB_EXTENSION_SET = new Set<string>(SCOUT_DB_EXTENSIONS);

export function isScoutDatabasePath(path: string): boolean {
  const name = path.split(/[/\\]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return SCOUT_DB_EXTENSION_SET.has(name.slice(dot + 1).toLowerCase());
}

export function partitionDroppedScoutPaths(paths: string[]): {
  dbPaths: string[];
  otherPaths: string[];
} {
  const dbPaths: string[] = [];
  const otherPaths: string[] = [];
  for (const path of paths) {
    if (isScoutDatabasePath(path)) {
      dbPaths.push(path);
    } else {
      otherPaths.push(path);
    }
  }
  return { dbPaths, otherPaths };
}

const NON_COLLECTION_FILE_RE =
  /\.(png|jpe?g|webp|bmp|gif|txt|nfo|srt|ass|ssa|zip|rar|7z|pdf|json|xml|scoutdb|db|scdb|sqlite|sqlite3)$/i;

/** Suggest an initial collection name when a single folder is dropped. */
export function suggestCollectionNameFromPaths(paths: string[]): string {
  if (paths.length !== 1) return "";
  const cleaned = paths[0].trim().replace(/[\\/]+$/, "");
  if (!cleaned || isQueueVideoPath(cleaned)) return "";
  const base = cleaned.split(/[/\\]/).pop() ?? "";
  if (!base || /^[A-Za-z]:$/.test(base) || NON_COLLECTION_FILE_RE.test(base)) {
    return "";
  }
  return base;
}

/** Format an enqueue result into a concise status note for the Queue modal header. */
export function formatEnqueueOutcome(res: ScoutEnqueueResult | null | undefined): string {
  if (!res) return "";
  const skippedPresent = res.skippedAlreadyIndexed + res.skippedDuplicates;
  const reindexed = res.reindexed ?? 0;

  if (res.added === 0) {
    if (res.skippedAlreadyIndexed > 0 && res.skippedDuplicates === 0) {
      return res.skippedAlreadyIndexed === 1
        ? "Already in collection"
        : `${res.skippedAlreadyIndexed} already in collection`;
    }
    if (res.skippedDuplicates > 0 && res.skippedAlreadyIndexed === 0) {
      return res.skippedDuplicates === 1
        ? "Already in queue"
        : `${res.skippedDuplicates} already in queue`;
    }
    if (skippedPresent > 0) {
      return "Already in queue or collection";
    }
    if (res.skippedUnsupported > 0) {
      return `Skipped ${res.skippedUnsupported} unsupported file${res.skippedUnsupported === 1 ? "" : "s"}`;
    }
    return "No supported videos found";
  }

  if (reindexed > 0 && reindexed === res.added) {
    const base = `Queued ${reindexed} for re-index`;
    return skippedPresent > 0 ? `${base} · ${skippedPresent} already present` : base;
  }

  if (skippedPresent > 0) {
    return `Added ${res.added} · ${skippedPresent} already present`;
  }
  if (res.skippedUnsupported > 0) {
    return `Added ${res.added} · skipped ${res.skippedUnsupported} unsupported`;
  }
  return "";
}

/** Hit-test a Tauri physical screen coordinate against ready sidebar collection rows. */
export function findSidebarCollectionAtPoint(
  position?: { x: number; y: number } | null
): string | null {
  if (typeof document === "undefined" || typeof window === "undefined" || !position) {
    return null;
  }
  const dpr = window.devicePixelRatio || 1;
  const el = document.elementFromPoint(position.x / dpr, position.y / dpr);
  const row = el?.closest?.<HTMLElement>("[data-scout-db-path]");
  return row?.dataset.scoutDbPath || null;
}
