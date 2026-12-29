import { getRevealInFileManagerLabel } from "../../../utils/platformUtils";
import { useTranslation } from "react-i18next";
import {
  FaEdit,
  FaFolder,
  FaFolderOpen,
  FaFolderPlus,
  FaImage,
  FaLayerGroup,
  FaPlus,
  FaTimes,
  FaTrash,
} from "react-icons/fa";
import ContextMenu from "../../common/ContextMenu";
import type { ScenepackEntry, ScenepackFolder } from "../../../types/domain";
import { revealScenepackStorage } from "../../../utils/scenepackStorage";
import type { ConfirmDelete, NewItemModal, RenameModal } from "./ScenepackModals";

export type ItemMenu = { id: string; kind: "scenepack" | "folder"; x: number; y: number };
export type PanelMenu = { x: number; y: number };

type Actions = {
  openScenepack: (id: string) => void;
  moveScenepackToFolder: (packId: string, folderId: string | null) => void;
  setNewItemModal: (modal: NewItemModal | null) => void;
  setRenameModal: (modal: RenameModal | null) => void;
  setConfirmDelete: (target: ConfirmDelete) => void;
  setNewItemName: (name: string) => void;
  setModalFolderId: (id: string | null) => void;
  setThumbnailModal: (id: string | null) => void;
  setMultiSelectedIds: (ids: Set<string>) => void;
  close: () => void;
};

export function PanelContextMenu({
  menu,
  actions,
}: {
  menu: PanelMenu;
  actions: Pick<Actions, "setNewItemModal" | "setNewItemName" | "setModalFolderId" | "close">;
}) {
  const { t } = useTranslation("library");
  const add = (kind: "scenepack" | "folder") => () => {
    actions.setNewItemModal({ kind, parentId: null });
    actions.setNewItemName("");
    actions.setModalFolderId(null);
    actions.close();
  };

  return (
    <ContextMenu
      id="scenepack-panel-empty"
      x={menu.x}
      y={menu.y}
      onClose={actions.close}
    >
      <button type="button" className="episode-context-menu-item" onClick={add("scenepack")}>
        <FaPlus aria-hidden="true" />
        {t("scenepacks.menu.addScenepack")}
      </button>
      <button type="button" className="episode-context-menu-item" onClick={add("folder")}>
        <FaFolderPlus aria-hidden="true" />
        {t("episodePanel.menu.addFolder")}
      </button>
    </ContextMenu>
  );
}

export function ScenepackContextMenu({
  menu,
  scenepacks,
  folders,
  multiSelectedIds,
  actions,
}: {
  menu: ItemMenu;
  scenepacks: ScenepackEntry[];
  folders: ScenepackFolder[];
  multiSelectedIds: Set<string>;
  actions: Actions;
}) {
  const { t } = useTranslation("library");
  const pack = scenepacks.find((sp) => sp.id === menu.id);
  const isMulti = multiSelectedIds.size > 1 && multiSelectedIds.has(menu.id);

  return (
    <ContextMenu
      id="scenepack-panel-item"
      x={menu.x}
      y={menu.y}
      onClose={actions.close}
    >
      {isMulti ? (
        <>
          <button
            type="button"
            className="episode-context-menu-item danger"
            onClick={() => {
              const ids = [...multiSelectedIds];
              actions.setConfirmDelete({
                kind: "scenepacks",
                ids,
                name: t("scenepacks.scenepackCount", {
                  count: ids.length,
                  defaultValue: "{{count}} scenepacks",
                }),
              });
              actions.setMultiSelectedIds(new Set());
              actions.close();
            }}
          >
            <FaTrash aria-hidden="true" />
            {t("scenepacks.menu.deleteScenepacks", {
              count: multiSelectedIds.size,
              defaultValue: "Delete {{count}} scenepacks",
            })}
          </button>

          {folders.length > 0 && (
            <>
              <div className="episode-context-menu-separator" />
              <div className="episode-context-menu-label">{t("scenepacks.menu.moveTo")}</div>

              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  for (const id of multiSelectedIds) {
                    actions.moveScenepackToFolder(id, null);
                  }
                  actions.setMultiSelectedIds(new Set());
                  actions.close();
                }}
              >
                <FaTimes aria-hidden="true" />
                {t("scenepacks.menu.noFolder")}
              </button>

              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    for (const id of multiSelectedIds) {
                      actions.moveScenepackToFolder(id, folder.id);
                    }
                    actions.setMultiSelectedIds(new Set());
                    actions.close();
                  }}
                >
                  <FaFolder aria-hidden="true" />
                  {folder.name}
                </button>
              ))}
            </>
          )}
        </>
      ) : (
        <>
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              actions.openScenepack(menu.id);
              actions.close();
            }}
          >
            <FaLayerGroup aria-hidden="true" />
            {t("scenepacks.menu.open")}
          </button>

          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              if (pack) void revealScenepackStorage(pack);
              actions.close();
            }}
          >
            <FaFolderOpen aria-hidden="true" />
            {getRevealInFileManagerLabel()}
          </button>

          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              const currentName = pack?.name ?? "";
              actions.setRenameModal({ id: menu.id, kind: "scenepack", currentName });
              actions.setNewItemName(currentName);
              actions.close();
            }}
          >
            <FaEdit aria-hidden="true" />
            {t("common:rename")}
          </button>

          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              actions.setThumbnailModal(menu.id);
              actions.close();
            }}
          >
            <FaImage aria-hidden="true" />
            {t("scenepacks.menu.changeThumbnail")}
          </button>

          <button
            type="button"
            className="episode-context-menu-item danger"
            onClick={() => {
              actions.setConfirmDelete({ kind: "scenepack", id: menu.id, name: pack?.name ?? "" });
              actions.close();
            }}
          >
            <FaTrash aria-hidden="true" />
            {t("common:delete")}
          </button>

          {folders.length > 0 && (
            <>
              <div className="episode-context-menu-separator" />
              <div className="episode-context-menu-label">{t("scenepacks.menu.moveTo")}</div>

              {pack?.folderId && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    actions.moveScenepackToFolder(menu.id, null);
                    actions.close();
                  }}
                >
                  <FaTimes aria-hidden="true" />
                  {t("scenepacks.menu.noFolder")}
                </button>
              )}

              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    actions.moveScenepackToFolder(menu.id, folder.id);
                    actions.close();
                  }}
                >
                  <FaFolder aria-hidden="true" />
                  {folder.name}
                </button>
              ))}
            </>
          )}
        </>
      )}
    </ContextMenu>
  );
}

export function FolderContextMenu({
  menu,
  folders,
  actions,
}: {
  menu: ItemMenu;
  folders: ScenepackFolder[];
  actions: Actions;
}) {
  const { t } = useTranslation("library");
  const addInside = (kind: "scenepack" | "folder") => () => {
    actions.setNewItemModal({ kind, parentId: menu.id });
    actions.setNewItemName("");
    actions.setModalFolderId(menu.id);
    actions.close();
  };

  return (
    <ContextMenu
      id="scenepack-panel-item"
      x={menu.x}
      y={menu.y}
      onClose={actions.close}
    >
      <button type="button" className="episode-context-menu-item" onClick={addInside("folder")}>
        <FaFolderPlus aria-hidden="true" />
        {t("episodePanel.menu.addSubfolder")}
      </button>
      <button type="button" className="episode-context-menu-item" onClick={addInside("scenepack")}>
        <FaPlus aria-hidden="true" />
        {t("scenepacks.menu.addScenepack")}
      </button>

      <button
        type="button"
        className="episode-context-menu-item"
        onClick={() => {
          const currentName = folders.find((f) => f.id === menu.id)?.name ?? "";
          actions.setRenameModal({ id: menu.id, kind: "folder", currentName });
          actions.setNewItemName(currentName);
          actions.close();
        }}
      >
        <FaEdit aria-hidden="true" />
        {t("common:rename")}
      </button>

      <button
        type="button"
        className="episode-context-menu-item danger"
        onClick={() => {
          const name = folders.find((f) => f.id === menu.id)?.name ?? "";
          actions.setConfirmDelete({ kind: "folder", id: menu.id, name });
          actions.close();
        }}
      >
        <FaTrash aria-hidden="true" />
        {t("common:delete")}
      </button>
    </ContextMenu>
  );
}
