import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { FaCheck, FaFilm, FaFolderOpen, FaPlus, FaSearch, FaTimes } from "react-icons/fa";

import { useEpisodePanelRuntimeStore } from "../../../stores/episodeStore";
import { useEscapeToClose } from "../../common/useEscapeToClose";
import { addClipsToScenepack } from "../../../utils/scenepackAdd";
import { imageThumbnail, mediaSrc } from "../../../utils/mediaSrc";
import { pickVideoFilesForPack } from "./ScenepackHeader";
import type { ClipItem, ScenepackEntry } from "../../../types/domain";

type Tab = "library" | "computer";

function formatClipTime(clip: ClipItem): string {
  if (clip.startSec === undefined || clip.endSec === undefined) return "";
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return `${fmt(clip.startSec)} - ${fmt(clip.endSec)}`;
}

const PREVIEWABLE_VIDEO = /\.(mp4|m4v|webm|mkv|mov|avi|ts|m2ts)$/i;

/** library tile with a hover video preview, like the main clip grid; falls back to the thumbnail on decode errors */
function SpAddClipTile({
  clip,
  index,
  inPack,
  checked,
  onSelect,
}: {
  clip: ClipItem;
  index: number;
  inPack: boolean;
  checked: boolean;
  onSelect: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const thumb = imageThumbnail(clip.thumbnail);
  const time = formatClipTime(clip);
  const start = clip.startSec ?? 0;
  const end = clip.endSec;
  const previewPath = clip.clipPath || clip.src;
  const showPreview =
    hovered && !previewFailed && Boolean(previewPath) && PREVIEWABLE_VIDEO.test(previewPath.split("?")[0]);

  return (
    <button
      type="button"
      className={`sp-add-clip-tile${checked ? " is-selected" : ""}${inPack ? " is-in-pack" : ""}`}
      onMouseDown={(e) => {
        if (e.shiftKey) e.preventDefault();
      }}
      onClick={(e) => !inPack && onSelect(e)}
      disabled={inPack}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="sp-add-clip-thumb">
        {thumb ? (
          <img src={mediaSrc(thumb)} alt="" loading="lazy" draggable={false} />
        ) : (
          <div className="sp-add-clip-placeholder">Scene {index + 1}</div>
        )}
        {showPreview && (
          <video
            className="sp-add-clip-hover-video"
            src={mediaSrc(previewPath)}
            muted
            autoPlay
            playsInline
            loop={end === undefined}
            preload="auto"
            onLoadedMetadata={(e) => {
              if (start > 0 && start < (e.currentTarget.duration || Infinity)) {
                e.currentTarget.currentTime = start;
              }
            }}
            onTimeUpdate={(e) => {
              // uncut episode file: loop just this scene's range instead of the whole video
              if (end !== undefined && e.currentTarget.currentTime >= end) {
                e.currentTarget.currentTime = start;
              }
            }}
            onError={() => setPreviewFailed(true)}
          />
        )}
        {inPack ? (
          <span className="sp-add-clip-badge is-added">In Scenepack</span>
        ) : checked ? (
          <span className="sp-add-clip-check">
            <FaCheck aria-hidden="true" />
          </span>
        ) : null}
        {time && <span className="sp-add-clip-time">{time}</span>}
      </div>
    </button>
  );
}

/** 2-tab modal for adding split clips from Library episodes or local video files into a Scenepack */
export function AddClipsToPackModal({
  pack,
  onClose,
}: {
  pack: ScenepackEntry;
  onClose: () => void;
}) {
  const episodes = useEpisodePanelRuntimeStore((s) => s.episodes);
  const [tab, setTab] = useState<Tab>(episodes.length > 0 ? "library" : "computer");
  const [epQuery, setEpQuery] = useState("");
  const [selectedEpId, setSelectedEpId] = useState<string | null>(episodes[0]?.id ?? null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionAnchorIdRef = useRef<string | null>(null);

  useEscapeToClose(onClose);

  // Set of "episodeId:sceneIndex" already in this pack so we can badge them
  const alreadyInPack = useMemo(() => {
    const set = new Set<string>();
    for (const c of pack.clips) {
      set.add(`${c.episodeId}:${c.sceneIndex}`);
    }
    return set;
  }, [pack.clips]);

  const filteredEpisodes = useMemo(() => {
    const q = epQuery.trim().toLowerCase();
    return episodes.filter((ep) => !q || ep.displayName.toLowerCase().includes(q));
  }, [episodes, epQuery]);

  const activeEpisode = useMemo(
    () => episodes.find((ep) => ep.id === selectedEpId) ?? filteredEpisodes[0] ?? null,
    [episodes, filteredEpisodes, selectedEpId]
  );

  const clips = activeEpisode?.clips ?? [];

  const isClipInPack = useCallback(
    (epId: string, clip: ClipItem, idx: number) =>
      alreadyInPack.has(`${epId}:${clip.sceneIndex ?? idx}`),
    [alreadyInPack]
  );

  useEffect(() => {
    selectionAnchorIdRef.current = null;
  }, [activeEpisode?.id]);

  useEffect(() => {
    if (selectedIds.size === 0) selectionAnchorIdRef.current = null;
  }, [selectedIds.size]);

  const extendSelectionRange = useCallback(
    (targetId: string, targetIndex: number) => {
      if (!activeEpisode) return;
      const anchorId = selectionAnchorIdRef.current;
      const anchorIndex = anchorId ? clips.findIndex((c) => c.id === anchorId) : -1;
      const startIndex = anchorIndex !== -1 ? anchorIndex : targetIndex;
      const [start, end] = [startIndex, targetIndex].sort((a, b) => a - b);
      const rangeIds = clips
        .slice(start, end + 1)
        .filter((c, offset) => !isClipInPack(activeEpisode.id, c, start + offset))
        .map((c) => c.id);
      if (anchorIndex === -1) {
        selectionAnchorIdRef.current = targetId;
      }

      setSelectedIds((prev) => {
        const next = new Set(prev);
        const allInRangeSelected = rangeIds.length > 0 && rangeIds.every((id) => prev.has(id));
        if (allInRangeSelected) {
          for (const id of rangeIds) next.delete(id);
        } else {
          for (const id of rangeIds) next.add(id);
        }
        return next;
      });
    },
    [activeEpisode, clips, isClipInPack]
  );

  const handleTileClick = useCallback(
    (clipId: string, index: number, e: MouseEvent<HTMLButtonElement>) => {
      if (e.shiftKey) {
        extendSelectionRange(clipId, index);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        selectionAnchorIdRef.current = clipId;
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(clipId)) next.delete(clipId);
          else next.add(clipId);
          return next;
        });
        return;
      }
      selectionAnchorIdRef.current = clipId;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(clipId)) next.delete(clipId);
        else next.add(clipId);
        return next;
      });
    },
    [extendSelectionRange]
  );

  const selectAllInEpisode = () => {
    if (!activeEpisode) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      clips.forEach((c, idx) => {
        if (!isClipInPack(activeEpisode.id, c, idx)) next.add(c.id);
      });
      return next;
    });
  };

  const clearSelection = () => {
    selectionAnchorIdRef.current = null;
    setSelectedIds(new Set());
  };

  const handleAddSelected = () => {
    if (selectedIds.size === 0) return;
    // Group selected clips by their episode so each gets the right episodeId
    for (const ep of episodes) {
      const chosen = ep.clips.filter((c) => selectedIds.has(c.id));
      if (chosen.length > 0) {
        addClipsToScenepack(chosen, pack.id, ep.id);
      }
    }
    onClose();
  };

  const handlePickLocal = async () => {
    await pickVideoFilesForPack(pack.id);
    onClose();
  };

  return createPortal(
    <div className="sp-add-overlay" onClick={onClose}>
      <div
        className="sp-add-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Add clips to ${pack.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sp-add-header">
          <div className="sp-add-title-row">
            <h3 className="sp-add-title">Add clips to "{pack.name}"</h3>
            <button type="button" className="sp-add-close" onClick={onClose} aria-label="Close">
              <FaTimes aria-hidden="true" />
            </button>
          </div>
          <div className="sp-add-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "library"}
              className={`sp-add-tab${tab === "library" ? " is-active" : ""}`}
              onClick={() => setTab("library")}
            >
              <FaFilm aria-hidden="true" /> From Library ({episodes.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "computer"}
              className={`sp-add-tab${tab === "computer" ? " is-active" : ""}`}
              onClick={() => setTab("computer")}
            >
              <FaFolderOpen aria-hidden="true" /> From Computer
            </button>
          </div>
        </div>

        {tab === "library" ? (
          episodes.length === 0 ? (
            <div className="sp-add-empty-library">
              <p>No episodes imported in your Library yet.</p>
              <p className="sp-add-empty-hint">
                Import an episode in the Library tab first, or switch to <b>From Computer</b> to add video files
                directly.
              </p>
            </div>
          ) : (
            <div className="sp-add-library-body">
              <aside className="sp-add-ep-list">
                <div className="sp-add-ep-search">
                  <FaSearch aria-hidden="true" />
                  <input
                    type="text"
                    value={epQuery}
                    onChange={(e) => setEpQuery(e.target.value)}
                    placeholder="Filter episodes..."
                  />
                </div>
                <div className="sp-add-ep-items">
                  {filteredEpisodes.map((ep) => {
                    const isActive = activeEpisode?.id === ep.id;
                    const chosenInEp = ep.clips.filter((c) => selectedIds.has(c.id)).length;
                    return (
                      <button
                        key={ep.id}
                        type="button"
                        className={`sp-add-ep-item${isActive ? " is-active" : ""}`}
                        onClick={() => setSelectedEpId(ep.id)}
                      >
                        <span className="sp-add-ep-name">{ep.displayName}</span>
                        <span className="sp-add-ep-meta">
                          {ep.clips.length} {ep.clips.length === 1 ? "clip" : "clips"}
                          {chosenInEp > 0 ? ` · ${chosenInEp} selected` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </aside>

              <section className="sp-add-clips-pane">
                <div className="sp-add-clips-bar">
                  <span className="sp-add-clips-ep-title">
                    {activeEpisode ? activeEpisode.displayName : "Select an episode"}
                  </span>
                  <div className="sp-add-clips-bar-actions">
                    <button type="button" className="sp-add-link-btn" onClick={selectAllInEpisode}>
                      Select all
                    </button>
                    {selectedIds.size > 0 && (
                      <button type="button" className="sp-add-link-btn" onClick={clearSelection}>
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                <div className="sp-add-clips-grid">
                  {clips.map((clip, idx) => (
                    <SpAddClipTile
                      key={clip.id}
                      clip={clip}
                      index={idx}
                      inPack={activeEpisode ? isClipInPack(activeEpisode.id, clip, idx) : false}
                      checked={selectedIds.has(clip.id)}
                      onSelect={(e) => handleTileClick(clip.id, idx, e)}
                    />
                  ))}
                </div>
              </section>
            </div>
          )
        ) : (
          <div className="sp-add-computer-body">
            <div className="sp-add-computer-box">
              <FaFolderOpen className="sp-add-computer-icon" aria-hidden="true" />
              <h4>Pick video files from your computer</h4>
              <p>Select one or more clips to copy directly into "{pack.name}".</p>
              <button type="button" className="episode-modal-btn primary" onClick={() => void handlePickLocal()}>
                <FaPlus aria-hidden="true" /> Choose Video Files
              </button>
            </div>
          </div>
        )}

        {tab === "library" && episodes.length > 0 && (
          <div className="sp-add-footer">
            <span className="sp-add-footer-count">
              {selectedIds.size === 0
                ? "Click clips to select them"
                : `${selectedIds.size} ${selectedIds.size === 1 ? "clip" : "clips"} selected`}
            </span>
            <div className="sp-add-footer-actions">
              <button type="button" className="episode-modal-btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="episode-modal-btn primary"
                disabled={selectedIds.size === 0}
                onClick={handleAddSelected}
              >
                <FaPlus aria-hidden="true" /> Add {selectedIds.size > 0 ? `${selectedIds.size} ` : ""}
                {selectedIds.size === 1 ? "Clip" : "Clips"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export default AddClipsToPackModal;
