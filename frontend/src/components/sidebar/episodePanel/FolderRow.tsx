import type React from "react";
import { useTranslation } from "react-i18next";
import { FaChevronRight } from "../../icons/animated";
import Tooltip from "../../common/Tooltip";
import HoverMarqueeText from "../../common/HoverMarqueeText";
import type { EpisodePanelProps, PointerDragSource } from "../types";

type Folder = EpisodePanelProps["episodeFolders"][number];

type FolderRowProps = {
  folder: Folder;
  depth: number;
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
};

export default function FolderRow({
  folder,
  depth,
  isSelected,
  isDropTarget,
  beginPointerDrag,
  handleClickWithOptionalDouble,
  openFolderContextMenu,
  onSelectFolder,
  onToggleFolderExpanded,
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
      style={{ paddingLeft: `${8 + depth * 12}px` }}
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
    </div>
  );
}