import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  FaCheck,
  FaChevronDown,
  FaCog,
  FaDownload,
  FaExternalLinkAlt,
  FaImage,
  FaLayerGroup,
  FaMagic,
  FaObjectGroup,
  FaPen,
  FaPlay,
  FaRedo,
  FaTags,
  FaTimes,
} from "react-icons/fa";

import { useEscapeToClose } from "../common/useEscapeToClose";
import { isPackInstalled } from "../../features/aiDeps/packs";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useCharacterStore } from "../../stores/characterStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { useScenepacksStore } from "../../stores/scenepackStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { useUIStateStore } from "../../stores/UIStore";
import type { ClipItem, EpisodeEntry } from "../../types/domain";
import {
  DEFAULT_CHARACTER_CLIP_FILTERS,
  filterCharacterScenes,
  formatCharacterDuration,
  scopeKeyForEpisodeIds,
  type CharacterClipFilters,
  type CharacterCluster,
  type CharacterEmbedder,
  type CharacterNameSuggestion,
  type CharacterScanMode,
  type CharacterScanResult,
  type CharacterSceneItem,
} from "../../types/characters";
import { mediaSrc } from "../../utils/mediaSrc";
import { addClipsToScenepack } from "../../utils/scenepackAdd";

/** Solid-filled NetsuIcon-style character recognition icon */
export function CharacterScanIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
    >
      <path d="M12 3a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Zm0 10.5c-4.14 0-7.5 2.46-7.5 5.5 0 .83.67 1.5 1.5 1.5h12c.83 0 1.5-.67 1.5-1.5 0-3.04-3.36-5.5-7.5-5.5Zm7.25-9.75a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5H20V9a.75.75 0 0 1-1.5 0V7.5H17a.75.75 0 0 1 0-1.5h1.5V4.5a.75.75 0 0 1 .75-.75Z" />
    </svg>
  );
}

function sceneToClipItem(
  scene: CharacterSceneItem,
  index: number,
  episodesById: Map<string, EpisodeEntry>
): ClipItem {
  const ep = episodesById.get(scene.episodeId);
  const existing =
    ep?.clips.find((c) => c.id === scene.clipId) ??
    (scene.clipPath ? ep?.clips.find((c) => c.clipPath === scene.clipPath) : undefined) ??
    ep?.clips.find(
      (c) =>
        c.startSec !== undefined &&
        c.endSec !== undefined &&
        Math.abs(c.startSec - scene.startSec) < 0.05 &&
        Math.abs(c.endSec - scene.endSec) < 0.05
    );
  if (existing) {
    return existing;
  }
  return {
    id: scene.clipId,
    src: scene.clipPath || scene.sourcePath,
    originalPath: scene.sourcePath,
    clipPath: scene.clipPath || undefined,
    thumbnail: scene.thumbPath || "",
    startSec: scene.startSec,
    endSec: scene.endSec,
    episodeId: scene.episodeId,
    sceneIndex: index,
  };
}

function formatStageLabel(stage: string | undefined): string {
  if (!stage) return "Scanning";
  return stage.replace(/_/g, " ");
}

export default function CharacterBuildModal() {
  const open = useCharacterStore((s) => s.modalOpen);
  const initialEpisodeIds = useCharacterStore((s) => s.modalInitialEpisodeIds);
  const closeModal = useCharacterStore((s) => s.closeModal);
  const setResultForScope = useCharacterStore((s) => s.setResultForScope);
  const loadCharactersForEpisodes = useCharacterStore((s) => s.loadCharactersForEpisodes);

  const scanning = useCharacterStore((s) => s.scanning);
  const scanEpisodeIds = useCharacterStore((s) => s.scanEpisodeIds);
  const scanMode = useCharacterStore((s) => s.scanMode);
  const scanEmbedder = useCharacterStore((s) => s.scanEmbedder);
  const scanProgress = useCharacterStore((s) => s.scanProgress);
  const scanPreviews = useCharacterStore((s) => s.scanPreviews);
  const scanError = useCharacterStore((s) => s.scanError);
  const lastCompletedScanScopeKey = useCharacterStore((s) => s.lastCompletedScanScopeKey);
  const resultsByScope = useCharacterStore((s) => s.resultsByScope);
  const startScan = useCharacterStore((s) => s.startScan);
  const cancelScan = useCharacterStore((s) => s.cancelScan);
  const clearScanError = useCharacterStore((s) => s.clearScanError);
  const clearLastCompletedScan = useCharacterStore((s) => s.clearLastCompletedScan);

  const episodes = useEpisodePanelRuntimeStore((s) => s.episodes);
  const openedEpisodeId = useEpisodePanelRuntimeStore((s) => s.openedEpisodeId);
  const aiStatus = useAiDepsStore((s) => s.status);

  const [step, setStep] = useState<1 | 2>(1);
  const [selectedEpIds, setSelectedEpIds] = useState<string[]>([]);
  const [mode, setMode] = useState<CharacterScanMode>("fast");
  const [embedder, setEmbedder] = useState<CharacterEmbedder>("ccip");
  const [skipOpEd, setSkipOpEd] = useState<boolean>(true);

  // Cached scan check for currently selected episodes
  const [cachedResult, setCachedResult] = useState<CharacterScanResult | null>(null);
  const [checkingCache, setCheckingCache] = useState(false);

  // Local non-scan error (merge/rename/suggest)
  const [localError, setLocalError] = useState<string | null>(null);

  // Step 2: Review Cast state
  const [result, setResult] = useState<CharacterScanResult | null>(null);
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);
  const [filters, setFilters] = useState<CharacterClipFilters>(DEFAULT_CHARACTER_CLIP_FILTERS);
  // Pointer-based drag-to-merge state (avoids WKWebView HTML5 drag interception)
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const suppressCardClickRef = useRef(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Inline rename state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // Cast name suggestions (AniList + 1-click Auto-Name)
  const [animeTitle, setAnimeTitle] = useState("");
  const [anilistOpen, setAnilistOpen] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [autoNaming, setAutoNaming] = useState(false);
  const [suggestionsByCharId, setSuggestionsByCharId] = useState<
    Record<string, CharacterNameSuggestion>
  >({});

  // Created scenepack feedback (characterId -> packId)
  const [createdPackByCharId, setCreatedPackByCharId] = useState<Record<string, string>>({});

  // Custom chosen Scenepack cover per character: undefined = default portrait, null = auto 2x2 collage, string = chosen image path
  const [selectedCoverByCharId, setSelectedCoverByCharId] = useState<Record<string, string | null>>({});
  const [coverPickerCharId, setCoverPickerCharId] = useState<string | null>(null);

  // Refresh AI deps status when modal opens
  useEffect(() => {
    if (!open) return;
    void useAiDepsStore.getState().refresh();
  }, [open]);

  const wasOpenRef = useRef(false);
  const autoOpenCacheRef = useRef(false);

  // Initialize modal state ONLY when transitioning closed -> open
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    const validIds = new Set(episodes.map((e) => e.id));

    // If a scan is actively running in the background, resume viewing it
    if (scanning) {
      setStep(1);
      setSelectedEpIds(scanEpisodeIds.filter((id) => validIds.has(id)));
      setMode(scanMode);
      setEmbedder(scanEmbedder);
      setLocalError(null);
      return;
    }

    // If a background scan just completed, open straight to Review Cast
    if (lastCompletedScanScopeKey && resultsByScope[lastCompletedScanScopeKey]) {
      const completed = resultsByScope[lastCompletedScanScopeKey];
      setSelectedEpIds(scanEpisodeIds.filter((id) => validIds.has(id)));
      setResult(completed);
      setCachedResult(completed);
      setSelectedCharIds([]);
      setEditingId(null);
      setSuggestionsByCharId({});
      setCreatedPackByCharId({});
      setFilters(DEFAULT_CHARACTER_CLIP_FILTERS);
      setLocalError(null);
      setStep(2);
      clearLastCompletedScan();
      return;
    }

    const preselected = initialEpisodeIds.filter((id) => validIds.has(id));
    const fallback =
      preselected.length > 0
        ? preselected
        : openedEpisodeId && validIds.has(openedEpisodeId)
          ? [openedEpisodeId]
          : [];

    autoOpenCacheRef.current = true;
    setStep(1);
    setSelectedEpIds(fallback);
    setLocalError(null);
    setResult(null);
    setSelectedCharIds([]);
    setEditingId(null);
    setSuggestionsByCharId({});
    setCreatedPackByCharId({});
    setFilters(DEFAULT_CHARACTER_CLIP_FILTERS);
  }, [
    open,
    initialEpisodeIds,
    episodes,
    openedEpisodeId,
    scanning,
    scanEpisodeIds,
    scanMode,
    scanEmbedder,
    lastCompletedScanScopeKey,
    resultsByScope,
    clearLastCompletedScan,
  ]);

  // Probe cached DB whenever selected episodes change in Step 1
  const currentScopeKey = useMemo(
    () => scopeKeyForEpisodeIds(selectedEpIds),
    [selectedEpIds]
  );

  useEffect(() => {
    if (!open || step !== 1 || scanning || selectedEpIds.length === 0) {
      if (!scanning) {
        setCachedResult(null);
        setCheckingCache(false);
      }
      return;
    }
    let cancelled = false;
    setCheckingCache(true);
    void loadCharactersForEpisodes(selectedEpIds).then((cached) => {
      if (cancelled) return;
      const validCached = cached && cached.characters.length > 0 ? cached : null;
      setCachedResult(validCached);
      setCheckingCache(false);
      if (validCached && autoOpenCacheRef.current) {
        autoOpenCacheRef.current = false;
        setResult(validCached);
        setSelectedCharIds([]);
        setSuggestionsByCharId({});
        setCreatedPackByCharId({});
        setStep(2);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, step, scanning, selectedEpIds, loadCharactersForEpisodes]);

  // Focus inline rename input when opened
  useEffect(() => {
    if (editingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingId]);

  const handleClose = useCallback(() => {
    closeModal();
  }, [closeModal]);

  useEscapeToClose(() => {
    if (!open) return;
    if (editingId) {
      setEditingId(null);
      return;
    }
    handleClose();
  });

  const episodesById = useMemo(
    () => new Map(episodes.map((ep) => [ep.id, ep])),
    [episodes]
  );

  const selectedEpisodes = useMemo(
    () =>
      selectedEpIds
        .map((id) => episodesById.get(id))
        .filter((ep): ep is EpisodeEntry => Boolean(ep)),
    [selectedEpIds, episodesById]
  );

  const sortedCharacters = useMemo(() => {
    if (!result) return [];
    return [...result.characters].sort(
      (a, b) =>
        b.sceneCount - a.sceneCount ||
        b.totalDurationSec - a.totalDurationSec
    );
  }, [result]);

  const managed = aiStatus?.managed ?? true;
  const packInstalled = !managed || isPackInstalled(aiStatus, "characters");

  const toggleEpisode = (id: string) => {
    setSelectedEpIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectAllEpisodes = () => setSelectedEpIds(episodes.map((e) => e.id));
  const clearEpisodeSelection = () => setSelectedEpIds([]);

  const handleStartScan = async () => {
    if (selectedEpisodes.length === 0 || scanning) return;
    setLocalError(null);
    clearScanError();

    if (!packInstalled) {
      const ok = await useAiDepsStore.getState().ensurePack("characters");
      if (!ok) return;
    }

    setStep(1);
    const scanResult = await startScan(selectedEpisodes, mode, embedder, skipOpEd);
    if (scanResult && useCharacterStore.getState().modalOpen) {
      setCachedResult(scanResult);
      setResult(scanResult);
      setSelectedCharIds([]);
      setSuggestionsByCharId({});
      setCreatedPackByCharId({});
      setStep(2);
      clearLastCompletedScan();
    }
  };

  const toggleCharSelect = (id: string) => {
    setSelectedCharIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]
    );
  };

  const applyUpdatedResult = useCallback(
    (updated: CharacterScanResult) => {
      setResult(updated);
      setCachedResult(updated);
      if (currentScopeKey) {
        setResultForScope(currentScopeKey, updated);
      }
    },
    [currentScopeKey, setResultForScope]
  );

  const handleMerge = async (targetId: string, sourceIds: string[]) => {
    if (!result || sourceIds.length === 0 || busyAction) return;
    setBusyAction("merge");
    setLocalError(null);
    try {
      const updated = await invoke<CharacterScanResult>("merge_characters", {
        dbPath: result.dbPath,
        targetId,
        sourceIds,
      });
      applyUpdatedResult(updated);
      setSelectedCharIds([]);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleMergeSelected = () => {
    if (selectedCharIds.length < 2) return;
    const [targetId, ...sourceIds] = selectedCharIds;
    void handleMerge(targetId, sourceIds);
  };

  const handleDeleteCharacters = async (characterIds: string[]) => {
    if (!result || characterIds.length === 0) return;
    setBusyAction(`delete:${characterIds[0]}`);
    setLocalError(null);
    try {
      const updated = await invoke<CharacterScanResult>("delete_characters", {
        dbPath: result.dbPath,
        characterIds,
      });
      applyUpdatedResult(updated);
      const removed = new Set(characterIds);
      setSelectedCharIds((prev) => prev.filter((id) => !removed.has(id)));
      setSuggestionsByCharId((prev) => {
        const next = { ...prev };
        for (const id of characterIds) delete next[id];
        return next;
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const startInlineRename = (char: CharacterCluster) => {
    setEditingId(char.id);
    setEditingName(char.name);
  };

  const commitRename = async (characterId: string, nextName: string) => {
    const trimmed = nextName.trim();
    setEditingId(null);
    if (!result || !trimmed) return;
    const existing = result.characters.find((c) => c.id === characterId);
    if (existing && existing.name === trimmed) return;

    setBusyAction(`rename:${characterId}`);
    setLocalError(null);
    try {
      const updated = await invoke<CharacterScanResult>("rename_character", {
        dbPath: result.dbPath,
        characterId,
        name: trimmed,
      });
      applyUpdatedResult(updated);
      setSuggestionsByCharId((prev) => {
        const next = { ...prev };
        delete next[characterId];
        return next;
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSuggestNames = async () => {
    if (!result || !animeTitle.trim() || suggesting || autoNaming) return;
    setSuggesting(true);
    setLocalError(null);
    try {
      const suggestions = await invoke<CharacterNameSuggestion[]>(
        "suggest_character_names",
        {
          dbPath: result.dbPath,
          animeTitle: animeTitle.trim(),
        }
      );
      const map: Record<string, CharacterNameSuggestion> = {};
      for (const s of suggestions) {
        map[s.characterId] = s;
      }
      setSuggestionsByCharId(map);
      if (suggestions.length === 0) {
        setLocalError(`No character name matches found for "${animeTitle.trim()}".`);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSuggesting(false);
    }
  };

  const handleAutoName = async () => {
    if (!result || autoNaming || suggesting) return;
    setAutoNaming(true);
    setLocalError(null);
    try {
      const suggestions = await invoke<CharacterNameSuggestion[]>(
        "auto_name_characters",
        {
          dbPath: result.dbPath,
        }
      );
      const map: Record<string, CharacterNameSuggestion> = {};
      for (const s of suggestions) {
        map[s.characterId] = s;
      }
      setSuggestionsByCharId(map);
      if (suggestions.length === 0) {
        setLocalError("No confident character name matches were found automatically.");
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoNaming(false);
    }
  };

  const handleCardPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    sourceId: string
  ) => {
    if (e.button !== 0 || editingId !== null || busyAction !== null) return;
    if ((e.target as HTMLElement | null)?.closest("button")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let currentTargetId: string | null = null;

    const onPointerMove = (moveEvt: PointerEvent) => {
      if (!active) {
        const dist = Math.hypot(moveEvt.clientX - startX, moveEvt.clientY - startY);
        if (dist < 8) return;
        active = true;
        setDragSourceId(sourceId);
      }
      const els = document.elementsFromPoint(moveEvt.clientX, moveEvt.clientY);
      let foundId: string | null = null;
      for (const el of els) {
        const card = (el as HTMLElement).closest?.("[data-char-card-id]") as HTMLElement | null;
        if (card) {
          const cid = card.getAttribute("data-char-card-id");
          if (cid) {
            foundId = cid;
            break;
          }
        }
      }
      const nextTarget = foundId && foundId !== sourceId ? foundId : null;
      if (nextTarget !== currentTargetId) {
        currentTargetId = nextTarget;
        setDragOverId(nextTarget);
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };

    const finish = (shouldMerge: boolean) => {
      cleanup();
      if (!active) return;
      suppressCardClickRef.current = true;
      requestAnimationFrame(() => {
        suppressCardClickRef.current = false;
      });
      const targetId = currentTargetId;
      setDragSourceId(null);
      setDragOverId(null);
      if (shouldMerge && targetId && targetId !== sourceId) {
        void handleMerge(targetId, [sourceId]);
      }
    };

    const onPointerUp = () => finish(true);
    const onPointerCancel = () => finish(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
  };

  const handleApplyAllSuggestions = async () => {
    if (!result) return;
    const entries = Object.values(suggestionsByCharId);
    for (const suggestion of entries) {
      await commitRename(suggestion.characterId, suggestion.suggestedName);
    }
  };

  const applyChosenCover = (characterId: string, coverPath: string | null) => {
    setSelectedCoverByCharId((prev) => ({ ...prev, [characterId]: coverPath }));
    setCoverPickerCharId(null);
    const existingPackId = createdPackByCharId[characterId];
    if (!existingPackId) return;
    const spStore = useScenepacksStore.getState();
    if (!coverPath) {
      spStore.setScenepackThumbnail(existingPackId, null);
      return;
    }
    spStore.setScenepackThumbnail(existingPackId, coverPath);
    const customPath = useGeneralSettingsStore.getState().episodesPath;
    void invoke<string>("save_scenepack_thumbnail", {
      scenepackId: existingPackId,
      sourcePath: coverPath,
      customPath,
    })
      .then((savedPath) => {
        useScenepacksStore.getState().setScenepackThumbnail(existingPackId, savedPath);
      })
      .catch(() => {
        // Keep direct path fallback if copy fails
      });
  };

  const createPackForCharacter = async (char: CharacterCluster) => {
    const filteredScenes = filterCharacterScenes(char.scenes, filters);
    if (filteredScenes.length === 0) return;

    const spStore = useScenepacksStore.getState();
    const packId = spStore.addScenepack(char.name, null);

    const hasOverride = Object.prototype.hasOwnProperty.call(selectedCoverByCharId, char.id);
    const chosenCover = hasOverride ? selectedCoverByCharId[char.id] : (char.thumbnailPath ?? null);

    if (chosenCover) {
      spStore.setScenepackThumbnail(packId, chosenCover);
      const customPath = useGeneralSettingsStore.getState().episodesPath;
      void invoke<string>("save_scenepack_thumbnail", {
        scenepackId: packId,
        sourcePath: chosenCover,
        customPath,
      })
        .then((savedPath) => {
          useScenepacksStore.getState().setScenepackThumbnail(packId, savedPath);
        })
        .catch(() => {
          // Keep direct cache path fallback if copy fails
        });
    }

    const clipItems = filteredScenes.map((scene, idx) =>
      sceneToClipItem(scene, idx, episodesById)
    );
    const fallbackEpId = filteredScenes[0]?.episodeId ?? null;
    addClipsToScenepack(clipItems, packId, fallbackEpId);

    setCreatedPackByCharId((prev) => ({ ...prev, [char.id]: packId }));
  };

  const handleCreateSelectedPacks = async () => {
    if (!result || selectedCharIds.length === 0) return;
    const targets = sortedCharacters.filter((c) => selectedCharIds.includes(c.id));
    for (const char of targets) {
      await createPackForCharacter(char);
    }
    setSelectedCharIds([]);
  };

  const handleOpenCreatedPack = (packId: string) => {
    const spStore = useScenepacksStore.getState();
    spStore.setSelectedScenepackId(packId);
    spStore.setOpenedScenepackId(packId);
    useUIStateStore.getState().setActivePage("scenepacks");
    closeModal();
  };

  if (!open) return null;

  const displayError = localError || scanError;
  const suggestionCount = Object.keys(suggestionsByCharId).length;
  const latestPreview =
    scanPreviews.length > 0 ? scanPreviews[scanPreviews.length - 1] : null;
  const sceneCurrent = latestPreview?.sceneIndex ?? scanProgress?.current ?? 0;
  const sceneTotal = latestPreview?.totalScenes ?? scanProgress?.total ?? 0;
  const facesFound = latestPreview?.facesFound ?? 0;
  const tracksFound = latestPreview?.tracksFound ?? 0;
  const progressPct = Math.max(0, Math.min(100, scanProgress?.percent ?? 0));

  return (
    <div className="char-modal-overlay" onClick={handleClose}>
      <div
        className={`char-modal${step === 2 ? " is-wide" : ""}${scanning ? " is-scanning" : ""}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Build Scenepacks from Characters"
      >
        <div className="char-modal-header">
          <div className="char-modal-title-group">
            <div className="char-modal-title-row">
              <CharacterScanIcon className="char-modal-icon" />
              <h2 className="char-modal-title">
                {step === 2
                  ? "Review Cast & Build Scenepacks"
                  : scanning
                    ? "Scanning Episodes for Characters"
                    : "Find Characters in Episodes"}
              </h2>
            </div>
            <p className="char-modal-subtitle">
              {step === 2
                ? `${sortedCharacters.length} ${
                    sortedCharacters.length === 1 ? "character" : "characters"
                  } found across ${selectedEpisodes.length} ${
                    selectedEpisodes.length === 1 ? "episode" : "episodes"
                  }.`
                : scanning
                  ? `Analyzing ${selectedEpisodes.length} ${
                      selectedEpisodes.length === 1 ? "episode" : "episodes"
                    } in ${mode === "fast" ? "Fast" : "Full"} mode.`
                  : "Select imported Library episodes to detect and group recurring anime characters."}
            </p>
          </div>
          <button
            type="button"
            className="char-modal-close"
            onClick={handleClose}
            title={scanning ? "Run in background" : "Close"}
            aria-label={scanning ? "Run in background" : "Close"}
          >
            <FaTimes />
          </button>
        </div>

        {displayError && <div className="char-modal-error">{displayError}</div>}

        {step === 1 ? (
          <div className="char-step-body">
            {scanning ? (
              <div className="char-scan-live">
                <div className="char-scan-status-card">
                  <div className="char-scan-status-top">
                    <span className="char-stage-badge">
                      <span className="char-stage-dot" aria-hidden="true" />
                      {formatStageLabel(scanProgress?.stage)}
                    </span>
                    <span className="char-progress-pct">{progressPct}%</span>
                  </div>

                  <div className="char-progress-track">
                    <div
                      className="char-progress-fill"
                      style={{ width: `${Math.max(3, progressPct)}%` }}
                    />
                  </div>

                  <div className="char-scan-counters">
                    {sceneTotal > 0 && (
                      <span>
                        Scene <strong>{sceneCurrent}</strong> / {sceneTotal}
                      </span>
                    )}
                    {(facesFound > 0 || tracksFound > 0) && (
                      <>
                        {sceneTotal > 0 && <span className="char-counter-sep">·</span>}
                        <span>
                          <strong>{facesFound}</strong>{" "}
                          {facesFound === 1 ? "head" : "heads"}
                        </span>
                        <span className="char-counter-sep">·</span>
                        <span>
                          <strong>{tracksFound}</strong>{" "}
                          {tracksFound === 1 ? "track" : "tracks"}
                        </span>
                      </>
                    )}
                    {sceneTotal === 0 && facesFound === 0 && tracksFound === 0 && (
                      <span className="char-progress-msg">
                        {scanProgress?.message || "Preparing detection models..."}
                      </span>
                    )}
                  </div>

                  {scanProgress?.message &&
                    (sceneTotal > 0 || facesFound > 0 || tracksFound > 0) && (
                      <div className="char-progress-msg">{scanProgress.message}</div>
                    )}
                </div>

                <div className="char-live-heads-section">
                  <div className="char-section-head">
                    <span className="char-section-label">Live Detections</span>
                    <span className="char-live-heads-hint">
                      {scanPreviews.length > 0
                        ? `Showing latest ${scanPreviews.length} detected heads`
                        : "Waiting for first character detection..."}
                    </span>
                  </div>

                  {scanPreviews.length === 0 ? (
                    <div className="char-live-heads-empty">
                      <div className="char-live-heads-skeleton-row" aria-hidden="true">
                        {Array.from({ length: 8 }).map((_, idx) => (
                          <span key={idx} className="char-live-head-skeleton" />
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="char-live-heads-grid">
                      {scanPreviews.map((item) => (
                        <div
                          key={item.thumbPath}
                          className="char-live-head-tile"
                          title={
                            item.episodeName
                              ? `${item.episodeName} · Scene ${item.sceneIndex}`
                              : `Scene ${item.sceneIndex}`
                          }
                        >
                          <img
                            src={mediaSrc(item.thumbPath)}
                            alt=""
                            loading="eager"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                {!packInstalled && (
                  <div className="char-pack-banner">
                    <div className="char-pack-banner-text">
                      <strong>Character Recognition pack is not installed</strong>
                      <span>
                        Install the optional AI pack (ONNX Runtime, Pillow, OpenCV) to scan episodes for characters.
                      </span>
                    </div>
                    <div className="char-pack-banner-actions">
                      <button
                        type="button"
                        className="episode-modal-btn primary"
                        onClick={() => void useAiDepsStore.getState().ensurePack("characters")}
                      >
                        <FaDownload aria-hidden="true" /> Install Pack
                      </button>
                      <button
                        type="button"
                        className="episode-modal-btn"
                        onClick={() => {
                          closeModal();
                          useUIStateStore.getState().openSettings("features");
                        }}
                      >
                        <FaCog aria-hidden="true" /> Settings
                      </button>
                    </div>
                  </div>
                )}

                <div className="char-section-head">
                  <span className="char-section-label">
                    Episodes ({selectedEpIds.length} of {episodes.length} selected)
                  </span>
                  {episodes.length > 0 && (
                    <div className="char-section-links">
                      <button
                        type="button"
                        className="char-link-btn"
                        onClick={selectAllEpisodes}
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        className="char-link-btn"
                        onClick={clearEpisodeSelection}
                        disabled={selectedEpIds.length === 0}
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                {episodes.length === 0 ? (
                  <div className="char-empty-state">
                    Import at least one episode in the Library first before scanning for characters.
                  </div>
                ) : (
                  <div className="char-episode-list">
                    {episodes.map((ep) => {
                      const checked = selectedEpIds.includes(ep.id);
                      return (
                        <label
                          key={ep.id}
                          className={`char-episode-row${checked ? " is-selected" : ""}`}
                        >
                          <input
                            type="checkbox"
                            className="char-sr-only"
                            checked={checked}
                            onChange={() => toggleEpisode(ep.id)}
                          />
                          <span
                            className={`char-checkbox${checked ? " is-checked" : ""}`}
                            aria-hidden="true"
                          >
                            {checked && <FaCheck />}
                          </span>
                          <span className="char-episode-name" title={ep.displayName}>
                            {ep.displayName}
                          </span>
                          <span className="char-episode-meta">
                            {ep.clips.length} {ep.clips.length === 1 ? "scene" : "scenes"}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <div className="char-mode-row">
                  <span className="char-section-label">Scan mode</span>
                  <div className="char-mode-pills" role="radiogroup" aria-label="Scan mode">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={mode === "fast"}
                      className={`char-mode-pill${mode === "fast" ? " is-active" : ""}`}
                      onClick={() => setMode("fast")}
                    >
                      <span className="char-mode-pill-title">Fast</span>
                      <span className="char-mode-pill-desc">2-3 frames/scene</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={mode === "full"}
                      className={`char-mode-pill${mode === "full" ? " is-active" : ""}`}
                      onClick={() => setMode("full")}
                    >
                      <span className="char-mode-pill-title">Full</span>
                      <span className="char-mode-pill-desc">Dense sampling</span>
                    </button>
                  </div>
                </div>

                <div className="char-mode-row">
                  <span className="char-section-label">Model</span>
                  <div className="char-mode-pills" role="radiogroup" aria-label="Embedding model">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={embedder === "ccip"}
                      className={`char-mode-pill${embedder === "ccip" ? " is-active" : ""}`}
                      onClick={() => setEmbedder("ccip")}
                    >
                      <span className="char-mode-pill-title">Standard (CCIP)</span>
                      <span className="char-mode-pill-desc">Fast, ONNX</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={embedder === "dinov2"}
                      className={`char-mode-pill${embedder === "dinov2" ? " is-active" : ""}`}
                      onClick={() => setEmbedder("dinov2")}
                    >
                      <span className="char-mode-pill-title">Best (DINOv2)</span>
                      <span className="char-mode-pill-desc">AAR-AnimeReID</span>
                    </button>
                  </div>
                </div>

                <div className="char-option-row">
                  <label className="char-option-checkbox">
                    <input
                      type="checkbox"
                      className="char-sr-only"
                      checked={skipOpEd}
                      onChange={() => setSkipOpEd((v) => !v)}
                    />
                    <span
                      className={`char-checkbox${skipOpEd ? " is-checked" : ""}`}
                      aria-hidden="true"
                    >
                      {skipOpEd && <FaCheck />}
                    </span>
                    <span>Skip OP / ED / Preview</span>
                  </label>
                </div>
              </>
            )}

            <div className="char-modal-footer">
              {scanning ? (
                <>
                  <button
                    type="button"
                    className="episode-modal-btn danger"
                    onClick={() => void cancelScan()}
                  >
                    Cancel Scan
                  </button>
                  <button
                    type="button"
                    className="episode-modal-btn"
                    onClick={handleClose}
                  >
                    <FaExternalLinkAlt aria-hidden="true" /> Run in Background
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="episode-modal-btn"
                    onClick={handleClose}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className="episode-modal-btn primary"
                    disabled={selectedEpIds.length === 0 || checkingCache}
                    onClick={() => void handleStartScan()}
                  >
                    {cachedResult ? (
                      <>
                        <FaRedo aria-hidden="true" /> Rescan
                      </>
                    ) : (
                      <>
                        <FaPlay aria-hidden="true" /> Scan Characters
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="char-step-body char-step-review">
            <div className="char-toolbar">
              <div className="char-filters">
                <button
                  type="button"
                  aria-pressed={filters.soloOnly}
                  className={`char-filter-chip${filters.soloOnly ? " is-active" : ""}`}
                  onClick={() =>
                    setFilters((f) => ({ ...f, soloOnly: !f.soloOnly }))
                  }
                >
                  <span
                    className={`char-chip-check${filters.soloOnly ? " is-checked" : ""}`}
                    aria-hidden="true"
                  >
                    {filters.soloOnly && <FaCheck />}
                  </span>
                  Solo shots only
                </button>
                <button
                  type="button"
                  aria-pressed={filters.closeUpsOnly}
                  className={`char-filter-chip${filters.closeUpsOnly ? " is-active" : ""}`}
                  onClick={() =>
                    setFilters((f) => ({ ...f, closeUpsOnly: !f.closeUpsOnly }))
                  }
                >
                  <span
                    className={`char-chip-check${filters.closeUpsOnly ? " is-checked" : ""}`}
                    aria-hidden="true"
                  >
                    {filters.closeUpsOnly && <FaCheck />}
                  </span>
                  Close-ups (face &gt;= 15%)
                </button>
                <button
                  type="button"
                  aria-pressed={filters.editLengthOnly}
                  className={`char-filter-chip${filters.editLengthOnly ? " is-active" : ""}`}
                  onClick={() =>
                    setFilters((f) => ({ ...f, editLengthOnly: !f.editLengthOnly }))
                  }
                >
                  <span
                    className={`char-chip-check${filters.editLengthOnly ? " is-checked" : ""}`}
                    aria-hidden="true"
                  >
                    {filters.editLengthOnly && <FaCheck />}
                  </span>
                  Edit length (1-6s)
                </button>
              </div>

              <div className="char-suggest-bar">
                <div className="char-autoname-group">
                  <button
                    type="button"
                    className="episode-modal-btn char-autoname-main"
                    disabled={autoNaming || suggesting}
                    onClick={() => void handleAutoName()}
                    title="Automatically identify character names"
                  >
                    <FaTags aria-hidden="true" />{" "}
                    {autoNaming
                      ? "Auto-Naming..."
                      : suggesting
                        ? "Matching..."
                        : "Auto-Name"}
                  </button>
                  <button
                    type="button"
                    className={`episode-modal-btn char-autoname-caret${anilistOpen ? " is-open" : ""}`}
                    disabled={autoNaming || suggesting}
                    aria-expanded={anilistOpen}
                    aria-label="Match via AniList"
                    title="Match by anime title (AniList)"
                    onClick={() => setAnilistOpen((v) => !v)}
                  >
                    <FaChevronDown aria-hidden="true" />
                  </button>

                  {anilistOpen && (
                    <div
                      className="char-anilist-popover"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="char-anilist-popover-label">
                        Match via AniList (for newer anime)
                      </span>
                      <div className="char-anilist-popover-row">
                        <input
                          type="text"
                          className="episode-modal-input char-suggest-input"
                          value={animeTitle}
                          onChange={(e) => setAnimeTitle(e.target.value)}
                          placeholder="Anime title (e.g. Hunter x Hunter)"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && animeTitle.trim()) {
                              setAnilistOpen(false);
                              void handleSuggestNames();
                            } else if (e.key === "Escape") {
                              e.stopPropagation();
                              setAnilistOpen(false);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="episode-modal-btn primary"
                          disabled={!animeTitle.trim() || suggesting || autoNaming}
                          onClick={() => {
                            setAnilistOpen(false);
                            void handleSuggestNames();
                          }}
                        >
                          <FaMagic aria-hidden="true" /> Match
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {suggestionCount > 0 && (
                  <button
                    type="button"
                    className="episode-modal-btn primary"
                    onClick={() => void handleApplyAllSuggestions()}
                  >
                    Apply All ({suggestionCount})
                  </button>
                )}
              </div>
            </div>

            {selectedCharIds.length > 0 && (
              <div className="char-selection-bar">
                <span>
                  {selectedCharIds.length}{" "}
                  {selectedCharIds.length === 1 ? "character" : "characters"} selected
                </span>
                <div className="char-selection-actions">
                  {selectedCharIds.length >= 2 && (
                    <button
                      type="button"
                      className="episode-modal-btn"
                      disabled={busyAction !== null}
                      onClick={handleMergeSelected}
                    >
                      <FaObjectGroup aria-hidden="true" /> Merge Selected
                    </button>
                  )}
                  <button
                    type="button"
                    className="episode-modal-btn primary"
                    onClick={() => void handleCreateSelectedPacks()}
                  >
                    <FaLayerGroup aria-hidden="true" /> Create Scenepacks ({selectedCharIds.length})
                  </button>
                  <button
                    type="button"
                    className="episode-modal-btn char-btn-danger"
                    disabled={busyAction !== null}
                    onClick={() => void handleDeleteCharacters(selectedCharIds)}
                    title="Remove selected irrelevant characters"
                  >
                    <FaTimes aria-hidden="true" /> Remove
                  </button>
                  <button
                    type="button"
                    className="char-link-btn"
                    onClick={() => setSelectedCharIds([])}
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {sortedCharacters.length === 0 ? (
              <div className="char-empty-state">
                No characters were detected in the selected episodes. Try Full scan mode for denser sampling.
              </div>
            ) : (
              <div className="char-grid">
                {sortedCharacters.map((char) => {
                  const isSelected = selectedCharIds.includes(char.id);
                  const isDragSource = dragSourceId === char.id;
                  const isDragOver = dragOverId === char.id && dragSourceId !== char.id;
                  const matchingScenes = filterCharacterScenes(char.scenes, filters);
                  const matchingDuration = matchingScenes.reduce(
                    (acc, sc) =>
                      acc +
                      (sc.durationSec > 0
                        ? sc.durationSec
                        : Math.max(0, sc.endSec - sc.startSec)),
                    0
                  );
                  const suggestion = suggestionsByCharId[char.id];
                  const createdPackId = createdPackByCharId[char.id];
                  const isEditing = editingId === char.id;

                  return (
                    <div
                      key={char.id}
                      data-char-card-id={char.id}
                      className={`char-card${isSelected ? " is-selected" : ""}${
                        isDragSource ? " is-drag-source" : ""
                      }${isDragOver ? " is-drag-over" : ""}`}
                    >
                      <div
                        className="char-card-thumb-wrap"
                        onPointerDown={(e) => handleCardPointerDown(e, char.id)}
                        onClick={() => {
                          if (suppressCardClickRef.current) return;
                          toggleCharSelect(char.id);
                        }}
                      >
                        {(() => {
                          const hasOverride = Object.prototype.hasOwnProperty.call(
                            selectedCoverByCharId,
                            char.id
                          );
                          const previewPath = hasOverride
                            ? selectedCoverByCharId[char.id]
                            : char.thumbnailPath;
                          if (previewPath) {
                            return (
                              <img
                                className="char-card-thumb"
                                src={mediaSrc(previewPath)}
                                alt={char.name}
                                loading="lazy"
                                draggable={false}
                              />
                            );
                          }
                          return (
                            <div className="char-card-thumb-empty">
                              <CharacterScanIcon />
                            </div>
                          );
                        })()}
                        <span
                          className={`char-card-check${isSelected ? " is-checked" : ""}`}
                          aria-hidden="true"
                        >
                          {isSelected && <FaCheck />}
                        </span>
                        <button
                          type="button"
                          className="char-card-cover-btn"
                          title="Choose Scenepack thumbnail"
                          aria-label={`Choose thumbnail for ${char.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCoverPickerCharId(char.id);
                          }}
                        >
                          <FaImage aria-hidden="true" /> Cover
                        </button>
                        <button
                          type="button"
                          className="char-card-remove"
                          title="Remove irrelevant character"
                          aria-label={`Remove ${char.name}`}
                          disabled={busyAction !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteCharacters([char.id]);
                          }}
                        >
                          <FaTimes />
                        </button>
                        {isDragOver && (
                          <div className="char-card-drop-hint">Drop to merge</div>
                        )}
                      </div>

                      <div className="char-card-body">
                        {isEditing ? (
                          <input
                            ref={renameInputRef}
                            type="text"
                            className="episode-modal-input char-rename-input"
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onBlur={() => void commitRename(char.id, editingName)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                void commitRename(char.id, editingName);
                              } else if (e.key === "Escape") {
                                e.stopPropagation();
                                setEditingId(null);
                              }
                            }}
                          />
                        ) : (
                          <div className="char-card-name-row">
                            <span
                              className="char-card-name"
                              title={char.name}
                              onDoubleClick={() => startInlineRename(char)}
                            >
                              {char.name}
                            </span>
                            <button
                              type="button"
                              className="char-icon-btn"
                              title="Rename character"
                              onClick={() => startInlineRename(char)}
                            >
                              <FaPen aria-hidden="true" />
                            </button>
                          </div>
                        )}

                        <div className="char-card-stats">
                          <span>
                            {matchingScenes.length === char.sceneCount
                              ? `${char.sceneCount} ${char.sceneCount === 1 ? "scene" : "scenes"}`
                              : `${matchingScenes.length} / ${char.sceneCount} scenes`}
                          </span>
                          <span>{formatCharacterDuration(matchingDuration || char.totalDurationSec)}</span>
                        </div>

                        {suggestion && (
                          <div className="char-suggestion-chip">
                            {suggestion.portraitUrl && (
                              <img
                                className="char-suggestion-avatar"
                                src={suggestion.portraitUrl}
                                alt=""
                              />
                            )}
                            <span
                              className="char-suggestion-name"
                              title={`${suggestion.suggestedName} (${Math.round(
                                suggestion.confidence * 100
                              )}%)`}
                            >
                              {suggestion.suggestedName}
                            </span>
                            <button
                              type="button"
                              className="char-suggestion-apply"
                              onClick={() =>
                                void commitRename(char.id, suggestion.suggestedName)
                              }
                            >
                              Apply
                            </button>
                          </div>
                        )}

                        <div className="char-card-actions">
                          {createdPackId ? (
                            <button
                              type="button"
                              className="episode-modal-btn char-card-build-btn is-created"
                              onClick={() => handleOpenCreatedPack(createdPackId)}
                            >
                              <FaCheck aria-hidden="true" /> Open Scenepack
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="episode-modal-btn char-card-build-btn"
                              disabled={matchingScenes.length === 0}
                              onClick={() => void createPackForCharacter(char)}
                            >
                              <FaLayerGroup aria-hidden="true" /> Create Scenepack
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="char-modal-footer">
              <div className="char-footer-left">
                <button
                  type="button"
                  className="episode-modal-btn"
                  onClick={() => {
                    autoOpenCacheRef.current = false;
                    setStep(1);
                  }}
                >
                  Change Episodes
                </button>
                <button
                  type="button"
                  className="episode-modal-btn"
                  disabled={selectedEpisodes.length === 0 || scanning}
                  onClick={() => void handleStartScan()}
                >
                  <FaRedo aria-hidden="true" /> Rescan
                </button>
              </div>
              <div className="char-footer-right">
                <span className="char-merge-hint">
                  Tip: Drag one character card onto another to merge duplicate clusters.
                </span>
                <button
                  type="button"
                  className="episode-modal-btn primary"
                  onClick={handleClose}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

        {coverPickerCharId && result && (() => {
          const targetChar = result.characters.find((c) => c.id === coverPickerCharId);
          if (!targetChar) return null;
          const seen = new Set<string>();
          const candidates: { label: string; path: string | null }[] = [
            { label: "Auto 2x2 Collage", path: null },
          ];
          if (targetChar.thumbnailPath) {
            seen.add(targetChar.thumbnailPath);
            candidates.push({ label: "Detected Portrait", path: targetChar.thumbnailPath });
          }
          for (const sc of targetChar.scenes) {
            if (candidates.length >= 14) break;
            const ep = episodesById.get(sc.episodeId);
            const clipThumb = ep?.clips?.find((c) => c.id === sc.clipId)?.thumbnail;
            const thumb = sc.thumbPath || clipThumb;
            if (thumb && !seen.has(thumb)) {
              seen.add(thumb);
              candidates.push({ label: `Scene (${formatCharacterDuration(sc.durationSec)})`, path: thumb });
            }
          }
          const hasOverride = Object.prototype.hasOwnProperty.call(
            selectedCoverByCharId,
            targetChar.id
          );
          const currentCover = hasOverride
            ? selectedCoverByCharId[targetChar.id]
            : (targetChar.thumbnailPath ?? null);

          return (
            <div
              className="char-cover-picker-backdrop"
              onClick={() => setCoverPickerCharId(null)}
            >
              <div
                className="char-cover-picker"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="char-cover-picker-header">
                  <span>Choose Thumbnail for {targetChar.name}</span>
                  <button
                    type="button"
                    className="char-modal-close"
                    onClick={() => setCoverPickerCharId(null)}
                    aria-label="Close thumbnail picker"
                  >
                    <FaTimes />
                  </button>
                </div>
                <div className="char-cover-picker-grid">
                  {candidates.map((opt, idx) => {
                    const active = currentCover === opt.path;
                    return (
                      <button
                        key={opt.path ?? `collage-${idx}`}
                        type="button"
                        className={`char-cover-option${active ? " is-active" : ""}`}
                        onClick={() => applyChosenCover(targetChar.id, opt.path)}
                      >
                        <div className="char-cover-option-thumb">
                          {opt.path ? (
                            <img src={mediaSrc(opt.path)} alt={opt.label} loading="lazy" />
                          ) : (
                            <div className="char-cover-option-collage">
                              <FaLayerGroup aria-hidden="true" />
                              <span>2x2</span>
                            </div>
                          )}
                        </div>
                        <span className="char-cover-option-label">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
