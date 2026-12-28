import type React from "react";
import { useTranslation } from "react-i18next";
import { FaChevronRight, FaTrashAlt } from "../../icons/animated";
import Tooltip from "../../common/Tooltip";
import HoverMarqueeText from "../../common/HoverMarqueeText";
import type { EpisodePanelProps, PointerDragSource } from "../types";

type Folder = EpisodePanelProps["episodeFolders"][number];

type FolderRowProps = {
  folder: Folder;
  depth: number;
  clipCount: number;
  isSelected: boolean;
  isDropTarget: boolean;

  beginPointerDrag: (
    source: PointerDragSource
  ) => (e: React.PointerEvent) => void;

  handleClickWithOptionalDouble: (opts: {
    key: string;
    onSingle: () => void;
    onDouble: () => void;
  }) => () => void;

  openFolderContextMenu: (folderId: string, e: React.MouseEvent) => void;
  onSelectFolder: (folderId: string | null) => void;
  onToggleFolderExpanded: (folderId: string) => void;
  onDeleteFolder?: (folderId: string) => void;
};

export default function FolderRow({
  folder,
  depth,
  clipCount,
  isSelected,
  isDropTarget,
  beginPointerDrag,
  handleClickWithOptionalDouble,
  openFolderContextMenu,
  onSelectFolder,
  onToggleFolderExpanded,
  onDeleteFolder,
}: FolderRowProps) {
  const { t } = useTranslation("library");
  const folderRowClass =
    (isSelected
      ? "episode-panel-row folder-row is-selected"
      : "episode-panel-row folder-row") + (isDropTarget ? " is-drop-target" : "");

  return (
    <div
      className={folderRowClass}
      data-folder-id={folder.id}
      onPointerDown={beginPointerDrag({ type: "folder", id: folder.id })}
      onClick={handleClickWithOptionalDouble({
        key: `folder:${folder.id}`,
        onSingle: () => onSelectFolder(folder.id),
        onDouble: () => {
          onToggleFolderExpanded(folder.id);
          onSelectFolder(null);
        },
      })}
      onContextMenu={(e) => openFolderContextMenu(folder.id, e)}
      style={{ paddingLeft: `${8 + Math.min(depth, 4) * 10}px` }}
    >
      <Tooltip
        content={folder.isExpanded ? t("episodePanel.row.collapseFolder") : t("episodePanel.row.expandFolder")}
        side="right"
      >
        <button
          type="button"
          className={
            folder.isExpanded
              ? "episode-panel-caret is-expanded"
              : "episode-panel-caret"
          }
          draggable={false}
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFolderExpanded(folder.id);
          }}
          aria-label={folder.isExpanded ? t("episodePanel.row.collapseFolder") : t("episodePanel.row.expandFolder")}
        >
          <FaChevronRight className="episode-panel-caret-icon" aria-hidden="true" />
        </button>
      </Tooltip>

      <HoverMarqueeText
        text={folder.name}
        className="episode-panel-folder-name"
        hoverTargetSelector=".episode-panel-row"
      />
      <span className="episode-panel-count">{clipCount}</span>
      <Tooltip content={t("common:delete")} side="right">
        <button
          type="button"
          className="episode-panel-import-icon episode-folder-btn episode-delete-btn episode-row-hover-action"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDeleteFolder?.(folder.id);
          }}
          aria-label={t("common:delete")}
        >
          <FaTrashAlt aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
}