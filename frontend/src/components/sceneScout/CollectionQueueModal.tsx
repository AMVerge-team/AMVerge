import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { FaBan, FaCheck, FaChevronDown, FaFolder, FaPause, FaPlay, FaRedo, FaTimes, FaTrashAlt, QueueAddIcon } from "../icons/animated";

import ModalShell from "../common/ModalShell";
import Tooltip from "../common/Tooltip";
import { ImportIcon } from "../icons/ToolbarIcons";
import { isPackInstalled } from "../../features/aiDeps/packs";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useAppStateStore } from "../../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { useGeneralSettingsStore, type SceneDetectionMethod } from "../../stores/settingsStore";
import { isScoutDatabaseReady, samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { sceneDetectionOptions } from "../settings/general/options";
import { episodeSceneRanges, precutEpisodes } from "../../features/sceneScout/precutEpisodes";
import { makeTutorialLibraryEpisodes } from "../../features/sceneScout/tutorialDemo";
import {
  toUiDetector,
  type QueueDetector,
  type UiIndexDetector,
} from "../../features/sceneScout/types";
import { VIDEO_EXTENSIONS } from "../../utils/videoExtensions";

const QUEUE_PICKER_EXTENSIONS = Array.from(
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

function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0 || !Number.isFinite(ms)) return "--";
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function baseName(p: string): string {
  return p.split(/[/\\]/).pop() || p;
}

export function CollectionQueueModal() {
  const { t } = useTranslation("scout");

  const queueModalOpen = useSceneScoutStore((s) => s.queueModalOpen);
  const closeQueueModal = useSceneScoutStore((s) => s.closeQueueModal);
  const databases = useSceneScoutStore((s) => s.databases);
  const displayNames = useSceneScoutStore((s) => s.displayNames);
  const openedDatabase = useSceneScoutStore((s) => s.openedDatabase);
  const selectedDatabases = useSceneScoutStore((s) => s.selectedDatabases);
  const videosByDatabase = useSceneScoutStore((s) => s.videosByDatabase);

  const queueActiveTab = useSceneScoutStore((s) => s.queueActiveTab);
  const queueOpenTabs = useSceneScoutStore((s) => s.queueOpenTabs);
  const queueByDatabase = useSceneScoutStore((s) => s.queueByDatabase);
  const queueRunState = useSceneScoutStore((s) => s.queueRunState);
  const queueRunScope = useSceneScoutStore((s) => s.queueRunScope);
  const queueActiveDatabase = useSceneScoutStore((s) => s.queueActiveDatabase);
  const queueSession = useSceneScoutStore((s) => s.queueSession);
  const queueLastResult = useSceneScoutStore((s) => s.queueLastResult);
  const indexing = useSceneScoutStore((s) => s.indexing);
  const settings = useSceneScoutStore((s) => s.settings);
  const tutorialStep = useSceneScoutStore((s) => s.tutorialStep);
  const storeError = useSceneScoutStore((s) => s.error);

  const setQueueActiveTab = useSceneScoutStore((s) => s.setQueueActiveTab);
  const loadQueue = useSceneScoutStore((s) => s.loadQueue);
  const enqueuePaths = useSceneScoutStore((s) => s.enqueuePaths);
  const enqueueLibraryEpisodes = useSceneScoutStore((s) => s.enqueueLibraryEpisodes);
  const removeQueueItems = useSceneScoutStore((s) => s.removeQueueItems);
  const updateQueueDetector = useSceneScoutStore((s) => s.updateQueueDetector);
  const retryFailedQueueItems = useSceneScoutStore((s) => s.retryFailedQueueItems);
  const clearQueue = useSceneScoutStore((s) => s.clearQueue);
  const startQueue = useSceneScoutStore((s) => s.startQueue);
  const pauseQueue = useSceneScoutStore((s) => s.pauseQueue);
  const cancelPause = useSceneScoutStore((s) => s.cancelPause);
  const stopQueue = useSceneScoutStore((s) => s.stopQueue);
  const updateSettings = useSceneScoutStore((s) => s.updateSettings);

  const appProgress = useAppStateStore((s) => s.progress);
  const appProgressMsg = useAppStateStore((s) => s.progressMsg);
  const batchCurrentFile = useAppStateStore((s) => s.batchCurrentFile);

  const aiSceneDetectionEnabled = useGeneralSettingsStore((s) => s.aiSceneDetectionEnabled);
  const aiStatus = useAiDepsStore((s) => s.status);
  const mlInstalled = isPackInstalled(aiStatus, "ml");
  const aiAvailable = aiSceneDetectionEnabled && mlInstalled;
  const homeEpisodes = useEpisodePanelRuntimeStore((s) => s.episodes);

  const [defaultDetector, setDefaultDetector] = useState<UiIndexDetector>(
    () => (settings.lastIndexDetection ?? (aiSceneDetectionEnabled ? "transnetv2_gpu" : "keyframe_detection")) as UiIndexDetector
  );
  const [forceReprocess, setForceReprocess] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [pickedLibrary, setPickedLibrary] = useState<Set<string>>(new Set());
  const libraryAnchorRef = useRef<string | null>(null);
  const [dbMenuOpen, setDbMenuOpen] = useState(false);
  const [dbFilter, setDbFilter] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [localError, setLocalError] = useState("");
  const [elapsedMs, setElapsedMs] = useState(0);

  const recursive = settings.queueRecursive ?? true;

  const readyDatabases = useMemo(() => databases.filter(isScoutDatabaseReady), [databases]);
  const labelFor = (path: string) =>
    displayNames[path] ?? databases.find((d) => samePath(d.path, path))?.name ?? baseName(path);

  const activeTab = useMemo(() => {
    if (queueActiveTab && readyDatabases.some((d) => samePath(d.path, queueActiveTab))) {
      return queueActiveTab;
    }
    if (openedDatabase && readyDatabases.some((d) => samePath(d.path, openedDatabase))) {
      return openedDatabase;
    }
    if (selectedDatabases[0] && readyDatabases.some((d) => samePath(d.path, selectedDatabases[0]))) {
      return selectedDatabases[0];
    }
    return readyDatabases[0]?.path ?? null;
  }, [queueActiveTab, readyDatabases, openedDatabase, selectedDatabases]);

  // Smart tab strip: primary collection first, then any collection with queued/failed items or active run, plus opened tabs
  const smartTabs = useMemo(() => {
    const primary = openedDatabase || selectedDatabases[0] || activeTab;
    const picked: typeof readyDatabases = [];
    const seen = new Set<string>();
    const pushIfReady = (path: string | null | undefined) => {
      if (!path) return;
      const match = readyDatabases.find((d) => samePath(d.path, path));
      if (!match) return;
      const key = match.path.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      picked.push(match);
    };

    pushIfReady(primary);
    pushIfReady(activeTab);
    pushIfReady(queueActiveDatabase);
    for (const db of readyDatabases) {
      if ((db.queuePendingCount ?? 0) > 0 || (db.queueFailedCount ?? 0) > 0) {
        pushIfReady(db.path);
      }
    }
    for (const p of queueOpenTabs) {
      pushIfReady(p);
    }
    return picked;
  }, [readyDatabases, openedDatabase, selectedDatabases, activeTab, queueActiveDatabase, queueOpenTabs]);

  const remainingDbOptions = useMemo(() => {
    const q = dbFilter.trim().toLowerCase();
    return readyDatabases.filter((d) => !q || labelFor(d.path).toLowerCase().includes(q));
  }, [readyDatabases, dbFilter, displayNames]);

  const offeredLibrary = useMemo(
    () => (tutorialStep !== null ? makeTutorialLibraryEpisodes() : precutEpisodes(homeEpisodes)),
    [homeEpisodes, tutorialStep]
  );

  // Sync tutorial sandbox defaults & refresh queue when modal opens
  useEffect(() => {
    if (!queueModalOpen) {
      setShowLibrary(false);
      setDbMenuOpen(false);
      setConfirmClear(false);
      setLocalError("");
      return;
    }
    if (tutorialStep !== null) {
      setShowLibrary(true);
      setPickedLibrary(new Set(offeredLibrary.map((e) => e.id)));
    } else if (activeTab) {
      void loadQueue(activeTab);
    }
  }, [queueModalOpen, activeTab, tutorialStep]);

  // Live 1s elapsed timer while running or pausing
  useEffect(() => {
    if (!queueModalOpen || !queueSession.startedAt) {
      setElapsedMs(0);
      return;
    }
    const tick = () => setElapsedMs(Date.now() - queueSession.startedAt!);
    tick();
    if (queueRunState === "running" || queueRunState === "pausing") {
      const id = window.setInterval(tick, 1000);
      return () => window.clearInterval(id);
    }
  }, [queueModalOpen, queueSession.startedAt, queueRunState]);

  const activeItems = activeTab ? queueByDatabase[activeTab] ?? [] : [];
  const activePending = activeItems.filter((i) => i.status === "pending" || i.status === "processing").length;
  const activeFailed = activeItems.filter((i) => i.status === "failed").length;

  const collectionsWithPending = useMemo(
    () => readyDatabases.filter((d) => (d.queuePendingCount ?? 0) > 0),
    [readyDatabases]
  );

  const totalPendingInScope = useMemo(() => {
    if (queueRunScope === "all" && (queueRunState === "running" || queueRunState === "pausing")) {
      return readyDatabases.reduce((sum, d) => sum + (d.queuePendingCount ?? 0), 0);
    }
    const monitorDb = queueActiveDatabase || activeTab;
    if (!monitorDb) return activePending;
    const list = queueByDatabase[monitorDb];
    if (list) return list.filter((i) => i.status === "pending" || i.status === "processing").length;
    return readyDatabases.find((d) => samePath(d.path, monitorDb))?.queuePendingCount ?? 0;
  }, [queueRunScope, queueRunState, readyDatabases, queueActiveDatabase, activeTab, queueByDatabase, activePending]);

  const etaMs = useMemo(() => {
    const durs = queueSession.recentDurationsMs;
    if (!durs.length || totalPendingInScope <= 0) return null;
    const avg = durs.reduce((a, b) => a + b, 0) / durs.length;
    return avg * totalPendingInScope;
  }, [queueSession.recentDurationsMs, totalPendingInScope]);

  const indexedVideos = activeTab ? videosByDatabase[activeTab] : undefined;
  const alreadyIndexed = (videoPath: string) =>
    (indexedVideos ?? []).some((v) => samePath(v.filepath, videoPath));

  const pickFiles = async () => {
    if (!activeTab) return;
    setLocalError("");
    const selected = await open({
      multiple: true,
      filters: [{ name: "Video", extensions: QUEUE_PICKER_EXTENSIONS }],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? (selected as string[]) : [selected as string];
    if (!paths.length) return;
    await enqueuePaths(activeTab, paths, {
      recursive: false,
      detector: defaultDetector,
      forceReprocess,
    });
  };

  const pickFolder = async () => {
    if (!activeTab) return;
    setLocalError("");
    const selected = await open({
      directory: true,
      multiple: true,
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? (selected as string[]) : [selected as string];
    if (!paths.length) return;
    await enqueuePaths(activeTab, paths, {
      recursive,
      detector: defaultDetector,
      forceReprocess,
    });
  };

  const pickLibraryEpisode = (id: string, shift: boolean) => {
    const anchor = libraryAnchorRef.current;
    libraryAnchorRef.current = id;
    setPickedLibrary((prev) => {
      const next = new Set(prev);
      const from = anchor ? offeredLibrary.findIndex((e) => e.id === anchor) : -1;
      const to = offeredLibrary.findIndex((e) => e.id === id);
      if (shift && from >= 0 && to >= 0) {
        for (const ep of offeredLibrary.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(ep.id);
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleAddLibrary = async () => {
    if (!activeTab) return;
    const chosen = offeredLibrary.filter((e) => pickedLibrary.has(e.id));
    if (!chosen.length) return;
    setLocalError("");
    await enqueueLibraryEpisodes(activeTab, chosen);
    setPickedLibrary(new Set());
    if (tutorialStep === null) {
      setShowLibrary(false);
    }
  };

  const handleSelectDefaultDetector = async (next: UiIndexDetector) => {
    if (next === "transnetv2_gpu" && !aiAvailable) {
      if (!mlInstalled) {
        const installed = await useAiDepsStore.getState().ensurePack("ml");
        if (!installed) return;
      }
      useGeneralSettingsStore.setState({ aiSceneDetectionEnabled: true });
    }
    setDefaultDetector(next);
    updateSettings({ lastIndexDetection: next });
  };

  const handleStart = async (scope: "single" | "all") => {
    if (!activeTab) return;
    setLocalError("");
    const res = await startQueue(activeTab, scope);
    if (!res.ok && res.message) {
      setLocalError(res.message);
    }
  };

  const isActiveRun = queueRunState === "running" || queueRunState === "pausing";
  const showMonitor =
    isActiveRun ||
    queueRunState === "paused" ||
    queueSession.completedCount > 0 ||
    queueSession.failedCount > 0;

  const fallbackUi = (defaultDetector ?? "transnetv2_gpu") as UiIndexDetector;
  const errorBanner = localError || storeError;

  return (
    <ModalShell
      open={queueModalOpen}
      onClose={closeQueueModal}
      label={t("queue.title")}
      className="scout-queue-modal"
    >
      <div className="scout-queue" data-scout-tour="add-episodes-modal">
        {/* Header */}
        <div className="scout-queue-head">
          <div className="scout-queue-title-wrap">
            <QueueAddIcon size={20} className="scout-queue-title-icon" aria-hidden="true" />
            <h2 className="scout-queue-title">{t("queue.title")}</h2>
            {queueRunState !== "idle" && (
              <span className={`scout-queue-run-pill is-${queueRunState}`}>
                {queueRunState === "running"
                  ? t("queue.state.running")
                  : queueRunState === "pausing"
                    ? t("queue.state.pausing")
                    : t("queue.state.paused")}
              </span>
            )}
          </div>
        </div>

        {/* Smart Collection Tab Strip */}
        <div className="scout-queue-tabs-row">
          <div className="scout-queue-tabs" role="tablist" aria-label={t("queue.collectionTabsLabel")}>
            {smartTabs.map((db) => {
              const selected = activeTab !== null && samePath(db.path, activeTab);
              const pending = db.queuePendingCount ?? 0;
              const failed = db.queueFailedCount ?? 0;
              const badge = pending + failed;
              const isDbRunning =
                isActiveRun && queueActiveDatabase !== null && samePath(db.path, queueActiveDatabase);
              return (
                <button
                  key={db.path}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`scout-queue-tab${selected ? " is-active" : ""}${isDbRunning ? " is-running" : ""}`}
                  onClick={() => void setQueueActiveTab(db.path)}
                  title={db.path}
                >
                  {isDbRunning && <span className="scout-queue-tab-dot" aria-hidden="true" />}
                  <span className="scout-queue-tab-name">{labelFor(db.path)}</span>
                  {badge > 0 && (
                    <span className={`scout-queue-tab-badge${failed > 0 && pending === 0 ? " is-failed" : ""}`}>
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {readyDatabases.length > 1 && (
            <div className="scout-queue-db-switcher">
              <button
                type="button"
                className="scout-queue-db-switch-btn"
                onClick={() => setDbMenuOpen((v) => !v)}
                aria-expanded={dbMenuOpen}
              >
                <span>{t("queue.switchCollection")}</span>
                <FaChevronDown size={10} aria-hidden="true" />
              </button>
              {dbMenuOpen && (
                <div className="scout-queue-db-popover">
                  <input
                    type="text"
                    className="scout-queue-db-filter"
                    placeholder={t("queue.filterCollections")}
                    value={dbFilter}
                    onChange={(e) => setDbFilter(e.target.value)}
                    autoFocus
                  />
                  <div className="scout-queue-db-options">
                    {remainingDbOptions.map((db) => {
                      const count = (db.queuePendingCount ?? 0) + (db.queueFailedCount ?? 0);
                      return (
                        <button
                          key={db.path}
                          type="button"
                          className={`scout-queue-db-option${activeTab && samePath(db.path, activeTab) ? " is-active" : ""}`}
                          onClick={() => {
                            setDbMenuOpen(false);
                            setDbFilter("");
                            void setQueueActiveTab(db.path);
                          }}
                        >
                          <span>{labelFor(db.path)}</span>
                          {count > 0 && <span className="scout-queue-tab-badge">{count}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {!activeTab ? (
          <div className="scout-queue-empty">{t("queue.noCollection")}</div>
        ) : (
          <>
            {/* Add Content & Options Bar */}
            <div className="scout-queue-controls">
              <div className="scout-queue-add-buttons">
                <button type="button" className="event-host-btn scout-queue-add-btn" onClick={() => void pickFiles()}>
                  <ImportIcon />
                  <span>{t("queue.addFiles")}</span>
                </button>
                <button type="button" className="event-host-btn scout-queue-add-btn" onClick={() => void pickFolder()}>
                  <FaFolder aria-hidden="true" />
                  <span>{t("queue.addFolder")}</span>
                </button>
                {offeredLibrary.length > 0 && (
                  <button
                    type="button"
                    className={`event-host-btn scout-queue-add-btn is-secondary${showLibrary ? " is-open" : ""}`}
                    onClick={() => setShowLibrary((v) => !v)}
                  >
                    <span>{t("queue.fromLibrary", { count: offeredLibrary.length })}</span>
                  </button>
                )}
              </div>

              <div className="scout-queue-options-row">
                <div className="scout-queue-detector-pills" role="radiogroup" aria-label={t("queue.defaultDetection")}>
                  <span className="scout-queue-opt-label">{t("queue.defaultDetection")}:</span>
                  {sceneDetectionOptions(aiAvailable).map((opt) => {
                    const active = opt.value === defaultDetector;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`scout-queue-pill${active ? " is-active" : ""}${opt.muted ? " is-muted" : ""}`}
                        onClick={() => void handleSelectDefaultDetector(opt.value as SceneDetectionMethod as UiIndexDetector)}
                        title={opt.description}
                      >
                        {opt.label}
                        {opt.value === "transnetv2_gpu" && (
                          <span className="scout-queue-rec-tag">Rec</span>
                        )}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={defaultDetector === "single_scene"}
                    className={`scout-queue-pill${defaultDetector === "single_scene" ? " is-active" : ""}`}
                    onClick={() => void handleSelectDefaultDetector("single_scene")}
                    title="Treat each file as 1 scene (pre-cut clips / scenepacks)"
                  >
                    {t("queue.skipDetection")}
                  </button>
                </div>

                <div className="scout-queue-checks">
                  <label className="scout-queue-check">
                    <input
                      type="checkbox"
                      checked={recursive}
                      onChange={(e) => updateSettings({ queueRecursive: e.target.checked })}
                    />
                    <span>{t("queue.recursive")}</span>
                  </label>
                  <label className="scout-queue-check">
                    <input
                      type="checkbox"
                      checked={forceReprocess}
                      onChange={(e) => setForceReprocess(e.target.checked)}
                    />
                    <span>{t("queue.reindexExisting")}</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Inline From Library Picker */}
            {showLibrary && offeredLibrary.length > 0 && (
              <div className="scout-queue-library-drawer">
                <div className="scout-queue-library-head">
                  <span>{t("queue.libraryHint")}</span>
                  <button
                    type="button"
                    className="event-host-btn scout-queue-library-go"
                    disabled={pickedLibrary.size === 0}
                    onClick={() => void handleAddLibrary()}
                  >
                    {pickedLibrary.size > 1
                      ? t("queue.addLibraryMany", { count: pickedLibrary.size })
                      : t("queue.addLibraryOne")}
                  </button>
                </div>
                <div className="scout-add-list" role="listbox" aria-multiselectable="true" aria-label="Library episodes">
                  {offeredLibrary.map((episode) => {
                    const isPicked = pickedLibrary.has(episode.id);
                    const sceneCount = episodeSceneRanges(episode).length;
                    return (
                      <button
                        key={episode.id}
                        type="button"
                        role="option"
                        aria-selected={isPicked}
                        className={`scout-add-row${isPicked ? " is-picked" : ""}`}
                        onClick={(e) => pickLibraryEpisode(episode.id, e.shiftKey)}
                        onMouseDown={(e) => {
                          if (e.shiftKey) e.preventDefault();
                        }}
                        title={episode.videoPath}
                      >
                        <span className="scout-add-check" aria-hidden="true">
                          {isPicked && <FaCheck />}
                        </span>
                        <span className="scout-add-name">{episode.displayName}</span>
                        <span className="scout-add-meta">
                          {alreadyIndexed(episode.videoPath) ? "in collection · " : ""}
                          {sceneCount} scenes
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Enqueue Result Summary */}
            {queueLastResult && (
              <div className="scout-queue-notice">
                <span>
                  {t("queue.enqueueSummary", {
                    added: queueLastResult.added,
                    indexed: queueLastResult.skippedAlreadyIndexed,
                    duplicates: queueLastResult.skippedDuplicates,
                    unsupported: queueLastResult.skippedUnsupported,
                  })}
                </span>
              </div>
            )}

            {errorBanner && <p className="events-error scout-queue-error">{errorBanner}</p>}

            {/* Live Monitor Strip */}
            {showMonitor && (
              <div className="scout-queue-monitor">
                <div className="scout-queue-monitor-top">
                  <span className="scout-queue-monitor-file" title={indexing?.video ?? undefined}>
                    {isActiveRun
                      ? batchCurrentFile || (indexing?.video ? baseName(indexing.video) : t("queue.state.running"))
                      : queueRunState === "paused"
                        ? t("queue.pausedBanner")
                        : t("queue.sessionComplete")}
                  </span>
                  <span className="scout-queue-monitor-stage">
                    {isActiveRun ? appProgressMsg || indexing?.stage || "" : ""}
                  </span>
                </div>
                {isActiveRun && (
                  <div className="progress-bar scout-queue-monitor-bar">
                    <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, appProgress))}%` }} />
                  </div>
                )}
                <div className="scout-queue-stats">
                  <span>
                    {t("queue.stats.processed")}: <strong>{queueSession.completedCount}</strong>
                  </span>
                  <span>
                    {t("queue.stats.remaining")}: <strong>{totalPendingInScope}</strong>
                  </span>
                  <span>
                    {t("queue.stats.failed")}: <strong>{queueSession.failedCount}</strong>
                  </span>
                  <span>
                    {t("queue.stats.elapsed")}: <strong>{formatDurationMs(elapsedMs)}</strong>
                  </span>
                  <span>
                    {t("queue.stats.eta")}: <strong>{formatDurationMs(etaMs)}</strong>
                  </span>
                </div>
              </div>
            )}

            {/* Resumable Queue Banner */}
            {queueRunState === "idle" && activePending > 0 && queueSession.completedCount === 0 && (
              <div className="scout-queue-resume-banner">
                <span>{t("queue.resumeHint", { count: activePending })}</span>
              </div>
            )}

            {/* Queue Items List */}
            <div className="scout-queue-list">
              {activeItems.length === 0 ? (
                <div className="scout-queue-empty">{t("queue.empty")}</div>
              ) : (
                activeItems.map((item) => {
                  const isProc = item.status === "processing";
                  const isFailed = item.status === "failed";
                  const effectiveUiDet = toUiDetector(item.detector, fallbackUi);
                  const canonDet =
                    effectiveUiDet === "transnetv2_gpu"
                      ? "transnetv2"
                      : effectiveUiDet === "keyframe_detection"
                        ? "keyframe"
                        : "single_scene";
                  return (
                    <div key={item.id} className={`scout-queue-row is-${item.status}`}>
                      <span className={`scout-queue-status-pill is-${item.status}`}>
                        {isProc
                          ? t("queue.status.processing")
                          : isFailed
                            ? t("queue.status.failed")
                            : t("queue.status.pending")}
                      </span>
                      <div className="scout-queue-row-main">
                        <div className="scout-queue-row-title" title={item.path}>
                          <span className="scout-queue-row-name">{item.name}</span>
                          {item.sourceFolder && (
                            <span className="scout-queue-folder-chip" title={item.sourceFolder}>
                              {baseName(item.sourceFolder)}
                            </span>
                          )}
                          {item.forceReprocess && (
                            <span className="scout-queue-reindex-chip">{t("queue.reindexChip")}</span>
                          )}
                        </div>
                        {isFailed && item.error && (
                          <div className="scout-queue-row-error" title={item.error}>
                            {item.error}
                          </div>
                        )}
                      </div>
                      <select
                        className="scout-queue-det-select"
                        disabled={isProc}
                        value={canonDet}
                        aria-label={`Detection mode for ${item.name}`}
                        onChange={(e) =>
                          void updateQueueDetector(activeTab, [item.id], e.target.value as QueueDetector)
                        }
                      >
                        <option value="transnetv2">AI Detection</option>
                        <option value="keyframe">Keyframe</option>
                        <option value="single_scene">Skip</option>
                      </select>
                      {isFailed && (
                        <Tooltip content={t("queue.retryItem")}>
                          <button
                            type="button"
                            className="scout-queue-row-btn"
                            onClick={() => void retryFailedQueueItems(activeTab, [item.id])}
                            aria-label={`Retry ${item.name}`}
                          >
                            <FaRedo size={11} aria-hidden="true" />
                          </button>
                        </Tooltip>
                      )}
                      <Tooltip content={isProc ? t("queue.cannotRemoveActive") : t("queue.removeItem")}>
                        <button
                          type="button"
                          className="scout-queue-row-btn is-danger"
                          disabled={isProc}
                          onClick={() => void removeQueueItems(activeTab, [item.id])}
                          aria-label={`Remove ${item.name}`}
                        >
                          <FaTimes size={12} aria-hidden="true" />
                        </button>
                      </Tooltip>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="scout-queue-footer">
              <div className="scout-queue-footer-left">
                {activeFailed > 0 && (
                  <button
                    type="button"
                    className="scout-queue-footer-btn"
                    onClick={() => void retryFailedQueueItems(activeTab)}
                  >
                    <FaRedo size={11} aria-hidden="true" />
                    <span>{t("queue.retryFailed", { count: activeFailed })}</span>
                  </button>
                )}
                {(activePending > 0 || activeFailed > 0) &&
                  (confirmClear ? (
                    <div className="scout-queue-confirm-clear">
                      <button
                        type="button"
                        className="scout-queue-footer-btn is-danger"
                        onClick={() => {
                          setConfirmClear(false);
                          void clearQueue(activeTab);
                        }}
                      >
                        {t("queue.confirmClear")}
                      </button>
                      <button
                        type="button"
                        className="scout-queue-footer-btn"
                        onClick={() => setConfirmClear(false)}
                      >
                        {t("common:cancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="scout-queue-footer-btn"
                      onClick={() => setConfirmClear(true)}
                    >
                      <FaTrashAlt size={11} aria-hidden="true" />
                      <span>{t("queue.clearQueue")}</span>
                    </button>
                  ))}
              </div>

              <div className="scout-queue-footer-right">
                {queueRunState === "running" ? (
                  <>
                    <button type="button" className="scout-queue-footer-btn" onClick={pauseQueue}>
                      <FaPause size={11} aria-hidden="true" />
                      <span>{t("queue.pause")}</span>
                    </button>
                    <button type="button" className="scout-queue-footer-btn is-danger" onClick={() => void stopQueue()}>
                      <FaBan size={11} aria-hidden="true" />
                      <span>{t("queue.stop")}</span>
                    </button>
                    <button type="button" className="event-host-btn" onClick={closeQueueModal}>
                      {t("queue.minimize")}
                    </button>
                  </>
                ) : queueRunState === "pausing" ? (
                  <>
                    <button type="button" className="scout-queue-footer-btn" onClick={cancelPause}>
                      <FaPlay size={11} aria-hidden="true" />
                      <span>{t("queue.resume")}</span>
                    </button>
                    <button type="button" className="scout-queue-footer-btn is-danger" onClick={() => void stopQueue()}>
                      <FaBan size={11} aria-hidden="true" />
                      <span>{t("queue.stopNow")}</span>
                    </button>
                    <button type="button" className="event-host-btn" onClick={closeQueueModal}>
                      {t("queue.minimize")}
                    </button>
                  </>
                ) : (
                  <>
                    {collectionsWithPending.length > 1 && (
                      <button
                        type="button"
                        className="scout-queue-footer-btn"
                        onClick={() => void handleStart("all")}
                      >
                        <FaPlay size={11} aria-hidden="true" />
                        <span>{t("queue.runAllQueues", { count: collectionsWithPending.length })}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="event-host-btn"
                      disabled={activePending === 0}
                      onClick={() => void handleStart("single")}
                    >
                      <FaPlay size={11} aria-hidden="true" />
                      <span>
                        {queueRunState === "paused" ? t("queue.resumeQueue") : t("queue.startQueue")}
                      </span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}

export default CollectionQueueModal;
