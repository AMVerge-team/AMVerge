import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { FaBan, FaBars, FaCheck, FaChevronDown, FaDatabase, FaFolderOpen, FaPause, FaPlay, FaRedo, FaTimes, FaTrashAlt, QueueAddIcon } from "../icons/animated";

import ModalShell from "../common/ModalShell";
import ContextMenu from "../common/ContextMenu";
import Tooltip from "../common/Tooltip";
import Dropdown, { type DropdownOption } from "../common/Dropdown";
import LoadingSpinner from "../common/LoadingSpinner";
import { isPackInstalled } from "../../features/aiDeps/packs";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useAppStateStore } from "../../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { isScoutDatabaseReady, samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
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
  const queueByDatabase = useSceneScoutStore((s) => s.queueByDatabase);
  const queueRunState = useSceneScoutStore((s) => s.queueRunState);
  const queueRunScope = useSceneScoutStore((s) => s.queueRunScope);
  const queueActiveDatabase = useSceneScoutStore((s) => s.queueActiveDatabase);
  const queueSession = useSceneScoutStore((s) => s.queueSession);
  const indexing = useSceneScoutStore((s) => s.indexing);
  const settings = useSceneScoutStore((s) => s.settings);
  const tutorialStep = useSceneScoutStore((s) => s.tutorialStep);
  const storeError = useSceneScoutStore((s) => s.error);

  const setQueueActiveTab = useSceneScoutStore((s) => s.setQueueActiveTab);
  const loadQueue = useSceneScoutStore((s) => s.loadQueue);
  const enqueuePaths = useSceneScoutStore((s) => s.enqueuePaths);
  const enqueueLibraryEpisodes = useSceneScoutStore((s) => s.enqueueLibraryEpisodes);
  const removeQueueItems = useSceneScoutStore((s) => s.removeQueueItems);
  const reorderQueue = useSceneScoutStore((s) => s.reorderQueue);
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

  const [defaultDetector, setDefaultDetector] = useState<UiIndexDetector>(() => {
    const saved = settings.lastIndexDetection;
    if (saved === "transnetv2_gpu" || saved === "keyframe_detection" || saved === "single_scene") {
      return saved;
    }
    return aiAvailable ? "transnetv2_gpu" : "keyframe_detection";
  });
  useEffect(() => {
    const saved = settings.lastIndexDetection;
    if (saved === "transnetv2_gpu" || saved === "keyframe_detection" || saved === "single_scene") {
      setDefaultDetector(saved);
    }
  }, [settings.lastIndexDetection]);
  const [forceReprocess, setForceReprocess] = useState(false);
  const [showImportMenu, setShowImportMenu] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [pickedLibrary, setPickedLibrary] = useState<Set<string>>(new Set());
  const libraryAnchorRef = useRef<string | null>(null);
  const importBtnRef = useRef<HTMLButtonElement | null>(null);
  const importMenuRef = useRef<HTMLDivElement | null>(null);
  const libraryBtnRef = useRef<HTMLButtonElement | null>(null);
  const libraryPopoverRef = useRef<HTMLDivElement | null>(null);
  const [importMenuStyle, setImportMenuStyle] = useState<CSSProperties | undefined>(undefined);
  const [libraryPopoverStyle, setLibraryPopoverStyle] = useState<CSSProperties | undefined>(undefined);
  const [confirmClear, setConfirmClear] = useState(false);
  const [localError, setLocalError] = useState("");
  const [skipNote, setSkipNote] = useState("");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    name: string;
    folder: string | null;
    left: number;
    width: number;
    top: number;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const selectionAnchorRef = useRef<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; ids: number[] } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const preDoubleClickRef = useRef<Set<number>>(new Set());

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

  // One picker, one job: which collection the added videos land in.
  // The pending/failed count rides along as the trailing label so the user can
  // see at a glance where work is waiting without a second tab strip.
  const collectionOptions = useMemo<DropdownOption<string>[]>(
    () =>
      readyDatabases.map((db) => {
        const pending = db.queuePendingCount ?? 0;
        const failed = db.queueFailedCount ?? 0;
        const trailing =
          failed > 0
            ? `${pending} pending · ${failed} failed`
            : pending > 0
              ? `${pending} pending`
              : undefined;
        return {
          value: db.path,
          label: labelFor(db.path),
          description: db.path,
          trailingLabel: trailing,
          icon: <FaDatabase size={12} aria-hidden="true" />,
        };
      }),
    [readyDatabases, displayNames, databases]
  );

  const offeredLibrary = useMemo(
    () => (tutorialStep !== null ? makeTutorialLibraryEpisodes() : precutEpisodes(homeEpisodes)),
    [homeEpisodes, tutorialStep]
  );

  // Reset transient UI state when the modal closes; refresh the queue when it opens
  useEffect(() => {
    if (!queueModalOpen) {
      setShowImportMenu(false);
      setShowLibrary(false);
      setConfirmClear(false);
      setLocalError("");
      setSelectedIds(new Set());
      setCtxMenu(null);
      selectionAnchorRef.current = null;
      return;
    }
    if (tutorialStep !== null) {
      setShowImportMenu(true);
      setShowLibrary(true);
      setPickedLibrary(new Set(offeredLibrary.map((e) => e.id)));
    } else if (activeTab) {
      void loadQueue(activeTab);
    }
  }, [queueModalOpen, activeTab, tutorialStep]);

  useEffect(() => {
    setSelectedIds(new Set());
    setCtxMenu(null);
    selectionAnchorRef.current = null;
  }, [activeTab]);

  useEffect(() => {
    if (selectedIds.size === 0) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(".scout-queue-row") ||
        target.closest(".dropdown-menu") ||
        target.closest(".custom-dropdown") ||
        target.closest(".scout-queue-library-popover") ||
        ctxMenuRef.current?.contains(target)
      ) {
        return;
      }
      setSelectedIds(new Set());
      selectionAnchorRef.current = null;
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [selectedIds.size]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current?.contains(e.target as Node)) return;
      setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setCtxMenu(null);
      }
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [ctxMenu]);

  // Position compact Import Videos dropdown under its button, and wider From Library dropdown directly below it
  useLayoutEffect(() => {
    if (!showImportMenu) return;
    const updatePos = () => {
      const btn = importBtnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const pad = 12;
      const menuW = 200;
      const menuLeft = Math.max(pad, Math.min(rect.left, window.innerWidth - menuW - pad));
      const menuTop = rect.bottom + 6;
      setImportMenuStyle({
        position: "fixed",
        top: menuTop,
        left: menuLeft,
        minWidth: menuW,
        zIndex: 10040,
      });

      if (showLibrary) {
        const menuRect = importMenuRef.current?.getBoundingClientRect();
        const modalRect = btn.closest(".scout-queue")?.getBoundingClientRect();
        const popW = modalRect ? Math.min(modalRect.width - 44, 460) : Math.min(460, window.innerWidth - pad * 2);
        const popTop = (menuRect ? menuRect.bottom : menuTop + 110) + 6;
        const maxRight = modalRect ? Math.min(modalRect.right - 16, window.innerWidth - pad) : window.innerWidth - pad;
        const popLeft = Math.max(pad, Math.min(menuLeft, maxRight - popW));
        setLibraryPopoverStyle({
          position: "fixed",
          top: popTop,
          left: popLeft,
          width: popW,
          zIndex: 10041,
        });
      }
    };
    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [showImportMenu, showLibrary]);

  useEffect(() => {
    if (!showImportMenu && !showLibrary) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        importBtnRef.current?.contains(target) ||
        importMenuRef.current?.contains(target) ||
        libraryBtnRef.current?.contains(target) ||
        libraryPopoverRef.current?.contains(target)
      ) {
        return;
      }
      setShowImportMenu(false);
      setShowLibrary(false);
    };
    document.addEventListener("mousedown", onOutside, true);
    return () => document.removeEventListener("mousedown", onOutside, true);
  }, [showImportMenu, showLibrary]);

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

  useEffect(() => {
    if (!skipNote) return;
    const id = window.setTimeout(() => setSkipNote(""), 5000);
    return () => window.clearTimeout(id);
  }, [skipNote]);

  const reportEnqueueOutcome = (res: Awaited<ReturnType<typeof enqueuePaths>>) => {
    if (!res) return;
    const skippedPresent = res.skippedAlreadyIndexed + res.skippedDuplicates;
    if (skippedPresent === 0 && res.skippedUnsupported === 0) {
      setSkipNote("");
      return;
    }
    if (res.added === 0) {
      if (res.skippedAlreadyIndexed > 0 && res.skippedDuplicates === 0) {
        setSkipNote(
          res.skippedAlreadyIndexed === 1
            ? "Already in collection (enable Re-index existing to re-add)"
            : `${res.skippedAlreadyIndexed} already in collection (enable Re-index existing)`
        );
      } else if (res.skippedDuplicates > 0 && res.skippedAlreadyIndexed === 0) {
        setSkipNote(
          res.skippedDuplicates === 1
            ? "Already in queue"
            : `${res.skippedDuplicates} already in queue`
        );
      } else if (skippedPresent > 0) {
        setSkipNote("Already in queue or collection");
      } else {
        setSkipNote(
          `Skipped ${res.skippedUnsupported} unsupported file${res.skippedUnsupported === 1 ? "" : "s"}`
        );
      }
    } else if (skippedPresent > 0) {
      setSkipNote(`Added ${res.added} · ${skippedPresent} already present`);
    }
  };

  const pickFiles = async () => {
    if (!activeTab) return;
    setLocalError("");
    setSkipNote("");
    const selected = await open({
      multiple: true,
      filters: [{ name: "Video", extensions: QUEUE_PICKER_EXTENSIONS }],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? (selected as string[]) : [selected as string];
    if (!paths.length) return;
    const res = await enqueuePaths(activeTab, paths, {
      recursive: false,
      detector: defaultDetector,
      forceReprocess,
    });
    reportEnqueueOutcome(res);
  };

  const pickFolder = async () => {
    if (!activeTab) return;
    setLocalError("");
    setSkipNote("");
    const selected = await open({
      directory: true,
      multiple: true,
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? (selected as string[]) : [selected as string];
    if (!paths.length) return;
    const res = await enqueuePaths(activeTab, paths, {
      recursive,
      detector: defaultDetector,
      forceReprocess,
    });
    reportEnqueueOutcome(res);
  };

  const isIndexedEpisode = (id: string) => {
    const ep = offeredLibrary.find((e) => e.id === id);
    return Boolean(ep) && alreadyIndexed(ep!.videoPath);
  };

  const pickLibraryEpisode = (id: string, shift: boolean) => {
    const anchor = libraryAnchorRef.current;
    libraryAnchorRef.current = id;
    setPickedLibrary((prev) => {
      const next = new Set(prev);
      const from = anchor ? offeredLibrary.findIndex((e) => e.id === anchor) : -1;
      const to = offeredLibrary.findIndex((e) => e.id === id);
      if (shift && from >= 0 && to >= 0) {
        // a shift-range sweeps over indexed episodes too; they stay unpickable
        for (const ep of offeredLibrary.slice(Math.min(from, to), Math.max(from, to) + 1)) {
          if (!isIndexedEpisode(ep.id)) next.add(ep.id);
        }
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
    setSkipNote("");
    const res = await enqueueLibraryEpisodes(activeTab, chosen);
    reportEnqueueOutcome(res);
    setPickedLibrary(new Set());
    if (tutorialStep === null) {
      setShowLibrary(false);
      setShowImportMenu(false);
    }
  };

  const rememberDetectorDefault = async (canon: QueueDetector): Promise<boolean> => {
    const nextUi: UiIndexDetector =
      canon === "transnetv2"
        ? "transnetv2_gpu"
        : canon === "keyframe"
          ? "keyframe_detection"
          : "single_scene";
    if (nextUi === "transnetv2_gpu" && !aiAvailable) {
      if (!mlInstalled) {
        const installed = await useAiDepsStore.getState().ensurePack("ml");
        if (!installed) return false;
      }
      useGeneralSettingsStore.setState({ aiSceneDetectionEnabled: true });
    }
    setDefaultDetector(nextUi);
    updateSettings({ lastIndexDetection: nextUi });
    return true;
  };

  const handleStart = async (scope: "single" | "all", dbOverride?: string | null) => {
    const targetDb = dbOverride ?? activeTab;
    if (!targetDb) return;
    setLocalError("");
    const res = await startQueue(targetDb, scope);
    if (!res.ok && res.message) {
      setLocalError(res.message);
    }
  };

  const displayItems = useMemo(() => {
    if (dragId === null || dragIndex === null) return activeItems;
    const fromIdx = activeItems.findIndex((i) => i.id === dragId);
    if (fromIdx === -1 || fromIdx === dragIndex) return activeItems;
    const next = [...activeItems];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(dragIndex, 0, moved);
    return next;
  }, [activeItems, dragId, dragIndex]);

  const startRowDrag = (itemId: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !activeTab || activeItems.length < 2) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(".scout-queue-row-det") ||
      target.closest(".scout-queue-row-det-wrap") ||
      target.closest(".scout-queue-row-det-lock") ||
      target.closest(".scout-queue-row-btn")
    ) {
      return;
    }
    const rowEl = e.currentTarget;
    const item = activeItems.find((i) => i.id === itemId);
    if (!item) return;

    const startY = e.clientY;
    const rowRect = rowEl.getBoundingClientRect();
    const grabOffsetY = e.clientY - rowRect.top;
    const startIdx = activeItems.findIndex((i) => i.id === itemId);
    const minIdx = Math.max(
      0,
      activeItems.findIndex((i) => i.status !== "processing")
    );
    let currentIdx = startIdx;
    let started = false;

    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientY - startY) < 5) return;
        started = true;
        suppressClickRef.current = true;
        setDragId(itemId);
        setDragIndex(startIdx);
        setDragGhost({
          name: item.name,
          folder: item.sourceFolder ? baseName(item.sourceFolder) : null,
          left: rowRect.left,
          width: rowRect.width,
          top: rowRect.top,
        });
        document.body.classList.add("scout-queue-dragging");
      }

      const container = listRef.current;
      if (!container) return;
      const listRect = container.getBoundingClientRect();
      const clampedTop = Math.max(
        listRect.top - 4,
        Math.min(ev.clientY - grabOffsetY, listRect.bottom - rowRect.height + 4)
      );
      setDragGhost((g) => (g ? { ...g, top: clampedTop } : null));

      const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-queue-row-id]"));
      let nextIdx = rows.length - 1;
      for (let i = 0; i < rows.length; i++) {
        const rect = rows[i].getBoundingClientRect();
        if (ev.clientY < rect.top + rect.height / 2) {
          nextIdx = i;
          break;
        }
      }
      nextIdx = Math.max(minIdx, Math.min(rows.length - 1, nextIdx));
      if (nextIdx !== currentIdx) {
        currentIdx = nextIdx;
        setDragIndex(nextIdx);
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!started) return;
      document.body.classList.remove("scout-queue-dragging");
      setDragId(null);
      setDragIndex(null);
      setDragGhost(null);
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);

      if (!activeTab || currentIdx === startIdx) return;
      const ids = activeItems.map((i) => i.id);
      const fromIdx = ids.indexOf(itemId);
      if (fromIdx === -1) return;
      ids.splice(fromIdx, 1);
      ids.splice(currentIdx, 0, itemId);
      void reorderQueue(activeTab, ids);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleRowClick = (itemId: number, e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(".scout-queue-status-icon") ||
      target.closest(".scout-queue-row-det") ||
      target.closest(".scout-queue-row-det-wrap") ||
      target.closest(".scout-queue-row-det-lock") ||
      target.closest(".scout-queue-row-btn")
    ) {
      return;
    }
    const anchor = selectionAnchorRef.current ?? (selectedIds.size > 0 ? Array.from(selectedIds)[0] : null);

    if (e.shiftKey) {
      if (anchor === null) {
        selectionAnchorRef.current = itemId;
        setSelectedIds(new Set([itemId]));
        return;
      }
      const from = displayItems.findIndex((i) => i.id === anchor);
      const to = displayItems.findIndex((i) => i.id === itemId);
      if (from >= 0 && to >= 0) {
        const lo = Math.min(from, to);
        const hi = Math.max(from, to);
        setSelectedIds(new Set(displayItems.slice(lo, hi + 1).map((i) => i.id)));
        return;
      }
    }

    selectionAnchorRef.current = itemId;
    if (e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(itemId)) next.delete(itemId);
        else next.add(itemId);
        return next;
      });
      return;
    }
    if (e.detail >= 2) {
      const next = new Set(preDoubleClickRef.current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      setSelectedIds(next);
      return;
    }
    preDoubleClickRef.current = new Set(selectedIds);
    setSelectedIds((prev) => (prev.size === 1 && prev.has(itemId) ? new Set() : new Set([itemId])));
  };

  const handleRowContextMenu = (itemId: number, e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const ids = selectedIds.has(itemId) ? Array.from(selectedIds) : [itemId];
    if (!selectedIds.has(itemId)) {
      setSelectedIds(new Set([itemId]));
      selectionAnchorRef.current = itemId;
    }
    const pad = 8;
    const menuW = 176;
    const menuH = 44;
    const x = Math.min(e.clientX, window.innerWidth - menuW - pad);
    const y = Math.min(e.clientY, window.innerHeight - menuH - pad);
    setCtxMenu({ x, y, ids });
  };

  const handleDeleteSelected = async () => {
    if (!activeTab || !ctxMenu) return;
    const targetSet = new Set(ctxMenu.ids);
    const removable = activeItems
      .filter((i) => targetSet.has(i.id) && i.status !== "processing")
      .map((i) => i.id);
    setCtxMenu(null);
    if (!removable.length) return;
    await removeQueueItems(activeTab, removable);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of removable) next.delete(id);
      return next;
    });
  };

  const isActiveRun = queueRunState === "running" || queueRunState === "pausing";
  const isViewingActiveDb =
    isActiveRun && !!activeTab && !!queueActiveDatabase && samePath(activeTab, queueActiveDatabase);
  const isViewingPausedDb =
    queueRunState === "paused" &&
    !!activeTab &&
    (!queueActiveDatabase || samePath(activeTab, queueActiveDatabase));
  const fallbackUi = (defaultDetector ?? (aiAvailable ? "transnetv2_gpu" : "keyframe_detection")) as UiIndexDetector;
  const errorBanner = localError || storeError;

  const rowDetectorOptions: DropdownOption<QueueDetector>[] = [
    { value: "transnetv2", label: "AI Detection" },
    { value: "keyframe", label: "Keyframe" },
    { value: "single_scene", label: "Skip detection" },
  ];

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
          <div className="scout-queue-title-block">
            <div className="scout-queue-title-wrap">
              <QueueAddIcon size={20} className="scout-queue-title-icon" aria-hidden="true" />
              <h2 className="scout-queue-title">{t("queue.title")}</h2>
            </div>
            <p className="scout-queue-subtitle">{t("queue.subtitle")}</p>
          </div>
          {skipNote && (
            <p className="scout-queue-skip-note" role="status" aria-live="polite">
              {skipNote}
            </p>
          )}
        </div>

        {!activeTab ? (
          <div className="scout-queue-empty">{t("queue.noCollection")}</div>
        ) : (
          <>
            {/* Selected collection + Import Videos dropdown + options on one row */}
            <div className="scout-queue-setup" data-scout-tour="add-episodes-sources">
              <div className="scout-queue-target">
                <span className="scout-queue-target-label">{t("queue.addTarget")}</span>
                <Dropdown
                  className="scout-queue-target-dropdown"
                  options={collectionOptions}
                  value={activeTab}
                  onChange={(path) => void setQueueActiveTab(path)}
                  showTriggerDescription={false}
                />
                <button
                  ref={importBtnRef}
                  type="button"
                  className={`scout-queue-link scout-queue-import-btn${showImportMenu ? " is-open" : ""}`}
                  aria-expanded={showImportMenu}
                  onClick={() => {
                    setShowImportMenu((prev) => {
                      const next = !prev;
                      if (!next) setShowLibrary(false);
                      return next;
                    });
                  }}
                >
                  <span>Import Videos</span>
                  <FaChevronDown size={10} aria-hidden="true" />
                </button>
                <div className="scout-queue-target-checks">
                  <label className="scout-queue-check">
                    <span className="custom-checkbox">
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={recursive}
                        onChange={(e) => updateSettings({ queueRecursive: e.target.checked })}
                      />
                      <span className="checkmark" />
                    </span>
                    <span>{t("queue.recursive")}</span>
                  </label>
                  <label className="scout-queue-check">
                    <span className="custom-checkbox">
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={forceReprocess}
                        onChange={(e) => setForceReprocess(e.target.checked)}
                      />
                      <span className="checkmark" />
                    </span>
                    <span>{t("queue.reindexExisting")}</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Import Videos Menu (with expandable From Library sub-dropdown directly below) */}
            {showImportMenu &&
              createPortal(
                <div ref={importMenuRef} className="scout-queue-import-menu" style={importMenuStyle}>
                  <button
                    type="button"
                    className="scout-queue-import-item"
                    onClick={() => {
                      setShowImportMenu(false);
                      setShowLibrary(false);
                      void pickFiles();
                    }}
                  >
                    <span className="scout-queue-import-label">
                      <FaFolderOpen size={13} aria-hidden="true" />
                      <span>{t("queue.addFiles")}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="scout-queue-import-item"
                    onClick={() => {
                      setShowImportMenu(false);
                      setShowLibrary(false);
                      void pickFolder();
                    }}
                  >
                    <span className="scout-queue-import-label">
                      <FaFolderOpen size={13} aria-hidden="true" />
                      <span>{t("queue.addFolder")}</span>
                    </span>
                  </button>
                  {offeredLibrary.length > 0 && (
                    <button
                      ref={libraryBtnRef}
                      type="button"
                      className={`scout-queue-import-item${showLibrary ? " is-open" : ""}`}
                      aria-expanded={showLibrary}
                      onClick={() => setShowLibrary((v) => !v)}
                    >
                      <span>{t("queue.fromLibrary", { count: offeredLibrary.length })}</span>
                      <FaChevronDown
                        size={9}
                        aria-hidden="true"
                        style={{
                          transform: showLibrary ? "rotate(180deg)" : undefined,
                          transition: "transform 0.14s ease",
                        }}
                      />
                    </button>
                  )}
                </div>,
                document.body
              )}

            {/* Second wider From Library dropdown directly below Import Videos menu */}
            {showImportMenu &&
              showLibrary &&
              offeredLibrary.length > 0 &&
              createPortal(
                <div
                  ref={libraryPopoverRef}
                  className="scout-queue-library-popover"
                  style={libraryPopoverStyle}
                >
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
                      const isIndexed = alreadyIndexed(episode.videoPath);
                      const sceneCount = episodeSceneRanges(episode).length;
                      return (
                        <Tooltip
                          key={episode.id}
                          content={isIndexed ? t("queue.alreadyInCollection") : null}
                          side="right"
                        >
                          <button
                            type="button"
                            role="option"
                            aria-selected={isPicked}
                            aria-disabled={isIndexed || undefined}
                            className={`scout-add-row${isPicked ? " is-picked" : ""}${isIndexed ? " is-indexed" : ""}`}
                            onClick={(e) => {
                              // already in the collection: nothing to add, so the row is inert
                              if (isIndexed) return;
                              pickLibraryEpisode(episode.id, e.shiftKey);
                            }}
                            onMouseDown={(e) => {
                              if (e.shiftKey) e.preventDefault();
                            }}
                            title={isIndexed ? undefined : episode.videoPath}
                          >
                            <span className="scout-add-check" aria-hidden="true">
                              {isPicked && <FaCheck />}
                            </span>
                            <span className="scout-add-name">{episode.displayName}</span>
                            <span className="scout-add-meta">
                              {isIndexed ? "in collection · " : ""}
                              {sceneCount} {sceneCount === 1 ? "scene" : "scenes"}
                            </span>
                          </button>
                        </Tooltip>
                      );
                    })}
                  </div>
                </div>,
                document.body
              )}

            {errorBanner && <p className="events-error scout-queue-error">{errorBanner}</p>}

            {/* Queue Items List */}
            <div ref={listRef} className="scout-queue-list">
              {displayItems.length === 0 ? (
                <div className="scout-queue-empty">{t("queue.empty")}</div>
              ) : (
                displayItems.map((item) => {
                  const isProc = item.status === "processing";
                  const isFailed = item.status === "failed";
                  const isDragSlot = dragId === item.id;
                  const isSelected = selectedIds.has(item.id);
                  const isFromLibrary = offeredLibrary.some((e) => samePath(e.videoPath, item.path));
                  const effectiveUiDet = toUiDetector(item.detector, fallbackUi);
                  const canonDet =
                    effectiveUiDet === "transnetv2_gpu"
                      ? "transnetv2"
                      : effectiveUiDet === "keyframe_detection"
                        ? "keyframe"
                        : "single_scene";
                  const rowDetDropdown = (
                    <Dropdown
                      portal
                      className={`scout-queue-row-det${isFromLibrary ? " is-locked" : ""}`}
                      disabled={isProc || isFromLibrary}
                      options={rowDetectorOptions}
                      value={isFromLibrary ? "single_scene" : canonDet}
                      onChange={async (next) => {
                        const ok = await rememberDetectorDefault(next);
                        if (!ok) return;
                        const bulkIds =
                          isSelected && selectedIds.size > 1
                            ? activeItems
                                .filter(
                                  (i) =>
                                    selectedIds.has(i.id) &&
                                    i.status !== "processing" &&
                                    !offeredLibrary.some((e) => samePath(e.videoPath, i.path))
                                )
                                .map((i) => i.id)
                            : [item.id];
                        void updateQueueDetector(activeTab, bulkIds.length ? bulkIds : [item.id], next);
                      }}
                      showTriggerDescription={false}
                    />
                  );
                  return (
                    <div
                      key={item.id}
                      data-queue-row-id={item.id}
                      data-queue-row-proc={isProc ? "true" : "false"}
                      className={`scout-queue-row is-${item.status}${isSelected ? " is-selected" : ""}${isDragSlot ? " is-drag-slot" : ""}`}
                      onPointerDown={!isProc ? (e) => startRowDrag(item.id, e) : undefined}
                      onClick={(e) => handleRowClick(item.id, e)}
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault();
                      }}
                      onContextMenu={(e) => handleRowContextMenu(item.id, e)}
                    >
                      <span
                        className={`scout-queue-status-icon is-${item.status}${!isProc && activeItems.length > 1 ? " is-draggable" : ""}`}
                        title={
                          isProc
                            ? t("queue.status.processing")
                            : isFailed
                              ? t("queue.status.failed")
                              : "Drag to reorder"
                        }
                        aria-label={
                          isProc
                            ? t("queue.status.processing")
                            : isFailed
                              ? t("queue.status.failed")
                              : "Drag to reorder"
                        }
                      >
                        {isProc ? (
                          <LoadingSpinner label={t("queue.status.processing")} />
                        ) : isFailed ? (
                          <span className="scout-queue-fail-mark" aria-hidden="true">!</span>
                        ) : (
                          <FaBars size={12} className="scout-queue-drag-handle" aria-hidden="true" />
                        )}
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
                      <div
                        className="scout-queue-row-det-wrap"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        {isFromLibrary ? (
                          <Tooltip content={t("queue.librarySkipTooltip")}>
                            <span className="scout-queue-row-det-lock">{rowDetDropdown}</span>
                          </Tooltip>
                        ) : (
                          rowDetDropdown
                        )}
                      </div>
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

            {/* Right-click context menu for queue rows */}
            {ctxMenu && (
              <ContextMenu
                id="scene-scout-queue"
                x={ctxMenu.x}
                y={ctxMenu.y}
                onClose={() => setCtxMenu(null)}
                className="scout-queue-ctx-menu"
              >
                {(() => {
                  const targetSet = new Set(ctxMenu.ids);
                  const removableCount = activeItems.filter(
                    (i) => targetSet.has(i.id) && i.status !== "processing"
                  ).length;
                  return (
                    <button
                      type="button"
                      role="menuitem"
                      className="episode-context-menu-item danger"
                      disabled={removableCount === 0}
                      onClick={() => void handleDeleteSelected()}
                    >
                      <FaTrashAlt size={11} aria-hidden="true" />
                      <span>
                        {removableCount > 1
                          ? `Remove ${removableCount} items from queue`
                          : "Remove from queue"}
                      </span>
                    </button>
                  );
                })()}
              </ContextMenu>
            )}

            {/* Floating Ghost Row while dragging */}
            {dragGhost &&
              createPortal(
                <div
                  className="scout-queue-drag-ghost"
                  style={{
                    left: dragGhost.left,
                    top: dragGhost.top,
                    width: dragGhost.width,
                  }}
                >
                  <FaBars size={12} className="scout-queue-drag-handle" aria-hidden="true" />
                  <span className="scout-queue-row-name">{dragGhost.name}</span>
                  {dragGhost.folder && (
                    <span className="scout-queue-folder-chip">{dragGhost.folder}</span>
                  )}
                </div>,
                document.body
              )}

            {/* Always-visible Progress & Stats Strip at the bottom (scoped to viewed collection) */}
            <div className="scout-queue-monitor">
              <div className="scout-queue-monitor-top">
                <span className="scout-queue-monitor-file" title={isViewingActiveDb ? (indexing?.video ?? undefined) : undefined}>
                  {isViewingActiveDb
                    ? batchCurrentFile || (indexing?.video ? baseName(indexing.video) : t("queue.state.running"))
                    : isViewingPausedDb
                      ? t("queue.pausedBanner")
                      : activePending > 0
                        ? "Ready"
                        : "Idle"}
                </span>
                <span className="scout-queue-monitor-stage">
                  {isViewingActiveDb ? appProgressMsg || indexing?.stage || "" : ""}
                </span>
              </div>
              <div className="progress-bar scout-queue-monitor-bar">
                <div
                  className="progress-fill"
                  style={{ width: `${isViewingActiveDb ? Math.max(0, Math.min(100, appProgress)) : 0}%` }}
                />
              </div>
              <div className="scout-queue-stats">
                <span>
                  {t("queue.stats.processed")}: <strong>{isViewingActiveDb ? queueSession.completedCount : 0}</strong>
                </span>
                <span>
                  {t("queue.stats.remaining")}: <strong>{activePending}</strong>
                </span>
                <span>
                  {t("queue.stats.failed")}: <strong>{isViewingActiveDb ? queueSession.failedCount : activeFailed}</strong>
                </span>
                <span>
                  {t("queue.stats.elapsed")}: <strong>{formatDurationMs(isViewingActiveDb ? elapsedMs : 0)}</strong>
                </span>
                <span>
                  {t("queue.stats.eta")}: <strong>{formatDurationMs(isViewingActiveDb ? etaMs : null)}</strong>
                </span>
              </div>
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
                {confirmClear && (activePending > 0 || activeFailed > 0) ? (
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
                    disabled={activePending === 0 && activeFailed === 0}
                    onClick={() => setConfirmClear(true)}
                  >
                    <FaTrashAlt size={11} aria-hidden="true" />
                    <span>{t("queue.clearQueue")}</span>
                  </button>
                )}
              </div>

              <div className="scout-queue-footer-right">
                {queueRunState === "running" ? (
                  <>
                    <button type="button" className="scout-queue-footer-btn" onClick={() => void pauseQueue()}>
                      <FaPause size={11} aria-hidden="true" />
                      <span>{t("queue.pause")}</span>
                    </button>
                    <button type="button" className="scout-queue-footer-btn is-danger" onClick={() => void stopQueue()}>
                      <FaBan size={11} aria-hidden="true" />
                      <span>{t("queue.stop")}</span>
                    </button>
                  </>
                ) : queueRunState === "pausing" || queueRunState === "paused" ? (
                  <>
                    <button
                      type="button"
                      className="scout-queue-footer-btn"
                      onClick={() => {
                        if (queueRunState === "pausing") {
                          cancelPause();
                        } else {
                          void handleStart(queueRunScope, queueActiveDatabase || activeTab);
                        }
                      }}
                    >
                      <FaPlay size={11} aria-hidden="true" />
                      <span>{t("queue.resume")}</span>
                    </button>
                    <button type="button" className="scout-queue-footer-btn is-danger" onClick={() => void stopQueue()}>
                      <FaBan size={11} aria-hidden="true" />
                      <span>{t("queue.stopNow")}</span>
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
                      <span>{t("queue.startQueue")}</span>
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
