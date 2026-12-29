import { getRevealInFileManagerLabel } from "../../../utils/platformUtils";
// episode panel context menu renderer
import type React from "react";
import { useTranslation } from "react-i18next";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import { useAppStateStore } from "../../../stores/appStore";
import { useEpisodePanelMetadataStore } from "../../../stores/episodeStore";
import { FaCheck, FaEdit, FaFolder, FaFolderOpen, FaFolderPlus, FaSyncAlt, FaTimes, FaTrash, FaUserPlus } from "react-icons/fa";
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
  onFindCharacters: (episodeIds: string[]) => void;
  contextMenuDetectionMethod: "transnetv2_gpu" | "keyframe_detection" | "none" | null;
  onRedetectEpisode: (
    episodeId: string,
    targetMethod: "keyframe_detection" | "transnetv2_gpu"
  ) => void | Promise<void>;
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
  contextMenuDetectionMethod,
  onRedetectEpisode,
  onDeleteEpisode,
  onDeleteFolder,
  onMoveEpisodeToFolder,
}: EpisodePanelContextMenusProps) {
  const { t } = useTranslation("library");
  const characterRecognitionEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  const contextSelectedCount = useAppStateStore((s) =>
    contextMenu ? (s.selectedClipsByEpisode[contextMenu.episodeId]?.length ?? 0) : 0
  );
  const contextIsExported = useEpisodePanelMetadataStore((s) =>
    contextMenu ? Boolean(s.exportedEpisodeIds[contextMenu.episodeId]) : false
  );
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
              {characterRecognitionEnabled && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    onFindCharacters([...multiSelectedIds]);
                    setContextMenu(null);
                  }}
                >
                  <FaUserPlus aria-hidden="true" />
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
              {characterRecognitionEnabled && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    onFindCharacters([contextMenu.episodeId]);
                    setContextMenu(null);
                  }}
                >
                  <FaUserPlus aria-hidden="true" />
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

              {(contextMenuDetectionMethod === "keyframe_detection" ||
                contextMenuDetectionMethod === "transnetv2_gpu") && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    const targetMethod =
                      contextMenuDetectionMethod === "keyframe_detection"
                        ? "transnetv2_gpu"
                        : "keyframe_detection";
                    setContextMenu(null);
                    void onRedetectEpisode(contextMenu.episodeId, targetMethod);
                  }}
                >
                  <FaSyncAlt aria-hidden="true" />
                  {contextMenuDetectionMethod === "keyframe_detection"
                    ? t("episodePanel.menu.redetectWithAi")
                    : t("episodePanel.menu.redetectWithKeyframe")}
                </button>
              )}

              {contextSelectedCount > 0 && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    useAppStateStore.getState().clearEpisodeSelection(contextMenu.episodeId);
                    setContextMenu(null);
                  }}
                >
                  <FaTimes aria-hidden="true" />
                  {t("episodePanel.menu.clearSelectedClips")}
                </button>
              )}

              {contextIsExported && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    useEpisodePanelMetadataStore.getState().clearEpisodeExported(contextMenu.episodeId);
                    setContextMenu(null);
                  }}
                >
                  <FaCheck aria-hidden="true" />
                  {t("episodePanel.menu.clearExportedMark")}
                </button>
              )}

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