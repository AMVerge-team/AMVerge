import { getRevealInFileManagerLabel } from "../../../utils/platformUtils";
// episode panel context menu renderer
import type React from "react";
import { useTranslation } from "react-i18next";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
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
  onFindCharacters: (episodeIds: string[]) => void;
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
  onFindCharacters,
  onDeleteEpisode,
  onDeleteFolder,
  onMoveEpisodeToFolder,
}: EpisodePanelContextMenusProps) {
  const { t } = useTranslation("library");
  const characterRecognitionEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  return (
    <>
      {panelContextMenu && (
        <div
          className="episode-context-menu"
          style={{ left: panelContextMenu.x, top: panelContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              openNewFolderModal(null);
              setPanelContextMenu(null);
            }}
          >
            {t("episodePanel.menu.addFolder")}
          </button>
        </div>
      )}

      {contextMenu && (
        <div
          className="episode-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {multiSelectedIds.size > 1 && multiSelectedIds.has(contextMenu.episodeId) ? (
            <>
              {characterRecognitionEnabled && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    onFindCharacters([...multiSelectedIds]);
                    setContextMenu(null);
                  }}
                >
                  Find Characters ({multiSelectedIds.size})
                </button>
              )}

              <button
                type="button"
                className="episode-context-menu-item danger"
                onClick={() => {
                  void onDeleteEpisode(contextMenu.episodeId);
                  setMultiSelectedIds(new Set());
                  setContextMenu(null);
                }}
              >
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
                  {folder.name}
                </button>
              ))}
            </>
          ) : (
            <>
              {characterRecognitionEnabled && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    onFindCharacters([contextMenu.episodeId]);
                    setContextMenu(null);
                  }}
                >
                  Find Characters
                </button>
              )}

              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  void onRevealEpisode(contextMenu.episodeId);
                  setContextMenu(null);
                }}
              >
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
                {t("common:delete")}
              </button>
            </>
          )}
        </div>
      )}

      {folderContextMenu && (
        <div
          className="episode-context-menu"
          style={{ left: folderContextMenu.x, top: folderContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              openNewFolderModal(folderContextMenu.folderId);
              setFolderContextMenu(null);
            }}
          >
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
            {t("common:delete")}
          </button>
        </div>
      )}
    </>
  );
}