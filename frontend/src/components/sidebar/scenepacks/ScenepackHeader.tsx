import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FaArrowLeft, FaFilm, FaFolderOpen, FaPlus, FaThumbtack } from "react-icons/fa";
import { SceneScoutIcon } from "../../icons/animated";

import { useScenepacksStore } from "../../../stores/scenepackStore";
import { useUIStateStore } from "../../../stores/UIStore";
import { useEscapeToClose } from "../../common/useEscapeToClose";
import { addClipsToScenepack } from "../../../utils/scenepackAdd";
import { VIDEO_EXTENSIONS } from "../../../utils/videoExtensions";
import { formatPackDuration } from "./ScenepacksHero";
import AddClipsToPackModal from "./AddClipsToPackModal";
import type { ScenepackEntry } from "../../../types/domain";

export async function pickVideoFilesForPack(packId: string) {
  const picked = await open({
    multiple: true,
    filters: [{ name: "Video files", extensions: [...VIDEO_EXTENSIONS] }],
  });
  if (!picked) return;
  const paths = Array.isArray(picked) ? picked : [picked];
  if (paths.length === 0) return;
  const clips = paths.map((path, i) => ({
    id: `pick_${Date.now()}_${i}`,
    src: path,
    originalPath: path,
    clipPath: path,
    thumbnail: "",
    originalName: path.split(/[/\\]/).pop() ?? path,
    sceneIndex: i,
  }));
  addClipsToScenepack(clips, packId, null);
}

/** Compact workspace header bar shown above an opened Scenepack's clip grid */
export function ScenepackHeader({ pack }: { pack: ScenepackEntry }) {
  const setOpenedScenepackId = useScenepacksStore((s) => s.setOpenedScenepackId);
  const renameScenepack = useScenepacksStore((s) => s.renameScenepack);
  const activeTargetId = useScenepacksStore((s) => s.activeTargetScenepackId);
  const setActiveTargetScenepackId = useScenepacksStore((s) => s.setActiveTargetScenepackId);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(pack.name);
  const [addModalOpen, setAddModalOpen] = useState(false);

  const isPinned = activeTargetId === pack.id;
  const dur = formatPackDuration(pack.clips);

  useEscapeToClose(() => {
    setDraft(pack.name);
    setEditing(false);
  }, editing);

  const commitRename = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== pack.name) renameScenepack(pack.id, trimmed);
    setEditing(false);
  };

  return (
    <div className="sp-open-header">
      <div className="sp-open-header-left">
        <button
          type="button"
          className="sp-open-back-btn"
          onClick={() => setOpenedScenepackId(null)}
          title="Back to all Scenepacks"
        >
          <FaArrowLeft aria-hidden="true" /> All Scenepacks
        </button>

        {editing ? (
          <input
            type="text"
            className="sp-open-rename-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDraft(pack.name);
                setEditing(false);
              }
            }}
            autoFocus
          />
        ) : (
          <button
            type="button"
            className="sp-open-title-btn"
            onClick={() => {
              setDraft(pack.name);
              setEditing(true);
            }}
            title="Click to rename"
          >
            {pack.name}
          </button>
        )}

        <span className="sp-open-meta">
          {pack.clips.length} {pack.clips.length === 1 ? "clip" : "clips"}
          {dur ? ` · ${dur}` : ""}
        </span>
      </div>

      <div className="sp-open-header-actions" data-scenepacks-tour="pack-header-actions">
        <button
          type="button"
          className={`sp-open-action-btn${isPinned ? " is-active" : ""}`}
          onClick={() => setActiveTargetScenepackId(isPinned ? null : pack.id)}
          title={
            isPinned
              ? "Unpin quick-add target"
              : "Pin this Scenepack so you can add selected clips to it in 1 click from Library or Scene Scout"
          }
        >
          <FaThumbtack aria-hidden="true" /> {isPinned ? "Pinned Target" : "Pin Quick Target"}
        </button>
        <button
          type="button"
          className="episode-modal-btn primary sp-open-add-btn"
          onClick={() => setAddModalOpen(true)}
        >
          <FaPlus aria-hidden="true" /> Add Clips
        </button>
      </div>
      {addModalOpen && <AddClipsToPackModal pack={pack} onClose={() => setAddModalOpen(false)} />}
    </div>
  );
}

/** Dashed drop zone shown when an opened Scenepack has no clips yet */
export function ScenepackEmptyDropZone({ pack }: { pack: ScenepackEntry }) {
  const setActivePage = useUIStateStore((s) => s.setActivePage);
  const dragging = useUIStateStore((s) => s.isDragging);
  const [addModalOpen, setAddModalOpen] = useState(false);

  return (
    <div className="sp-empty-drop-wrap">
      <div className={`sp-empty-drop${dragging ? " is-dragging" : ""}`}>
        <div className="sp-empty-drop-icon">
          <FaFolderOpen aria-hidden="true" />
        </div>
        <h3 className="sp-empty-drop-title">
          {dragging ? `Drop videos to add to "${pack.name}"` : "No clips in this Scenepack yet"}
        </h3>
        <p className="sp-empty-drop-sub">
          Drop video files straight into this window, pick clips from your <b>Library</b>, or right-click any
          clip in <b>Scene Scout</b>.
        </p>
        <div className="sp-empty-drop-actions">
          <button
            type="button"
            className="episode-modal-btn primary"
            onClick={() => setAddModalOpen(true)}
          >
            <FaPlus aria-hidden="true" /> Add Clips
          </button>
          <button type="button" className="episode-modal-btn" onClick={() => setActivePage("home")}>
            <FaFilm aria-hidden="true" /> Go to Library
          </button>
          <button type="button" className="episode-modal-btn" onClick={() => setActivePage("sceneScout")}>
            <SceneScoutIcon aria-hidden="true" /> Open Scene Scout
          </button>
        </div>
      </div>
      {addModalOpen && <AddClipsToPackModal pack={pack} onClose={() => setAddModalOpen(false)} />}
    </div>
  );
}
