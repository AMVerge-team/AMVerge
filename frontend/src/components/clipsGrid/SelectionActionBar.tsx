import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FaLayerGroup, FaSpinner, FaTimes } from '../icons/animated';
import Tooltip from "../common/Tooltip";
import { useEscapeToClose } from "../common/useEscapeToClose";
import { useAppStateStore } from "../../stores/appStore";
import { useUIStateStore } from "../../stores/UIStore";
import { useMergeModeStore } from "../../stores/mergeModeStore";
import { useFeature } from "../../features/featureToggles";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { useScenepacksStore } from "../../stores/scenepackStore";
import { materializeClipsForScenepack } from "../../utils/scenepackMaterialize";
import { addClipsToScenepack } from "../../utils/scenepackAdd";
import { mergeClipsInList, mergedSceneLabel, syncEpisodeClips } from "../../features/clips/mergeClips";

export function SelectionActionBar() {
  const { t } = useTranslation("library");
  const selectedClips = useAppStateStore((s) => s.selectedClips);
  const setSelectedClips = useAppStateStore((s) => s.setSelectedClips);
  const setFocusedClip = useAppStateStore((s) => s.setFocusedClip);
  const setFocusedClipId = useAppStateStore((s) => s.setFocusedClipId);
  const allClips = useAppStateStore((s) => s.clips);
  const activePage = useUIStateStore((s) => s.activePage);
  const scenepacksFeature = useFeature("scenepacks");
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const activeTargetId = useScenepacksStore((s) => s.activeTargetScenepackId);
  const openedEpisodeId = useEpisodePanelRuntimeStore((s) => s.openedEpisodeId);
  const mergeActive = useMergeModeStore((s) => s.active);
  const mergeOrder = useMergeModeStore((s) => s.order);
  const enterMergeMode = useMergeModeStore((s) => s.enter);
  const exitMergeMode = useMergeModeStore((s) => s.exit);
  const removeMergeClip = useMergeModeStore((s) => s.removeClip);
  const clearMergeOrder = useMergeModeStore((s) => s.clear);
  const setJustMergedId = useMergeModeStore((s) => s.setJustMergedId);
  const [showModal, setShowModal] = useState(false);

  useEscapeToClose(exitMergeMode, mergeActive && !showModal);

  const pinnedPack = activeTargetId ? scenepacks.find((p) => p.id === activeTargetId) ?? null : null;

  // home and sceneScout both let you collect clips into a scenepack
  const showAddToScenepack = (activePage === "home" || activePage === "sceneScout") && scenepacksFeature.enabled;
  const canMergeInGrid = activePage === "home";

  const commitMerge = (orderedIds: string[]) => {
    const res = mergeClipsInList(allClips, orderedIds);
    if (!res) return;
    syncEpisodeClips(openedEpisodeId, res.nextClips);
    setSelectedClips(new Set([res.unified.id]));
    setFocusedClip(res.unified.src);
    setFocusedClipId(res.unified.id);
    setJustMergedId(res.unified.id);
    window.setTimeout(() => {
      if (useMergeModeStore.getState().justMergedId === res.unified.id) {
        useMergeModeStore.getState().setJustMergedId(null);
      }
    }, 450);
    exitMergeMode();
  };

  if (mergeActive && canMergeInGrid) {
    const clipById = new Map(allClips.map((c) => [c.id, c]));
    return (
      <div className="selection-action-bar merge-order-strip">
        <span className="selection-action-bar-count">
          {mergeOrder.length === 0
            ? "Click clips in playback order"
            : `Merge order (${mergeOrder.length})`}
        </span>
        {mergeOrder.length > 0 && (
          <div className="merge-order-pills">
            {mergeOrder.map((id, idx) => {
              const clip = clipById.get(id);
              const label = clip
                ? clip.mergedClips?.length
                  ? mergedSceneLabel(clip)
                  : typeof clip.sceneIndex === "number"
                    ? `#${clip.sceneIndex + 1}`
                    : `Clip`
                : `#${idx + 1}`;
              return (
                <span key={id} className="merge-order-pill">
                  <span className="merge-order-pill-num">{idx + 1}</span>
                  <span className="merge-order-pill-label">{label}</span>
                  <button
                    type="button"
                    className="merge-order-pill-remove"
                    onClick={() => removeMergeClip(id)}
                    aria-label={`Remove ${label}`}
                  >
                    <FaTimes />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <div className="merge-order-actions">
          <button
            type="button"
            className="selection-action-bar-btn merge-confirm-btn"
            disabled={mergeOrder.length < 2}
            onClick={() => commitMerge(mergeOrder)}
          >
            Merge {mergeOrder.length >= 2 ? `${mergeOrder.length} clips` : "clips"}
          </button>
          {mergeOrder.length > 0 && (
            <button
              type="button"
              className="selection-action-bar-btn"
              onClick={clearMergeOrder}
            >
              {t("selection.clear")}
            </button>
          )}
          <button
            type="button"
            className="selection-action-bar-btn"
            onClick={exitMergeMode}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (selectedClips.size === 0 || (!showAddToScenepack && !canMergeInGrid)) return null;

  const quickAddToPinned = () => {
    if (!pinnedPack) return;
    const toAdd = allClips.filter((c) => selectedClips.has(c.id));
    if (toAdd.length === 0) return;
    addClipsToScenepack(toAdd, pinnedPack.id, activePage === "home" ? openedEpisodeId : null);
    setSelectedClips(new Set());
  };

  return (
    <>
      <div className="selection-action-bar">
        <span className="selection-action-bar-count">
          {t("selection.count", { count: selectedClips.size })}
        </span>
        {canMergeInGrid && selectedClips.size >= 2 && (
          <Tooltip content="Combine selected clips into one unified clip in the grid">
            <button
              className="selection-action-bar-btn merge-confirm-btn"
              onClick={() => commitMerge([...selectedClips])}
            >
              <span>Merge {selectedClips.size} clips</span>
            </button>
          </Tooltip>
        )}
        {canMergeInGrid && (
          <Tooltip content="Pick clips in exact playback order (1, 2, 3...) to merge">
            <button
              className="selection-action-bar-btn"
              onClick={() => {
                const initial = [...selectedClips];
                setSelectedClips(new Set());
                enterMergeMode(initial);
              }}
            >
              <span>Merge Order</span>
            </button>
          </Tooltip>
        )}
        {pinnedPack && (
          <Tooltip content={`Add selected clips straight to "${pinnedPack.name}"`}>
            <button
              className="selection-action-bar-btn"
              onClick={quickAddToPinned}
            >
              <FaLayerGroup />
              <span>Add to {pinnedPack.name}</span>
            </button>
          </Tooltip>
        )}
        {showAddToScenepack && (
          <Tooltip content={t("selection.addSelectedTooltip")}>
            <button
              className="selection-action-bar-btn"
              onClick={() => setShowModal(true)}
            >
              <FaLayerGroup />
              <span>{pinnedPack ? "Other pack..." : t("addToScenepack.title")}</span>
            </button>
          </Tooltip>
        )}
        <Tooltip content={t("selection.deselectAll")}>
          <button
            className="selection-action-bar-btn"
            onClick={() => setSelectedClips(new Set())}
          >
            {t("selection.clear")}
          </button>
        </Tooltip>
      </div>

      {showModal && (
        <BatchAddToScenepackModal
          clipIds={[...selectedClips]}
          onClose={() => setShowModal(false)}
        />
      )}
    </>
  );
}

function BatchAddToScenepackModal({
  clipIds,
  onClose,
}: {
  clipIds: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation("library");
  const openedEpisodeId = useEpisodePanelRuntimeStore((s) => s.openedEpisodeId);
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const addClipToScenepack = useScenepacksStore((s) => s.addClipToScenepack);
  const addScenepack = useScenepacksStore((s) => s.addScenepack);
  const allClips = useAppStateStore((s) => s.clips);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [mode, setMode] = useState<"select" | "create">("select");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // not while clips are being added
  useEscapeToClose(onClose, !busy);

  const selectedClipItems = allClips.filter((c) => clipIds.includes(c.id));

  const handleAdd = async () => {
    let targetId: string | null = null;
    if (mode === "create") {
      const name = newName.trim();
      if (!name) return;
      targetId = addScenepack(name, null);
    } else if (selectedId) {
      targetId = selectedId;
    }
    if (!targetId) return;

    setBusy(true);
    setError(null);
    setProgress({ percent: 0, message: t("selection.addingProgress", { count: selectedClipItems.length }) });
    try {
      const { clips, failedCount } = await materializeClipsForScenepack(
        selectedClipItems,
        targetId,
        openedEpisodeId,
        (percent, message) => setProgress({ percent, message })
      );
      for (const data of clips) addClipToScenepack(targetId, data);
      if (clips.length === 0) {
        setError(t("selection.addFailed"));
        return;
      }
      if (failedCount > 0) {
        console.error(`${failedCount} clip(s) failed to add to Scenepack.`);
      }
      useScenepacksStore.getState().setOpenedScenepackId(targetId);
      const { setActivePage } = useUIStateStore.getState();
      setActivePage("scenepacks");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div className="episode-modal-overlay" onClick={onClose}>
      <div className="episode-modal" onClick={(e) => e.stopPropagation()}>
        <div className="episode-modal-title">
          {t("addToScenepack.titleCount", { count: selectedClipItems.length })}
        </div>

        <div className="episode-modal-message" style={{ display: "flex", gap: "6px", marginBottom: "12px" }}>
          <button className={`episode-modal-btn${mode === "select" ? " primary" : ""}`} onClick={() => setMode("select")}>{t("addToScenepack.existing")}</button>
          <button className={`episode-modal-btn${mode === "create" ? " primary" : ""}`} onClick={() => setMode("create")}>{t("addToScenepack.createNew")}</button>
        </div>

        {mode === "select" ? (
          <div className="scenepack-scroll-list">
            {scenepacks.length === 0 ? (
              <div className="episode-modal-message" style={{ opacity: 0.55 }}>{t("addToScenepack.noScenepacks")}</div>
            ) : (
              scenepacks.map((sp) => (
                <div
                  key={sp.id}
                  className={`episode-panel-row${selectedId === sp.id ? " is-selected" : ""}`}
                  onClick={() => setSelectedId(sp.id)}
                  style={{ padding: "6px 8px", cursor: "pointer", marginBottom: "2px" }}
                >
                  <span className="episode-panel-episode-name">{sp.name}</span>
                  <span className="episode-panel-count">{sp.clips.length}</span>
                </div>
              ))
            )}
          </div>
        ) : (
          <div style={{ marginBottom: "12px" }}>
            <input
              type="text"
              className="episode-modal-input"
              placeholder={t("scenepacks.newItem.placeholderScenepack")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
              autoFocus
            />
          </div>
        )}

        {progress && (
          <div className="episode-modal-message" style={{ marginBottom: "8px" }}>
            <FaSpinner className="scenepack-spinner" aria-hidden="true" style={{ marginRight: 6 }} />
            {progress.message} ({progress.percent}%)
          </div>
        )}
        {error && (
          <div className="episode-modal-message" style={{ color: "#ff8080", marginBottom: "8px" }}>
            {error}
          </div>
        )}

        <div className="episode-modal-actions">
          <button className="episode-modal-btn" onClick={onClose} disabled={busy}>{t("common:cancel")}</button>
          <button className="episode-modal-btn primary" onClick={handleAdd}
            disabled={busy || (mode === "select" ? !selectedId : !newName.trim())}>
            {busy
              ? t("addToScenepack.adding")
              : mode === "create" ? t("selection.createAndAddAll") : t("addToScenepack.addClips", { count: selectedClipItems.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
