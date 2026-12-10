import { getRevealInFileManagerLabel } from "../../../utils/platformUtils";
// episode panel context menu renderer
import type React from "react";
import { useTranslation } from "react-i18next";
import { FaEdit, FaFolder, FaFolderOpen, FaFolderPlus, FaTrash } from "react-icons/fa";
import ContextMenu from "../../common/ContextMenu";
import type {
  EpisodeContextMenuState,
  FolderContextMenuState,
  PanelContextMenuState,
} from "../types";

type EpisodePanelContextMenusProps = {
  contextMenu: EpisodeContextMenuState | null;
  folderContextMenu: FolderContextMenuState | null;
  panelContextMenu: PanelContextMenuState | null;

  multiSelectedIds: Set<string>;
  episodeFolders: { id: string; name: string }[];

  setContextMenu: React.Dispatch<React.SetStateAction<EpisodeContextMenuState | null>>;
  setFolderContextMenu: React.Dispatch<React.SetStateAction<FolderContextMenuState | null>>;
  setPanelContextMenu: React.Dispatch<React.SetStateAction<PanelContextMenuState | null>>;
  setMultiSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;

  openNewFolderModal: (parentFolderId: string | null) => void;
  openRenameEpisodeModal: (episodeId: string) => void;
  openRenameFolderModal: (folderId: string) => void;

  onRevealEpisode: (episodeId: string) => void | Promise<void>;
  onDeleteEpisode: (episodeId: string) => void | Promise<void>;
  onDeleteFolder: (folderId: string) => void;
  onMoveEpisodeToFolder: (episodeId: string, folderId: string | null) => void;
};

export default function EpisodePanelContextMenus({
  contextMenu,
  folderContextMenu,
  panelContextMenu,
  multiSelectedIds,
  episodeFolders,
  setContextMenu,
  setFolderContextMenu,
  setPanelContextMenu,
  setMultiSelectedIds,
  openNewFolderModal,
  openRenameEpisodeModal,
  openRenameFolderModal,
  onRevealEpisode,
  onDeleteEpisode,
  onDeleteFolder,
  onMoveEpisodeToFolder,
}: EpisodePanelContextMenusProps) {
  const { t } = useTranslation("library");
  return (
    <>
      {panelContextMenu && (
        <ContextMenu
          id="episode-panel-empty"
          x={panelContextMenu.x}
          y={panelContextMenu.y}
          onClose={() => setPanelContextMenu(null)}
        >
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              openNewFolderModal(null);
              setPanelContextMenu(null);
            }}
          >
            <FaFolderPlus aria-hidden="true" />
            {t("episodePanel.menu.addFolder")}
          </button>
        </ContextMenu>
      )}

      {contextMenu && (
        <ContextMenu
          id="episode-panel-item"
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
        >
          {multiSelectedIds.size > 1 && multiSelectedIds.has(contextMenu.episodeId) ? (
            <>
              <button
                type="button"
                className="episode-context-menu-item danger"
                onClick={() => {
                  void onDeleteEpisode(contextMenu.episodeId);
                  setMultiSelectedIds(new Set());
                  setContextMenu(null);
                }}
              >
                <FaTrash aria-hidden="true" />
                {t("episodePanel.menu.deleteEpisodes", { count: multiSelectedIds.size })}
              </button>

              {/* Only worth a divider when there is a folder list under it;
                  with no folders it was a rule hanging off the bottom of the
                  menu with nothing to separate. */}
              {episodeFolders.length > 0 && (
                <div className="episode-context-menu-separator" />
              )}

              {episodeFolders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    for (const id of multiSelectedIds) {
                      onMoveEpisodeToFolder(id, folder.id);
                    }

                    setMultiSelectedIds(new Set());
                    setContextMenu(null);
                  }}
                >
                  <FaFolder aria-hidden="true" />
                  {folder.name}
                </button>
              ))}
            </>
          ) : (
            <>
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  void onRevealEpisode(contextMenu.episodeId);
                  setContextMenu(null);
                }}
              >
                <FaFolderOpen aria-hidden="true" />
                {getRevealInFileManagerLabel()}
              </button>

              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  openRenameEpisodeModal(contextMenu.episodeId);
                  setContextMenu(null);
                }}
              >
                <FaEdit aria-hidden="true" />
                {t("common:rename")}
              </button>

              <button
                type="button"
                className="episode-context-menu-item danger"
                onClick={() => {
                  void onDeleteEpisode(contextMenu.episodeId);
                  setContextMenu(null);
                }}
              >
                <FaTrash aria-hidden="true" />
                {t("common:delete")}
              </button>
            </>
          )}
        </ContextMenu>
      )}

      {folderContextMenu && (
        <ContextMenu
          id="episode-panel-item"
          x={folderContextMenu.x}
          y={folderContextMenu.y}
          onClose={() => setFolderContextMenu(null)}
        >
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              openNewFolderModal(folderContextMenu.folderId);
              setFolderContextMenu(null);
            }}
          >
            <FaFolderPlus aria-hidden="true" />
            {t("episodePanel.menu.addSubfolder")}
          </button>

          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              openRenameFolderModal(folderContextMenu.folderId);
              setFolderContextMenu(null);
            }}
          >
            <FaEdit aria-hidden="true" />
            {t("common:rename")}
          </button>

          <button
            type="button"
            className="episode-context-menu-item danger"
            onClick={() => {
              onDeleteFolder(folderContextMenu.folderId);
              setFolderContextMenu(null);
            }}
          >
            <FaTrash aria-hidden="true" />
            {t("common:delete")}
          </button>
        </ContextMenu>
      )}
    </>
  );
}