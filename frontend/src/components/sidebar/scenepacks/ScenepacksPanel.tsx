import { getRevealInFileManagerLabel } from "../../../utils/platformUtils";
import type React from "react";
import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { FaChevronRight, FaLayerGroup, FaFolderPlus, FaSortAlphaDown, FaSortAlphaUp, FaTrashAlt, FaSearch, FaTimes, FaSpinner, FaFolderOpen } from '../../icons/animated';
import { invoke } from "@tauri-apps/api/core";
import Tooltip from "../../common/Tooltip";
import HoverMarqueeText from "../../common/HoverMarqueeText";
import { useScenepacksStore } from "../../../stores/scenepackStore";
import { countPendingForPack, useScenepackPendingStore } from "../../../stores/scenepackPendingStore";
import { revealScenepackStorage } from "../../../utils/scenepackStorage";
import { mediaSrc } from "../../../utils/mediaSrc";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import { useUIStateStore } from "../../../stores/UIStore";
import type { ScenepackEntry, ScenepackFolder } from "../../../types/domain";
import ScenepackThumbnailModal from "./ScenepackThumbnailModal";
import { useContextMenuStore } from "../../../stores/contextMenuStore";
import { scenepackCover, useScenepackStructure } from "./useScenepackStructure";
import useEpisodePanelDragDrop from "../hooks/useEpisodePanelDragDrop";
import {
  ConfirmDelete,
  DeleteItemModal,
  NewItemModal as NewItemModalView,
  NewItemModal as NewItemModalType,
  RenameItemModal,
  RenameModal,
} from "./ScenepackModals";
import {
  FolderContextMenu,
  ItemMenu,
  PanelContextMenu,
  PanelMenu,
  ScenepackContextMenu,
} from "./ScenepackContextMenus";

const DOUBLE_CLICK_MS = 260;
const ROW_INDENT_PX = 12;

export function ScenepacksPanel() {
  const { t } = useTranslation("library");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const clickGestureRef = useRef<{ key: string | null; ts: number }>({ key: null, ts: 0 });
  const lastClickedScenepackRef = useRef<string | null>(null);
  const [nextSortDirection, setNextSortDirection] = useState<"asc" | "desc">("asc");
  const [multiSelectedIds, setMultiSelectedIds] = useState<Set<string>>(new Set());

  const setActivePage = useUIStateStore((s) => s.setActivePage);

  const {
    scenepacks,
    scenepackFolders,
    selectedScenepackId,
    selectedScenepackFolderId,
    openedScenepackId,
    setSelectedScenepackId,
    setSelectedScenepackFolderId,
    setOpenedScenepackId,
    addScenepack,
    removeScenepack,
    renameScenepack,
    setScenepackThumbnail,
    addScenepackFolder,
    moveScenepackToFolder,
    moveScenepack,
    removeScenepackFolder,
    renameScenepackFolder,
    toggleScenepackFolderExpanded,
    moveScenepackFolder,
    sortScenepacks,
  } = useScenepacksStore();

  const { folderById, foldersByParentId, scenepacksByFolderId, rootScenepacks } =
    useScenepackStructure(scenepacks, scenepackFolders);

  // clips still being cut into a pack, so a row can say so while it happens
  const pending = useScenepackPendingStore((s) => s.pending);

  const [newItemModal, setNewItemModal] = useState<NewItemModalType | null>(null);
  const [newItemName, setNewItemName] = useState("");
  const [modalFolderId, setModalFolderId] = useState<string | null>(null);
  const [renameModal, setRenameModal] = useState<RenameModal | null>(null);
  const [contextMenu, setContextMenu] = useState<ItemMenu | null>(null);
  // right-click on the panel's empty space, like the episode panel's
  const [panelContextMenu, setPanelContextMenu] = useState<PanelMenu | null>(null);
  const [thumbnailModal, setThumbnailModal] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDelete | null>(null);
  const [brokenCovers, setBrokenCovers] = useState<Set<string>>(() => new Set());

  const claimMenu = useContextMenuStore((s) => s.openContextMenu);
  const activeContextMenu = useContextMenuStore((s) => s.activeMenu);

  const q = searchQuery.trim().toLowerCase();
  const filteredScenepacks = useMemo(
    () => (q ? scenepacks.filter((sp) => sp.name.toLowerCase().includes(q)) : scenepacks),
    [scenepacks, q]
  );
  const filteredFolders = useMemo(
    () => (q ? scenepackFolders.filter((f) => f.name.toLowerCase().includes(q)) : scenepackFolders),
    [scenepackFolders, q]
  );
  const filteredStructure = useScenepackStructure(filteredScenepacks, filteredFolders, Boolean(q));

  const displayFolderById = q ? filteredStructure.folderById : folderById;
  const displayFolders = q ? filteredStructure.foldersByParentId : foldersByParentId;
  const displayScenepacksByFolder = q ? filteredStructure.scenepacksByFolderId : scenepacksByFolderId;
  const displayRootScenepacks = q ? filteredStructure.rootScenepacks : rootScenepacks;
  const displayRootFolders = displayFolders.get(null) ?? [];
  const flatScenepackOrder = filteredStructure.flatScenepackOrder;

  const folderClipCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const compute = (folderId: string, visited: Set<string>): number => {
      const cached = counts.get(folderId);
      if (cached !== undefined) return cached;
      if (visited.has(folderId)) return 0;
      visited.add(folderId);

      let total = 0;
      for (const sp of displayScenepacksByFolder.get(folderId) ?? []) {
        total += sp.clips.length;
      }
      for (const child of displayFolders.get(folderId) ?? []) {
        total += compute(child.id, visited);
      }
      counts.set(folderId, total);
      return total;
    };

    for (const folderId of displayScenepacksByFolder.keys()) {
      compute(folderId, new Set());
    }
    for (const children of displayFolders.values()) {
      for (const folder of children) {
        compute(folder.id, new Set());
      }
    }
    return counts;
  }, [displayFolders, displayScenepacksByFolder]);

  const clearClickGesture = useCallback(() => {
    clickGestureRef.current = { key: null, ts: 0 };
  }, []);

  const suppressNextClick = useCallback(() => {
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  }, []);

  const menusOpen =
    Boolean(contextMenu) ||
    Boolean(panelContextMenu) ||
    Boolean(newItemModal) ||
    Boolean(renameModal) ||
    Boolean(confirmDelete) ||
    Boolean(thumbnailModal);

  const { dropTarget, beginPointerDrag } = useEpisodePanelDragDrop({
    folderById: displayFolderById,
    foldersByParentId: displayFolders,
    episodesByFolderId: displayScenepacksByFolder,
    rootEpisodes: displayRootScenepacks,
    multiSelectedIds,
    setMultiSelectedIds,
    clearClickGesture,
    suppressNextClick,
    menusOpen,
    onMoveEpisode: moveScenepack,
    onMoveFolder: moveScenepackFolder,
    selectors: {
      itemAttr: "data-scenepack-id",
      itemFolderAttr: "data-scenepack-folder-of",
      folderAttr: "data-scenepack-folder-id",
      rootAttr: "data-scenepacks-root",
    },
  });

  // another menu took the slot, so whatever this panel had open is stale
  useEffect(() => {
    if (activeContextMenu === "scenepack-panel-item" || activeContextMenu === "scenepack-panel-empty") {
      return;
    }
    setContextMenu(null);
    setPanelContextMenu(null);
  }, [activeContextMenu]);

  // right-click too: it fires no click, so another menu would stay open beside this one
  useEffect(() => {
    if (!contextMenu && !panelContextMenu) return;
    const close = () => {
      setContextMenu(null);
      setPanelContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [contextMenu, panelContextMenu]);

  const handleSelectScenepack = useCallback((id: string) => {
    setSelectedScenepackId(id);
    setSelectedScenepackFolderId(null);
  }, [setSelectedScenepackId, setSelectedScenepackFolderId]);

  useEffect(() => {
    const onCreate = () => {
      setNewItemModal({ kind: "scenepack", parentId: null });
      setNewItemName("");
      setModalFolderId(null);
    };
    const onAction = (e: Event) => {
      const detail = (e as CustomEvent<{ action: "rename" | "thumbnail" | "delete"; id: string }>).detail;
      if (!detail?.id) return;
      const pack = useScenepacksStore.getState().scenepacks.find((sp) => sp.id === detail.id);
      if (!pack) return;
      if (detail.action === "rename") {
        setRenameModal({ id: pack.id, kind: "scenepack", currentName: pack.name });
        setNewItemName(pack.name);
      } else if (detail.action === "thumbnail") {
        setThumbnailModal(pack.id);
      } else if (detail.action === "delete") {
        setConfirmDelete({ kind: "scenepack", id: pack.id, name: pack.name });
      }
    };
    window.addEventListener("amverge:create-scenepack", onCreate);
    window.addEventListener("amverge:scenepack-action", onAction);
    return () => {
      window.removeEventListener("amverge:create-scenepack", onCreate);
      window.removeEventListener("amverge:scenepack-action", onAction);
    };
  }, []);

  const handleOpenScenepack = useCallback((id: string) => {
    setOpenedScenepackId(id);
    setSelectedScenepackId(id);
    setSelectedScenepackFolderId(null);
    setActivePage("scenepacks");
  }, [setOpenedScenepackId, setSelectedScenepackId, setSelectedScenepackFolderId, setActivePage]);

  const handleSelectFolder = (id: string) => {
    setSelectedScenepackFolderId(id);
    setSelectedScenepackId(null);
  };

  const handleSort = () => {
    const dir = nextSortDirection;
    sortScenepacks(dir);
    setNextSortDirection(dir === "asc" ? "desc" : "asc");
  };

  const handleCreateItem = () => {
    const name = newItemName.trim();
    if (!name || !newItemModal) return;
    const parentId = modalFolderId ?? newItemModal.parentId;
    if (newItemModal.kind === "scenepack") {
      handleOpenScenepack(addScenepack(name, parentId));
    } else {
      addScenepackFolder(name, parentId);
    }
    setNewItemName("");
    setNewItemModal(null);
    setModalFolderId(null);
  };

  const handleRename = () => {
    const name = newItemName.trim();
    if (!name || !renameModal) return;
    if (renameModal.kind === "scenepack") renameScenepack(renameModal.id, name);
    else renameScenepackFolder(renameModal.id, name);
    setNewItemName("");
    setRenameModal(null);
  };

  const handleDeleteConfirmed = () => {
    if (!confirmDelete) return;
    if (confirmDelete.kind === "scenepack") {
      removeScenepack(confirmDelete.id);
      invoke("delete_scenepack_storage", {
        scenepackId: confirmDelete.id,
        customPath: useGeneralSettingsStore.getState().episodesPath,
      }).catch((err) => console.error("Failed to delete Scenepack storage:", err));
    } else if (confirmDelete.kind === "scenepacks") {
      const customPath = useGeneralSettingsStore.getState().episodesPath;
      for (const id of confirmDelete.ids) {
        removeScenepack(id);
        invoke("delete_scenepack_storage", {
          scenepackId: id,
          customPath,
        }).catch((err) => console.error("Failed to delete Scenepack storage:", err));
      }
      setMultiSelectedIds(new Set());
    } else {
      removeScenepackFolder(confirmDelete.id);
    }
    setConfirmDelete(null);
  };

  const handleDeleteSelected = () => {
    if (multiSelectedIds.size > 1) {
      const ids = [...multiSelectedIds];
      setConfirmDelete({
        kind: "scenepacks",
        ids,
        name: t("scenepacks.scenepackCount", {
          count: ids.length,
          defaultValue: "{{count}} scenepacks",
        }),
      });
      return;
    }
    if (multiSelectedIds.size === 1) {
      const [onlyId] = [...multiSelectedIds];
      const sp = scenepacks.find((s) => s.id === onlyId);
      if (sp) {
        setConfirmDelete({ kind: "scenepack", id: sp.id, name: sp.name });
        return;
      }
    }
    if (selectedScenepackId) {
      const sp = scenepacks.find((s) => s.id === selectedScenepackId);
      if (sp) {
        setConfirmDelete({ kind: "scenepack", id: sp.id, name: sp.name });
        return;
      }
    }
    if (selectedScenepackFolderId) {
      const f = scenepackFolders.find((f) => f.id === selectedScenepackFolderId);
      if (f) setConfirmDelete({ kind: "folder", id: f.id, name: f.name });
    }
  };

  const handleScenepackClick = (scenepackId: string) => (e: React.MouseEvent) => {
    if (suppressClickRef.current) return;

    if (e.ctrlKey || e.metaKey) {
      e.stopPropagation();
      setMultiSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(scenepackId)) next.delete(scenepackId);
        else next.add(scenepackId);
        return next;
      });
      lastClickedScenepackRef.current = scenepackId;
      return;
    }

    if (e.shiftKey && lastClickedScenepackRef.current) {
      e.stopPropagation();
      const startIdx = flatScenepackOrder.indexOf(lastClickedScenepackRef.current);
      const endIdx = flatScenepackOrder.indexOf(scenepackId);

      if (startIdx >= 0 && endIdx >= 0) {
        const lo = Math.min(startIdx, endIdx);
        const hi = Math.max(startIdx, endIdx);
        setMultiSelectedIds(new Set(flatScenepackOrder.slice(lo, hi + 1)));
      }
      return;
    }

    handleSelectScenepack(scenepackId);
    setMultiSelectedIds(new Set());
    lastClickedScenepackRef.current = scenepackId;
  };

  const doubleClick = (key: string, onSingle: () => void, onDouble: () => void) => {
    return (_e: React.MouseEvent) => {
      if (suppressClickRef.current) return;
      const now = Date.now();
      const state = clickGestureRef.current;
      if (state.key === key && now - state.ts < DOUBLE_CLICK_MS) {
        clickGestureRef.current = { key: null, ts: 0 };
        onDouble();
        return;
      }
      clickGestureRef.current = { key, ts: now };
      onSingle();
    };
  };

  const menuActions = {
    openScenepack: handleOpenScenepack,
    moveScenepackToFolder,
    setNewItemModal,
    setRenameModal,
    setConfirmDelete,
    setNewItemName,
    setModalFolderId,
    setThumbnailModal,
    setMultiSelectedIds,
    close: () => setContextMenu(null),
  };

  const sortLabel = nextSortDirection === "asc" ? t("episodePanel.header.sortAsc") : t("episodePanel.header.sortDesc");
  const SortIcon = nextSortDirection === "asc" ? FaSortAlphaDown : FaSortAlphaUp;
  const rootFolders = foldersByParentId.get(null) ?? [];

  const openItemMenu = (e: React.MouseEvent, id: string, kind: "scenepack" | "folder") => {
    e.preventDefault();
    e.stopPropagation();
    clearClickGesture();
    setPanelContextMenu(null);
    if (kind === "scenepack") {
      if (multiSelectedIds.size > 0 && !multiSelectedIds.has(id)) {
        setMultiSelectedIds(new Set());
      }
      handleSelectScenepack(id);
    } else {
      handleSelectFolder(id);
    }
    claimMenu("scenepack-panel-item");
    setContextMenu({ id, kind, x: e.clientX, y: e.clientY });
  };

  const renderScenepackRow = (sp: ScenepackEntry, depth: number, inFolder: boolean) => {
    const isSel = selectedScenepackId === sp.id;
    const isOpen = openedScenepackId === sp.id;
    const isMulti = multiSelectedIds.has(sp.id);
    const isDrop = dropTarget?.kind === "episode" && dropTarget.episodeId === sp.id;
    const pendingCount = countPendingForPack(pending, sp.id);
    const cover = scenepackCover(sp);
    const coverKey = cover ? `${sp.id}:${cover}` : null;
    const showCover = Boolean(cover && coverKey && !brokenCovers.has(coverKey));

    return (
      <div
        key={sp.id}
        className={`episode-panel-row episode-row${isSel ? " is-selected" : ""}${isOpen ? " is-open" : ""}${isMulti ? " is-multi-selected" : ""}${isDrop ? " is-drop-target" : ""}`}
        style={{ paddingLeft: (inFolder ? 28 : 8) + depth * ROW_INDENT_PX }}
        data-scenepack-id={sp.id}
        data-scenepack-folder-of={sp.folderId ?? ""}
        onPointerDown={beginPointerDrag({ type: "episode", id: sp.id })}
        onClick={handleScenepackClick(sp.id)}
        onDoubleClick={() => {
          if (suppressClickRef.current) return;
          handleOpenScenepack(sp.id);
        }}
        onContextMenu={(e) => openItemMenu(e, sp.id, "scenepack")}
      >
        {showCover && cover && coverKey ? (
          <img
            className="scenepack-thumbnail"
            src={mediaSrc(cover)}
            draggable={false}
            onError={() => {
              setBrokenCovers((prev) => {
                if (prev.has(coverKey)) return prev;
                const next = new Set(prev);
                next.add(coverKey);
                return next;
              });
            }}
          />
        ) : (
          <FaLayerGroup className="episode-panel-import-icon scenepack-row-icon" aria-hidden="true" />
        )}
        <HoverMarqueeText
          text={sp.name}
          className="episode-panel-episode-name"
          hoverTargetSelector=".episode-panel-row"
        />
        {pendingCount > 0 && (
          <Tooltip content={t("scenepacks.row.addingClips", { count: pendingCount })} side="right">
            <FaSpinner className="scenepack-spinner scenepack-row-spinner" aria-hidden="true" />
          </Tooltip>
        )}
        <span className="episode-panel-count">{sp.clips.length}</span>
        <Tooltip
          content={sp.clips.length === 0 ? t("scenepacks.row.nothingStored") : getRevealInFileManagerLabel()}
          side="right"
        >
          {sp.clips.length === 0 ? (
            <span className="tooltip-anchor episode-row-hover-action">
              <button
                type="button"
                className="episode-panel-import-icon episode-folder-btn"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                disabled
                aria-label={getRevealInFileManagerLabel()}
              >
                <FaFolderOpen aria-hidden="true" />
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="episode-panel-import-icon episode-folder-btn episode-row-hover-action"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void revealScenepackStorage(sp);
              }}
              aria-label={getRevealInFileManagerLabel()}
            >
              <FaFolderOpen aria-hidden="true" />
            </button>
          )}
        </Tooltip>
        <Tooltip
          content={
            isMulti && multiSelectedIds.size > 1
              ? t("scenepacks.menu.deleteScenepacks", {
                  count: multiSelectedIds.size,
                  defaultValue: "Delete {{count}} scenepacks",
                })
              : t("common:delete")
          }
          side="right"
        >
          <button
            type="button"
            className="episode-panel-import-icon episode-folder-btn episode-delete-btn episode-row-hover-action"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (isMulti && multiSelectedIds.size > 1) {
                const ids = [...multiSelectedIds];
                setConfirmDelete({
                  kind: "scenepacks",
                  ids,
                  name: t("scenepacks.scenepackCount", {
                    count: ids.length,
                    defaultValue: "{{count}} scenepacks",
                  }),
                });
              } else {
                setConfirmDelete({ kind: "scenepack", id: sp.id, name: sp.name });
              }
            }}
            aria-label={t("common:delete")}
          >
            <FaTrashAlt aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
    );
  };

  const renderFolder = (folder: ScenepackFolder, depth: number): React.ReactNode => {
    const children = displayFolders.get(folder.id) ?? [];
    const items = displayScenepacksByFolder.get(folder.id) ?? [];
    const isSel = selectedScenepackFolderId === folder.id;
    const isDropFolder =
      (dropTarget?.kind === "folder" && dropTarget.folderId === folder.id) ||
      (dropTarget?.kind === "folder-reorder" && dropTarget.folderId === folder.id);
    // a search shows every match, so folders cannot stay collapsed over one
    const isExpanded = q ? true : folder.isExpanded;

    return (
      <div key={folder.id} className="episode-panel-folder">
        <div
          className={`episode-panel-row folder-row${isSel ? " is-selected" : ""}${isDropFolder ? " is-drop-target" : ""}`}
          style={{ paddingLeft: 8 + depth * ROW_INDENT_PX }}
          data-scenepack-folder-id={folder.id}
          onPointerDown={beginPointerDrag({ type: "folder", id: folder.id })}
          onClick={
            q
              ? () => handleSelectFolder(folder.id)
              : doubleClick(
                  `folder_${folder.id}`,
                  () => handleSelectFolder(folder.id),
                  () => toggleScenepackFolderExpanded(folder.id)
                )
          }
          onContextMenu={(e) => openItemMenu(e, folder.id, "folder")}
        >
          <Tooltip content={isExpanded ? t("episodePanel.row.collapseFolder") : t("episodePanel.row.expandFolder")} side="right">
            <button
              type="button"
              className={`episode-panel-caret${isExpanded ? " is-expanded" : ""}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                toggleScenepackFolderExpanded(folder.id);
              }}
              aria-label={isExpanded ? t("episodePanel.row.collapseFolder") : t("episodePanel.row.expandFolder")}
              tabIndex={-1}
            >
              <FaChevronRight className="episode-panel-caret-icon" aria-hidden="true" />
            </button>
          </Tooltip>
          <HoverMarqueeText
            text={folder.name}
            className="episode-panel-folder-name"
            hoverTargetSelector=".episode-panel-row"
          />
          <span className="episode-panel-count">{folderClipCounts.get(folder.id) ?? 0}</span>
          <Tooltip content={t("common:delete")} side="right">
            <button
              type="button"
              className="episode-panel-import-icon episode-folder-btn episode-delete-btn episode-row-hover-action"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDelete({ kind: "folder", id: folder.id, name: folder.name });
              }}
              aria-label={t("common:delete")}
            >
              <FaTrashAlt aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
        {isExpanded && (children.length > 0 || items.length > 0) && (
          <div className="episode-panel-folder-children">
            {children.map((child) => renderFolder(child, depth + 1))}
            {items.map((sp) => renderScenepackRow(sp, depth + 1, true))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="eps-container">
      <div className="episode-panel">
        <div className="episode-panel-header">
          <div className="episode-panel-title">{t("scenepacks.header.title")}</div>
          <div className="episode-panel-actions" data-scenepacks-tour="create-btn">
            <Tooltip content={sortLabel}>
              <button
                type="button"
                className="episode-panel-action icon-only"
                onClick={handleSort}
                aria-label={sortLabel}
              >
                <SortIcon aria-hidden="true" />
              </button>
            </Tooltip>

            <Tooltip content={t("episodePanel.header.newFolder")}>
              <button
                type="button"
                className="episode-panel-action icon-only"
                data-scenepacks-tour="new-folder-btn"
                onClick={() => {
                  setNewItemModal({ kind: "folder", parentId: null });
                  setNewItemName("");
                  setModalFolderId(null);
                }}
                aria-label={t("episodePanel.header.newFolder")}
              >
                <FaFolderPlus aria-hidden="true" />
              </button>
            </Tooltip>

            <Tooltip content={t("scenepacks.header.newScenepack")}>
              <button
                type="button"
                className="episode-panel-action icon-only"
                onClick={() => {
                  setNewItemModal({ kind: "scenepack", parentId: selectedScenepackFolderId });
                  setNewItemName("");
                  setModalFolderId(selectedScenepackFolderId);
                }}
                aria-label={t("scenepacks.header.newScenepack")}
              >
                <FaLayerGroup aria-hidden="true" />
              </button>
            </Tooltip>

            {/* wrapper span: disabled until something is selected */}
            <Tooltip content={t("scenepacks.header.deleteSelected")}>
              <span className="tooltip-anchor">
                <button
                  type="button"
                  className="episode-panel-action icon-only"
                  onClick={handleDeleteSelected}
                  disabled={multiSelectedIds.size === 0 && !selectedScenepackId && !selectedScenepackFolderId}
                  aria-label={t("scenepacks.header.deleteSelected")}
                >
                  <FaTrashAlt aria-hidden="true" />
                </button>
              </span>
            </Tooltip>
          </div>
        </div>

        <div className="scenepack-search">
          <FaSearch className="scenepack-search-icon" />
          <input
            type="text"
            className="scenepack-search-input"
            placeholder={t("scenepacks.searchPlaceholder")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <Tooltip content={t("episodePanel.clearSearch")}>
              <button
                className="scenepack-search-clear"
                onClick={() => setSearchQuery("")}
                aria-label={t("episodePanel.clearSearch")}
              >
                <FaTimes />
              </button>
            </Tooltip>
          )}
        </div>

        <div
          className={`episode-panel-list${dropTarget?.kind === "root" ? " is-drop-target-root" : ""}`}
          data-scenepacks-tour="pack-list"
          tabIndex={0}
          ref={panelRef}
          data-scenepacks-root="true"
          onKeyDown={(e) => {
            if (e.key === "Delete") handleDeleteSelected();
          }}
          onMouseDown={() => panelRef.current?.focus()}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedScenepackId(null);
              setSelectedScenepackFolderId(null);
              setMultiSelectedIds(new Set());
            }
          }}
          onContextMenu={(e) => {
            // only the empty space below the rows: a row handles its own
            if (e.target !== e.currentTarget) return;
            e.preventDefault();
            setContextMenu(null);
            claimMenu("scenepack-panel-empty");
            setPanelContextMenu({ x: e.clientX, y: e.clientY });
          }}
        >
          {displayRootFolders.map((folder) => renderFolder(folder, 0))}
          {displayRootScenepacks.map((sp) => renderScenepackRow(sp, 0, false))}
          {displayRootFolders.length === 0 && displayRootScenepacks.length === 0 && (
            <div className="scenepacks-empty-cta">
              <FaLayerGroup style={{ fontSize: 28, opacity: 0.3 }} />
              <span style={{ fontSize: 15, opacity: 0.6 }}>{t("scenepacks.empty.title")}</span>
              <span style={{ fontSize: 12, opacity: 0.4 }}>
                {t("scenepacks.empty.description")}
              </span>
              <button
                className="episode-modal-btn primary"
                data-scenepacks-tour="empty-create-btn"
                onClick={() => {
                  setNewItemModal({ kind: "scenepack", parentId: null });
                  setNewItemName("");
                  setModalFolderId(null);
                }}
                style={{ marginTop: 8, fontSize: 14 }}
              >
                {t("scenepacks.empty.createFirst")}
              </button>
            </div>
          )}
        </div>

        {newItemModal && (
          <NewItemModalView
            modal={newItemModal}
            name={newItemName}
            folders={scenepackFolders}
            rootFolders={rootFolders}
            selectedFolderId={modalFolderId}
            onNameChange={setNewItemName}
            onFolderChange={setModalFolderId}
            onCreate={handleCreateItem}
            onClose={() => {
              setNewItemModal(null);
              setModalFolderId(null);
            }}
          />
        )}

        {thumbnailModal && (
          <ScenepackThumbnailModal
            scenepackId={thumbnailModal}
            currentThumbnail={scenepacks.find((sp) => sp.id === thumbnailModal)?.thumbnail ?? null}
            onClose={() => setThumbnailModal(null)}
            onSaved={(thumbnail) => setScenepackThumbnail(thumbnailModal, thumbnail)}
          />
        )}

        {renameModal && (
          <RenameItemModal
            name={newItemName}
            onNameChange={setNewItemName}
            onRename={handleRename}
            onClose={() => setRenameModal(null)}
          />
        )}

        {confirmDelete && (
          <DeleteItemModal
            target={confirmDelete}
            onConfirm={handleDeleteConfirmed}
            onClose={() => setConfirmDelete(null)}
          />
        )}

        {panelContextMenu && (
          <PanelContextMenu
            menu={panelContextMenu}
            actions={{
              setNewItemModal,
              setNewItemName,
              setModalFolderId,
              close: () => setPanelContextMenu(null),
            }}
          />
        )}

        {contextMenu?.kind === "scenepack" && (
          <ScenepackContextMenu
            menu={contextMenu}
            scenepacks={scenepacks}
            folders={scenepackFolders}
            multiSelectedIds={multiSelectedIds}
            actions={menuActions}
          />
        )}

        {contextMenu?.kind === "folder" && (
          <FolderContextMenu menu={contextMenu} folders={scenepackFolders} actions={menuActions} />
        )}
      </div>
    </div>
  );
}
