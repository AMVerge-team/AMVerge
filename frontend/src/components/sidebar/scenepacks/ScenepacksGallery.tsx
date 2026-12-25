import { useMemo, useState } from "react";
import { FaEdit, FaFolder, FaImage, FaLayerGroup, FaPlus, FaSearch, FaThumbtack, FaTrash } from "react-icons/fa";

import ContextMenu from "../../common/ContextMenu";
import { useScenepacksStore } from "../../../stores/scenepackStore";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import { useCharacterStore } from "../../../stores/characterStore";
import { CharacterScanIcon } from "../../scenepacks/CharacterBuildModal";
import ScenepacksInfoButton from "./ScenepacksInfoButton";
import { imageThumbnail, mediaSrc } from "../../../utils/mediaSrc";
import { formatPackDuration } from "./ScenepacksHero";
import type { ScenepackEntry } from "../../../types/domain";

function PackCoverCollage({ pack }: { pack: ScenepackEntry }) {
  const customCover = imageThumbnail(pack.thumbnail);
  const [brokenCover, setBrokenCover] = useState<string | null>(null);
  if (customCover && brokenCover !== customCover) {
    return (
      <img
        className="sp-card-cover-single"
        src={mediaSrc(customCover)}
        alt=""
        loading="lazy"
        onError={() => setBrokenCover(customCover)}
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
  const setActiveTargetScenepackId = useScenepacksStore((s) => s.setActiveTargetScenepackId);
  const setOpenedScenepackId = useScenepacksStore((s) => s.setOpenedScenepackId);
  const setSelectedScenepackId = useScenepacksStore((s) => s.setSelectedScenepackId);

  const characterRecognitionEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  const charReadyScope = useCharacterStore((s) => s.lastCompletedScanScopeKey);
  const charModalOpen = useCharacterStore((s) => s.modalOpen);

  const [query, setQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [cardMenu, setCardMenu] = useState<{ packId: string; x: number; y: number } | null>(null);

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
              {charReadyScope && !charModalOpen ? (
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
          <ScenepacksInfoButton />
        </div>
      </div>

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
          <div className="sp-create-tile">
            <span className="sp-create-tile-plus" aria-hidden="true">
              <FaPlus />
            </span>
            <button
              type="button"
              className="sp-create-tile-label"
              data-scenepacks-tour="hero-create-btn"
              onClick={triggerCreateModal}
            >
              Create your first Scenepack
            </button>
            <span className="sp-create-tile-hint">
              Collect scenes across episodes, reorder them, and export together.
            </span>
          </div>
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
                  setCardMenu({ packId: pack.id, x: e.clientX, y: e.clientY });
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

      {cardMenu && (() => {
        const pack = scenepacks.find((p) => p.id === cardMenu.packId);
        if (!pack) return null;
        const isPinned = activeTargetId === pack.id;
        const dispatchAction = (action: "rename" | "thumbnail" | "delete") => {
          setCardMenu(null);
          window.dispatchEvent(
            new CustomEvent("amverge:scenepack-action", { detail: { action, id: pack.id } })
          );
        };
        return (
          <ContextMenu
            id="scenepacks-gallery"
            x={cardMenu.x}
            y={cardMenu.y}
            onClose={() => setCardMenu(null)}
          >
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                setCardMenu(null);
                openPack(pack.id);
              }}
            >
              <FaLayerGroup aria-hidden="true" />
              Open Scenepack
            </button>
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                setActiveTargetScenepackId(isPinned ? null : pack.id);
                setCardMenu(null);
              }}
            >
              <FaThumbtack aria-hidden="true" />
              {isPinned ? "Unpin as Quick Target" : "Pin as Quick Target"}
            </button>
            <div className="episode-context-menu-separator" />
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => dispatchAction("rename")}
            >
              <FaEdit aria-hidden="true" />
              Rename
            </button>
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => dispatchAction("thumbnail")}
            >
              <FaImage aria-hidden="true" />
              Change Thumbnail
            </button>
            <div className="episode-context-menu-separator" />
            <button
              type="button"
              className="episode-context-menu-item danger"
              onClick={() => dispatchAction("delete")}
            >
              <FaTrash aria-hidden="true" />
              Delete Scenepack
            </button>
          </ContextMenu>
        );
      })()}
    </div>
  );
}

export default ScenepacksGallery;
