/** the clips grid: layout, selection, and the props each lazyclip tile gets */
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import {
  FaFilm,
  FaImage,
  FaListOl,
  FaObjectGroup,
  FaObjectUngroup,
  FaSearch,
  FaTrash,
  FaWrench,
} from "react-icons/fa";
import { LazyClip } from "./LazyClip.tsx"
import { SelectionActionBar } from "./SelectionActionBar.tsx";
import ContextMenu from "../common/ContextMenu";
import { useStaggeredMountQueue } from "./staggeredMountQueue.ts";
import useViewportAwareProxyQueue from "./proxyQueue.ts";
import useViewportAwareWebpQueue from "./webpQueue.ts";
import { useGridWindow } from "./useGridWindow.ts";
import { buildWebpJob } from "./useWebpPreview.ts";
import { clampWebpEnd, webpFpsForRange } from "./webpQueueUtils.ts";
import { useAppStateStore } from "../../stores/appStore.ts";
import { useUIStateStore } from "../../stores/UIStore.ts";
import { useGeneralSettingsStore } from "../../stores/settingsStore.ts";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore.ts";
import { clipExportSpecs, singleClipBaseName } from "../../features/export/clipSpecs.ts";
import { deliverExportedFiles } from "../../features/export/deliverExports.ts";
import { normalizeSelectedGpuBackend, type ExportOptionsPayload } from "../../features/export/exportOptions.ts";
import { remuxAudioModeForSource, remuxContainerForSource, type ExportSourceStreams } from "../../features/export/remuxPolicy.ts";
import { useScenepacksStore } from "../../stores/scenepackStore.ts";
import { useContextMenuStore } from "../../stores/contextMenuStore.ts";
import {
  clipSkipKind,
  ensureEpisodeSkipRanges,
  useSkipFilterStore,
} from "../../features/clips/skipRanges.ts";
import { useMergeModeStore } from "../../stores/mergeModeStore.ts";
import {
  flattenLeafClips,
  isMergedClip,
  mergeClipsInList,
  syncEpisodeClips,
  unmergeClipInList,
} from "../../features/clips/mergeClips.ts";
import { useScenePreviewStore } from "../../stores/scenePreviewStore.ts";
import { useSceneScoutStore } from "../../stores/sceneScoutStore.ts";
import { useCharacterStore } from "../../stores/characterStore.ts";
import { scopeKeyForEpisodeIds } from "../../types/characters.ts";
import { mediaSrc } from "../../utils/mediaSrc.ts";
import { removeClipsFromScenepack } from "../../utils/scenepackStorage.ts";
import type { ClipItem } from "../../types/domain.ts";
import { canFindFlowFrom, flowSourceForClip } from "../../features/sceneScout/motion.ts";
import { libraryClipFor } from "../../features/sceneScout/library.ts";
import { openEpisodeById } from "../../hooks/useEpisodePanelState.ts";
import { openTools } from "../../stores/toolsStore.ts";
import { noteGridScroll } from "./gridScroll.ts";
import type { ExportContainer } from "../../features/export/profileTypes.ts";
import { useIntroStore } from "../../features/intro/introStore.ts";
import { needsReencodeProfile } from "../../features/export/clipSpecs.ts";
import { claimProcess } from "../../features/processes/singleProcess.ts";
import { showNotice } from "../../features/notice/notice.ts";
import { errorMessage } from "../../features/export/exportOptions.ts";
import { formatUserError } from "../../utils/errorHandling.ts";

const EXPORT_CANCELED = "Export canceled.";

const SCROLL_SAVE_DELAY_MS = 250;
const SCROLL_RESTORE_MAX_FRAMES = 120;
// how long after the splash has gone the launch reveal starts
const INTRO_REVEAL_DELAY_MS = 500;

// background jobs leave the clips usable so playback and browsing keep working
const BACKGROUND_OPERATIONS = new Set(["export", "scout_add", "scout_open", "vocals"]);
const loadingReplacesGrid = (s: { loading: boolean; activeOperation: string | null }) =>
  s.loading && !BACKGROUND_OPERATIONS.has(s.activeOperation ?? "");

export default function ClipsContainer({ cols, active = true }: { cols?: number; active?: boolean }) {
  const { t } = useTranslation("library");
  const rawClips = useAppStateStore((state) => state.clips);
  const hideSkipRanges = useSkipFilterStore((state) => state.hideSkipRanges);
  const gridBusy = useAppStateStore(loadingReplacesGrid);
  const scoutFlowMode = useSceneScoutStore((state) => state.mode === "flow");
  const isScoutSearching = useSceneScoutStore((state) =>
    state.mode === "flow" ? state.flowSearching : state.searching
  );
  const scoutLastQuery = useSceneScoutStore((state) => state.lastQuery);
  const scoutLastQueryImage = useSceneScoutStore((state) => state.lastQueryImage);
  const scoutHasFlowClip = useSceneScoutStore((state) => state.flowFrom !== null);
  const importToken = useAppStateStore((state) => state.importToken);
  const setFocusedClip = useAppStateStore((state) => state.setFocusedClip);
  const setFocusedClipId = useAppStateStore((state) => state.setFocusedClipId);
  const setSelectedClips = useAppStateStore((state) => state.setSelectedClips);
  const setLoading = useAppStateStore((state) => state.setLoading);

  // right-click menu for scenepack clips; targets resolve at open time so label and action agree
  const [clipMenu, setClipMenu] = useState<{
    x: number;
    y: number;
    targets: ClipItem[];
    /** flow: the one-item menu where no scenepack picker opens (scene scout, or scenepacks off) */
    kind: "scenepack" | "flow";
  } | null>(null);

  const defaultCols = useUIStateStore((state) => state.cols);
  const activePage = useUIStateStore((state) => state.activePage);
  const clipsOwnerPage = useAppStateStore((state) => state.clipsOwnerPage);
  // home stays mounted behind display:none while other pages are active; gate hidden work on its own page
  // and wait until the shared appStore clips/importToken actually belong to this page (prevents 1-frame foreign commits)
  const ownerPageRef = useRef(activePage);
  const ownsGridData = clipsOwnerPage === ownerPageRef.current;
  const pageVisible = activePage === ownerPageRef.current && ownsGridData;
  const effectiveActive = active && pageVisible;
  const activeImportTokenRef = useRef(ownsGridData ? importToken : "");
  if (pageVisible) {
    activeImportTokenRef.current = importToken;
  }
  const gridImportToken = activeImportTokenRef.current;
  const activeClipsRef = useRef<ClipItem[]>(ownsGridData ? rawClips : []);
  if (ownsGridData) {
    activeClipsRef.current = rawClips;
  }
  const pageRawClips = ownsGridData ? rawClips : activeClipsRef.current;
  // one field, not the whole settings store, so a settings change doesn't re-render the grid
  const episodesPath = useGeneralSettingsStore((state) => state.episodesPath);
  const openedEpisodeId = useEpisodePanelRuntimeStore((state) => state.openedEpisodeId);
  const openedEpisode = useEpisodePanelRuntimeStore((state) =>
    state.openedEpisodeId ? state.episodes.find((ep) => ep.id === state.openedEpisodeId) ?? null : null
  );
  const skipRanges = activePage === "home" ? openedEpisode?.skipRanges : undefined;

  useEffect(() => {
    if (activePage !== "home" || !openedEpisode) return;
    if (openedEpisode.skipRanges !== undefined) return;
    void ensureEpisodeSkipRanges(openedEpisode.id, openedEpisode.videoPath);
  }, [activePage, openedEpisode]);

  const clips = useMemo(() => {
    if (!hideSkipRanges || !skipRanges || skipRanges.length === 0) return pageRawClips;
    return pageRawClips.filter((c) => clipSkipKind(c, skipRanges) === null);
  }, [pageRawClips, hideSkipRanges, skipRanges]);
  // just the opened episode's import method
  const openedImportMethod = useEpisodePanelRuntimeStore(
    (state) => state.episodes.find((e) => e.id === state.openedEpisodeId)?.importMethod
  );

  // cached character recognition clusters for the currently opened Library episode
  const characterRecognitionEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  const openedScopeKey = openedEpisodeId ? scopeKeyForEpisodeIds([openedEpisodeId]) : "";
  const episodeCharacterResult = useCharacterStore((s) =>
    openedScopeKey ? s.resultsByScope[openedScopeKey] ?? null : null
  );
  const episodeCharactersChecked = useCharacterStore((s) =>
    openedScopeKey ? Boolean(s.checkedScopes[openedScopeKey]) : true
  );
  const activeCharacterFilterId = useCharacterStore((s) =>
    openedEpisodeId ? s.activeCharacterFilterByEpisode[openedEpisodeId] ?? null : null
  );
  const setEpisodeCharacterFilter = useCharacterStore((s) => s.setEpisodeCharacterFilter);

  useEffect(() => {
    if (!characterRecognitionEnabled || activePage !== "home" || !openedEpisodeId || episodeCharactersChecked) return;
    void useCharacterStore.getState().loadCharactersForEpisodes([openedEpisodeId]);
  }, [characterRecognitionEnabled, activePage, openedEpisodeId, episodeCharactersChecked]);

  const episodeCharacters = useMemo(() => {
    if (!characterRecognitionEnabled || activePage !== "home" || !openedEpisodeId || !episodeCharacterResult) return [];
    return [...episodeCharacterResult.characters].sort(
      (a, b) => b.sceneCount - a.sceneCount || b.totalDurationSec - a.totalDurationSec
    );
  }, [characterRecognitionEnabled, activePage, openedEpisodeId, episodeCharacterResult]);

  const displayedClips = useMemo(() => {
    if (!characterRecognitionEnabled || activePage !== "home" || !openedEpisodeId || !activeCharacterFilterId) return clips;
    const activeChar = episodeCharacters.find((c) => c.id === activeCharacterFilterId);
    if (!activeChar) return clips;
    const clipIds = new Set(activeChar.scenes.map((sc) => sc.clipId));
    return clips.filter((clip) => {
      if (clipIds.has(clip.id)) return true;
      if (clip.startSec !== undefined && clip.endSec !== undefined) {
        return activeChar.scenes.some(
          (sc) =>
            sc.episodeId === openedEpisodeId &&
            Math.abs(sc.startSec - clip.startSec!) < 0.25 &&
            Math.abs(sc.endSec - clip.endSec!) < 0.25
        );
      }
      return false;
    });
  }, [activePage, openedEpisodeId, activeCharacterFilterId, episodeCharacters, clips]);

  const activeCols = cols ?? defaultCols;

  // another menu claimed the slot, so this one is stale
  const activeContextMenu = useContextMenuStore((s) => s.activeMenu);
  useEffect(() => {
    if (activeContextMenu !== "scenepack-clip" && activeContextMenu !== "clip-flow") setClipMenu(null);
  }, [activeContextMenu]);

  const sceneScoutEnabled = useGeneralSettingsStore((s) => s.sceneScoutEnabled);

  const handleClipContextMenu = useCallback(
    (event: React.MouseEvent, clip: ClipItem) => {
      if (activePage !== "scenepacks") {
        const selected = useAppStateStore.getState().selectedClips;
        const inSelection = selected.has(clip.id);
        const targets =
          activePage === "home" && inSelection
            ? useAppStateStore.getState().clips.filter((c) => selected.has(c.id))
            : [clip];
        const hasShowInEpisode =
          activePage === "sceneScout" && libraryClipFor(clip.src, clip.startSec ?? 0) !== null;
        const hasHomeMergeActions = activePage === "home";
        // the menu has find clips that flow, show in episode (scene scout), merge/unmerge (home), and open in tools
        if (
          !hasHomeMergeActions &&
          !canFindFlowFrom(clip, activePage, sceneScoutEnabled) &&
          !flowSourceForClip(clip) &&
          !hasShowInEpisode
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        useContextMenuStore.getState().openContextMenu("clip-flow");
        setClipMenu({ x: event.clientX, y: event.clientY, targets, kind: "flow" });
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const selected = useAppStateStore.getState().selectedClips;
      const inSelection = selected.has(clip.id);
      const targets = inSelection
        ? useAppStateStore.getState().clips.filter((c) => selected.has(c.id))
        : [clip];

      if (!inSelection) setSelectedClips(new Set([clip.id]));

      useContextMenuStore.getState().openContextMenu("scenepack-clip");
      setClipMenu({ x: event.clientX, y: event.clientY, targets, kind: "scenepack" });
    },
    [activePage, sceneScoutEnabled, setSelectedClips],
  );

  // one clip only: tools takes a single input, never a batch
  const openInToolsItem = (targets: ClipItem[]) => {
    const clip = targets.length === 1 ? targets[0] : null;
    const found = clip ? flowSourceForClip(clip) : null;
    if (!clip || !found) return null;
    // a cut clip is named after its episode and scene, so two scenes of one episode never share a result name
    const episodeStem = found.label.replace(/\.[^.]+$/, "");
    const source =
      found.startMs === undefined && typeof clip.sceneIndex === "number"
        ? { ...found, label: `${episodeStem}_scene${clip.sceneIndex + 1}` }
        : found;
    return (
      <button
        className="episode-context-menu-item"
        onClick={() => {
          setClipMenu(null);
          openTools(source);
        }}
      >
        <FaWrench aria-hidden="true" />
        {t("clip.openInTools")}
      </button>
    );
  };

  const handleDeleteFromScenepack = useCallback(async () => {
    const menu = clipMenu;
    setClipMenu(null);
    if (!menu) return;

    const scenepackId = useScenepacksStore.getState().openedScenepackId;
    if (!scenepackId) return;

    // sceneindex is the clip's position in the pack, which is what the store removes by
    await removeClipsFromScenepack(
      scenepackId,
      menu.targets.map((c) => ({ index: c.sceneIndex ?? 0, clipPath: c.clipPath })),
    );

    setSelectedClips(new Set());
    setFocusedClip(null);
    setFocusedClipId(null);
  }, [clipMenu, setSelectedClips, setFocusedClip, setFocusedClipId]);

  // any click or right-click elsewhere dismisses the menu, like the episode panel's
  useEffect(() => {
    if (!clipMenu) return;
    const close = () => setClipMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [clipMenu]);

  const episodeVideoPreview = useMemo(() => {
    // pack clips are always materialized videos, whatever their source episode used
    if (ownerPageRef.current === "scenepacks") return true;

    // scout results play a bounded range of the source video
    if (ownerPageRef.current === "sceneScout") return true;

    return (
      openedImportMethod === "video_files" ||
      (openedImportMethod === undefined && clips.some((c) => Boolean(c.clipPath)))
    );
  }, [openedImportMethod, clips]);

  // proxy queue: manages HEVC/H.264 proxy generation and prioritization
  const { requestProxySequential, reportProxyDemand } = useViewportAwareProxyQueue();
  // webp queue: generates scene previews using viewport/hover priority
  const { reportWebpDemand, downgradeWebpDemand, primeFromDiskCache, stopWebpQueue, resetWebpQueue } = useViewportAwareWebpQueue({
    episodeCacheId: openedEpisodeId,
    customPath: episodesPath,
  });
  // staggered mount queue: mounts videos one at a time in grid preview
  const { reportStaggerDemand } = useStaggeredMountQueue();

  const gridColumns =
    gridBusy && clips.length === 0
      ? activeCols
      : Math.max(1, Math.min(activeCols, clips.length || activeCols));

  // the grid (not each tile) is capped and centered, so tiles fill their columns edge to edge
  const gridMaxWidth = gridColumns <= 1
    ? "920px"
    : `${gridColumns * 640 + (gridColumns - 1) * 15}px`;

  const handleDownloadSingleClip = useCallback(async (clip: (typeof clips)[number]) => {
    let exportStarted = false;
    try {
      // read at call time so this callback passed to every tile stays stable
      const settings = useGeneralSettingsStore.getState();
      const activeProfile = settings.exportProfiles.find(
        (candidate) => candidate.id === settings.activeExportProfileId
      ) ?? settings.exportProfiles[0];
      if (!activeProfile) return;
      let format: ExportContainer = activeProfile.container ?? "mp4";
      const fileName = singleClipBaseName(clip);
      const srcs = clipExportSpecs(clip);
      if (srcs.length === 0) return;
      if (needsReencodeProfile(flattenLeafClips(clip), activeProfile, srcs.length > 1)) {
        await showNotice(t("jobs:export.mixedCutsTitle"), t("jobs:export.mixedCutsMsg"));
        return;
      }
      const sourcePath = srcs[0]?.input;
      let source: ExportSourceStreams = { videoCodec: null, audioCodecs: [] };
      if (activeProfile.workflow === "video_remux" && sourcePath) {
        try {
          const probed = await invoke<ExportSourceStreams>("probe_export_source_streams", { videoPath: sourcePath });
          if (probed) source = probed;
        } catch (error) {
          console.warn("Could not inspect remux source streams", error);
        }
        format = remuxContainerForSource(sourcePath, source.videoCodec);
      }
      const defaultPath = `${fileName}.${format}`;

      const savePath = await save({
        defaultPath,
        filters: [{ name: t("clip.videoFilter"), extensions: [format] }],
      });

      if (!savePath) return;
      if (!(await claimProcess("export"))) return;
      exportStarted = true;

      useAppStateStore.setState({ exportMerges: srcs.length > 1, activeOperation: "export" });
      setLoading(true);

      const gpuBackend = normalizeSelectedGpuBackend(activeProfile.gpuBackend);
      const exportOptions: ExportOptionsPayload = {
        profileId: activeProfile.id,
        workflow: activeProfile.workflow,
        editorTarget: activeProfile.editorTarget,
        codec: activeProfile.codec,
        audioMode: activeProfile.workflow === "video_remux"
          ? remuxAudioModeForSource(activeProfile.audioMode, format, source.audioCodecs)
          : activeProfile.container === "mov" && activeProfile.audioMode === "flac"
            ? "alac"
            : activeProfile.audioMode === "none"
              ? "copy"
              : activeProfile.audioMode,
        hardwareMode: activeProfile.hardwareMode,
        ...(gpuBackend ? { gpuBackend } : {}),
        parallelExports: activeProfile.parallelExports,
      };

      const exportedFiles = await invoke<string[]>("export_clips", {
        clips: srcs,
        savePath,
        mergeEnabled: srcs.length > 1,
        exportOptions,
        audioTrack: settings.previewAudioStreamIndex,
        audioLanguage: settings.previewAudioLanguage,
      });

      await deliverExportedFiles(exportedFiles);
    } catch (err) {
      if (errorMessage(err) === EXPORT_CANCELED) {
        console.info("Export canceled by the user");
      } else {
        console.error("Single clip download failed:", err);
        const userMessage = formatUserError(
          "Export could not complete",
          err,
          "Check Console for details, or verify source file access and output folder permissions."
        );
        void showNotice(t("jobs:export.failedTitle"), userMessage);
      }
    } finally {
      if (exportStarted) {
        setLoading(false);
        useAppStateStore.getState().setActiveOperation(null);
      }
    }
  }, [setLoading, t]);

  // exit merge order mode whenever the user switches episode or page
  useEffect(() => {
    useMergeModeStore.getState().exit();
  }, [openedEpisodeId, activePage]);

  const openedScenepackId = useScenepacksStore((s) => s.openedScenepackId);
  const selectionAnchorIdRef = useRef<string | null>(null);
  const selectedCount = useAppStateStore((s) => s.selectedClips.size);
  const prevSelectedCountRef = useRef(selectedCount);

  useEffect(() => {
    selectionAnchorIdRef.current = null;
  }, [activePage, openedEpisodeId, openedScenepackId]);

  useEffect(() => {
    if (prevSelectedCountRef.current > 0 && selectedCount === 0) {
      selectionAnchorIdRef.current = null;
    }
    prevSelectedCountRef.current = selectedCount;
  }, [selectedCount]);

  const extendSelectionRange = useCallback(
    (targetId: string, targetIndex: number) => {
      const anchorId = selectionAnchorIdRef.current ?? useAppStateStore.getState().focusedClipId;
      const anchorIndex = anchorId ? displayedClips.findIndex((c) => c.id === anchorId) : -1;
      const startIndex = anchorIndex !== -1 ? anchorIndex : targetIndex;
      const [start, end] = [startIndex, targetIndex].sort((a, b) => a - b);
      const rangeIds = displayedClips.slice(start, end + 1).map((c) => c.id);
      if (anchorIndex === -1) {
        selectionAnchorIdRef.current = targetId;
      }

      startTransition(() => {
        setSelectedClips((prev) => {
          const next = new Set(prev);
          const allInRangeSelected = rangeIds.length > 0 && rangeIds.every((id) => prev.has(id));
          if (allInRangeSelected) {
            for (const id of rangeIds) next.delete(id);
          } else {
            for (const id of rangeIds) next.add(id);
          }
          return next;
        });
      });
    },
    [displayedClips, setSelectedClips]
  );

  const handleClipClick = useCallback(
    (clipId: string, clipSrc: string, index: number, e: React.MouseEvent<HTMLDivElement>) => {
      if (activePage === "home" && useMergeModeStore.getState().active) {
        useMergeModeStore.getState().toggleClip(clipId);
        return;
      }

      const isCtrlOrCmd = e.ctrlKey || e.metaKey;
      const isShift = e.shiftKey;

      if (isShift) {
        extendSelectionRange(clipId, index);
        return;
      }

      if (isCtrlOrCmd) {
        selectionAnchorIdRef.current = clipId;
        startTransition(() => {
          setSelectedClips((prev) => {
            const next = new Set(prev);
            next.has(clipId) ? next.delete(clipId) : next.add(clipId);
            return next;
          });
        });
        return;
      }

      // single left-click: focus this clip and anchor future shift-selection here without clearing selection
      selectionAnchorIdRef.current = clipId;
      setFocusedClip(clipSrc);
      setFocusedClipId(clipId);
    },
    [activePage, extendSelectionRange, setFocusedClip, setFocusedClipId, setSelectedClips]
  );

  const handleToggleSelection = useCallback(
    (clipId: string, e: React.MouseEvent) => {
      e.stopPropagation(); // Don't trigger focus click
      if (activePage === "home" && useMergeModeStore.getState().active) {
        useMergeModeStore.getState().toggleClip(clipId);
        return;
      }
      if (e.shiftKey) {
        const idx = displayedClips.findIndex((c) => c.id === clipId);
        if (idx !== -1) {
          extendSelectionRange(clipId, idx);
          return;
        }
      }
      selectionAnchorIdRef.current = clipId;
      startTransition(() => {
        setSelectedClips((prev) => {
          const next = new Set(prev);
          next.has(clipId) ? next.delete(clipId) : next.add(clipId);
          return next;
        });
      });
    },
    [activePage, displayedClips, extendSelectionRange, setSelectedClips]
  );

  // handles double-click on a clip tile (toggle export selection, checkmark only)
  const handleClipDoubleClick = useCallback(
    (clipId: string, _clipSrc: string, _index: number, _e: React.MouseEvent<HTMLDivElement>) => {
      selectionAnchorIdRef.current = clipId;
      startTransition(() => {
        setSelectedClips((prev) => {
          const next = new Set(prev);
          next.has(clipId) ? next.delete(clipId) : next.add(clipId);
          return next;
        });
      });
    },
    [setSelectedClips]
  );


  // ref for the main container (for scroll-to-top on import)
  const containerRef = useRef<HTMLElement>(null);
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);

  // only the rows near the viewport are mounted; the rest is grid padding
  const gridWindow = useGridWindow({
    scrollRef: containerRef,
    gridEl,
    itemCount: displayedClips.length,
    columns: gridColumns,
    enabled: pageVisible,
  });
  const visibleClips = useMemo(
    () =>
      displayedClips
        .slice(gridWindow.start, gridWindow.end)
        .map((clip, offset) => ({ clip, index: gridWindow.start + offset })),
    [displayedClips, gridWindow.start, gridWindow.end]
  );

  // the grid stays mounted on other pages, but display:none can drop its scroll offset, so it is restored
  const lastScrollTopRef = useRef(0);
  const restoringScrollRef = useRef(false);
  const scrollSaveTimerRef = useRef<number | null>(null);

  // debounced, since the store writes to localstorage
  const rememberEpisodeScroll = useCallback((top: number) => {
    const ui = useUIStateStore.getState();
    const episodeId = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
    if (ui.activePage !== "home" || !episodeId) return;
    if (scrollSaveTimerRef.current !== null) window.clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = window.setTimeout(() => {
      scrollSaveTimerRef.current = null;
      const live = new Set(useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.id));
      const next = Object.fromEntries(
        Object.entries(useUIStateStore.getState().episodeScrollTops).filter(([id]) => id !== episodeId && live.has(id))
      );
      if (top > 0 && live.has(episodeId)) next[episodeId] = top;
      useUIStateStore.getState().setEpisodeScrollTops(next);
    }, SCROLL_SAVE_DELAY_MS);
  }, []);

  useEffect(() => () => {
    if (scrollSaveTimerRef.current !== null) window.clearTimeout(scrollSaveTimerRef.current);
  }, []);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onScroll = () => {
      noteGridScroll();
      // the open's fade-in would animate every row scrolled into view on top of mounting it
      setTilesAppearing(false);
      // skeletons replace the grid while loading and clamp scrolltop, so ignore those events
      if (loadingReplacesGrid(useAppStateStore.getState())) return;
      // switching episodes clamps the offset on the way, which must not overwrite where it was left
      if (restoringScrollRef.current) return;
      lastScrollTopRef.current = el.scrollTop;
      rememberEpisodeScroll(el.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // the wheel lands before the scroll event, and the browser can re-hover a tile in between
    el.addEventListener("wheel", noteGridScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", noteGridScroll);
    };
  }, [rememberEpisodeScroll]);
  useLayoutEffect(() => {
    if (!pageVisible || ownerPageRef.current !== "home") return;
    const el = containerRef.current;
    if (!el) return;
    const target = lastScrollTopRef.current;
    if (target > 0 && Math.abs(el.scrollTop - target) > 1) {
      el.scrollTop = target;
    }
  }, [pageVisible]);

  // keep the scroll position across non-import loading toggles
  const savedScrollRef = useRef<number | null>(null);
  const prevLoadingRef = useRef(gridBusy);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      prevLoadingRef.current = gridBusy;
      return;
    }
    if (gridBusy && !prevLoadingRef.current) {
      // loading just started; el.scrollTop is already clamped by the skeletons, use the last real position
      savedScrollRef.current = lastScrollTopRef.current;
    } else if (!gridBusy && prevLoadingRef.current && savedScrollRef.current !== null) {
      // loading finished, restore scroll once the grid and its window padding have re-rendered
      const target = savedScrollRef.current;
      savedScrollRef.current = null;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        containerRef.current?.scrollTo({ top: target });
      }));
    }
    prevLoadingRef.current = gridBusy;
  }, [gridBusy]);

  const lastActiveTokenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pageVisible) return;
    if (lastActiveTokenRef.current === importToken) return;
    lastActiveTokenRef.current = importToken;
    // new import - discard any pending scroll restore and go to the top
    savedScrollRef.current = null;
    lastScrollTopRef.current = 0;
    containerRef.current?.scrollTo({ top: 0 });
    resetWebpQueue();
    // every fresh episode view starts with preview all off
    useUIStateStore.getState().setGridPreview(false);
  }, [pageVisible, importToken, resetWebpQueue]);

  const pendingEpisodeJump = useUIStateStore((s) => s.pendingEpisodeJump);

  // an episode reopens where it was left; the grid needs a few frames to reach its full height first
  const lastRestoredScrollKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pageVisible) return;
    const ui = useUIStateStore.getState();
    if (ui.activePage !== "home" || !openedEpisodeId) return;
    const restoreKey = `${openedEpisodeId}::${importToken}`;
    if (lastRestoredScrollKeyRef.current === restoreKey) return;
    lastRestoredScrollKeyRef.current = restoreKey;
    if (ui.pendingEpisodeJump && ui.pendingEpisodeJump.episodeId === openedEpisodeId) return;
    const target = ui.episodeScrollTops[openedEpisodeId] ?? 0;
    if (target <= 0) return;

    lastScrollTopRef.current = target;
    restoringScrollRef.current = true;
    let frames = 0;
    let frame = 0;
    const attempt = () => {
      const el = containerRef.current;
      const roomy = el && el.scrollHeight - el.clientHeight >= target;
      if (el && !loadingReplacesGrid(useAppStateStore.getState()) && (roomy || frames >= SCROLL_RESTORE_MAX_FRAMES)) {
        el.scrollTop = target;
        lastScrollTopRef.current = el.scrollTop;
        restoringScrollRef.current = false;
        return;
      }
      if (frames >= SCROLL_RESTORE_MAX_FRAMES) {
        restoringScrollRef.current = false;
        return;
      }
      frames += 1;
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(frame);
      restoringScrollRef.current = false;
    };
  }, [pageVisible, importToken, openedEpisodeId]);

  // "show in episode" jump: wait until the target episode's grid renders, then scroll to that clip's row
  useEffect(() => {
    if (!effectiveActive || activePage !== "home" || !pendingEpisodeJump || pendingEpisodeJump.episodeId !== openedEpisodeId) {
      return;
    }
    const targetIndex = displayedClips.findIndex((c) => c.id === pendingEpisodeJump.clipId);
    if (targetIndex === -1) {
      // clear a blocking character or skip filter so the requested scene becomes visible
      if (activeCharacterFilterId && clips.some((c) => c.id === pendingEpisodeJump.clipId)) {
        setEpisodeCharacterFilter(openedEpisodeId, null);
        return;
      }
      const episodeLoaded =
        openedEpisode !== null &&
        (rawClips === openedEpisode.clips ||
          (rawClips.length > 0 && rawClips[0].id.startsWith(openedEpisodeId)));
      if (episodeLoaded && hideSkipRanges && rawClips.some((c) => c.id === pendingEpisodeJump.clipId)) {
        useSkipFilterStore.setState({ hideSkipRanges: false });
        return;
      }
      if (episodeLoaded) {
        useUIStateStore.getState().setPendingEpisodeJump(null);
      }
      return;
    }

    restoringScrollRef.current = true;
    let frames = 0;
    let frame = 0;
    const attempt = () => {
      const scroller = containerRef.current;
      const firstTile = gridEl?.firstElementChild as HTMLElement | null;
      if (scroller && gridEl && firstTile) {
        const styles = getComputedStyle(gridEl);
        const gap = parseFloat(styles.rowGap) || 0;
        const tileHeight = firstTile.getBoundingClientRect().height;
        if (tileHeight > 0) {
          const rowPitch = tileHeight + gap;
          const gridTop = gridEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
          const targetRow = Math.floor(targetIndex / Math.max(1, gridColumns));
          const top = Math.max(0, Math.round(gridTop + targetRow * rowPitch - scroller.clientHeight * 0.28));
          scroller.scrollTop = top;
          lastScrollTopRef.current = scroller.scrollTop;
          restoringScrollRef.current = false;
          useUIStateStore.getState().setPendingEpisodeJump(null);
          return;
        }
      }
      if (frames >= SCROLL_RESTORE_MAX_FRAMES) {
        restoringScrollRef.current = false;
        useUIStateStore.getState().setPendingEpisodeJump(null);
        return;
      }
      frames += 1;
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(frame);
      restoringScrollRef.current = false;
    };
  }, [
    effectiveActive,
    activePage,
    pendingEpisodeJump,
    openedEpisodeId,
    openedEpisode,
    rawClips,
    clips,
    displayedClips,
    activeCharacterFilterId,
    setEpisodeCharacterFilter,
    hideSkipRanges,
    gridEl,
    gridColumns,
  ]);

  // stop local offscreen webp encodes whenever this grid hides without wiping shared stores for the active page
  const prevPageVisibleRef = useRef(pageVisible);
  useEffect(() => {
    if (prevPageVisibleRef.current && !pageVisible) {
      stopWebpQueue();
    }
    prevPageVisibleRef.current = pageVisible;
  }, [pageVisible, stopWebpQueue]);

  // the open episode was deleted or closed: its webp previews stop with it
  useEffect(() => {
    if (ownerPageRef.current !== "home" || openedEpisodeId) return;
    if (pageVisible) resetWebpQueue();
    else stopWebpQueue();
  }, [pageVisible, openedEpisodeId, resetWebpQueue, stopWebpQueue]);

  // registers every clip, not just mounted tiles, so the loading total is the episode's
  useEffect(() => {
    if (!effectiveActive || episodeVideoPreview) return;
    // read, don't subscribe; clips with a preview are skipped so the total doesn't shrink as you scroll
    const resolved = useScenePreviewStore.getState().animatedByClipId;
    for (let index = 0; index < clips.length; index++) {
      const clip = clips[index];
      if (resolved[clip.id]) continue;
      const job = buildWebpJob(clip, clip.episodeId ?? openedEpisodeId ?? null);
      if (!job) continue;
      reportWebpDemand(clip.id, { isVisible: false, order: index, priority: false, job });
    }
  }, [effectiveActive, clips, episodeVideoPreview, openedEpisodeId, reportWebpDemand, gridImportToken]);

  // on launch the tiles wait hidden under the splash, then fade in a little slower once it has gone
  const splashDone = useIntroStore((s) => s.splashDone);
  const [introHold, setIntroHold] = useState(() => !useIntroStore.getState().splashDone);
  const [slowAppear, setSlowAppear] = useState(false);

  // tiles fade in when an episode opens
  const [tilesAppearing, setTilesAppearing] = useState(() => !introHold);

  useEffect(() => {
    if (introHold) {
      if (!splashDone) return;
      // the class goes on as the hold lifts, so the animation starts then and not under the splash
      const reveal = window.setTimeout(() => {
        setIntroHold(false);
        setSlowAppear(true);
        setTilesAppearing(true);
      }, INTRO_REVEAL_DELAY_MS);
      return () => window.clearTimeout(reveal);
    }
    setTilesAppearing(true);
    const timeout = window.setTimeout(() => {
      setTilesAppearing(false);
      setSlowAppear(false);
    }, slowAppear ? 2200 : 1400);
    return () => window.clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridImportToken, splashDone, introHold]);

  // diagonal stagger from the top-left tile, capped so huge grids finish promptly; the launch reveal is slower
  const appearDelayFor = useCallback(
    (index: number) => {
      if (!tilesAppearing) return null;
      const row = Math.floor(index / gridColumns);
      const col = index % gridColumns;
      return slowAppear ? Math.min((row + col) * 60, 900) : Math.min((row + col) * 40, 600);
    },
    [tilesAppearing, slowAppear, gridColumns]
  );

  // wait until this page is visible before priming disk webp previews
  useEffect(() => {
    if (!effectiveActive) return;
    // pack clips come from many episodes, so each job carries its own cache id
    if (activePage === "scenepacks") {
      if (clips.length === 0) return;

      const jobs = clips
        .map((clip) => {
          if (clip.clipPath) return null; // video-mode clips don't use WebP queue

          const sourcePath = clip.originalPath || clip.src;
          const { start, end } = clampWebpEnd(clip.startSec, clip.endSec);

          if (!sourcePath) return null;
          return {
            clipId: clip.id,
            sourcePath,
            start,
            end,
            fps: webpFpsForRange(start, end),
            episodeCacheId: clip.episodeId ?? null,
          };
        })
        .filter((job): job is NonNullable<typeof job> => Boolean(job));

      void primeFromDiskCache(jobs);
      return;
    }

    // only webp-preview episodes use the webp cache
    if (episodeVideoPreview) {
      return;
    }

    if (!openedEpisodeId || clips.length === 0) return;

    // ids lead with the episode id, so a mismatch means clips still belong to the previous episode
    if (!clips[0].id.startsWith(openedEpisodeId)) return;

    const jobs = clips
      .map((clip) => {
        if (clip.clipPath) return null; // video-mode clips don't use WebP queue

        const sourcePath = clip.originalPath || clip.src;
        const { start, end } = clampWebpEnd(clip.startSec, clip.endSec);

        if (!sourcePath) return null;
        return {
          clipId: clip.id,
          sourcePath,
          start,
          end,
          fps: webpFpsForRange(start, end),
        };
      })
      .filter((job): job is NonNullable<typeof job> => Boolean(job));

    void primeFromDiskCache(jobs);
  }, [effectiveActive, clips, episodeVideoPreview, openedEpisodeId, primeFromDiskCache, activePage]);

  // ctrl + wheel to adjust the grid column count
  const setStoreCols = useUIStateStore((state) => state.setCols);
  const colsOverridden = cols !== undefined;
  const wheelAccumRef = useRef(0);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || colsOverridden) return;

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();

      wheelAccumRef.current += e.deltaY;
      const threshold = 40;
      if (Math.abs(wheelAccumRef.current) < threshold) return;

      const direction = wheelAccumRef.current > 0 ? 1 : -1;
      wheelAccumRef.current = 0;

      setStoreCols((prev) => {
        const next = prev + direction;
        return Math.max(1, Math.min(12, next));
      });
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [colsOverridden, setStoreCols]);

  const showLoadingState = gridBusy || (activePage === "sceneScout" && isScoutSearching);
  const showEmptySkeletons = showLoadingState && clips.length === 0;
  const dimExistingClips = showLoadingState && clips.length > 0;

  return (
    <main className="clips-container" ref={containerRef}>
      {showEmptySkeletons ? (
        <div
          className="clips-grid"
          style={{
            gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`,
            ["--grid-max-width" as any]: gridMaxWidth,
          }}
        >
          {Array.from({ length: Math.max(1, gridColumns) }).map((_, i) => (
            <div key={i} className="clip-skeleton" />
          ))}
        </div>
      ) : clips.length === 0 ? (
        <div className="empty-grid-wrapper">
          <p id="empty-grid">
            {activePage === "scenepacks"
              ? <>{t("emptyGrid.noScenepack.title")}<br/>{t("emptyGrid.noScenepack.hint")}</>
              : activePage === "sceneScout" && scoutFlowMode
              ? (
                scoutHasFlowClip ? (
                  <>{t("emptyGrid.flowNoScenes.title")}<br/>{t("emptyGrid.flowNoScenes.hint")}</>
                ) : (
                  <>{t("emptyGrid.flowNoClip.title")}<br/>{t("emptyGrid.flowNoClip.hint")}</>
                )
              )
              : activePage === "sceneScout"
              ? (
                scoutLastQuery || scoutLastQueryImage ? (
                  <>{t("emptyGrid.searchNoMatch.title")}<br/>{t("emptyGrid.searchNoMatch.hint")}</>
                ) : (
                  <>{t("emptyGrid.searchIdle.title")}<br/>{t("emptyGrid.searchIdle.hint")}</>
                )
              )
              : <>{t("emptyGrid.noVideo.title")}<br/>{t("emptyGrid.noVideo.hint")}</>}
          </p>
        </div>
      ) : (
        <>
          {activePage === "home" && openedEpisodeId && episodeCharacters.length > 0 && (
            <div className="char-filter-strip" role="tablist" aria-label="Filter by character">
              <button
                type="button"
                role="tab"
                aria-selected={activeCharacterFilterId === null}
                className={`char-filter-pill is-reset${activeCharacterFilterId === null ? " is-active" : ""}`}
                onClick={() => setEpisodeCharacterFilter(openedEpisodeId, null)}
              >
                All <span className="char-filter-pill-count">{clips.length}</span>
              </button>
              {episodeCharacters.map((char) => {
                const isActive = activeCharacterFilterId === char.id;
                return (
                  <button
                    key={char.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`char-filter-pill${isActive ? " is-active" : ""}`}
                    onClick={() =>
                      setEpisodeCharacterFilter(openedEpisodeId, isActive ? null : char.id)
                    }
                  >
                    {char.thumbnailPath && (
                      <img
                        className="char-filter-pill-avatar"
                        src={mediaSrc(char.thumbnailPath)}
                        alt=""
                        loading="lazy"
                      />
                    )}
                    <span>{char.name}</span>
                    <span className="char-filter-pill-count">{char.sceneCount}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div
            key={gridImportToken}
            className={`clips-grid${introHold ? " clips-grid-intro-hold" : ""}${dimExistingClips ? " is-loading-dim" : ""}`}
            ref={setGridEl}
            style={{
              gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))`,
              ["--grid-max-width" as any]: gridMaxWidth,
              ...(slowAppear ? { ["--appear-duration" as any]: "0.6s" } : {}),
              paddingTop: gridWindow.padTop ? `calc(15px + ${gridWindow.padTop}px)` : undefined,
              paddingBottom: gridWindow.padBottom ? `calc(15px + ${gridWindow.padBottom}px)` : undefined,
            }}
          >
            {pageVisible &&
              visibleClips.map(({ clip, index }) => (
                <LazyClip
                  key={clip.id}
                  clip={clip}
                  index={index}
                  videoPreviewMode={episodeVideoPreview}
                  requestProxySequential={requestProxySequential}
                  reportProxyDemand={reportProxyDemand}
                  reportWebpDemand={reportWebpDemand}
                  downgradeWebpDemand={downgradeWebpDemand}
                  reportStaggerDemand={reportStaggerDemand}
                  onClipClick={handleClipClick}
                  onClipDoubleClick={handleClipDoubleClick}
                  onToggleSelection={handleToggleSelection}
                  onDownloadClip={handleDownloadSingleClip}
                  onClipContextMenu={handleClipContextMenu}
                  appearDelayMs={appearDelayFor(index)}
                  active={effectiveActive}
                />
              ))}
          </div>

          <SelectionActionBar />

          {clipMenu && (
            <ContextMenu
              id={clipMenu.kind === "flow" ? "clip-flow" : "scenepack-clip"}
              x={clipMenu.x}
              y={clipMenu.y}
              onClose={() => setClipMenu(null)}
            >
              {clipMenu.kind === "flow" ? (
                <>
                {activePage === "sceneScout" && (() => {
                  const target = clipMenu.targets[0];
                  const match = target ? libraryClipFor(target.src, target.startSec ?? 0) : null;
                  if (!match) return null;
                  return (
                    <button
                      className="episode-context-menu-item"
                      onClick={() => {
                        setClipMenu(null);
                        openEpisodeById(match.episode.id, { showHome: true, focusClipId: match.clip.id });
                      }}
                    >
                      <FaFilm aria-hidden="true" />
                      {t("release202:showInEpisode")}
                    </button>
                  );
                })()}
                {canFindFlowFrom(clipMenu.targets[0], activePage, sceneScoutEnabled) && (
                  <button
                    className="episode-context-menu-item"
                    onClick={() => {
                      const source = flowSourceForClip(clipMenu.targets[0]);
                      setClipMenu(null);
                      if (source) void useSceneScoutStore.getState().startFlowSearch(source, { pick: true });
                    }}
                  >
                    <FaSearch aria-hidden="true" />
                    {t("picker.findMatching")}
                  </button>
                )}
                {openInToolsItem(clipMenu.targets)}
                {activePage === "home" && clipMenu.targets.length >= 2 && (
                  <button
                    className="episode-context-menu-item"
                    onClick={() => {
                      const ids = clipMenu.targets.map((c) => c.id);
                      setClipMenu(null);
                      const res = mergeClipsInList(useAppStateStore.getState().clips, ids);
                      if (!res) return;
                      syncEpisodeClips(openedEpisodeId, res.nextClips);
                      setSelectedClips(new Set());
                      selectionAnchorIdRef.current = res.unified.id;
                      setFocusedClip(res.unified.src);
                      setFocusedClipId(res.unified.id);
                      useMergeModeStore.getState().setJustMergedId(res.unified.id);
                      window.setTimeout(() => {
                        if (useMergeModeStore.getState().justMergedId === res.unified.id) {
                          useMergeModeStore.getState().setJustMergedId(null);
                        }
                      }, 450);
                    }}
                  >
                    <FaObjectGroup aria-hidden="true" />
                    Merge {clipMenu.targets.length} clips
                  </button>
                )}
                {activePage === "home" && (
                  <button
                    className="episode-context-menu-item"
                    onClick={() => {
                      const initial = clipMenu.targets.map((c) => c.id);
                      setClipMenu(null);
                      setSelectedClips(new Set());
                      useMergeModeStore.getState().enter(initial);
                    }}
                  >
                    <FaListOl aria-hidden="true" />
                    Merge clips in order…
                  </button>
                )}
                {activePage === "home" &&
                  clipMenu.targets.length === 1 &&
                  isMergedClip(clipMenu.targets[0]) && (
                    <button
                      className="episode-context-menu-item"
                      onClick={() => {
                        const targetId = clipMenu.targets[0].id;
                        setClipMenu(null);
                        const res = unmergeClipInList(useAppStateStore.getState().clips, targetId);
                        if (!res) return;
                        syncEpisodeClips(openedEpisodeId, res.nextClips);
                        setSelectedClips(new Set());
                        const first = res.restored[0];
                        if (first) {
                          selectionAnchorIdRef.current = first.id;
                          setFocusedClip(first.src);
                          setFocusedClipId(first.id);
                        }
                      }}
                    >
                      <FaObjectUngroup aria-hidden="true" />
                      Unmerge clip
                    </button>
                  )}
                </>
              ) : (
              <>
              {openInToolsItem(clipMenu.targets)}
              {clipMenu.targets.length === 1 && clipMenu.targets[0].thumbnail && (
                <button
                  className="episode-context-menu-item"
                  onClick={() => {
                    const packId = useScenepacksStore.getState().openedScenepackId;
                    const thumbnail = clipMenu.targets[0].thumbnail;
                    if (packId && thumbnail) {
                      useScenepacksStore.getState().setScenepackThumbnail(packId, thumbnail);
                    }
                    setClipMenu(null);
                  }}
                >
                  <FaImage aria-hidden="true" />
                  {t("picker.setThumbnail")}
                </button>
              )}

              <button
                className="episode-context-menu-item danger"
                onClick={() => void handleDeleteFromScenepack()}
              >
                <FaTrash aria-hidden="true" />
                {t("clip.deleteClips", { count: clipMenu.targets.length })}
              </button>
              </>
              )}
            </ContextMenu>
          )}
        </>
      )}
    </main>
  );
}
