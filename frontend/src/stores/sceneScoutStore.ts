import { create } from "zustand";
import { persist } from "zustand/middleware";
import { logScopedError } from "../utils/errorHandling";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isPackInstalled } from "../features/aiDeps/packs";
import { t } from "../i18n";

import {
  scoutAddVideo,
  scoutCreateDatabase,
  scoutDatabaseInfo,
  scoutDeleteDatabase,
  scoutDeleteVideo,
  scoutListDatabases,
  scoutListVideos,
  scoutOpenDatabase,
  scoutQueueClaimNext,
  scoutQueueClear,
  scoutQueueEnqueue,
  scoutQueueList,
  scoutQueueMarkItem,
  scoutQueueRemove,
  scoutQueueReorder,
  scoutQueueResetStale,
  scoutQueueRetryFailed,
  scoutQueueUpdateDetector,
  scoutSearch,
  scoutStatus,
  scoutUnloadModel,
  scoutGenerateThumbnails,
  scoutUpgradeDatabase,
  scoutValidateDatabase,
  isScoutCanceled,
} from "../features/sceneScout/api";
import {
  DEFAULT_SEARCH_SETTINGS,
  toCanonicalDetector,
  toUiDetector,
  type FlowSource,
  type QueryImage,
  type QueueDetector,
  type QueueRunScope,
  type QueueRunState,
  type QueueSessionStats,
  type ScoutDatabase,
  type ScoutEnqueueResult,
  type ScoutHit,
  type ScoutIndexProgress,
  type ScoutQueueItem,
  type ScoutSearchSettings,
  type ScoutStatus,
  type ScoutVideo,
  type UiIndexDetector,
} from "../features/sceneScout/types";
import { claimProcess } from "../features/processes/singleProcess";
import { precutEpisodes, type SceneRange } from "../features/sceneScout/precutEpisodes";
import type { EpisodeEntry } from "../types/domain";
import { cutIntoLibrary, existingLibraryScenes, prioritizeHits } from "../features/sceneScout/library";
import { buildEpisodeCacheId } from "../features/import/manifest";
import {
  TUTORIAL_DB_NAME,
  TUTORIAL_DB_PATH,
  makeTutorialDatabase,
  makeTutorialVideos,
  searchTutorialHits,
} from "../features/sceneScout/tutorialDemo";
import { DETECT_CANCELED, importAbortRef } from "../features/import/importPipeline";
import { useAiDepsStore } from "./aiDepsStore";
import { useAppStateStore } from "./appStore";
import { useEpisodePanelRuntimeStore } from "./episodeStore";
import { useGeneralSettingsStore } from "./settingsStore";
import { useUIStateStore } from "./UIStore";
import {
  customStoragePath as customPath,
  discardUnfinishedVideos,
  errorMessage as message,
  fileStem,
  isScoutDatabaseReady,
  isUnderRoot,
  nextSelection,
  normPath,
  samePath,
  withModelLoadingCard,
  type SelectMode,
} from "../features/sceneScout/storeHelpers";

export { isScoutDatabaseReady, samePath };

// cli progress percent when ai detection finishes reading the video
const AI_DETECTION_DONE_PERCENT = 50;
// every scout error goes through here so the full text always lands in Menu > Console
function scoutError(err: unknown): string {
  logScopedError("sceneScoutStore", err, { level: "warn" });
  return message(err);
}

// share of an episode's progress bar covered by ai detection
const AI_DETECTION_SHARE = 80;

type SceneScoutState = {
  status: ScoutStatus | null;
  databases: ScoutDatabase[];
  /** which database the panel has open; null before anything is selected */
  openedDatabase: string | null;
  /** the collections outlined in the sidebar; the first one is where Add Videos goes */
  highlightedDatabases: string[];
  videos: ScoutVideo[];
  videosByDatabase: Record<string, ScoutVideo[]>;
  expandedDatabases: Record<string, boolean>;
  selectedDatabases: string[];
  /** episodes (video paths) left out of searches, toggled with the eye on a searched database */
  hiddenVideos: string[];

  query: string;
  queryImage: QueryImage | null;
  hybridTextWeight: number;
  results: ScoutHit[];
  /** the query the current results came from, so the grid can caption itself */
  lastQuery: string;
  lastQueryImage: string | null;

  loading: boolean;
  searching: boolean;
  indexing: { video: string; stage: string; done: number; total: number } | null;
  error: string | null;

  settings: ScoutSearchSettings;

  /** databases saved outside the managed folder, which the root listing never shows */
  externalPaths: string[];
  unloadedPaths: string[];
  displayNames: Record<string, string>;
  /** height of the panel's searching box, as a percent of the two boxes together */
  panelSplitPct: number;
  /** runtime only: the first search or flow swaps the centered first-visit layout for the top one */
  heroDismissed: boolean;
  /** runtime only: which scene scout tab is showing; search and flow keep separate results */
  mode: ScoutMode;
  /** runtime only: the clip the flow tab finds scenes to follow */
  flowFrom: FlowSource | null;
  flowResults: ScoutHit[];
  flowSearching: boolean;
  flowError: string | null;
  /** runtime only: a flow or search waiting here while the user picks which databases to search */
  dbPrompt: DbPrompt | null;
  /** runtime only: active step of the in-ui interactive walkthrough (null when inactive) */
  tutorialStep: number | null;
  /** runtime only: paths currently being auto-upgraded in the background */
  upgradingPaths: string[];
  /** runtime only: Collection Queue modal & live monitor state */
  queueModalOpen: boolean;
  queueActiveTab: string | null;
  queueOpenTabs: string[];
  queueByDatabase: Record<string, ScoutQueueItem[]>;
  queueRunState: QueueRunState;
  queueRunScope: QueueRunScope;
  queueActiveDatabase: string | null;
  queueActiveItemId: number | null;
  queueSession: QueueSessionStats;
  queueLastResult: ScoutEnqueueResult | null;
  queueLastResultNonce: number;
  dragHoverDatabase: string | null;
  dragDropPreview: { dbCount: number; otherCount: number } | null;
  pendingCreateDropPaths: string[] | null;
  pendingUpgradePrompt: {
    databases: ScoutDatabase[];
    pendingQueuePaths?: string[];
  } | null;
  queueForceReprocess: boolean;
};

export type DbPrompt = { kind: "flow"; source: FlowSource } | { kind: "search" };

export type ScoutMode = "search" | "flow";

type SceneScoutActions = {
  refreshStatus: () => Promise<void>;
  loadDatabases: () => Promise<void>;
  createDatabase: (pathOrName: string) => Promise<{ ok: boolean; message: string | null; path: string | null }>;
  openExistingDatabase: (
    filePath: string,
    options?: { preserveSearchSelection?: boolean }
  ) => Promise<{
    ok: boolean;
    reason?: "needs_upgrade" | "unsupported_newer" | "error";
    message: string | null;
    database?: ScoutDatabase;
  }>;
  importDroppedDatabases: (
    dbPaths: string[],
    options?: { pendingQueuePaths?: string[] }
  ) => Promise<{
    importedPaths: string[];
    lastReadyPath: string | null;
    needsUpgrade: ScoutDatabase[];
    errors: string[];
  }>;
  upgradeDatabase: (
    filePath: string,
    backup: boolean,
    options?: { preserveSearchSelection?: boolean }
  ) => Promise<{
    ok: boolean;
    message: string | null;
    database?: ScoutDatabase;
    backupPath?: string | null;
  }>;
  promptDatabaseUpgrade: (databases: ScoutDatabase[], pendingQueuePaths?: string[]) => void;
  dismissUpgradePrompt: () => void;
  clearAutoUpgradeFailures: () => void;
  renameDatabase: (path: string, displayName: string) => void;
  unloadDatabase: (path: string) => void;
  deleteDatabase: (name: string) => Promise<void>;
  openDatabase: (name: string | null) => Promise<void>;
  toggleDatabaseExpanded: (path: string) => Promise<void>;
  selectDatabase: (path: string, mode?: SelectMode, allPaths?: string[]) => void;
  setVideosHidden: (videoPaths: string[], hidden: boolean) => void;
  selectAllDatabases: () => void;
  clearSelection: () => void;
  addToSearch: (paths: string[]) => void;
  removeFromSearch: (paths: string[]) => void;
  setActiveDatabase: (path: string | null) => void;
  /** the collections outlined in the sidebar; the first one is where Add Videos goes */
  setHighlightedDatabases: (paths: string[]) => void;
  setPanelSplitPct: (pct: number) => void;
  loadVideos: (name: string) => Promise<void>;
  deleteVideo: (databasePath: string, videoId: number) => Promise<void>;
  /** drop an episode whose source file is gone from the searched database a hit came from */
  removeMissingVideo: (database: string, videoPath: string) => Promise<void>;
  addVideo: (videoPath: string) => Promise<{ ok: boolean; message: string | null }>;
  /** `precutscenes` maps a video to the scenes it was already cut into on home; those skip detection */
  addVideos: (
    videoPaths: string[],
    detector?: "transnetv2_gpu" | "keyframe_detection" | "single_scene",
    precutScenes?: Record<string, SceneRange[]>
  ) => Promise<{ ok: boolean; message: string | null }>;
  dismissHero: () => void;
  showHero: () => void;
  unloadModel: () => Promise<void>;
  setQuery: (query: string) => void;
  setQueryImage: (image: QueryImage | null) => void;
  clearQueryImage: () => void;
  setHybridTextWeight: (weight: number) => void;
  setSearchError: (error: string | null) => void;
  runSearch: () => Promise<void>;
  clearResults: () => void;
  updateSettings: (changes: Partial<ScoutSearchSettings>) => void;
  backfillThumbnails: (paths: string[]) => void;
  refresh: () => Promise<void>;
  setMode: (mode: ScoutMode) => void;
  /** open the flow tab with a clip and find the scenes most like its last frame */
  startFlowSearch: (source: FlowSource, options?: { pick?: boolean }) => Promise<void>;
  /** re-run the flow tab's search for the current clip (databases or result count changed) */
  runFlowSearch: () => Promise<void>;
  /** the database prompt's answer: search those, then run the flow or search that was waiting; empty cancels */
  answerDbPrompt: (paths: string[]) => Promise<void>;
  /** interactive in-ui walkthrough sandbox actions (never written to disk or localstorage) */
  startTutorial: () => void;
  tutorialCreateCollection: (name?: string) => void;
  tutorialAddSampleVideos: (selectedUrls?: string[]) => void;
  endTutorial: () => void;
  /** Collection Queue actions */
  setDragHoverDatabase: (path: string | null) => void;
  setDragDropPreview: (preview: { dbCount: number; otherCount: number } | null) => void;
  setPendingCreateDropPaths: (paths: string[] | null) => void;
  setQueueForceReprocess: (force: boolean) => void;
  openQueueModal: (
    targetDb?: string | null,
    options?: { preserveLastResult?: boolean }
  ) => Promise<void>;
  closeQueueModal: () => void;
  setQueueActiveTab: (dbPath: string) => Promise<void>;
  loadQueue: (dbPath: string) => Promise<ScoutQueueItem[]>;
  enqueuePaths: (
    dbPath: string,
    paths: string[],
    options?: {
      recursive?: boolean;
      detector?: UiIndexDetector | QueueDetector | string | null;
      forceReprocess?: boolean;
    }
  ) => Promise<ScoutEnqueueResult | null>;
  enqueueLibraryEpisodes: (
    dbPath: string,
    episodes: EpisodeEntry[],
    options?: { forceReprocess?: boolean }
  ) => Promise<ScoutEnqueueResult | null>;
  removeQueueItems: (dbPath: string, itemIds: number[]) => Promise<void>;
  updateQueueDetector: (
    dbPath: string,
    itemIds: number[],
    detector: UiIndexDetector | QueueDetector | null
  ) => Promise<void>;
  reorderQueue: (dbPath: string, orderedIds: number[]) => Promise<void>;
  retryFailedQueueItems: (dbPath: string, itemIds?: number[]) => Promise<void>;
  clearQueue: (dbPath: string, failedOnly?: boolean) => Promise<void>;
  startQueue: (dbPath?: string | null, scope?: QueueRunScope) => Promise<{ ok: boolean; message: string | null }>;
  pauseQueue: () => Promise<void>;
  cancelPause: () => void;
  stopQueue: () => Promise<void>;
};

const EMPTY_QUEUE_SESSION: QueueSessionStats = {
  startedAt: null,
  completedCount: 0,
  failedCount: 0,
  recentDurationsMs: [],
  recentCompleted: [],
};

const INITIAL: SceneScoutState = {
  status: null,
  databases: [],
  openedDatabase: null,
  highlightedDatabases: [],
  videos: [],
  videosByDatabase: {},
  expandedDatabases: {},
  selectedDatabases: [],
  hiddenVideos: [],
  query: "",
  queryImage: null,
  hybridTextWeight: 0.5,
  results: [],
  lastQuery: "",
  lastQueryImage: null,
  loading: false,
  searching: false,
  indexing: null,
  error: null,
  settings: DEFAULT_SEARCH_SETTINGS,
  externalPaths: [],
  unloadedPaths: [],
  displayNames: {},
  panelSplitPct: 35,
  heroDismissed: false,
  mode: "search",
  flowFrom: null,
  flowResults: [],
  flowSearching: false,
  flowError: null,
  dbPrompt: null,
  tutorialStep: null,
  upgradingPaths: [],
  queueModalOpen: false,
  queueActiveTab: null,
  queueOpenTabs: [],
  queueByDatabase: {},
  queueRunState: "idle",
  queueRunScope: "single",
  queueActiveDatabase: null,
  queueActiveItemId: null,
  queueSession: EMPTY_QUEUE_SESSION,
  queueLastResult: null,
  queueLastResultNonce: 0,
  dragHoverDatabase: null,
  dragDropPreview: null,
  pendingCreateDropPaths: null,
  pendingUpgradePrompt: null,
  queueForceReprocess: false,
};

type TutorialSnapshot = Pick<
  SceneScoutState,
  | "databases"
  | "openedDatabase"
  | "videos"
  | "videosByDatabase"
  | "selectedDatabases"
  | "query"
  | "queryImage"
  | "results"
  | "lastQuery"
  | "lastQueryImage"
  | "heroDismissed"
  | "mode"
  | "error"
  | "queueByDatabase"
  | "queueActiveTab"
  | "queueOpenTabs"
>;

let tutorialSnapshot: TutorialSnapshot | null = null;
let tutorialDbName = TUTORIAL_DB_NAME;
let tutorialSelectedUrls: string[] | null = null;

// databases already backfilled this session, so a repeat search does not respawn the cli for nothing
const backfilled = new Set<string>();

// guards against concurrent or infinitely-retrying auto-upgrades on the same path
const inFlightAutoUpgrades = new Set<string>();
const failedAutoUpgrades = new Set<string>();
let autoUpgradeRunning = false;

// bumped per search so stale results are dropped when a newer search finishes first
let searchGen = 0;
let staleResetDone = false;
let queuePauseRequested = false;
let queueStopRequested = false;

function syncDbQueueCounts(
  databases: ScoutDatabase[],
  dbPath: string,
  items: ScoutQueueItem[]
): ScoutDatabase[] {
  const pending = items.filter((i) => i.status === "pending" || i.status === "processing").length;
  const failed = items.filter((i) => i.status === "failed").length;
  return databases.map((d) =>
    samePath(d.path, dbPath)
      ? { ...d, queuePendingCount: pending, queueFailedCount: failed }
      : d
  );
}

/** why a search or flow can't run yet, or null when it can */
async function searchBlocker(): Promise<string | null> {
  // an empty list makes the cli fall back to every file in the managed folder, which is not what the panel shows
  if (useSceneScoutStore.getState().selectedDatabases.length === 0) {
    return "Add a database to the Searching list on the left first.";
  }
  if (!(await useAiDepsStore.getState().ensurePack("scout"))) return "Scene Scout needs its AI pack installed.";
  return null;
}

/**
 * the settings a search or flow sends: the searching list, and any hidden episodes to exclude.
 */
async function currentSearchSettings(): Promise<ScoutSearchSettings> {
  const store = useSceneScoutStore.getState();
  const { selectedDatabases, hiddenVideos } = store;
  const base: ScoutSearchSettings = {
    ...store.settings,
    selectedDatabases,
    selectedVideos: [],
    excludeVideos: hiddenVideos,
  };
  if (hiddenVideos.length === 0) return base;

  // still check if every episode across the selected databases was hidden, so the clear message holds
  const { videosByDatabase } = store;
  const allLoaded = selectedDatabases.every((db) => Boolean(videosByDatabase[db]));
  if (allLoaded) {
    const all = selectedDatabases.flatMap((db) => (videosByDatabase[db] ?? []).map((v) => v.filepath));
    if (all.length > 0 && all.every((path) => hiddenVideos.some((h) => samePath(h, path)))) {
      throw new Error("Every episode in the searched databases is hidden. Show one with its eye icon.");
    }
  }
  return base;
}

/** whether there is any ready v4 database to offer in the picker, loading the list once if it is still empty */
async function hasDatabases(): Promise<boolean> {
  const store = useSceneScoutStore.getState();
  if (store.databases.length === 0) {
    await store.loadDatabases().catch((err) =>
      logScopedError("sceneScoutStore.ts:hasDatabases:loadDatabases", err, { level: "warn" })
    );
  }
  return useSceneScoutStore.getState().databases.some(isScoutDatabaseReady);
}

/** remembers a database outside the managed folder, which the root listing can't find on its own */
function rememberIfExternal(path: string): void {
  // with no status yet (it takes seconds) the path is kept anyway
  const { status, externalPaths } = useSceneScoutStore.getState();
  const isExternal = !status?.root || !isUnderRoot(path, status.root);
  if (isExternal && !externalPaths.some((p) => samePath(p, path))) {
    useSceneScoutStore.setState({ externalPaths: [...externalPaths, path] });
  }
}

/** the panel state with one database forgotten, shared by unload and delete */
function forgetDatabase(state: SceneScoutState, path: string) {
  const expandedDatabases = { ...state.expandedDatabases };
  delete expandedDatabases[path];
  const videosByDatabase = { ...state.videosByDatabase };
  delete videosByDatabase[path];
  const wasOpen = !!state.openedDatabase && samePath(state.openedDatabase, path);
  return {
    selectedDatabases: state.selectedDatabases.filter((p) => !samePath(p, path)),
    expandedDatabases,
    videosByDatabase,
    externalPaths: state.externalPaths.filter((p) => !samePath(p, path)),
    openedDatabase: wasOpen ? null : state.openedDatabase,
    videos: wasOpen ? [] : state.videos,
  };
}

export const useSceneScoutStore = create<SceneScoutState & SceneScoutActions>()(
  persist(
    (set, get) => ({
      ...INITIAL,

      refreshStatus: async () => {
        try {
          set({ status: await scoutStatus(customPath()) });
        } catch (err) {
          // not fatal: databases still list, and the page explains a missing model
          set({ status: null, error: scoutError(err) });
        }
      },

      loadDatabases: async () => {
        if (get().tutorialStep !== null) return;
        // a cached list renders at once and refreshes silently; the spinner is only for an empty panel
        set({ loading: get().databases.length === 0, error: null });
        try {
          const inRoot = await scoutListDatabases(customPath());
          const filteredRoot = inRoot.filter((db) => !get().unloadedPaths.some((p) => samePath(p, db.path)));

          const external = await Promise.all(
            get().externalPaths.map((path) =>
              scoutDatabaseInfo(path, customPath()).catch((err) => {
                logScopedError("sceneScoutStore.ts:loadDatabases:scoutDatabaseInfo", err, {
                  level: "warn",
                  context: { path },
                });
                return null;
              })
            )
          );
          const alive = external.filter((d): d is NonNullable<typeof d> => d !== null);

          const databases = [...filteredRoot];
          const externalOnly: string[] = [];
          for (const db of alive) {
            if (inRoot.some((rootDb) => samePath(rootDb.path, db.path))) continue;
            databases.push(db);
            externalOnly.push(db.path);
          }
          set({ databases, externalPaths: externalOnly, loading: false });

          // Reset any stale 'processing' queue rows left by a prior crash once per session while idle
          const readyPaths = databases.filter(isScoutDatabaseReady).map((d) => d.path);
          if (!staleResetDone && get().queueRunState === "idle" && readyPaths.length > 0) {
            staleResetDone = true;
            void scoutQueueResetStale(readyPaths, customPath())
              .then((resetCount) => {
                if (resetCount > 0) void get().loadDatabases();
              })
              .catch(() => {});
          }

          // the opened database can vanish (deleted here or elsewhere); drop its stale video list
          const opened = get().openedDatabase;
          if (opened && !databases.some((d) => samePath(d.path, opened))) {
            set({ openedDatabase: null, videos: [] });
          }

          // persisted "search in" chips must never point at a database that is gone or not v4-ready
          const readyDbs = databases.filter(isScoutDatabaseReady);
          const settings = get().settings;
          const kept = settings.selectedDatabases.filter((p) =>
            readyDbs.some((d) => samePath(d.path, p))
          );
          if (kept.length !== settings.selectedDatabases.length) {
            set({ settings: { ...settings, selectedDatabases: kept } });
          }
          // same for the searching list: a gone or un-upgraded path cannot be searched
          const searching = get().selectedDatabases;
          const stillThere = searching.filter((p) => readyDbs.some((d) => samePath(d.path, p)));
          if (stillThere.length !== searching.length) set({ selectedDatabases: stillThere });

          // if auto-upgrade is enabled, sequentially upgrade discovered legacy databases in the background
          if (useGeneralSettingsStore.getState().scoutAutoUpgradeDatabases && !autoUpgradeRunning) {
            const toUpgrade = databases.filter(
              (db) =>
                db.schemaStatus === "needs_upgrade" &&
                !inFlightAutoUpgrades.has(normPath(db.path)) &&
                !failedAutoUpgrades.has(normPath(db.path))
            );
            if (toUpgrade.length > 0) {
              autoUpgradeRunning = true;
              void (async () => {
                try {
                  for (const candidate of toUpgrade) {
                    const key = normPath(candidate.path);
                    if (!useGeneralSettingsStore.getState().scoutAutoUpgradeDatabases) break;
                    if (inFlightAutoUpgrades.has(key) || failedAutoUpgrades.has(key)) continue;
                    inFlightAutoUpgrades.add(key);
                    set((s) => ({
                      upgradingPaths: s.upgradingPaths.some((p) => samePath(p, candidate.path))
                        ? s.upgradingPaths
                        : [...s.upgradingPaths, candidate.path],
                    }));
                    try {
                      const backup = useGeneralSettingsStore.getState().scoutBackupBeforeUpgrade;
                      const res = await scoutUpgradeDatabase(candidate.path, backup, customPath());
                      const upgraded = res.database;
                      set((s) => ({
                        databases: s.databases.map((d) => (samePath(d.path, candidate.path) ? upgraded : d)),
                      }));
                      get().backfillThumbnails([upgraded.path]);
                    } catch (err) {
                      failedAutoUpgrades.add(key);
                      set({ error: `Auto-upgrade failed for ${candidate.name}: ${scoutError(err)}` });
                    } finally {
                      inFlightAutoUpgrades.delete(key);
                      set((s) => ({
                        upgradingPaths: s.upgradingPaths.filter((p) => !samePath(p, candidate.path)),
                      }));
                    }
                  }
                } finally {
                  autoUpgradeRunning = false;
                }
              })();
            }
          }
        } catch (err) {
          set({ loading: false, error: scoutError(err) });
        }
      },

      /** `pathorname` is a full path when the user picked a location themselves */
      createDatabase: async (pathOrName) => {
        if (get().tutorialStep !== null) {
          get().tutorialCreateCollection(pathOrName);
          return { ok: true, message: null, path: TUTORIAL_DB_PATH };
        }
        try {
          const created = await scoutCreateDatabase(pathOrName, customPath());
          rememberIfExternal(created.path);
          // shown at once; the full listing (one cli run per external database) refreshes behind it
          set((state) => ({
            databases: state.databases.some((d) => samePath(d.path, created.path))
              ? state.databases
              : [...state.databases, created],
          }));
          void get().loadDatabases();
          return { ok: true, message: null, path: created.path };
        } catch (err) {
          return { ok: false, message: scoutError(err), path: null };
        }
      },

      openExistingDatabase: async (filePath, options) => {
        const appState = useAppStateStore.getState();
        const baseName = filePath.split(/[/\\]/).pop() || filePath;
        appState.setActiveOperation("scout_open");
        appState.setLoading(true);
        appState.setProgressMsg(`Inspecting database ${baseName}…`);
        try {
          const inspected = await scoutValidateDatabase(filePath);
          if (inspected.schemaStatus === "unsupported_newer") {
            const ver = inspected.schemaVersion ?? "?";
            return {
              ok: false,
              reason: "unsupported_newer",
              database: inspected,
              message: `${baseName} uses schema v${ver}, which is newer than AMVerge supports (v4).`,
            };
          }
          if (inspected.schemaStatus === "needs_upgrade") {
            const { scoutAutoUpgradeDatabases, scoutBackupBeforeUpgrade } = useGeneralSettingsStore.getState();
            if (scoutAutoUpgradeDatabases) {
              appState.setProgressMsg(`Auto-upgrading ${baseName} to schema v4…`);
              const upgradedRes = await scoutUpgradeDatabase(filePath, scoutBackupBeforeUpgrade, customPath());
              const db = upgradedRes.database;
              rememberIfExternal(db.path);

              if (get().unloadedPaths.some((p) => samePath(p, db.path))) {
                set({ unloadedPaths: get().unloadedPaths.filter((p) => !samePath(p, db.path)) });
              }

              await get().loadDatabases();
              await get().openDatabase(db.path);
              if (options?.preserveSearchSelection) {
                get().addToSearch([db.path]);
              } else {
                get().selectDatabase(db.path, "single");
              }
              appState.setProgressMsg("Database upgraded to v4");
              get().backfillThumbnails([db.path]);
              await new Promise((r) => setTimeout(r, 600));
              return { ok: true, message: null, database: db };
            }
            const ver = inspected.schemaVersion ?? 3;
            return {
              ok: false,
              reason: "needs_upgrade",
              database: inspected,
              message: `${baseName} uses legacy schema v${ver} and must be upgraded to v4 before opening.`,
            };
          }

          appState.setProgressMsg(`Opening database ${baseName}…`);
          const db = await scoutOpenDatabase(filePath, customPath());
          rememberIfExternal(db.path);

          if (get().unloadedPaths.some((p) => samePath(p, db.path))) {
            set({ unloadedPaths: get().unloadedPaths.filter((p) => !samePath(p, db.path)) });
          }

          await get().loadDatabases();
          await get().openDatabase(db.path);
          if (options?.preserveSearchSelection) {
            get().addToSearch([db.path]);
          } else {
            get().selectDatabase(db.path, "single");
          }
          appState.setProgressMsg("Database loaded successfully");
          // databases made elsewhere may lack stored thumbnails; write them in once
          get().backfillThumbnails([db.path]);
          await new Promise((r) => setTimeout(r, 600));
          return { ok: true, message: null, database: db };
        } catch (err) {
          return { ok: false, reason: "error", message: scoutError(err) };
        } finally {
          appState.setActiveOperation(null);
          appState.setLoading(false);
          appState.setProgressMsg("");
        }
      },

      importDroppedDatabases: async (dbPaths, options) => {
        const uniquePaths: string[] = [];
        for (const p of dbPaths) {
          if (!uniquePaths.some((seen) => samePath(seen, p))) {
            uniquePaths.push(p);
          }
        }

        const importedPaths: string[] = [];
        const needsUpgrade: ScoutDatabase[] = [];
        let lastReadyPath: string | null = null;
        const errors: string[] = [];

        const pushNeedsUpgrade = (db: ScoutDatabase) => {
          if (!needsUpgrade.some((d) => samePath(d.path, db.path))) {
            needsUpgrade.push(db);
          }
        };

        for (const filePath of uniquePaths) {
          const existing = get().databases.find((d) => samePath(d.path, filePath));
          if (existing && isScoutDatabaseReady(existing)) {
            get().addToSearch([existing.path]);
            if (!importedPaths.some((p) => samePath(p, existing.path))) {
              importedPaths.push(existing.path);
            }
            lastReadyPath = existing.path;
            continue;
          }
          if (
            existing &&
            existing.schemaStatus === "needs_upgrade" &&
            !useGeneralSettingsStore.getState().scoutAutoUpgradeDatabases
          ) {
            pushNeedsUpgrade(existing);
            continue;
          }

          const res = await get().openExistingDatabase(filePath, {
            preserveSearchSelection: true,
          });
          if (res.ok && res.database?.path) {
            if (!importedPaths.some((p) => samePath(p, res.database!.path))) {
              importedPaths.push(res.database.path);
            }
            if (isScoutDatabaseReady(res.database)) {
              lastReadyPath = res.database.path;
            }
          } else if (res.reason === "needs_upgrade" && res.database) {
            pushNeedsUpgrade(res.database);
          } else if (res.message) {
            errors.push(res.message);
          }
        }

        if (importedPaths.length > 0) {
          get().addToSearch(importedPaths);
          get().setHighlightedDatabases(importedPaths);
        }
        if (lastReadyPath) {
          get().setActiveDatabase(lastReadyPath);
          if (get().queueModalOpen) {
            await get().setQueueActiveTab(lastReadyPath);
          }
        }
        if (needsUpgrade.length > 0) {
          get().promptDatabaseUpgrade(
            needsUpgrade,
            lastReadyPath ? undefined : options?.pendingQueuePaths
          );
        }
        if (errors.length > 0) {
          get().setSearchError(errors.join(" "));
        } else if (importedPaths.length > 0) {
          get().setSearchError(null);
        }

        return { importedPaths, lastReadyPath, needsUpgrade, errors };
      },

      promptDatabaseUpgrade: (databases, pendingQueuePaths) => {
        if (databases.length === 0) return;
        set((state) => {
          const merged = [...(state.pendingUpgradePrompt?.databases ?? [])];
          for (const db of databases) {
            if (!merged.some((existing) => samePath(existing.path, db.path))) {
              merged.push(db);
            }
          }
          const existingQueue = state.pendingUpgradePrompt?.pendingQueuePaths ?? [];
          const mergedQueue = pendingQueuePaths
            ? Array.from(new Set([...existingQueue, ...pendingQueuePaths]))
            : existingQueue.length > 0
              ? existingQueue
              : undefined;
          return {
            pendingUpgradePrompt: {
              databases: merged,
              ...(mergedQueue && mergedQueue.length > 0 ? { pendingQueuePaths: mergedQueue } : {}),
            },
          };
        });
      },

      dismissUpgradePrompt: () => {
        set({ pendingUpgradePrompt: null });
      },

      clearAutoUpgradeFailures: () => {
        failedAutoUpgrades.clear();
      },

      upgradeDatabase: async (filePath, backup, options) => {
        failedAutoUpgrades.delete(normPath(filePath));
        const appState = useAppStateStore.getState();
        const baseName = filePath.split(/[/\\]/).pop() || filePath;
        appState.setActiveOperation("scout_open");
        appState.setLoading(true);
        appState.setProgressMsg(`Upgrading ${baseName} to schema v4…`);
        try {
          const res = await scoutUpgradeDatabase(filePath, backup, customPath());
          const db = res.database;
          rememberIfExternal(db.path);

          if (get().unloadedPaths.some((p) => samePath(p, db.path))) {
            set({ unloadedPaths: get().unloadedPaths.filter((p) => !samePath(p, db.path)) });
          }

          await get().loadDatabases();
          await get().openDatabase(db.path);
          if (options?.preserveSearchSelection) {
            get().addToSearch([db.path]);
          } else {
            get().selectDatabase(db.path, "single");
          }
          appState.setProgressMsg("Database upgraded to v4");
          get().backfillThumbnails([db.path]);
          return { ok: true, message: null, database: db, backupPath: res.backupPath };
        } catch (err) {
          return { ok: false, message: scoutError(err) };
        } finally {
          appState.setActiveOperation(null);
          appState.setLoading(false);
          appState.setProgressMsg("");
        }
      },

      /** the label shown in the panel, which is separate from the file name */
      renameDatabase: (path, displayName) => {
        if (get().tutorialStep !== null) return;
        set((state) => ({
          displayNames: { ...state.displayNames, [path]: displayName },
        }));
      },

      unloadDatabase: (path) => {
        set((state) => {
          // a database in the managed folder would come back with the next listing unless it is remembered as unloaded
          const hideFromListing =
            isUnderRoot(path, state.status?.root) && !state.unloadedPaths.some((p) => samePath(p, path));
          return {
            ...forgetDatabase(state, path),
            databases: state.databases.filter((d) => !samePath(d.path, path)),
            unloadedPaths: hideFromListing ? [...state.unloadedPaths, path] : state.unloadedPaths,
          };
        });
      },

      deleteDatabase: async (name) => {
        try {
          await scoutDeleteDatabase(name, customPath());
          set((state) => ({
            ...forgetDatabase(state, name),
            unloadedPaths: state.unloadedPaths.filter((p) => !samePath(p, name)),
          }));
          await get().loadDatabases();
        } catch (err) {
          set({ error: scoutError(err) });
        }
      },

      openDatabase: async (name) => {
        if (get().tutorialStep !== null) {
          set({ openedDatabase: name });
          return;
        }
        set({ openedDatabase: name, videos: [] });
        if (name) await get().loadVideos(name);
      },

      toggleDatabaseExpanded: async (path) => {
        const isExp = Boolean(get().expandedDatabases[path]);
        set((state) => ({
          expandedDatabases: {
            ...state.expandedDatabases,
            [path]: !isExp,
          },
        }));
        if (!isExp && !get().videosByDatabase[path]) {
          await get().loadVideos(path);
        }
      },

      selectDatabase: (path, mode = "single", allPaths = []) => {
        const nextSelected = nextSelection(get().selectedDatabases, path, mode, allPaths);
        set({
          selectedDatabases: nextSelected,
          openedDatabase: nextSelected.length === 1 ? nextSelected[0] : get().openedDatabase,
        });
      },

      setVideosHidden: (paths, hidden) => {
        const rest = get().hiddenVideos.filter((h) => !paths.some((p) => samePath(p, h)));
        set({ hiddenVideos: hidden ? [...rest, ...paths] : rest });
      },

      selectAllDatabases: () => {
        set({ selectedDatabases: get().databases.filter(isScoutDatabaseReady).map((d) => d.path) });
      },

      clearSelection: () => {
        set({ selectedDatabases: [] });
      },

      addToSearch: (paths) => {
        const dbs = get().databases;
        const current = get().selectedDatabases;
        const added = paths.filter((p) => {
          if (current.some((c) => samePath(c, p))) return false;
          const meta = dbs.find((d) => samePath(d.path, p));
          return meta ? isScoutDatabaseReady(meta) : true;
        });
        if (added.length) set({ selectedDatabases: [...current, ...added] });
      },

      removeFromSearch: (paths) => {
        const removed = (p: string) => paths.some((r) => samePath(r, p));
        set({ selectedDatabases: get().selectedDatabases.filter((p) => !removed(p)) });
      },

      setActiveDatabase: (path) => set({ openedDatabase: path }),
      setHighlightedDatabases: (paths) => set({ highlightedDatabases: paths }),

      dismissHero: () => set({ heroDismissed: true }),
      showHero: () => set({ heroDismissed: false }),

      setPanelSplitPct: (pct) => set({ panelSplitPct: Math.min(85, Math.max(15, pct)) }),

      loadVideos: async (name) => {
        try {
          const v = await scoutListVideos(name, customPath());
          set((state) => ({
            ...(state.openedDatabase && samePath(state.openedDatabase, name) ? { videos: v } : {}),
            videosByDatabase: { ...state.videosByDatabase, [name]: v },
          }));
        } catch (err) {
          set((state) => ({
            ...(state.openedDatabase && samePath(state.openedDatabase, name) ? { videos: [] } : {}),
            videosByDatabase: { ...state.videosByDatabase, [name]: [] },
            error: scoutError(err),
          }));
        }
      },

      deleteVideo: async (databasePath, videoId) => {
        try {
          const currentVideos = get().videosByDatabase[databasePath] || [];
          const deletedVideo = currentVideos.find((v) => v.id === videoId);
          const deletedFilePath = deletedVideo?.filepath;
          const scenesToRemove = deletedVideo?.sceneCount || 0;

          await scoutDeleteVideo(databasePath, videoId, customPath());

          set((state) => {
            const nextVideos = (state.openedDatabase && samePath(state.openedDatabase, databasePath))
              ? state.videos.filter((v) => v.id !== videoId)
              : state.videos;

            const nextDbVideos = (state.videosByDatabase[databasePath] || []).filter((v) => v.id !== videoId);
            const nextVByDb = {
              ...state.videosByDatabase,
              [databasePath]: nextDbVideos,
            };

            const nextDatabases = state.databases.map((db) => {
              if (samePath(db.path, databasePath)) {
                return {
                  ...db,
                  videoCount: Math.max(0, db.videoCount - 1),
                  sceneCount: Math.max(0, db.sceneCount - scenesToRemove),
                };
              }
              return db;
            });

            const keepHit = (hit: ScoutHit) => !deletedFilePath || !samePath(hit.videoPath, deletedFilePath);

            return {
              videos: nextVideos,
              videosByDatabase: nextVByDb,
              databases: nextDatabases,
              results: state.results.filter(keepHit),
              flowResults: state.flowResults.filter(keepHit),
            };
          });

          if (deletedFilePath && useUIStateStore.getState().activePage === "sceneScout") {
            const appClips = useAppStateStore.getState().clips;
            const filteredClips = appClips.filter((clip) => !samePath(clip.src, deletedFilePath));
            if (filteredClips.length !== appClips.length) {
              useAppStateStore.getState().setClips(filteredClips);
            }
          }

          // the lists above are already right; this only re-syncs counts, so the caller never waits on it
          void get().loadDatabases();
        } catch (err) {
          set({ error: scoutError(err) });
        }
      },

      removeMissingVideo: async (database, videoPath) => {
        // hits name their database by file stem, so map back to the searched paths
        const databasePaths = get().selectedDatabases.filter((p) => fileStem(p) === database.toLowerCase());
        for (const databasePath of databasePaths) {
          try {
            const videos = await scoutListVideos(databasePath, customPath());
            set((state) => ({ videosByDatabase: { ...state.videosByDatabase, [databasePath]: videos } }));
            const video = videos.find((v) => samePath(v.filepath, videoPath));
            if (video) await get().deleteVideo(databasePath, video.id);
          } catch (err) {
            set({ error: scoutError(err) });
          }
        }
      },

      addVideo: async (videoPath) => {
        return get().addVideos([videoPath]);
      },

      addVideos: async (videoPaths, detectorArg, precutScenes) => {
        if (!videoPaths.length) return { ok: true, message: null };
        if (get().tutorialStep !== null) {
          get().tutorialAddSampleVideos(videoPaths);
          return { ok: true, message: null };
        }
        const rawTarget = get().openedDatabase || get().selectedDatabases[0];
        if (!rawTarget) return { ok: false, message: "Select or open a database first." };
        const targetMeta = get().databases.find((d) => samePath(d.path, rawTarget));
        if (targetMeta && !isScoutDatabaseReady(targetMeta)) {
          return {
            ok: false,
            message:
              targetMeta.schemaStatus === "needs_upgrade"
                ? `Upgrade '${targetMeta.name}' to schema v4 in the sidebar before adding videos.`
                : `'${targetMeta.name}' uses an unsupported schema version and cannot be modified.`,
          };
        }
        if (detectorArg) set({ settings: { ...get().settings, lastIndexDetection: detectorArg } });
        const enqueued = await get().enqueuePaths(rawTarget, videoPaths, {
          recursive: false,
          detector: detectorArg ?? "transnetv2_gpu",
          forceReprocess: Boolean(precutScenes),
        });
        if (!enqueued) return { ok: false, message: get().error };
        if (get().queueRunState === "running") {
          return { ok: true, message: null };
        }
        return get().startQueue(rawTarget, "single");
      },

      setDragHoverDatabase: (path) => {
        if (get().dragHoverDatabase === path) return;
        set({ dragHoverDatabase: path });
      },

      setDragDropPreview: (preview) => {
        const cur = get().dragDropPreview;
        if (cur === preview) return;
        if (cur && preview && cur.dbCount === preview.dbCount && cur.otherCount === preview.otherCount) {
          return;
        }
        set({ dragDropPreview: preview });
      },

      setPendingCreateDropPaths: (paths) => {
        set({ pendingCreateDropPaths: paths });
      },

      setQueueForceReprocess: (force) => {
        set({ queueForceReprocess: force });
      },

      openQueueModal: async (targetDb, options) => {
        const s = get();
        const readyDbs = s.databases.filter(isScoutDatabaseReady);
        const preferred =
          (targetDb && readyDbs.some((d) => samePath(d.path, targetDb)) ? targetDb : null) ||
          (s.queueActiveDatabase && readyDbs.some((d) => samePath(d.path, s.queueActiveDatabase))
            ? s.queueActiveDatabase
            : null) ||
          (s.openedDatabase && readyDbs.some((d) => samePath(d.path, s.openedDatabase)) ? s.openedDatabase : null) ||
          (s.selectedDatabases[0] && readyDbs.some((d) => samePath(d.path, s.selectedDatabases[0]))
            ? s.selectedDatabases[0]
            : null) ||
          readyDbs[0]?.path ||
          null;

        const preserveLastResult = Boolean(options?.preserveLastResult);
        if (!preferred) {
          set((state) => ({
            queueModalOpen: true,
            queueActiveTab: null,
            queueLastResult: preserveLastResult ? state.queueLastResult : null,
          }));
          return;
        }
        const openTabs = s.queueOpenTabs.some((p) => samePath(p, preferred))
          ? s.queueOpenTabs
          : [preferred, ...s.queueOpenTabs];
        set((state) => ({
          queueModalOpen: true,
          queueActiveTab: preferred,
          queueOpenTabs: openTabs,
          queueLastResult: preserveLastResult ? state.queueLastResult : null,
        }));
        if (s.tutorialStep === null) {
          await get().loadQueue(preferred);
        }
      },

      closeQueueModal: () => set({ queueModalOpen: false, queueLastResult: null }),

      setQueueActiveTab: async (dbPath) => {
        const s = get();
        const openTabs = s.queueOpenTabs.some((p) => samePath(p, dbPath))
          ? s.queueOpenTabs
          : [...s.queueOpenTabs, dbPath];
        set({ queueActiveTab: dbPath, queueOpenTabs: openTabs, queueLastResult: null });
        if (s.tutorialStep === null) {
          await get().loadQueue(dbPath);
        }
      },

      loadQueue: async (dbPath) => {
        if (get().tutorialStep !== null) {
          return get().queueByDatabase[dbPath] ?? [];
        }
        try {
          const items = await scoutQueueList(dbPath, customPath());
          set((state) => ({
            queueByDatabase: { ...state.queueByDatabase, [dbPath]: items },
            databases: syncDbQueueCounts(state.databases, dbPath, items),
          }));
          return items;
        } catch (err) {
          set({ error: scoutError(err) });
          return get().queueByDatabase[dbPath] ?? [];
        }
      },

      enqueuePaths: async (dbPath, paths, options) => {
        if (!paths.length) return null;
        const libraryPaths = precutEpisodes(useEpisodePanelRuntimeStore.getState().episodes)
          .map((e) => e.videoPath)
          .filter(Boolean);
        if (get().tutorialStep !== null) {
          const libSet = new Set(libraryPaths.map((p) => normPath(p)));
          const items: ScoutQueueItem[] = paths.map((p, idx) => {
            const hasCuts = Boolean(options?.forceReprocess) || libSet.has(normPath(p));
            return {
              id: Date.now() + idx,
              path: p,
              name: p.split(/[/\\]/).pop() || p,
              status: "pending",
              detector: hasCuts
                ? "reuse_scenes"
                : toCanonicalDetector(options?.detector ?? "single_scene"),
              position: idx + 1,
              sourceFolder: null,
              error: null,
              forceReprocess: Boolean(options?.forceReprocess),
              addedAt: new Date().toISOString(),
            };
          });
          set((state) => {
            const merged = [...(state.queueByDatabase[dbPath] ?? []), ...items];
            return {
              queueByDatabase: { ...state.queueByDatabase, [dbPath]: merged },
              databases: syncDbQueueCounts(state.databases, dbPath, merged),
              queueLastResult: {
                added: items.length,
                skippedAlreadyIndexed: 0,
                skippedDuplicates: 0,
                skippedUnsupported: 0,
                reindexed: 0,
                skippedAlreadyIndexedPaths: [],
                items: merged,
              },
              queueLastResultNonce: state.queueLastResultNonce + 1,
            };
          });
          return get().queueLastResult;
        }
        try {
          const recursive = options?.recursive ?? get().settings.queueRecursive ?? true;
          const aiReady =
            useGeneralSettingsStore.getState().aiSceneDetectionEnabled &&
            isPackInstalled(useAiDepsStore.getState().status, "ml");
          const fallbackDet: UiIndexDetector = aiReady ? "transnetv2_gpu" : "keyframe_detection";
          const canonDet = toCanonicalDetector(options?.detector ?? get().settings.lastIndexDetection ?? fallbackDet);
          const res = await scoutQueueEnqueue(dbPath, paths, customPath(), {
            recursive,
            detector: canonDet,
            forceReprocess: options?.forceReprocess ?? get().queueForceReprocess,
            libraryPaths,
          });
          set((state) => ({
            queueByDatabase: { ...state.queueByDatabase, [dbPath]: res.items },
            databases: syncDbQueueCounts(state.databases, dbPath, res.items),
            queueLastResult: res,
            queueLastResultNonce: state.queueLastResultNonce + 1,
            error: null,
          }));
          return res;
        } catch (err) {
          set({ error: scoutError(err) });
          return null;
        }
      },

      enqueueLibraryEpisodes: async (dbPath, episodes, options) => {
        if (!episodes.length) return null;
        const forceReprocess = Boolean(options?.forceReprocess);
        if (get().tutorialStep !== null) {
          const items: ScoutQueueItem[] = episodes.map((ep, idx) => ({
            id: Date.now() + idx,
            path: ep.videoPath,
            name: ep.displayName,
            status: "pending",
            detector: "reuse_scenes",
            position: idx + 1,
            sourceFolder: null,
            error: null,
            forceReprocess,
            addedAt: new Date().toISOString(),
          }));
          set((state) => {
            const merged = [...(state.queueByDatabase[dbPath] ?? []), ...items];
            return {
              queueByDatabase: { ...state.queueByDatabase, [dbPath]: merged },
              databases: syncDbQueueCounts(state.databases, dbPath, merged),
              queueLastResult: {
                added: items.length,
                skippedAlreadyIndexed: 0,
                skippedDuplicates: 0,
                skippedUnsupported: 0,
                items: merged,
              },
              queueLastResultNonce: state.queueLastResultNonce + 1,
            };
          });
          return get().queueLastResult;
        }
        const paths = episodes.map((e) => e.videoPath).filter(Boolean);
        return get().enqueuePaths(dbPath, paths, {
          recursive: false,
          detector: "reuse_scenes",
          forceReprocess,
        });
      },

      removeQueueItems: async (dbPath, itemIds) => {
        if (!itemIds.length) return;
        const drop = new Set(itemIds);
        set((state) => {
          const next = (state.queueByDatabase[dbPath] ?? []).filter(
            (i) => !drop.has(i.id) || i.status === "processing"
          );
          return {
            queueByDatabase: { ...state.queueByDatabase, [dbPath]: next },
            databases: syncDbQueueCounts(state.databases, dbPath, next),
          };
        });
        if (get().tutorialStep !== null) return;
        try {
          await scoutQueueRemove(dbPath, itemIds, customPath());
        } catch {
          await get().loadQueue(dbPath);
        }
      },

      updateQueueDetector: async (dbPath, itemIds, detector) => {
        if (!itemIds.length) return;
        const canon = toCanonicalDetector(detector);
        const targets = new Set(itemIds);
        set((state) => ({
          queueByDatabase: {
            ...state.queueByDatabase,
            [dbPath]: (state.queueByDatabase[dbPath] ?? []).map((i) =>
              targets.has(i.id) && i.status !== "processing" ? { ...i, detector: canon } : i
            ),
          },
        }));
        if (get().tutorialStep !== null) return;
        try {
          await scoutQueueUpdateDetector(dbPath, itemIds, canon, customPath());
        } catch {
          await get().loadQueue(dbPath);
        }
      },

      reorderQueue: async (dbPath, orderedIds) => {
        if (!orderedIds.length) return;
        set((state) => {
          const list = state.queueByDatabase[dbPath] ?? [];
          const byId = new Map(list.map((i) => [i.id, i]));
          const reordered: typeof list = [];
          const seen = new Set<number>();
          for (const id of orderedIds) {
            const item = byId.get(id);
            if (item) {
              reordered.push(item);
              seen.add(id);
            }
          }
          for (const item of list) {
            if (!seen.has(item.id)) reordered.push(item);
          }
          return {
            queueByDatabase: { ...state.queueByDatabase, [dbPath]: reordered },
          };
        });
        if (get().tutorialStep !== null) return;
        try {
          await scoutQueueReorder(dbPath, orderedIds, customPath());
        } catch {
          await get().loadQueue(dbPath);
        }
      },

      retryFailedQueueItems: async (dbPath, itemIds) => {
        if (get().tutorialStep !== null) return;
        await scoutQueueRetryFailed(dbPath, customPath(), itemIds);
        await get().loadQueue(dbPath);
      },

      clearQueue: async (dbPath, failedOnly = false) => {
        if (get().tutorialStep !== null) {
          set((state) => {
            const next = failedOnly
              ? (state.queueByDatabase[dbPath] ?? []).filter((i) => i.status !== "failed")
              : [];
            return {
              queueByDatabase: { ...state.queueByDatabase, [dbPath]: next },
              databases: syncDbQueueCounts(state.databases, dbPath, next),
            };
          });
          return;
        }
        if (!failedOnly) {
          const st = get();
          if (st.queueRunState === "running" || st.queueRunState === "pausing") {
            await st.stopQueue();
          }
          await scoutQueueResetStale([dbPath], customPath());
        }
        await scoutQueueClear(dbPath, customPath(), failedOnly);
        await get().loadQueue(dbPath);
        if (!failedOnly) {
          const cur = get();
          if (cur.queueActiveDatabase === null || samePath(cur.queueActiveDatabase, dbPath)) {
            set({
              queueRunState: "idle",
              queueActiveDatabase: null,
              indexing: null,
              queueSession: EMPTY_QUEUE_SESSION,
            });
          }
        }
      },

      pauseQueue: async () => {
        if (get().queueRunState !== "running") return;
        queuePauseRequested = true;
        importAbortRef.current = true;
        set({ queueRunState: "pausing" });
        useAppStateStore.getState().setProgressMsg("Pausing queue…");
        await Promise.allSettled([
          invoke("abort_scout_index"),
          invoke("abort_detect_scenes"),
        ]);
      },

      cancelPause: () => {
        if (get().queueRunState !== "pausing") return;
        queuePauseRequested = false;
        importAbortRef.current = false;
        set({ queueRunState: "running" });
      },

      stopQueue: async () => {
        const state = get();
        if (state.queueRunState === "idle") return;
        queueStopRequested = true;
        queuePauseRequested = false;
        importAbortRef.current = true;
        if (state.queueRunState === "paused") {
          set({
            queueRunState: "idle",
            queueActiveItemId: null,
            queueActiveDatabase: null,
            queueSession: EMPTY_QUEUE_SESSION,
          });
          return;
        }
        await Promise.allSettled([
          invoke("abort_scout_index"),
          invoke("abort_detect_scenes"),
        ]);
      },

      startQueue: async (dbPathArg, scope = "single") => {
        if (get().tutorialStep !== null) {
          const target = dbPathArg || get().queueActiveTab || TUTORIAL_DB_PATH;
          const items = get().queueByDatabase[target] ?? [];
          get().tutorialAddSampleVideos(items.map((i) => i.path));
          set((state) => ({
            queueModalOpen: false,
            queueByDatabase: { ...state.queueByDatabase, [target]: [] },
            queueRunState: "idle",
          }));
          return { ok: true, message: null };
        }

        if (get().queueRunState === "running" || get().queueRunState === "pausing") {
          return { ok: true, message: null };
        }

        const primaryDb =
          dbPathArg ||
          get().queueActiveTab ||
          get().openedDatabase ||
          get().selectedDatabases[0] ||
          get().databases.find((d) => isScoutDatabaseReady(d) && (d.queuePendingCount ?? 0) > 0)?.path ||
          null;

        if (!primaryDb) {
          return { ok: false, message: "Select or open a collection first." };
        }

        const targetMeta = get().databases.find((d) => samePath(d.path, primaryDb));
        if (targetMeta && !isScoutDatabaseReady(targetMeta)) {
          return {
            ok: false,
            message:
              targetMeta.schemaStatus === "needs_upgrade"
                ? `Upgrade '${targetMeta.name}' to schema v4 before running the queue.`
                : `'${targetMeta.name}' uses an unsupported schema version.`,
          };
        }

        if (!(await claimProcess("scout_add"))) return { ok: false, message: null };
        if (!(await useAiDepsStore.getState().ensurePack("scout"))) {
          return { ok: false, message: "Scene Scout needs its AI pack installed." };
        }

        const readyList = get().databases.filter(isScoutDatabaseReady);
        await scoutQueueResetStale(
          readyList.map((d) => d.path),
          customPath()
        ).catch(() => {});
        await get().loadQueue(primaryDb);

        // Pre-check whether any pending item needs TransNetV2 (ml pack)
        const primaryItems = get().queueByDatabase[primaryDb] ?? [];
        const fallbackUi = (get().settings.lastIndexDetection ?? "transnetv2_gpu") as UiIndexDetector;
        const needsMl = primaryItems.some(
          (i) => i.status === "pending" && toUiDetector(i.detector, fallbackUi) === "transnetv2_gpu"
        );
        if (needsMl) {
          await useAiDepsStore.getState().ensurePack("ml");
        }

        queuePauseRequested = false;
        queueStopRequested = false;
        importAbortRef.current = false;

        const appState = useAppStateStore.getState();
        const startedAt = Date.now();
        set({
          queueRunState: "running",
          queueRunScope: scope,
          queueActiveDatabase: primaryDb,
          queueActiveItemId: null,
          queueSession: {
            startedAt,
            completedCount: 0,
            failedCount: 0,
            recentDurationsMs: [],
            recentCompleted: [],
          },
          error: null,
        });

        const countRemainingInScope = (currentDb: string): number => {
          const st = get();
          if (scope === "single") {
            const list = st.queueByDatabase[currentDb] ?? [];
            return list.filter((i) => i.status === "pending" || i.status === "processing").length;
          }
          return st.databases
            .filter(isScoutDatabaseReady)
            .reduce((sum, d) => {
              const cached = st.queueByDatabase[d.path];
              if (cached) {
                return sum + cached.filter((i) => i.status === "pending" || i.status === "processing").length;
              }
              return sum + (d.queuePendingCount ?? 0);
            }, 0);
        };

        const syncBatchHeader = (currentDb: string, filename: string) => {
          const sess = get().queueSession;
          const done = sess.completedCount + sess.failedCount;
          const rem = Math.max(1, countRemainingInScope(currentDb));
          appState.setBatchDone(done);
          appState.setBatchTotal(done + rem);
          appState.setBatchCurrentFile(filename);
        };

        appState.setActiveOperation("scout_add");
        appState.setLoading(true);
        appState.setProgress(0);
        appState.setProgressMsg("Starting collection queue…");

        let stopListener: (() => void) | null = null;
        let runsDetection = false;
        const advance = (pct: number) => {
          appState.setProgress(Math.max(useAppStateStore.getState().progress, Math.round(pct)));
        };
        const fraction = (done: number, total: number) => (total > 0 ? done / total : 0);

        const visitedDbs = new Set<string>();
        const touchedDbs = new Set<string>();

        try {
          stopListener = await listen<ScoutIndexProgress>("scout_progress", (e) => {
            const { stage, done, total } = e.payload;
            const currentVideo = get().indexing?.video;
            if (currentVideo) {
              set({
                indexing: {
                  video: currentVideo,
                  stage,
                  done,
                  total,
                },
              });
            }

            if (stage === "downloading_model") {
              appState.setLoading(true);
              const pct = total > 1 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : null;
              appState.setProgressMsg(
                pct !== null && pct > 0
                  ? t("scout:progress.downloadingModelSizePct", { pct })
                  : t("scout:progress.downloadingModelSize")
              );
              if (pct !== null) appState.setProgress(pct);
              useAppStateStore.setState((s) => ({ ...s, bgProgress: null }));
            } else if (stage === "loading_model") {
              appState.setLoading(true);
              const pct = total > 1 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : null;
              appState.setProgressMsg(
                pct !== null && pct > 0
                  ? t("scout:progress.loadingModelPct", { pct })
                  : t("scout:progress.loadingModel")
              );
              if (pct !== null) appState.setProgress(pct);
              useAppStateStore.setState((s) => ({ ...s, bgProgress: null }));
            } else if (stage === "detecting") {
              appState.setProgressMsg("Detecting scenes…");
              if (runsDetection) {
                advance(Math.min(1, fraction(done, AI_DETECTION_DONE_PERCENT)) * AI_DETECTION_SHARE);
              }
            } else if (stage === "sampling") {
              const pct = total > 0 ? Math.round((done / total) * 100) : 0;
              const [from, to] = runsDetection ? [AI_DETECTION_SHARE, 95] : [0, 80];
              advance(from + fraction(done, total) * (to - from));
              appState.setProgressMsg(
                done > 0 ? `Reading scene frames ${done}/${total} (${pct}%)` : `Reading ${total} scene frames…`
              );
              useAppStateStore.setState((s) => ({ ...s, bgProgress: { done, total } }));
            } else if (stage === "embedding") {
              const pct = total > 0 ? Math.round((done / total) * 100) : 0;
              const from = runsDetection ? 95 : 80;
              advance(from + fraction(done, total) * (100 - from));
              appState.setProgressMsg(`Scanning scenes ${done}/${total} (${pct}%)`);
              useAppStateStore.setState((s) => ({ ...s, bgProgress: { done, total } }));
            } else if (stage === "done") {
              appState.setProgress(100);
              appState.setProgressMsg("Scenes ready to search");
            }
          });

          const pickNextDatabase = (): string | null => {
            if (!visitedDbs.has(normPath(primaryDb))) return primaryDb;
            if (scope === "single") return null;
            const nextReady = get().databases.find(
              (d) =>
                isScoutDatabaseReady(d) &&
                !visitedDbs.has(normPath(d.path)) &&
                (d.queuePendingCount ?? 0) > 0
            );
            return nextReady?.path ?? null;
          };

          let currentDb: string | null = pickNextDatabase();
          let stoppedByUser = false;
          let pausedByUser = false;

          while (currentDb) {
            visitedDbs.add(normPath(currentDb));
            touchedDbs.add(currentDb);
            set({ queueActiveDatabase: currentDb });
            await get().loadQueue(currentDb);

            const folderName =
              get().displayNames[currentDb] ??
              get().databases.find((d) => samePath(d.path, currentDb))?.name ??
              fileStem(currentDb);
            const cutToLibrary = get().settings.cutToLibrary !== false;
            const libraryMethod = useGeneralSettingsStore.getState().sceneDetectionMethod;
            const fallbackDetector: UiIndexDetector =
              get().settings.lastIndexDetection ??
              (libraryMethod === "none" ? "keyframe_detection" : (libraryMethod as UiIndexDetector));

            let pendingCut: Promise<void> | null = null;

            try {
              while (true) {
                if (queueStopRequested || importAbortRef.current) {
                  stoppedByUser = true;
                  break;
                }
                if (queuePauseRequested) {
                  pausedByUser = true;
                  break;
                }

                const item = await scoutQueueClaimNext(currentDb, customPath());
                if (!item) break;

                set({ queueActiveItemId: item.id });
                await get().loadQueue(currentDb);

                const itemStartedAt = Date.now();
                const name = item.name || item.path.split(/[/\\]/).pop() || item.path;
                syncBatchHeader(currentDb, name);
                appState.setProgress(0);
                appState.setProgressMsg(`Processing ${name}…`);
                useAppStateStore.setState((s) => ({ ...s, bgProgress: null }));
                set({
                  indexing: {
                    video: item.path,
                    stage: "starting",
                    done: 0,
                    total: 1,
                  },
                });

                const detector = toUiDetector(item.detector, fallbackDetector);
                const libraryScenes = existingLibraryScenes(item.path);
                const reuseExisting = detector === "reuse_scenes";
                const scenesToPass = reuseExisting ? libraryScenes : null;
                const shouldCutToLibrary =
                  cutToLibrary && !libraryScenes && !reuseExisting && detector !== "single_scene";
                const { scoutIndexingQuality: indexingQuality, scoutComputeDevice: computeDevice } =
                  useGeneralSettingsStore.getState();

                try {
                  if (shouldCutToLibrary && detector === "transnetv2_gpu") {
                    const episodeCacheId = buildEpisodeCacheId(item.path);
                    const episodesCustomPath = useGeneralSettingsStore.getState().episodesPath;
                    runsDetection = true;
                    await scoutAddVideo(currentDb, item.path, detector, customPath(), null, {
                      episodeCacheId,
                      episodesCustomPath,
                      mergeShort: true,
                      indexingQuality,
                      computeDevice,
                      queueItemId: item.id,
                      sourceFolder: item.sourceFolder,
                    });
                    if (queueStopRequested || importAbortRef.current) throw new Error(DETECT_CANCELED);
                    if (pendingCut) {
                      try {
                        await pendingCut;
                      } catch (cutErr) {
                        logScopedError("sceneScoutStore.ts:pendingCut", cutErr, { level: "warn" });
                      }
                      pendingCut = null;
                      if (queueStopRequested || importAbortRef.current) throw new Error(DETECT_CANCELED);
                    }
                    pendingCut = cutIntoLibrary(item.path, folderName, detector, {
                      preserveSceneCache: true,
                      episodeCacheId,
                      quiet: true,
                    }).then(() => {});
                  } else {
                    if (pendingCut) {
                      try {
                        await pendingCut;
                      } catch (cutErr) {
                        logScopedError("sceneScoutStore.ts:pendingCut", cutErr, { level: "warn" });
                      }
                      pendingCut = null;
                      if (queueStopRequested || importAbortRef.current) throw new Error(DETECT_CANCELED);
                    }
                    let scenes = scenesToPass;
                    if (shouldCutToLibrary) {
                      set({ indexing: { video: item.path, stage: "cutting", done: 0, total: 1 } });
                      appState.setProgressMsg(`Cutting ${name} into the library…`);
                      scenes = await cutIntoLibrary(item.path, folderName, detector);
                      if (queueStopRequested || importAbortRef.current) throw new Error(DETECT_CANCELED);
                      set({ indexing: { video: item.path, stage: "starting", done: 0, total: 1 } });
                      appState.setProgress(0);
                    }
                    runsDetection = detector === "transnetv2_gpu" && !scenes;
                    await scoutAddVideo(currentDb, item.path, detector, customPath(), scenes, {
                      indexingQuality,
                      computeDevice,
                      queueItemId: item.id,
                      sourceFolder: item.sourceFolder,
                    });
                  }

                  const durMs = Math.max(100, Date.now() - itemStartedAt);
                  set((state) => ({
                    queueActiveItemId: null,
                    queueSession: {
                      ...state.queueSession,
                      completedCount: state.queueSession.completedCount + 1,
                      recentDurationsMs: [...state.queueSession.recentDurationsMs, durMs].slice(-8),
                      recentCompleted: [
                        { path: item.path, name, database: currentDb!, durationMs: durMs },
                        ...state.queueSession.recentCompleted,
                      ].slice(0, 20),
                    },
                  }));
                  const [, , dbInfo] = await Promise.all([
                    get().loadQueue(currentDb),
                    get().loadVideos(currentDb),
                    scoutDatabaseInfo(currentDb, customPath()).catch(() => null),
                  ]);
                  if (dbInfo) {
                    const targetDb = currentDb;
                    set((state) => ({
                      databases: state.databases.map((d) =>
                        samePath(d.path, targetDb)
                          ? { ...dbInfo, queuePendingCount: d.queuePendingCount, queueFailedCount: d.queueFailedCount }
                          : d
                      ),
                    }));
                  }
                } catch (itemErr) {
                  await discardUnfinishedVideos(currentDb);
                  if (
                    queueStopRequested ||
                    queuePauseRequested ||
                    importAbortRef.current ||
                    isScoutCanceled(itemErr) ||
                    message(itemErr) === DETECT_CANCELED
                  ) {
                    await scoutQueueMarkItem(currentDb, item.id, "pending", customPath()).catch((err) =>
                      logScopedError("sceneScoutStore.ts:queueMarkPending", err, {
                        level: "warn",
                        context: { db: currentDb, itemId: item.id },
                      })
                    );
                    await get().loadQueue(currentDb);
                    if (queuePauseRequested && !queueStopRequested) {
                      pausedByUser = true;
                    } else {
                      stoppedByUser = true;
                    }
                    break;
                  }
                  const errMsg = message(itemErr);
                  logScopedError("sceneScoutStore.ts:processQueueItem", itemErr, {
                    reportCategory: "scenescout_index_error",
                    videoPath: item.path,
                    context: { db: currentDb, itemId: item.id },
                  });
                  await scoutQueueMarkItem(currentDb, item.id, "failed", customPath(), errMsg).catch((err) =>
                    logScopedError("sceneScoutStore.ts:queueMarkFailed", err, {
                      level: "warn",
                      context: { db: currentDb, itemId: item.id },
                    })
                  );
                  set((state) => ({
                    queueActiveItemId: null,
                    queueSession: {
                      ...state.queueSession,
                      failedCount: state.queueSession.failedCount + 1,
                    },
                  }));
                  await get().loadQueue(currentDb);
                }
              }

              if (pendingCut) {
                appState.setProgressMsg("Finalizing library clips…");
                await pendingCut.catch((err) =>
                  logScopedError("sceneScoutStore.ts:pendingCut", err, { level: "warn" })
                );
                pendingCut = null;
              }
            } finally {
              if (pendingCut) {
                await pendingCut.catch((err) =>
                  logScopedError("sceneScoutStore.ts:pendingCutCleanup", err, { level: "warn" })
                );
                pendingCut = null;
              }
            }

            if (stoppedByUser || pausedByUser) break;
            currentDb = pickNextDatabase();
          }

          await Promise.all([
            ...Array.from(touchedDbs).map((db) => get().loadQueue(db)),
            ...Array.from(touchedDbs).map((db) => get().loadVideos(db)),
            get().loadDatabases(),
          ]);

          const stillHasPending = get().databases.some(
            (d) =>
              isScoutDatabaseReady(d) &&
              (scope === "all" || samePath(d.path, primaryDb)) &&
              (d.queuePendingCount ?? 0) > 0
          );
          set({
            queueRunState: pausedByUser && stillHasPending ? "paused" : "idle",
            queueActiveItemId: null,
          });
          return { ok: !stoppedByUser, message: null };
        } catch (err) {
          console.error("SCOUT|queue fatal error", err);
          set({ queueRunState: "paused", queueActiveItemId: null, error: scoutError(err) });
          return { ok: false, message: scoutError(err) };
        } finally {
          queuePauseRequested = false;
          queueStopRequested = false;
          if (stopListener) stopListener();
          set({ indexing: null });
          useAppStateStore.setState((s) => ({
            ...s,
            loading: false,
            activeOperation: null,
            bgProgress: null,
            batchTotal: 0,
            batchDone: 0,
            batchCurrentFile: null,
          }));
        }
      },

      unloadModel: async () => {
        try {
          await scoutUnloadModel(customPath());
        } catch (err) {
          console.error("SCOUT|unload failed", err);
        }
      },

      setQuery: (query) => set({ query }),

      setQueryImage: (queryImage) => set({ queryImage, error: null }),

      clearQueryImage: () => set({ queryImage: null }),

      setHybridTextWeight: (weight) =>
        set({ hybridTextWeight: Math.max(0, Math.min(1, Number.isFinite(weight) ? weight : 0.5)) }),

      setSearchError: (error) => set({ error }),

      runSearch: async () => {
        const query = get().query.trim();
        const queryImage = get().queryImage;
        if (!query && !queryImage) return;
        if (get().tutorialStep !== null) {
          const results = searchTutorialHits(query || queryImage?.name || "", tutorialDbName, tutorialSelectedUrls);
          set({
            results,
            lastQuery: query,
            lastQueryImage: queryImage?.path ?? null,
            heroDismissed: true,
            searching: false,
            error: null,
            tutorialStep: 3,
          });
          return;
        }
        // nothing to search in: ask which databases, the answer runs this search
        if (get().selectedDatabases.length === 0 && (await hasDatabases())) {
          set({ dbPrompt: { kind: "search" } });
          return;
        }
        const blocker = await searchBlocker();
        if (blocker) {
          set({ error: blocker });
          return;
        }

        const gen = ++searchGen;
        const imagePath = queryImage?.path ?? null;
        const textWeight = query && imagePath ? get().hybridTextWeight : null;
        set({ searching: true, error: null, heroDismissed: true });
        try {
          const searchSettings = await currentSearchSettings();
          const computeDevice = useGeneralSettingsStore.getState().scoutComputeDevice;
          const results = await withModelLoadingCard(() =>
            scoutSearch(query, searchSettings, customPath(), null, computeDevice, imagePath, textWeight)
          );
          if (gen !== searchGen) return;
          set({ results, lastQuery: query, lastQueryImage: imagePath });
          prioritizeHits(results);

          // hits name their database by file stem, so map back to the searched paths
          const missing = new Set(results.filter((h) => !h.thumbnailB64).map((h) => h.database.toLowerCase()));
          if (missing.size) {
            get().backfillThumbnails(get().selectedDatabases.filter((p) => missing.has(fileStem(p))));
          }
        } catch (err) {
          if (gen === searchGen) set({ results: [], error: scoutError(err) });
        } finally {
          if (gen === searchGen) set({ searching: false });
        }
      },

      clearResults: () => {
        searchGen += 1;
        set({ results: [], lastQuery: "", lastQueryImage: null, query: "", queryImage: null, searching: false, error: null });
      },

      updateSettings: (changes) =>
        set((state) => ({ settings: { ...state.settings, ...changes } })),

      /** fills missing thumbnails in the background: no loading card, once per database per session */
      backfillThumbnails: (paths) => {
        for (const path of paths) {
          const key = path.toLowerCase();
          if (backfilled.has(key)) continue;
          backfilled.add(key);
          void scoutGenerateThumbnails(path, customPath(), false, true)
            .then((res) => console.log(`SCOUT|thumbs backfilled ${res.generated} into ${path}`))
            .catch((err) => {
              // a failed run may be retried later this session
              backfilled.delete(key);
              console.error("SCOUT|thumbs backfill failed", err);
            });
        }
      },

      /** re-reads everything from disk, for the toolbar's refresh button */
      refresh: async () => {
        await Promise.all([get().loadDatabases(), get().refreshStatus()]);
        const opened = get().openedDatabase;
        if (opened) await get().loadVideos(opened);
      },

      setMode: (mode) => set({ mode }),

      startFlowSearch: async (source, options) => {
        // asked for, or nothing in the searching list: pick the databases rather than failing with a hint
        if ((options?.pick || get().selectedDatabases.length === 0) && (await hasDatabases())) {
          set({ dbPrompt: { kind: "flow", source } });
          return;
        }
        // using flow ends the first-visit layout for both tabs, exactly like the first search does
        set({ heroDismissed: true, mode: "flow", flowFrom: source, flowResults: [], flowError: null });
        useUIStateStore.getState().setActivePage("sceneScout");
        await get().runFlowSearch();
      },

      answerDbPrompt: async (paths) => {
        const prompt = get().dbPrompt;
        set({ dbPrompt: null });
        const readySet = new Set(get().databases.filter(isScoutDatabaseReady).map((d) => d.path));
        const safePaths = paths.filter((p) => readySet.has(p));
        if (!prompt || safePaths.length === 0) return;
        set({
          selectedDatabases: safePaths,
          openedDatabase: safePaths.length === 1 ? safePaths[0] : get().openedDatabase,
        });
        if (prompt.kind === "flow") await get().startFlowSearch(prompt.source);
        else await get().runSearch();
      },

      runFlowSearch: async () => {
        const source = get().flowFrom;
        if (!source) return;
        const blocker = await searchBlocker();
        if (blocker) {
          set({ flowError: blocker });
          return;
        }

        set({ flowSearching: true, flowError: null });
        try {
          const flowSettings = await currentSearchSettings();
          const computeDevice = useGeneralSettingsStore.getState().scoutComputeDevice;
          const flowResults = await withModelLoadingCard(() =>
            scoutSearch("", flowSettings, customPath(), source, computeDevice)
          );
          if (get().flowFrom === source) {
            set({ flowResults });
            prioritizeHits(flowResults);
          }
        } catch (err) {
          if (get().flowFrom === source) set({ flowResults: [], flowError: scoutError(err) });
        } finally {
          set({ flowSearching: false });
        }
      },
      startTutorial: () => {
        const s = get();
        if (s.tutorialStep === null) {
          tutorialSnapshot = {
            databases: s.databases,
            openedDatabase: s.openedDatabase,
            videos: s.videos,
            videosByDatabase: s.videosByDatabase,
            selectedDatabases: s.selectedDatabases,
            query: s.query,
            queryImage: s.queryImage,
            results: s.results,
            lastQuery: s.lastQuery,
            lastQueryImage: s.lastQueryImage,
            heroDismissed: s.heroDismissed,
            mode: s.mode,
            error: s.error,
            queueByDatabase: s.queueByDatabase,
            queueActiveTab: s.queueActiveTab,
            queueOpenTabs: s.queueOpenTabs,
          };
        }
        set({
          tutorialStep: 0,
          loading: false,
          databases: [],
          openedDatabase: null,
          videos: [],
          videosByDatabase: {},
          selectedDatabases: [],
          query: "",
          queryImage: null,
          results: [],
          lastQuery: "",
          lastQueryImage: null,
          heroDismissed: false,
          mode: "search",
          error: null,
          queueModalOpen: false,
          queueActiveTab: null,
          queueOpenTabs: [],
          queueByDatabase: {},
        });
      },

      tutorialCreateCollection: (rawName) => {
        const cleaned = (rawName ?? "")
          .split(/[/\\]/)
          .pop()
          ?.replace(/\.scoutdb$/i, "")
          .trim();
        tutorialDbName = cleaned || TUTORIAL_DB_NAME;
        tutorialSelectedUrls = null;
        const db = makeTutorialDatabase(0, tutorialDbName);
        set({
          databases: [db],
          openedDatabase: TUTORIAL_DB_PATH,
          selectedDatabases: [TUTORIAL_DB_PATH],
          highlightedDatabases: [TUTORIAL_DB_PATH],
          videos: [],
          videosByDatabase: { [TUTORIAL_DB_PATH]: [] },
          tutorialStep: 1,
          error: null,
        });
      },

      tutorialAddSampleVideos: (selectedUrls) => {
        tutorialSelectedUrls = selectedUrls && selectedUrls.length > 0 ? selectedUrls : null;
        const demoVideos = makeTutorialVideos(tutorialSelectedUrls);
        const db = makeTutorialDatabase(demoVideos.length, tutorialDbName);
        set({
          databases: [db],
          openedDatabase: TUTORIAL_DB_PATH,
          selectedDatabases: [TUTORIAL_DB_PATH],
          highlightedDatabases: [TUTORIAL_DB_PATH],
          videos: demoVideos,
          videosByDatabase: { [TUTORIAL_DB_PATH]: demoVideos },
          tutorialStep: 2,
          error: null,
        });
      },

      endTutorial: () => {
        if (get().tutorialStep === null) return;
        const snap = tutorialSnapshot;
        tutorialSnapshot = null;
        tutorialDbName = TUTORIAL_DB_NAME;
        tutorialSelectedUrls = null;
        if (snap) {
          set({ ...snap, tutorialStep: null, queueModalOpen: false });
        } else {
          set({ tutorialStep: null, queueModalOpen: false });
        }
        const appState = useAppStateStore.getState();
        appState.setFocusedClip(null);
        appState.setFocusedClipId(null);
        appState.setSelectedClips(new Set());
      },
    }),
    {
      name: "amverge.scenescout.v1",
      // results and status are re-read on open; a stale copy would be worse than none
      partialize: (state) => {
        const live = state.tutorialStep !== null && tutorialSnapshot ? tutorialSnapshot : state;
        // detection choice is session-scoped so Skip Detection never persists as default across launches
        const { lastIndexDetection: _sessionOnly, ...persistedSettings } = state.settings;
        return {
          settings: persistedSettings,
          openedDatabase: live.openedDatabase,
          // drawn on mount instead of waiting on a cli spawn, then re-read from disk
          databases: live.databases,
          selectedDatabases: live.selectedDatabases,
          hiddenVideos: state.hiddenVideos,
          externalPaths: state.externalPaths,
          unloadedPaths: state.unloadedPaths,
          displayNames: state.displayNames,
          panelSplitPct: state.panelSplitPct,
        };
      },
    }
  )
);
