import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { FaTimes, ImageSearchIcon, SceneScoutIcon } from "../icons/animated";

import Tooltip from "../common/Tooltip";
import {
  pickReferenceImage,
  savePastedImage,
  SUPPORTED_IMAGE_LABEL,
} from "../../features/sceneScout/referenceImage";
import { samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useUIStateStore } from "../../stores/UIStore";

const EXAMPLE_PLACEHOLDERS = [
  "Girl with glasses…",
  "Vehicle explosion…",
  "Moon in the sky…",
  "Sword fight…",
  "Crying in the rain…",
];

type Props = {
  fieldRef?: Ref<HTMLDivElement>;
  /** replaces the plain search, e.g. the hero also starts its slide to the top */
  onSubmit?: () => void;
  /** a reason searching is not possible yet; shown as the placeholder and blocks submit */
  blockedHint?: string | null;
  /** shows "Add reference image" label beside the icon (used on the hero page) */
  showImageLabel?: boolean;
};

/** the scene search field, shared by the centered first-visit layout and the top toolbar */
export function ScoutSearchField({ fieldRef, onSubmit, blockedHint = null, showImageLabel = false }: Props) {
  const { t } = useTranslation("scout");
  const query = useSceneScoutStore((s) => s.query);
  const queryImage = useSceneScoutStore((s) => s.queryImage);
  const hybridTextWeight = useSceneScoutStore((s) => s.hybridTextWeight);
  const results = useSceneScoutStore((s) => s.results);
  const lastQuery = useSceneScoutStore((s) => s.lastQuery);
  const lastQueryImage = useSceneScoutStore((s) => s.lastQueryImage);
  const setQuery = useSceneScoutStore((s) => s.setQuery);
  const setQueryImage = useSceneScoutStore((s) => s.setQueryImage);
  const clearQueryImage = useSceneScoutStore((s) => s.clearQueryImage);
  const setHybridTextWeight = useSceneScoutStore((s) => s.setHybridTextWeight);
  const setSearchError = useSceneScoutStore((s) => s.setSearchError);
  const runSearch = useSceneScoutStore((s) => s.runSearch);
  const clearResults = useSceneScoutStore((s) => s.clearResults);
  const searching = useSceneScoutStore((s) => s.searching);
  const indexing = useSceneScoutStore((s) => s.indexing);
  const databases = useSceneScoutStore((s) => s.databases);
  const selectedDatabases = useSceneScoutStore((s) => s.selectedDatabases);
  const displayNames = useSceneScoutStore((s) => s.displayNames);
  const isDragging = useUIStateStore((s) => s.isDragging);

  const hasSelection = selectedDatabases.length > 0;
  // nothing selected still searches: submitting asks which databases first
  const blocked = Boolean(blockedHint) || (!hasSelection && databases.length === 0);
  const submit = onSubmit ?? (() => void runSearch());

  const [exampleIdx, setExampleIdx] = useState(0);
  useEffect(() => {
    if (blocked || query || queryImage) return;
    const id = window.setInterval(() => {
      setExampleIdx((i) => (i + 1) % EXAMPLE_PLACEHOLDERS.length);
    }, 3200);
    return () => window.clearInterval(id);
  }, [blocked, query, queryImage]);

  const placeholder = useMemo(() => {
    if (blockedHint) return blockedHint;
    if (queryImage) return t("searchField.placeholderWithImage");
    if (selectedDatabases.length > 0 || databases.length > 0) {
      return EXAMPLE_PLACEHOLDERS[exampleIdx];
    }
    return t("searchField.placeholderNoDatabase");
  }, [blockedHint, queryImage, selectedDatabases.length, databases.length, exampleIdx, t]);

  const tooltipText = useMemo(() => {
    if (blocked) return placeholder;
    if (selectedDatabases.length === 1) {
      const db = databases.find((d) => samePath(d.path, selectedDatabases[0]));
      const dbName = db ? displayNames[db.path] ?? db.name : t("searchField.selectedDatabaseFallback");
      return t("searchField.placeholderOne", { name: dbName });
    }
    if (selectedDatabases.length > 1) {
      return t("searchField.placeholderMany", { count: selectedDatabases.length });
    }
    return t("searchField.tooltip");
  }, [blocked, placeholder, selectedDatabases, databases, displayNames, t]);

  // a search while one is loading replaces it (the newest wins in the store)
  const canSubmit = !blocked && !indexing && (Boolean(query.trim()) || Boolean(queryImage));
  const hasBothQueries = !blocked && Boolean(query.trim()) && Boolean(queryImage);
  const hasActiveResults = results.length > 0 || Boolean(lastQuery) || Boolean(lastQueryImage);

  const sliderTimerRef = useRef<number | null>(null);
  const lastCommittedWeightRef = useRef<number>(hybridTextWeight);

  useEffect(() => {
    return () => {
      if (sliderTimerRef.current !== null) window.clearTimeout(sliderTimerRef.current);
    };
  }, []);

  const scheduleHybridRerun = (nextWeight: number) => {
    if (!hasBothQueries || !hasActiveResults) return;
    if (Math.abs(nextWeight - lastCommittedWeightRef.current) < 1e-4) return;
    lastCommittedWeightRef.current = nextWeight;
    if (sliderTimerRef.current !== null) window.clearTimeout(sliderTimerRef.current);
    sliderTimerRef.current = window.setTimeout(() => {
      sliderTimerRef.current = null;
      void runSearch();
    }, 180);
  };

  const handlePickImage = async () => {
    if (blocked || indexing) return;
    try {
      const picked = await pickReferenceImage();
      if (picked) setQueryImage(picked);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t("searchField.unsupportedImage", { formats: SUPPORTED_IMAGE_LABEL }));
    }
  };

  const handlePaste = async (e: ClipboardEvent<HTMLDivElement>) => {
    if (blocked || indexing) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageItem = items.find((item) => item.kind === "file" && item.type.startsWith("image/"));
    if (!imageItem) return;
    const file = imageItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    try {
      const saved = await savePastedImage(file);
      setQueryImage(saved);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t("searchField.unsupportedImage", { formats: SUPPORTED_IMAGE_LABEL }));
    }
  };

  const handleContainerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && canSubmit) {
      const target = e.target as HTMLElement | null;
      if (target?.tagName === "BUTTON") return;
      lastCommittedWeightRef.current = hybridTextWeight;
      submit();
    }
  };

  const textPct = Math.round(hybridTextWeight * 100);
  const imagePct = 100 - textPct;

  return (
    <div ref={fieldRef} className="scene-scout-search-stack">
      <Tooltip content={tooltipText}>
        <div
          data-scout-tour="search-field"
          className={`scene-scout-search-field${blocked ? " is-disabled" : ""}${isDragging && !blocked ? " is-drop-target" : ""}`}
          onPaste={(e) => void handlePaste(e)}
          onKeyDown={handleContainerKeyDown}
        >
          <SceneScoutIcon aria-hidden="true" className="scene-scout-search-icon" />

          {queryImage && (
            <div className="scene-scout-image-chip" title={queryImage.path}>
              <img
                src={convertFileSrc(queryImage.path)}
                alt={queryImage.name}
                className="scene-scout-image-chip-thumb"
              />
              <span className="scene-scout-image-chip-name">{queryImage.name}</span>
              <button
                type="button"
                className="scene-scout-image-chip-remove"
                onClick={clearQueryImage}
                aria-label={t("searchField.removeImage")}
                title={t("searchField.removeImage")}
                disabled={Boolean(indexing)}
              >
                <FaTimes aria-hidden="true" />
              </button>
            </div>
          )}

          <input
            type="text"
            value={query}
            disabled={blocked || Boolean(indexing)}
            placeholder={placeholder}
            onChange={(e) => setQuery(e.target.value)}
          />

          {(() => {
            const showLabel = showImageLabel && !queryImage;
            return (
              <button
                type="button"
                data-scout-tour="search-image-btn"
                className={`scene-scout-search-image-btn${showLabel ? " has-label" : ""}${queryImage ? " is-active" : ""}`}
                onClick={() => void handlePickImage()}
                disabled={blocked || Boolean(indexing)}
                aria-label={queryImage ? t("searchField.changeImage") : t("searchField.attachImage")}
                title={queryImage ? t("searchField.changeImage") : t("searchField.attachImage")}
              >
                <ImageSearchIcon aria-hidden="true" size={showLabel ? 17 : 18} className="scene-scout-search-image-icon" />
                {showLabel && <span>{t("searchField.addReferenceImage")}</span>}
              </button>
            );
          })()}

          {(query || queryImage) && (
            <button
              type="button"
              className="scene-scout-search-clear"
              onClick={clearResults}
              aria-label={t("searchField.clear")}
              title={t("searchField.clear")}
            >
              <FaTimes aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            className="scene-scout-search-go"
            onClick={() => {
              lastCommittedWeightRef.current = hybridTextWeight;
              submit();
            }}
            disabled={!canSubmit}
          >
            {searching ? t("searchField.searching") : t("common:search")}
          </button>
        </div>
      </Tooltip>

      {hasBothQueries && (
        <div className="scene-scout-hybrid-balance">
          <span className="scene-scout-hybrid-label">
            {t("searchField.balanceImage", { pct: imagePct })}
          </span>
          <input
            type="range"
            className="scene-scout-hybrid-slider"
            min={0}
            max={100}
            step={5}
            value={textPct}
            disabled={Boolean(indexing)}
            aria-label={t("searchField.balanceAria")}
            onChange={(e) => setHybridTextWeight(Number(e.target.value) / 100)}
            onPointerUp={(e) => scheduleHybridRerun(Number(e.currentTarget.value) / 100)}
            onKeyUp={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                scheduleHybridRerun(Number(e.currentTarget.value) / 100);
              }
            }}
          />
          <span className="scene-scout-hybrid-label">
            {t("searchField.balanceText", { pct: textPct })}
          </span>
        </div>
      )}
    </div>
  );
}

export default ScoutSearchField;
