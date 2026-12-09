import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  FaEdit,
  FaFolder,
  FaFolderOpen,
  FaImage,
  FaLayerGroup,
  FaPlus,
  FaSearch,
  FaThumbtack,
  FaTrash,
} from "react-icons/fa";

import { useScenepacksStore } from "../../../stores/scenepackStore";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import { useCharacterStore } from "../../../stores/characterStore";
import { CharacterScanIcon } from "../../scenepacks/CharacterBuildModal";
import { imageThumbnail, mediaSrc } from "../../../utils/mediaSrc";
import { formatPackDuration } from "./ScenepacksHero";
import { DeleteItemModal, RenameItemModal } from "./ScenepackModals";
import ScenepackThumbnailModal from "./ScenepackThumbnailModal";
import type { ScenepackEntry } from "../../../types/domain";

function PackCoverCollage({ pack }: { pack: ScenepackEntry }) {
  const customCover = imageThumbnail(pack.thumbnail);
  if (customCover) {
    return (
      <img
        className="sp-card-cover-single"
        src={mediaSrc(customCover)}
        alt=""
        loading="lazy"
      />
    );
  }

  const thumbs = pack.clips
    .map((c) => imageThumbnail(c.thumbnail))
    .filter((src): src is string => Boolean(src))
    .slice(0, 4)
    .map((src) => mediaSrc(src));

  if (thumbs.length === 0) {
    return (
      <div className="sp-card-cover-empty">
        <FaLayerGroup aria-hidden="true" />
      </div>
    );
  }

  if (thumbs.length < 4) {
    return <img className="sp-card-cover-single" src={thumbs[0]} alt="" loading="lazy" />;
  }

  return (
    <div className="sp-card-cover-grid">
      {thumbs.map((src, i) => (
        <img key={i} src={src} alt="" loading="lazy" />
      ))}
    </div>
  );
}

/** Visual album/playlist gallery for Scenepacks when no pack is currently opened */
export function ScenepacksGallery() {
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const folders = useScenepacksStore((s) => s.scenepackFolders);
  const activeTargetId = useScenepacksStore((s) => s.activeTargetScenepackId);
  const setOpenedScenepackId = useScenepacksStore((s) => s.setOpenedScenepackId);
  const setSelectedScenepackId = useScenepacksStore((s) => s.setSelectedScenepackId);
  const setActiveTargetScenepackId = useScenepacksStore((s) => s.setActiveTargetScenepackId);
  const renameScenepack = useScenepacksStore((s) => s.renameScenepack);
  const setScenepackThumbnail = useScenepacksStore((s) => s.setScenepackThumbnail);
  const removeScenepack = useScenepacksStore((s) => s.removeScenepack);

  const characterRecognitionEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  const charScanning = useCharacterStore((s) => s.scanning);
  const charScanProgress = useCharacterStore((s) => s.scanProgress);
  const charScanPreviews = useCharacterStore((s) => s.scanPreviews);
  const charReadyScope = useCharacterStore((s) => s.lastCompletedScanScopeKey);
  const charModalOpen = useCharacterStore((s) => s.modalOpen);

  const [query, setQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; packId: string } | null>(
    null
  );
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [thumbnailTargetId, setThumbnailTargetId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
    kind: "scenepack";
  } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...scenepacks]
      .filter((p) => {
        if (folderFilter !== null && p.folderId !== folderFilter) return false;
        if (q && !p.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [scenepacks, query, folderFilter]);

  const openPack = (id: string) => {
    setSelectedScenepackId(id);
    setOpenedScenepackId(id);
  };

  const triggerCreateModal = () => {
    window.dispatchEvent(new CustomEvent("amverge:create-scenepack"));
  };

  return (
    <div className="sp-gallery">
      <div className="sp-gallery-header">
        <div className="sp-gallery-title-group">
          <h2 className="sp-gallery-title">Scenepacks</h2>
          <span className="sp-gallery-subtitle">
            {scenepacks.length === 0
              ? "Save your favorite clips from any episode into reusable Scenepacks."
              : `${scenepacks.length} ${scenepacks.length === 1 ? "Scenepack" : "Scenepacks"}`}
          </span>
        </div>

        <div className="sp-gallery-controls">
          {scenepacks.length > 0 && (
            <div className="sp-gallery-search">
              <FaSearch className="sp-gallery-search-icon" aria-hidden="true" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter Scenepacks..."
                aria-label="Filter Scenepacks"
              />
            </div>
          )}
          {characterRecognitionEnabled && (
            <button
              type="button"
              className="episode-modal-btn sp-gallery-char-btn"
              onClick={() => useCharacterStore.getState().openModal()}
            >
              {charScanning && !charModalOpen ? (
                <>
                  <span className="char-live-pill-dot" aria-hidden="true" />
                  Scanning Characters ({charScanProgress?.percent ?? 0}%)
                </>
              ) : charReadyScope && !charModalOpen ? (
                <>
                  <CharacterScanIcon /> Review Detected Cast
                </>
              ) : (
                <>
                  <CharacterScanIcon /> Build from Characters
                </>
              )}
            </button>
          )}
          <button
            type="button"
            className="episode-modal-btn primary sp-gallery-new-btn"
            data-scenepacks-tour="hero-create-btn"
            onClick={triggerCreateModal}
          >
            <FaPlus aria-hidden="true" /> New Scenepack
          </button>
        </div>
      </div>

      {characterRecognitionEnabled && charScanning && !charModalOpen && (
        <button
          type="button"
          className="char-bg-scan-banner"
          onClick={() => useCharacterStore.getState().openModal()}
        >
          <span className="char-stage-dot" aria-hidden="true" />
          <span className="char-bg-scan-label">
            Scanning characters · {charScanProgress?.percent ?? 0}%
            {charScanPreviews.length > 0 &&
              ` · ${charScanPreviews[charScanPreviews.length - 1].facesFound} heads`}
          </span>
          <span className="char-bg-scan-action">View progress</span>
        </button>
      )}

      {folders.length > 0 && (
        <div className="sp-gallery-folders">
          <button
            type="button"
            className={`sp-folder-pill${folderFilter === null ? " is-active" : ""}`}
            onClick={() => setFolderFilter(null)}
          >
            All
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`sp-folder-pill${folderFilter === f.id ? " is-active" : ""}`}
              onClick={() => setFolderFilter(folderFilter === f.id ? null : f.id)}
            >
              <FaFolder aria-hidden="true" /> {f.name}
            </button>
          ))}
        </div>
      )}

      {scenepacks.length === 0 ? (
        <div className="sp-gallery-empty">
          <button
            type="button"
            className="sp-create-tile"
            data-scenepacks-tour="hero-create-btn"
            onClick={triggerCreateModal}
          >
            <span className="sp-create-tile-plus">
              <FaPlus aria-hidden="true" />
            </span>
            <span className="sp-create-tile-label">Create your first Scenepack</span>
            <span className="sp-create-tile-hint">
              Collect scenes across episodes, reorder them, and export together.
            </span>
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="sp-gallery-no-match">No Scenepacks match "{query}".</div>
      ) : (
        <div className="sp-gallery-grid">
          {filtered.map((pack) => {
            const dur = formatPackDuration(pack.clips);
            const isPinned = activeTargetId === pack.id;
            return (
              <button
                key={pack.id}
                type="button"
                className={`sp-card${isPinned ? " is-pinned" : ""}`}
                onClick={() => openPack(pack.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const x = Math.min(e.clientX, window.innerWidth - 210);
                  const y = Math.min(e.clientY, window.innerHeight - 210);
                  setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), packId: pack.id });
                }}
              >
                <div className="sp-card-cover">
                  <PackCoverCollage pack={pack} />
                  {isPinned && (
                    <span className="sp-card-pin-badge" title="Pinned quick-add target">
                      <FaThumbtack aria-hidden="true" /> Quick Target
                    </span>
                  )}
                </div>
                <div className="sp-card-body">
                  <span className="sp-card-name">{pack.name}</span>
                  <span className="sp-card-meta">
                    {pack.clips.length === 0
                      ? "No clips yet"
                      : `${pack.clips.length} ${pack.clips.length === 1 ? "clip" : "clips"}${dur ? ` · ${dur}` : ""}`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {contextMenu && (() => {
        const target = scenepacks.find((sp) => sp.id === contextMenu.packId);
        if (!target) return null;
        const isPinned = activeTargetId === target.id;
        return (
          <div
            className="episode-context-menu"
            style={{ position: "fixed", left: contextMenu.x, top: contextMenu.y, zIndex: 1000 }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                setContextMenu(null);
                openPack(target.id);
              }}
            >
              <FaFolderOpen aria-hidden="true" /> Open Scenepack
            </button>
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                setContextMenu(null);
                setActiveTargetScenepackId(isPinned ? null : target.id);
              }}
            >
              <FaThumbtack aria-hidden="true" />{" "}
              {isPinned ? "Unpin Quick Target" : "Pin as Quick Target"}
            </button>
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                setContextMenu(null);
                setRenameTargetId(target.id);
                setRenameValue(target.name);
              }}
            >
              <FaEdit aria-hidden="true" /> Rename
            </button>
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                setContextMenu(null);
                setThumbnailTargetId(target.id);
              }}
            >
              <FaImage aria-hidden="true" /> Change Thumbnail
            </button>
            <button
              type="button"
              className="episode-context-menu-item danger"
              onClick={() => {
                setContextMenu(null);
                setDeleteTarget({ id: target.id, name: target.name, kind: "scenepack" });
              }}
            >
              <FaTrash aria-hidden="true" /> Delete Scenepack
            </button>
          </div>
        );
      })()}

      {renameTargetId && (
        <RenameItemModal
          name={renameValue}
          onNameChange={setRenameValue}
          onRename={() => {
            const trimmed = renameValue.trim();
            if (trimmed) renameScenepack(renameTargetId, trimmed);
            setRenameTargetId(null);
          }}
          onClose={() => setRenameTargetId(null)}
        />
      )}

      {thumbnailTargetId && (
        <ScenepackThumbnailModal
          scenepackId={thumbnailTargetId}
          currentThumbnail={
            scenepacks.find((sp) => sp.id === thumbnailTargetId)?.thumbnail ?? null
          }
          onClose={() => setThumbnailTargetId(null)}
          onSaved={(thumbnail) => setScenepackThumbnail(thumbnailTargetId, thumbnail)}
        />
      )}

      {deleteTarget && (
        <DeleteItemModal
          target={deleteTarget}
          onConfirm={() => {
            const id = deleteTarget.id;
            removeScenepack(id);
            const customPath = useGeneralSettingsStore.getState().episodesPath;
            void invoke("delete_scenepack_storage", {
              scenepackId: id,
              customPath,
            }).catch(() => {});
            setDeleteTarget(null);
          }}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

export default ScenepacksGallery;
