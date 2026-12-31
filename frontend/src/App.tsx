import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Event, listen } from "@tauri-apps/api/event";
import { DEFAULT_GENERAL_SETTINGS } from "./stores/settingsStore";

import AppLayout from "./components/layout/AppLayout";
import HomePage from "./pages/HomePage";
import { AppNotice } from "./components/dialogs/AppNotice";
import { PlainImportDialogs } from "./components/dialogs/PlainImportDialogs";
import { errorText, showNotice } from "./features/notice/notice";
import type { StartupNotification } from "./components/dialogs/StartupNotificationModal";
import ImportTerminal from "./components/jobs/ImportTerminal";
import SplashScreen from "./components/layout/SplashScreen";
import { useIntroStore } from "./features/intro/introStore";
import ProcessConflictModal from "./components/dialogs/ProcessConflictModal";
import { processLabel, registerProcessAbort, runningProcess } from "./features/processes/singleProcess";
import { clearReencodeQueue, resumeBackgroundCuts } from "./features/import/reencodeQueue";
import { importAbortRef } from "./features/import/importPipeline";

import { OPEN_SHORTCUTS_EVENT } from "./components/common/ShortcutsModal";
import { isEditableTarget, matchesShortcut } from "./features/shortcuts/matcher";

const SettingsModal = lazy(() => import("./components/settings/SettingsModal"));
const QuickMenu = lazy(() => import("./components/menu/QuickMenu"));
const CommandPalette = lazy(() => import("./components/commandPalette/CommandPalette"));
const ShortcutsModal = lazy(() => import("./components/common/ShortcutsModal"));
const MenuModal = lazy(() => import("./components/menu/MenuModal"));
const ToolsModal = lazy(() => import("./components/tools/ToolsModal"));
const FlowDatabasePrompt = lazy(() =>
  import("./components/sceneScout/FlowDatabasePrompt").then((m) => ({ default: m.FlowDatabasePrompt }))
);
const CollectionQueueModal = lazy(() =>
  import("./components/sceneScout/CollectionQueueModal").then((m) => ({ default: m.CollectionQueueModal }))
);
const EventsPage = lazy(() => import("./pages/EventsPage"));
const HostEventModal = lazy(() => import("./components/events/HostEventModal"));
const BanNoticeModal = lazy(() => import("./components/events/BanNoticeModal"));
const DenialNoticeModal = lazy(() => import("./components/events/DenialNoticeModal"));
const ApprovalNoticeModal = lazy(() => import("./components/events/ApprovalNoticeModal"));
const ScenepacksPage = lazy(() => import("./pages/ScenepacksPage"));
const CharacterBuildModal = lazy(() => import("./components/scenepacks/CharacterBuildModal"));
const SceneScoutPage = lazy(() => import("./pages/SceneScoutPage"));
const StartupNotificationModal = lazy(() => import("./components/dialogs/StartupNotificationModal"));
const V1ImportNotice = lazy(() =>
  import("./components/dialogs/V1ImportNotice").then((m) => ({ default: m.V1ImportNotice }))
);
const PostExportPassesModal = lazy(() => import("./components/jobs/PostExportPassesModal"));
const PassTargetsModal = lazy(() => import("./components/jobs/PassTargetsModal"));
const AiInstallModal = lazy(() => import("./components/jobs/AiInstallModal"));
const StorageMoveModal = lazy(() => import("./components/jobs/StorageMoveModal"));
const GettingStartedTour = lazy(() => import("./components/dialogs/GettingStartedTour"));

import useDiscordRPC from "./hooks/useDiscordRPC";
import useHEVCSupport from "./hooks/useHEVCSupport";
import useDragDropImport from "./hooks/useDragDropImport";
import useImportExport from "./hooks/useImportExport";
import useStartupUpdateNotification from "./hooks/useStartupUpdateNotification";
import useStartupPatchNotes from "./hooks/useStartupPatchNotes";
import useRemoteStartupNotification, {
  persistDismissedStartupNotification,
} from "./hooks/useRemoteStartupNotification";
import useExtensionSync from "./hooks/useExtensionSync";
import useDiscordAuth from "./hooks/useDiscordAuth";
import useEventsWatch from "./hooks/useEventsWatch";
import useContextMenuCloseOnScroll from "./hooks/useContextMenuCloseOnScroll";

import { rebaseStoragePaths, restoreOpenedEpisodeGrid } from "./features/storage/rebaseStoragePaths";

import { useAiDepsStore } from "./stores/aiDepsStore";
import { isPackInstalled } from "./features/aiDeps/packs";
import { scoutPrewarm } from "./features/sceneScout/api";
import { useAppStateStore } from "./stores/appStore";
import { useWebpLoadingStore } from "./stores/webpLoadingStore";
import { useUIStateStore } from "./stores/UIStore";
import { applyThemeSettings, useGeneralSettingsStore, useThemeSettingsStore } from "./stores/settingsStore";
import { errorStack, reportCrashError } from "./utils/crashReporter";
import { logScopedError } from "./utils/errorHandling";
import { useEpisodePanelRuntimeStore } from "./stores/episodeStore";
import { useScenePreviewStore } from "./stores/scenePreviewStore";
import { useSceneScoutStore } from "./stores/sceneScoutStore";

/** dragging the sidebar divider past this folds the sidebar away, well under its 220px minimum */
const SIDEBAR_COLLAPSE_BELOW_PX = 140;
let startupDetectionInitialized = false;


function App() {
  const { t } = useTranslation("shell");
  const loading = useAppStateStore((s) => s.loading);
  const progress = useAppStateStore((s) => s.progress);
  const progressMsg = useAppStateStore((s) => s.progressMsg);
  const batchTotal = useAppStateStore((s) => s.batchTotal);
  const batchDone = useAppStateStore((s) => s.batchDone);
  const batchCurrentFile = useAppStateStore((s) => s.batchCurrentFile);
  const exportMerges = useAppStateStore((s) => s.exportMerges);
  const bgProgress = useAppStateStore((s) => s.bgProgress);
  const bgImportProgress = useAppStateStore((s) => s.bgImportProgress);
  const reencodeProgress = useAppStateStore((s) => s.reencodeProgress);
  const reencodeQueueLength = useAppStateStore((s) => s.reencodeQueue.length);
  const webpLoadDone = useWebpLoadingStore((s) => s.done);
  const webpLoadTotalRaw = useWebpLoadingStore((s) => s.total);
  const webpDismissed = useWebpLoadingStore((s) => s.dismissed);
  // closing the card hides the preview counter for this episode; the queue keeps filling the cache
  const webpLoadTotal = webpDismissed ? 0 : webpLoadTotalRaw;

  const sceneDetectionMethod = useGeneralSettingsStore((s) => s.sceneDetectionMethod);
  const importMethodSetting = useGeneralSettingsStore((s) => s.importMethod);
  const activeDetectionMethod = useAppStateStore((s) => s.activeDetectionMethod);
  const activeImportMethod = useAppStateStore((s) => s.activeImportMethod);
  const activeOperation = useAppStateStore((s) => s.activeOperation);
  const clearBgProgress = () => {
    useAppStateStore.setState((s) => ({ ...s, bgProgress: null, bgImportProgress: null, reencodeProgress: null }));
    useWebpLoadingStore.getState().reset();
  };
  const setProgress = useAppStateStore((s) => s.setProgress);
  const setProgressMsg = useAppStateStore((s) => s.setProgressMsg);
  const setVideoIsHEVC = useAppStateStore((s) => s.setVideoIsHEVC);
  const setVideoNeedsProxy = useAppStateStore((s) => s.setVideoNeedsProxy);
  const importedVideoPath = useAppStateStore((s) => s.importedVideoPath);
  const importToken = useAppStateStore((s) => s.importToken);


  const windowWrapperRef = useRef<HTMLDivElement | null>(null);
  const userHasHEVC = useAppStateStore((s) => s.userHasHEVC);

  const scenepacksEnabled = useGeneralSettingsStore((s) => s.scenepacksEnabled);
  const characterRecognitionEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  const sceneScoutEnabled = useGeneralSettingsStore((s) => s.sceneScoutEnabled);

  const [splashVisible, setSplashVisible] = useState(true);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    const onOpenShortcuts = () => setShortcutsOpen(true);
    const onKeyDown = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, "global.shortcuts")) return;
      if (isEditableTarget(e.target)) return;
      const ui = useUIStateStore.getState();
      if (
        ui.settingsOpen ||
        ui.menuOpen ||
        ui.toolsOpen ||
        ui.commandPaletteOpen ||
        ui.quickMenuOpen ||
        document.querySelector(
          ".modal-overlay, .app-modal-overlay, .command-palette-overlay, .episode-modal-overlay, .crop-modal-overlay, .pxm-overlay"
        )
      ) {
        return;
      }
      e.preventDefault();
      setShortcutsOpen((prev) => !prev);
    };
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // background layers stay hidden under the splash and fade in with the app
  useLayoutEffect(() => {
    document.body.style.setProperty("--app-bg-reveal", "0");
  }, []);

  const handleSplashFinished = useCallback(() => {
    setSplashVisible(false);
    useIntroStore.setState({ splashDone: true });
    // the transition on body carries it the rest of the way
    document.body.style.setProperty("--app-bg-reveal", "1");
  }, []);


  const sidebarEnabled = useUIStateStore(s => s.sidebarEnabled);
  const setSidebarEnabled = useUIStateStore(s => s.setSidebarEnabled);
  const activePage = useUIStateStore(s => s.activePage);
  const isDragging = useUIStateStore(s => s.isDragging);
  const gettingStartedSeen = useUIStateStore(s => s.gettingStartedSeen);
  const menuOpen = useUIStateStore(s => s.menuOpen);
  const toolsOpen = useUIStateStore(s => s.toolsOpen);

  const handleResetGeneralSettings = async () => {
    const active = runningProcess();
    if (active) {
      await showNotice(t("jobs:process.conflictTitle"), t("jobs:process.conflictRunning", { process: processLabel(active) }));
      return;
    }
    try {
      const previousEpisodesPath = useGeneralSettingsStore.getState().episodesPath;
      // release the clip files the grid holds open, or windows blocks moving them
      useAppStateStore.getState().setClips([]);
      useAppStateStore.getState().setSelectedClips(new Set());
      await new Promise((resolve) => setTimeout(resolve, 250));

      await invoke<string>("move_storage_to_new_dir", {
        oldDir: previousEpisodesPath,
        newDir: null,
      });

      useGeneralSettingsStore.setState(DEFAULT_GENERAL_SETTINGS);
      // no custom path now, so this resolves to app data's storage root
      await rebaseStoragePaths();
      try {
        await invoke<string[]>("finalize_storage_move", {
          oldDir: previousEpisodesPath,
          currentDir: null,
        });
      } catch (err) {
        console.warn("[storage] previous files kept as a backup", err);
      }
    } catch (err) {
      void showNotice(t("app.resetFailedTitle"), t("app.resetFailed", { error: errorText(err) }));
    } finally {
      restoreOpenedEpisodeGrid();
    }
  };

  const handleResetTheme = async() => {
    useThemeSettingsStore.getState().resetThemeSettings();
  }

  const [dismissedStartupIds, setDismissedStartupIds] = useState<string[]>([]);
  const startupUpdateNotification = useStartupUpdateNotification();
  const startupPatchNotes = useStartupPatchNotes();
  const remoteStartupNotification = useRemoteStartupNotification();
  // Show update notices first, then patch notes, then remote admin startup announcements.
  const activeStartupNotification =
    [startupUpdateNotification, startupPatchNotes, remoteStartupNotification].find(
      (item): item is StartupNotification =>
        Boolean(item && !dismissedStartupIds.includes(item.id))
    ) ?? null;
  useExtensionSync();
  // app-level, since a login can finish after the events modal closed
  useDiscordAuth();
  // polls so a newly approved event badges the sidebar
  useEventsWatch();
  useContextMenuCloseOnScroll();

  // suppress native browser context menu outside editable inputs, active text selections, and dev Shift+Right-Click
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (import.meta.env.DEV && e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          target.closest("[contenteditable='true']"))
      ) {
        return;
      }
      const selection = window.getSelection()?.toString().trim();
      if (selection) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  const parseThumbnailProgress = (message: string): { done: number; total: number } | null => {
    const match = message.match(/generating thumbnails\.\.\.\s*(\d+)\s*\/\s*(\d+)/i);
    if (!match) return null;

    const done = Number.parseInt(match[1], 10);
    const total = Number.parseInt(match[2], 10);
    if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;

    return { done: Math.max(0, done), total };
  };

  const sidebarWidthPx = useUIStateStore(s => s.sidebarWidthPx);
  const setSidebarWidthPx = useUIStateStore(s => s.setSidebarWidthPx);

  function startSidebarResize(e: React.PointerEvent<HTMLDivElement>) {
    const wrapper = windowWrapperRef.current;
    if (!wrapper) return;

    e.preventDefault();
    e.stopPropagation();

    const pointerId = e.pointerId;
    const divider = e.currentTarget;
    divider.setPointerCapture(pointerId);
    document.body.classList.add("is-resizing-sidebar");

    const onPointerMove = (ev: PointerEvent) => {
      const rect = wrapper.getBoundingClientRect();
      const minWidth = 220;
      const maxWidth = Math.max(minWidth, Math.floor(rect.width * 0.6));
      const proposed = Math.round(ev.clientX - rect.left);

      // past the last stop the sidebar folds away live; folded, the divider stays at the left edge to drag back out
      if (proposed < SIDEBAR_COLLAPSE_BELOW_PX) {
        setSidebarEnabled(false);
        return;
      }
      setSidebarEnabled(true);

      setSidebarWidthPx(Math.min(maxWidth, Math.max(minWidth, proposed)));
    };

    const stop = () => {
      document.body.classList.remove("is-resizing-sidebar");
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  const { updateRPC } = useDiscordRPC();

  const { handleImport, handleBatchImport, handlePlainImport } = useImportExport({
    onRPCUpdate: updateRPC
  });

  useHEVCSupport();

  useDragDropImport({
    handleImport,
    handleBatchImport,
    handlePlainImport
  });

  async function handleAbort() {
    importAbortRef.current = true;
    if (useAppStateStore.getState().activeOperation === "scout_add") {
      const scout = useSceneScoutStore.getState();
      await scout.stopQueue();
      if (scout.queueRunState === "idle") {
        await invoke("abort_scout_index").catch(() => {});
      }
      return;
    }
    // emptied first, so the resume stopped below does not start the next episode
    clearReencodeQueue();

    try {
      await Promise.allSettled([
        invoke("abort_detect_scenes"),
        invoke("abort_export"),
        invoke("abort_editor_import"),
        invoke("abort_scout_index"),
        invoke("abort_resume_episode"),
        invoke("abort_plain_import"),
      ]);
    } catch (err) {
      console.error("abort tasks failed:", err);
    }
  }

  // the queue counts between its episodes too, so the mini window does not close and reopen
  const bgActive =
    !!(bgProgress || bgImportProgress || reencodeProgress) || reencodeQueueLength > 0 || webpLoadTotal > 0;
  const [importUiActive, setImportUiActive] = useState(false);
  // null = follow auto behaviour; true/false = user's explicit minimize choice
  const [minimizeOverride, setMinimizeOverride] = useState<boolean | null>(null);

  useEffect(() => {
    const settings = useGeneralSettingsStore.getState();
    const computeDevice = settings.scoutComputeDevice;
    if (computeDevice && computeDevice !== "auto") {
      void invoke("set_ai_compute_device", { device: computeDevice }).catch((err) =>
        logScopedError("App.tsx:set_ai_compute_device", err, { level: "warn", context: { computeDevice } })
      );
    }
    let prewarmTimer: number | null = null;
    void useAiDepsStore
      .getState()
      .refresh()
      .then((status) => {
        const current = useGeneralSettingsStore.getState();
        if (!startupDetectionInitialized) {
          startupDetectionInitialized = true;
          const aiReady = current.aiSceneDetectionEnabled && isPackInstalled(status, "ml");
          const startupMethod = aiReady ? "transnetv2_gpu" : "keyframe_detection";
          current.setSceneDetectionMethod(startupMethod);
          useSceneScoutStore.getState().updateSettings({ lastIndexDetection: startupMethod });
        }
        if (!current.sceneScoutEnabled || !isPackInstalled(status, "scout")) return;
        prewarmTimer = window.setTimeout(() => {
          void scoutPrewarm(current.episodesPath ?? null, current.scoutComputeDevice ?? null, true).catch(() => {});
        }, 2500);
      });
    // scene scout's library cuts from earlier sessions go on in the background
    resumeBackgroundCuts();
    return () => {
      if (prewarmTimer !== null) window.clearTimeout(prewarmTimer);
    };
  }, []);

  const resumingEpisodeId = useAppStateStore((s) => s.resumingEpisodeId);
  const resumingEpisodeName = useEpisodePanelRuntimeStore(
    (s) => s.episodes.find((e) => e.id === resumingEpisodeId)?.displayName
  );

  useEffect(() => {
    if (loading) setImportUiActive(true);
  }, [loading]);
  // a resumed episode brings the cli mini window back (minimized, since only background work runs)
  useEffect(() => {
    if (resumingEpisodeId) setImportUiActive(true);
  }, [resumingEpisodeId]);
  // a webp episode's previews show in the same window, not the old standalone card
  useEffect(() => {
    if (webpLoadTotal > 0) setImportUiActive(true);
  }, [webpLoadTotal]);

  // previews are the only work left: the window reports them as its own job
  const previewsOnly =
    webpLoadTotal > 0 &&
    !loading &&
    !activeOperation &&
    !resumingEpisodeId &&
    !bgProgress &&
    !bgImportProgress &&
    !reencodeProgress &&
    reencodeQueueLength === 0;
  const openedEpisodeName = useEpisodePanelRuntimeStore(
    (s) => s.episodes.find((e) => e.id === s.openedEpisodeId)?.displayName
  );
  useEffect(() => {
    if (!loading && !bgActive) {
      setImportUiActive(false);
      setMinimizeOverride(null);
    }
  }, [loading, bgActive]);

  // auto-minimize once only background thumbnail, re-encode and preview work remains
  const scoutOperation =
    activeOperation === "scout_add" ||
    activeOperation === "scout_open" ||
    activeOperation === "scout_search" ||
    activeOperation === "scout_thumbnails";
  const autoMinimized = scoutOperation || (!loading && bgActive);
  const overlayMinimized = minimizeOverride !== null ? minimizeOverride : autoMinimized;

  async function handleAbortAndCloseBgProgress() {
    const {
      loading: isLoading,
      bgProgress: bg,
      bgImportProgress: bgImport,
      reencodeProgress: reenc,
      reencodeQueue: queue,
      activeOperation: op,
    } = useAppStateStore.getState();
    if (isLoading || Boolean(op) || Boolean(bg || bgImport || reenc) || queue.length > 0) {
      await handleAbort();
    }
    const pauseWebps = pauseWebpGeneration();
    clearBgProgress();
    pauseWebps();
  }

  // closing the card pauses webp previews still to make, like closing an import; the episode row resumes them
  function pauseWebpGeneration(): () => void {
    const { total, done } = useWebpLoadingStore.getState();
    const episodeId = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
    return () => {
      if (total > done) useWebpLoadingStore.getState().pause(episodeId);
    };
  }

  const processAbortRef = useRef<() => Promise<void>>(async () => {});
  processAbortRef.current = async () => {
    await handleAbort();
    const pauseWebps = pauseWebpGeneration();
    clearBgProgress();
    pauseWebps();
  };

  // "stop it and continue" in processconflictmodal: the same stop the progress window's ✕ does
  useEffect(() => {
    registerProcessAbort(() => processAbortRef.current());
  }, []);

  // apply theme CSS variables immediately and debounce disk sync without subscribing root <App />
  useEffect(() => {
    let writeTimer: number | null = null;
    const syncTheme = (settings: ReturnType<typeof useThemeSettingsStore.getState>, immediate: boolean) => {
      applyThemeSettings(settings);
      const persist = () => {
        void invoke("write_app_theme", { themeJson: JSON.stringify(settings) }).catch((err) =>
          logScopedError("App.tsx:write_app_theme", err, { level: "warn" })
        );
      };
      if (writeTimer !== null) {
        window.clearTimeout(writeTimer);
        writeTimer = null;
      }
      if (immediate) {
        persist();
      } else {
        writeTimer = window.setTimeout(() => {
          writeTimer = null;
          persist();
        }, 150);
      }
    };

    syncTheme(useThemeSettingsStore.getState(), true);
    const unsub = useThemeSettingsStore.subscribe((next) => syncTheme(next, false));
    return () => {
      unsub();
      if (writeTimer !== null) window.clearTimeout(writeTimer);
    };
  }, []);

  // synchronize the currently opened episode with the ae extension sync pointer
  const episodesPath = useGeneralSettingsStore((s) => s.episodesPath);

  useEffect(() => {
    void invoke("write_app_paths_sync", {
      customEpisodesPath: episodesPath ?? null,
    }).catch((err) => console.warn("[extension-sync] could not publish app paths", err));
  }, [episodesPath]);
  const openedEpisodeId = useEpisodePanelRuntimeStore((s) => s.openedEpisodeId);
  const openedEpisode = useEpisodePanelRuntimeStore((s) =>
    s.episodes.find((e) => e.id === s.openedEpisodeId)
  );
  const openedEpisodeClipsLen = openedEpisode?.clips.length ?? 0;
  const openedEpisodeClipRevision = openedEpisode?.clips
    .map((clip) => `${clip.clipPath ?? ""}:${clip.thumbnail}:${clip.thumbnailReady === true}`)
    .join("|") ?? "";
  const animatedByClipId = useScenePreviewStore((s) => s.animatedByClipId);

  useEffect(() => {
    if (!openedEpisodeId || !openedEpisode) {
      void invoke("clear_active_episode_sync").catch((err) =>
        logScopedError("App.tsx:clear_active_episode_sync", err, { level: "warn" })
      );
      return;
    }

    const payload = {
      episode_id: openedEpisode.id,
      video_path: openedEpisode.videoPath || "",
      manifest_path: "",
      scene_count: openedEpisodeClipsLen,
      method: openedEpisode.importMethod || "video_files",
      updated_at: Date.now(),
      custom_path: episodesPath ?? null,
      previews: openedEpisode.clips.flatMap((clip, index) => {
        const preview = animatedByClipId[clip.id];
        if (!preview) return [];
        return [{
          scene_index: clip.sceneIndex ?? index,
          preview_webp_path: preview,
          preview_poster_path: preview.replace(/\.webp$/i, ".jpg"),
        }];
      }),
    };

    const timer = window.setTimeout(() => {
      void invoke("write_active_episode_sync", { payload })
        .catch((err) => console.warn("[extension-sync] could not publish active episode", err));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    openedEpisodeId,
    openedEpisode?.id,
    openedEpisode?.videoPath,
    openedEpisodeClipsLen,
    openedEpisodeClipRevision,
    openedEpisode?.importMethod,
    animatedByClipId,
    episodesPath,
  ]);

  // keeps the ai env's cli on the newest compatible patch; delayed so it never competes with startup
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const timer = window.setTimeout(() => {
      invoke<{ status: string; installed?: string | null; latest?: string | null; message?: string | null }>(
        "update_ai_cli"
      )
        .then((r) => {
          if (r.status === "updated") {
            console.info(`AI CLI updated ${r.installed ?? "?"} -> ${r.latest ?? "?"}`);
          } else if (r.status === "failed") {
            console.warn(`AI CLI update failed, staying on ${r.installed ?? "?"}: ${r.message ?? ""}`);
          }
        })
        .catch((err) => console.warn("AI CLI update check failed", err));
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, []);

  // a page whose feature was switched off in settings > features sends the user back to the library
  useEffect(() => {
    if ((activePage === "scenepacks" && !scenepacksEnabled) || (activePage === "sceneScout" && !sceneScoutEnabled)) {
      useUIStateStore.getState().setActivePage("home");
    }
  }, [activePage, scenepacksEnabled, sceneScoutEnabled]);

  const handleCloseStartupNotification = (doNotShowAgain: boolean) => {
    if (!activeStartupNotification) return;
    if (doNotShowAgain && activeStartupNotification.mode !== "update") {
      persistDismissedStartupNotification(activeStartupNotification.id);
    }
    const closedId = activeStartupNotification.id;
    setDismissedStartupIds((prev) => (prev.includes(closedId) ? prev : [...prev, closedId]));
  };

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void listen<{ percent: number; message: string }>(
      "scene_progress",
      (event: Event<{ percent: number; message: string }>) => {
        // background library cuts/re-encodes must not clobber Scene Scout indexing progress
        if (
          useAppStateStore.getState().activeOperation === "scout_add" &&
          useSceneScoutStore.getState().indexing?.stage !== "cutting"
        ) {
          return;
        }
        setProgress(event.payload.percent);
        setProgressMsg(event.payload.message);

        const parsed = parseThumbnailProgress(event.payload.message);
        if (!parsed) return;

        useAppStateStore.setState((s) => {
          const nextTotal = parsed.total;
          const nextDone = Math.min(
            nextTotal,
            Math.max(s.bgProgress?.done ?? 0, parsed.done)
          );

          if (s.bgProgress?.done === nextDone && s.bgProgress?.total === nextTotal) {
            return s;
          }

          return { ...s, bgProgress: { done: nextDone, total: nextTotal } };
        });
      }
    )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    setVideoNeedsProxy(false);
    if (!importedVideoPath) {
      setVideoIsHEVC(null);
      return;
    }

    let cancelled = false;

    setVideoIsHEVC(null);

    (async () => {
      try {
        const codec = await invoke<{ hevc: boolean; browserPlayable: boolean }>("check_video_codec", {
          videoPath: importedVideoPath,
        });

        if (!cancelled) {
          setVideoIsHEVC(codec.hevc);
          setVideoNeedsProxy(!codec.browserPlayable);
        }
      } catch (err) {
        console.error("codec probe failed:", err);
        void reportCrashError({
          category: "codec_probe_error",
          message: err instanceof Error ? err.message : String(err),
          stack: errorStack(err),
          videoPath: importedVideoPath,
        });

        if (!cancelled) {
          setVideoIsHEVC(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [importedVideoPath, importToken, setVideoIsHEVC, setVideoNeedsProxy]);

  return (
      <AppLayout
      windowWrapperRef={windowWrapperRef}
      isDragging={isDragging}
      loadingOverlay={
        importUiActive ? (
          <ImportTerminal
            progress={previewsOnly ? Math.round((webpLoadDone / webpLoadTotal) * 100) : progress}
            progressMsg={previewsOnly ? t("app.progress.previews", { done: webpLoadDone, total: webpLoadTotal }) : progressMsg}
            batchTotal={batchTotal}
            batchDone={batchDone}
            batchCurrentFile={batchCurrentFile || ""}
            // abort on previews pauses them, the same as closing the window
            onAbort={previewsOnly ? handleAbortAndCloseBgProgress : handleAbort}
            commandLabel={batchCurrentFile || resumingEpisodeName || (previewsOnly ? openedEpisodeName : undefined) || undefined}
            operation={activeOperation ?? (resumingEpisodeId ? "resume" : previewsOnly ? "previews" : "import")}
            detectionMethod={activeDetectionMethod ?? sceneDetectionMethod}
            importMethod={activeImportMethod ?? importMethodSetting}
            exportMerges={exportMerges}
            minimized={overlayMinimized}
            onToggleMinimize={() =>
              setMinimizeOverride((prev) => !(prev ?? autoMinimized))
            }
            onClose={handleAbortAndCloseBgProgress}
          />
        ) : null
      }
      sidebarEnabled={sidebarEnabled}
      navbarProps={{
        userHasHEVC,
        videoIsHEVC: useAppStateStore(s => s.videoIsHEVC),
      }}
      dividerProps={{
        onPointerDown: startSidebarResize,
        sidebarWidthPx,
      }}
    >
      <div className="main-content">
        <div style={{ display: activePage === "home" ? "contents" : "none" }}>
          <HomePage />
        </div>
        <Suspense fallback={null}>
          {activePage === "scenepacks" && scenepacksEnabled && <ScenepacksPage />}
          {activePage === "sceneScout" && sceneScoutEnabled && <SceneScoutPage />}
          {activePage === "events" && <EventsPage />}
        </Suspense>
      </div>
      <AppNotice />
      <PlainImportDialogs />
      <ProcessConflictModal />
      <Suspense fallback={null}>
        <QuickMenu />
        <CommandPalette />
        {shortcutsOpen && (
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        )}
        <MenuModal />
        <ToolsModal />
        {characterRecognitionEnabled && <CharacterBuildModal />}
        <FlowDatabasePrompt />
        <CollectionQueueModal />
        <HostEventModal />
        <BanNoticeModal />
        <DenialNoticeModal />
        <ApprovalNoticeModal />
        <SettingsModal
          onGeneralSettingsReset={handleResetGeneralSettings}
          onThemeReset={handleResetTheme}
        />
      </Suspense>
      <Suspense fallback={null}>
        {!splashVisible && activeStartupNotification ? (
          <StartupNotificationModal
            key={activeStartupNotification.id}
            notification={activeStartupNotification}
            onClose={handleCloseStartupNotification}
          />
        ) : null}
      </Suspense>
      <Suspense fallback={null}>
        <PostExportPassesModal />
        <PassTargetsModal />
        <AiInstallModal />
        <StorageMoveModal />
        {splashVisible ? null : <V1ImportNotice />}
        {!splashVisible && !activeStartupNotification && !gettingStartedSeen && !menuOpen && !toolsOpen && (
          <GettingStartedTour />
        )}
      </Suspense>
      {splashVisible ? <SplashScreen onFinished={handleSplashFinished} /> : null}
      </AppLayout>
  );
}

export default App;
