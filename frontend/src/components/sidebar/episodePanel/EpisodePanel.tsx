// main episode panel coordinator
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FaSearch, FaTimes, FaVideo } from '../../icons/animated';
import { useEscapeToClose } from "../../common/useEscapeToClose";

import Tooltip from "../../common/Tooltip";
import EpisodePanelContextMenus from "./EpisodePanelContextMenus";
import EpisodePanelHeader from "./EpisodePanelHeader";
import EpisodePanelModals from "./EpisodePanelModals";
import EpisodePanelTree from "./EpisodePanelTree";

import useEpisodePanelDragDrop from "../hooks/useEpisodePanelDragDrop";
import useEpisodePanelMenus from "../hooks/useEpisodePanelMenus";
import useEpisodePanelStructure from "../hooks/useEpisodePanelStructure";
import useEpisodePanelState from "../../../hooks/useEpisodePanelState";
import useImportExport from "../../../hooks/useImportExport";

import { useEpisodePanelMetadataStore, useEpisodePanelRuntimeStore } from "../../../stores/episodeStore";
import { useCharacterStore } from "../../../stores/characterStore";
import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import { matchesShortcut } from "../../../features/shortcuts/matcher";
import { loadEpisodeManifest } from "../../../utils/episodeUtils";
import { invoke } from "@tauri-apps/api/core";
import {
  findDatabaseLinks,
  linksByEpisode,
  removeDatabaseLinks,
  type DatabaseLink,
} from "../../../features/sceneScout/databaseLinks";

export default function EpisodePanel() {
  const { t } = useTranslation("library");
  const panelListRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const clickGestureRef = useRef<{ key: string | null; ts: number }>({
    key: null,
    ts: 0,
  });
  const lastClickedEpisodeRef = useRef<string | null>(null);

  const [nextSortDirection, setNextSortDirection] = useState<"asc" | "desc">("asc");
  const [multiSelectedIds, setMultiSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: "episode" | "episodes" | "folder";
    ids: string[];
    subfolderIds?: string[];
    episodeIds?: string[];
    label: string;
    /** scene scout databases indexing these episodes; null while they are being checked */
    links: DatabaseLink[] | null;
  } | null>(null);

  const episodeRuntimeState = useEpisodePanelRuntimeStore();
  const episodeMetadataState = useEpisodePanelMetadataStore();

  const episodes = episodeRuntimeState.episodes;
  const episodeFolders = episodeMetadataState.episodeFolders;
  const selectedEpisodeId = episodeRuntimeState.selectedEpisodeId;
  const selectedFolderId = episodeRuntimeState.selectedFolderId;
  const openedEpisodeId = episodeRuntimeState.openedEpisodeId;
  const lastOpenedEpisodeId = episodeMetadataState.lastOpenedEpisodeId;

  const q = searchQuery.trim().toLowerCase();
  const filteredEpisodes = useMemo(() => {
    if (!q) return episodes;
    return episodes.filter((e) => e.displayName.toLowerCase().includes(q));
  }, [episodes, q]);
  const filteredFolders = useMemo(() => {
    if (!q) return episodeFolders;
    return episodeFolders.filter((f) => f.name.toLowerCase().includes(q));
  }, [episodeFolders, q]);
  const isSearching = q.length > 0;
  const isLibraryEmpty = episodes.length === 0 && episodeFolders.length === 0;

  const { onImportClick, handleRedetectEpisode } = useImportExport();

  const {
    folderById,
    foldersByParentId,
    rootEpisodes,
    episodesByFolderId,
    flatEpisodeOrder,
  } = useEpisodePanelStructure({
    episodes: filteredEpisodes,
    episodeFolders: filteredFolders,
  });

  const clearClickGesture = () => {
    clickGestureRef.current = { key: null, ts: 0 };
  };

  const suppressNextClick = () => {
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const handleClickWithOptionalDouble = (opts: {
    key: string;
    onSingle: () => void;
    onDouble: () => void;
  }) => {
    return () => {
      if (suppressClickRef.current) return;

      const now = Date.now();
      const state = clickGestureRef.current;
      const isSecondClick = state.key === opts.key && now - state.ts < 260;

      if (isSecondClick) {
        clearClickGesture();
        opts.onDouble();
        return;
      }

      clickGestureRef.current = { key: opts.key, ts: now };
      opts.onSingle();
    };
  };

  const handleEpisodeClick = (episodeId: string) => (e: React.MouseEvent) => {
    if (suppressClickRef.current) return;

    if (e.ctrlKey || e.metaKey) {
      e.stopPropagation();
      setMultiSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(episodeId)) next.delete(episodeId);
        else next.add(episodeId);
        return next;
      });
      lastClickedEpisodeRef.current = episodeId;
      return;
    }

    if (e.shiftKey && lastClickedEpisodeRef.current) {
      e.stopPropagation();
      const startIdx = flatEpisodeOrder.indexOf(lastClickedEpisodeRef.current);
      const endIdx = flatEpisodeOrder.indexOf(episodeId);

      if (startIdx >= 0 && endIdx >= 0) {
        const lo = Math.min(startIdx, endIdx);
        const hi = Math.max(startIdx, endIdx);
        setMultiSelectedIds(new Set(flatEpisodeOrder.slice(lo, hi + 1)));
      }

      return;
    }

    handleSelectEpisode(episodeId);
    setMultiSelectedIds(new Set());
    lastClickedEpisodeRef.current = episodeId;
  };

  const {
    handleSelectEpisode,
    handleOpenEpisode,
    handleSelectFolder,
    handleCreateFolder,
    handleRenameEpisode,
    handleRenameFolder,
    handleDeleteEpisode,
    handleDeleteFolder,
    handleDeleteFolderAndContents,
    handleSortEpisodePanel,
    handleMoveEpisodeToFolder,
    handleMoveEpisode,
    handleMoveFolder,
    handleToggleFolderExpanded,
  } = useEpisodePanelState();

  // the modal opens at once; the databases indexing these episodes fill in when checked
  const askDeleteEpisodes = (kind: "episode" | "episodes", ids: string[], label: string) => {
    setConfirmDelete({ kind, ids, label, links: null });
    void findDatabaseLinks(ids).then((links) =>
      setConfirmDelete((current) => (current?.ids === ids ? { ...current, links } : current))
    );
  };

  const confirmDeleteEpisode = (id: string) => {
    const ep = episodes.find((e) => e.id === id);
    askDeleteEpisodes("episode", [id], ep?.displayName ?? ep?.id ?? t("episodePanel.fallbackEpisode"));
  };

  const confirmDeleteEpisodes = (ids: string[]) => {
    askDeleteEpisodes("episodes", ids, t("episodePanel.episodeCount", { count: ids.length }));
  };

  const collectFolderSubtree = (rootId: string) => {
    const folderIds: string[] = [];
    const seenFolders = new Set<string>();
    const queue = [rootId];
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      if (seenFolders.has(currentId)) continue;
      seenFolders.add(currentId);
      folderIds.push(currentId);
      for (const child of episodeFolders) {
        if (child.parentId === currentId && !seenFolders.has(child.id)) {
          queue.push(child.id);
        }
      }
    }
    const episodeIds = episodes.filter((e) => e.folderId && seenFolders.has(e.folderId)).map((e) => e.id);
    return { folderIds, episodeIds };
  };

  const confirmDeleteFolder = (id: string) => {
    const f = episodeFolders.find((folder) => folder.id === id);
    const { folderIds, episodeIds } = collectFolderSubtree(id);
    const subfolderIds = folderIds.filter((fid) => fid !== id);
    const label = f?.name ?? t("episodePanel.fallbackFolder");

    if (episodeIds.length === 0) {
      setConfirmDelete({
        kind: "folder",
        ids: [id],
        subfolderIds,
        episodeIds: [],
        label,
        links: [],
      });
      return;
    }

    setConfirmDelete({
      kind: "folder",
      ids: [id],
      subfolderIds,
      episodeIds,
      label,
      links: null,
    });
    void findDatabaseLinks(episodeIds).then((links) =>
      setConfirmDelete((current) =>
        current?.kind === "folder" && current.ids[0] === id ? { ...current, links } : current
      )
    );
  };

  useEscapeToClose(() => setConfirmDelete(null), confirmDelete !== null);

  const handleConfirmDeleteFolderOnly = () => {
    if (!confirmDelete || confirmDelete.kind !== "folder") return;
    for (const id of confirmDelete.ids) handleDeleteFolder(id);
    setConfirmDelete(null);
    setMultiSelectedIds(new Set());
  };

  const handleConfirmDelete = () => {
    if (!confirmDelete || confirmDelete.links === null) return;
    if (confirmDelete.kind === "folder") {
      const folderEpisodeIds = confirmDelete.episodeIds ?? [];
      if (folderEpisodeIds.length === 0) {
        for (const id of confirmDelete.ids) handleDeleteFolder(id);
      } else {
        const allFolderIds = [confirmDelete.ids[0], ...(confirmDelete.subfolderIds ?? [])];
        void handleDeleteFolderAndContents(allFolderIds, folderEpisodeIds);
        void removeDatabaseLinks(confirmDelete.links);
      }
    } else {
      for (const id of confirmDelete.ids) void handleDeleteEpisode(id);
      // their scenes leave the databases too, so searches stop finding them
      void removeDatabaseLinks(confirmDelete.links);
    }
    setConfirmDelete(null);
    setMultiSelectedIds(new Set());
  };

  const linkedEpisodes = confirmDelete?.links ? linksByEpisode(confirmDelete.links) : [];

  useEffect(() => {
    if (openedEpisodeId) return;
    if (!lastOpenedEpisodeId) return;
    if (!episodes.some((episode) => episode.id === lastOpenedEpisodeId)) return;

    handleOpenEpisode(lastOpenedEpisodeId);
  }, [episodes, openedEpisodeId, lastOpenedEpisodeId, handleOpenEpisode]);

  const handleRevealEpisode = async (episodeId: string) => {
    const ep = episodes.find((e) => e.id === episodeId);
    if (!ep) return;

    const episodesPath = useGeneralSettingsStore.getState().episodesPath;
    let baseStorage = episodesPath;
    if (!baseStorage) {
      try {
        baseStorage = await invoke<string>("get_default_episodes_dir");
      } catch {
      }
    }

    if (baseStorage) {
      const cleanBase = baseStorage.replace(/\\/g, "/").replace(/\/+$/, "");
      const directEpisodeFolder = `${cleanBase}/episodes_storage/${ep.id}`;
      try {
        await invoke("reveal_in_file_manager", { filePath: directEpisodeFolder });
        return;
      } catch {
        // fallback to clip paths or videopath
      }
    }

    const firstClip = ep.clips?.[0];
    const samplePath = firstClip?.clipPath || firstClip?.src || firstClip?.thumbnail;

    if (samplePath && (samplePath.includes("/") || samplePath.includes("\\"))) {
      const parts = samplePath.replace(/\\/g, "/").split("/");
      parts.pop(); // remove clip file name to get episode folder directory
      const episodeDir = parts.join("/");
      try {
        await invoke("reveal_in_file_manager", { filePath: episodeDir });
        return;
      } catch (err) {
        console.warn("Could not reveal episode directory:", err);
      }
    }

    if (ep.videoPath) {
      try {
        await invoke("reveal_in_file_manager", { filePath: ep.videoPath });
      } catch (err) {
        console.warn("Could not reveal video path:", err);
      }
    }
  };

  const {
    contextMenu,
    setContextMenu,
    folderContextMenu,
    setFolderContextMenu,
    panelContextMenu,
    setPanelContextMenu,
    textModal,
    setTextModal,
    confirmModal,
    setConfirmModal,
    textModalInputRef,
    openContextMenu,
    openFolderContextMenu,
    openPanelContextMenu,
    openNewFolderModal,
    openRenameEpisodeModal,
    openRenameFolderModal,
    newFolderModal,
    newFolderName,
    setNewFolderName,
    newFolderParentId,
    setNewFolderParentId,
    closeNewFolderModal,
    handleCreateNewFolder,
  } = useEpisodePanelMenus({
    episodes,
    episodeFolders,
    multiSelectedIds,
    setMultiSelectedIds,
    clearClickGesture,
    onSelectEpisode: handleSelectEpisode,
    onSelectFolder: handleSelectFolder,
    onCreateFolder: handleCreateFolder,
    onRenameEpisode: handleRenameEpisode,
    onRenameFolder: handleRenameFolder,
  });

  const [contextMenuDetection, setContextMenuDetection] = useState<
    "transnetv2_gpu" | "keyframe_detection" | "none" | null
  >(null);
  const probedDetectionIdsRef = useRef<Set<string>>(new Set());

  const contextMenuEpisode = contextMenu
    ? episodes.find((e) => e.id === contextMenu.episodeId) ?? null
    : null;
  const resolvedContextMenuDetection =
    contextMenuEpisode?.sceneDetectionMethod ?? contextMenuDetection;

  useEffect(() => {
    const missing = episodes.filter(
      (ep) => !ep.sceneDetectionMethod && !probedDetectionIdsRef.current.has(ep.id)
    );
    if (missing.length === 0) return;
    let cancelled = false;
    const episodesPath = useGeneralSettingsStore.getState().episodesPath;
    for (const ep of missing) {
      probedDetectionIdsRef.current.add(ep.id);
    }
    void Promise.all(
      missing.map(async (ep) => {
        try {
          const manifest = await loadEpisodeManifest(ep.id, episodesPath);
          const method = manifest?.source?.sceneDetectionMethod;
          if (
            method === "transnetv2_gpu" ||
            method === "keyframe_detection" ||
            method === "none"
          ) {
            return { id: ep.id, method } as const;
          }
        } catch {
          // episode manifest may not exist on disk yet
        }
        return null;
      })
    ).then((resolved) => {
      if (cancelled) return;
      const byId = new Map<string, "transnetv2_gpu" | "keyframe_detection" | "none">();
      for (const item of resolved) {
        if (item) byId.set(item.id, item.method);
      }
      if (byId.size === 0) return;
      episodeRuntimeState.setEpisodes((prev) => {
        let changed = false;
        const next = prev.map((ep) => {
          const method = byId.get(ep.id);
          if (!method || ep.sceneDetectionMethod === method) return ep;
          changed = true;
          return { ...ep, sceneDetectionMethod: method };
        });
        return changed ? next : prev;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [episodes, episodeRuntimeState.setEpisodes]);

  useEffect(() => {
    if (!contextMenu) {
      setContextMenuDetection(null);
      return;
    }
    const ep = episodes.find((e) => e.id === contextMenu.episodeId);
    if (!ep || ep.sceneDetectionMethod) {
      setContextMenuDetection(null);
      return;
    }
    let cancelled = false;
    setContextMenuDetection(null);
    const episodesPath = useGeneralSettingsStore.getState().episodesPath;
    void loadEpisodeManifest(ep.id, episodesPath)
      .then((manifest) => {
        if (cancelled) return;
        const method = manifest?.source?.sceneDetectionMethod;
        if (method === "transnetv2_gpu" || method === "keyframe_detection" || method === "none") {
          setContextMenuDetection(method);
          episodeRuntimeState.setEpisodes((prev) =>
            prev.map((item) =>
              item.id === ep.id && item.sceneDetectionMethod !== method
                ? { ...item, sceneDetectionMethod: method }
                : item
            )
          );
        } else {
          setContextMenuDetection(null);
        }
      })
      .catch(() => {
        if (!cancelled) setContextMenuDetection(null);
      });
    return () => {
      cancelled = true;
    };
  }, [contextMenu, episodes, episodeRuntimeState.setEpisodes]);

  const menusOpen =
    Boolean(contextMenu) ||
    Boolean(folderContextMenu) ||
    Boolean(panelContextMenu) ||
    Boolean(textModal) ||
    Boolean(confirmModal);

  const { dropTarget, beginPointerDrag } = useEpisodePanelDragDrop({
    folderById,
    foldersByParentId,
    episodesByFolderId,
    rootEpisodes,
    multiSelectedIds,
    setMultiSelectedIds,
    clearClickGesture,
    suppressNextClick,
    menusOpen,
    onMoveEpisode: handleMoveEpisode,
    onMoveFolder: handleMoveFolder,
  });

  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (matchesShortcut(e, "library.rename")) {
      if (selectedEpisodeId) {
        e.preventDefault();
        openRenameEpisodeModal(selectedEpisodeId);
        return;
      }

      if (selectedFolderId) {
        e.preventDefault();
        openRenameFolderModal(selectedFolderId);
      }

      return;
    }

    if (matchesShortcut(e, "library.delete")) {
      if (multiSelectedIds.size > 0) {
        e.preventDefault();
        confirmDeleteEpisodes([...multiSelectedIds]);
        return;
      }

      if (selectedEpisodeId) {
        e.preventDefault();
        confirmDeleteEpisode(selectedEpisodeId);
        return;
      }

      if (selectedFolderId) {
        e.preventDefault();
        confirmDeleteFolder(selectedFolderId);
      }
    }
  };

  return (
    <div className="eps-container">
      <div className="episode-panel">
        <EpisodePanelHeader
          nextSortDirection={nextSortDirection}
          setNextSortDirection={setNextSortDirection}
          onSortEpisodePanel={handleSortEpisodePanel}
          openNewFolderModal={openNewFolderModal}
          selectedEpisodeId={selectedEpisodeId}
          selectedFolderId={selectedFolderId}
          multiSelectedCount={multiSelectedIds.size}
          onDeleteSelectedEpisode={() => {
            if (multiSelectedIds.size > 0) {
              confirmDeleteEpisodes([...multiSelectedIds]);
              return;
            }
            if (selectedEpisodeId) {
              confirmDeleteEpisode(selectedEpisodeId);
              return;
            }
            if (selectedFolderId) {
              confirmDeleteFolder(selectedFolderId);
            }
          }}
        />

        <div className="scenepack-search">
          <FaSearch className="scenepack-search-icon" />
          <input
            type="text"
            className="scenepack-search-input"
            placeholder={t("episodePanel.searchPlaceholder")}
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
          className={
            dropTarget?.kind === "root"
              ? "episode-panel-list is-drop-target-root"
              : "episode-panel-list"
          }
          tabIndex={0}
          ref={panelListRef}
          onKeyDown={onPanelKeyDown}
          onMouseDown={() => panelListRef.current?.focus()}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              handleSelectFolder(null);
              setMultiSelectedIds(new Set());
            }
          }}
          onContextMenu={(e) => {
            if (e.target !== e.currentTarget) return;
            openPanelContextMenu(e);
          }}
          data-episode-panel-root="true"
        >
          <EpisodePanelTree
            rootEpisodes={rootEpisodes}
            foldersByParentId={foldersByParentId}
            episodesByFolderId={episodesByFolderId}
            dropTarget={dropTarget}
            openedEpisodeId={openedEpisodeId}
            selectedEpisodeId={selectedEpisodeId}
            selectedFolderId={selectedFolderId}
            multiSelectedIds={multiSelectedIds}
            beginPointerDrag={beginPointerDrag}
            handleEpisodeClick={handleEpisodeClick}
            handleClickWithOptionalDouble={handleClickWithOptionalDouble}
            openContextMenu={openContextMenu}
            openFolderContextMenu={openFolderContextMenu}
            onOpenEpisode={handleOpenEpisode}
            onRevealEpisode={handleRevealEpisode}
            onDeleteEpisode={(id) => {
              if (multiSelectedIds.size > 1 && multiSelectedIds.has(id)) {
                confirmDeleteEpisodes([...multiSelectedIds]);
              } else {
                confirmDeleteEpisode(id);
              }
            }}
            onSelectFolder={handleSelectFolder}
            onToggleFolderExpanded={handleToggleFolderExpanded}
            onDeleteFolder={(id) => confirmDeleteFolder(id)}
            forceExpanded={isSearching}
          />

          {isLibraryEmpty && (
            <div className="episode-panel-empty-cta">
              <FaVideo style={{ fontSize: 28, opacity: 0.3 }} />
              <span style={{ fontSize: 15, opacity: 0.6 }}>{t("episodePanel.empty.title")}</span>
              <span style={{ fontSize: 12, opacity: 0.4 }}>
                {t("episodePanel.empty.description")}
              </span>
              <button
                className="episode-modal-btn primary episode-empty-import-button"
                onClick={() => void onImportClick()}
                style={{ marginTop: 8, fontSize: 14 }}
              >
                {t("episodePanel.empty.importFirst")}
              </button>
            </div>
          )}
        </div>

        <EpisodePanelModals
          textModal={textModal}
          confirmModal={confirmModal}
          textModalInputRef={textModalInputRef}
          setTextModal={setTextModal}
          setConfirmModal={setConfirmModal}
          newFolderModal={newFolderModal}
          newFolderName={newFolderName}
          setNewFolderName={setNewFolderName}
          newFolderParentId={newFolderParentId}
          setNewFolderParentId={setNewFolderParentId}
          episodeFolders={episodeFolders}
          closeNewFolderModal={closeNewFolderModal}
          handleCreateNewFolder={handleCreateNewFolder}
        />

        {confirmDelete && (() => {
          const isFolder = confirmDelete.kind === "folder";
          const folderEpisodeCount = confirmDelete.episodeIds?.length ?? 0;
          const hasFolderEpisodes = isFolder && folderEpisodeCount > 0;
          const deleteNote =
            isFolder && !hasFolderEpisodes
              ? null
              : confirmDelete.links === null
                ? t("episodePanel.deleteConfirm.checkingDatabases")
                : hasFolderEpisodes
                  ? linkedEpisodes.length > 0
                    ? t("episodePanel.deleteConfirm.noteFolderLinked")
                    : t("episodePanel.deleteConfirm.noteFolderWithEpisodes")
                  : t("episodePanel.deleteConfirm.note");
          // one line that introduces the list, with the count when it is many
          const subjectLine = isFolder
            ? confirmDelete.label
            : confirmDelete.kind === "episodes"
              ? t("episodePanel.deleteConfirm.subjectEpisodes", { count: confirmDelete.ids.length })
              : t("episodePanel.deleteConfirm.subjectEpisode");

          return (
            <div className="episode-modal-overlay" onClick={() => setConfirmDelete(null)}>
              <div className="episode-modal" onClick={(e) => e.stopPropagation()}>
                <div className="episode-modal-title">
                  {isFolder
                    ? t("episodePanel.deleteConfirm.titleFolder")
                    : t("episodePanel.deleteConfirm.titleEpisode")}
                </div>
                <div className="episode-modal-message episode-modal-subject-line">
                  {subjectLine}
                </div>
                {/* every episode being deleted, one per row; the scene scout consequence is a footnote below */}
                {!isFolder && (
                  <ul className="episode-modal-link-list">
                    {confirmDelete.ids.map((id) => {
                      const name = episodes.find((e) => e.id === id)?.displayName ?? id;
                      return (
                        <li key={id} title={name}>
                          <span className="episode-modal-link-name">{name}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {linkedEpisodes.length > 0 && (
                  <div className="episode-modal-scout-note">
                    {t("episodePanel.deleteConfirm.scoutFootnote", { count: linkedEpisodes.length })}
                  </div>
                )}
                {isFolder && (
                  <div className="episode-modal-message">
                    {hasFolderEpisodes
                      ? t("episodePanel.deleteConfirm.messageFolderWithEpisodes", { count: folderEpisodeCount })
                      : t("episodePanel.deleteConfirm.messageFolder")}
                  </div>
                )}
                {deleteNote && <div className="episode-modal-note">{deleteNote}</div>}
                <div className="episode-modal-actions">
                  <button className="episode-modal-btn" onClick={() => setConfirmDelete(null)}>{t("common:cancel")}</button>
                  {hasFolderEpisodes && (
                    <button
                      className="episode-modal-btn"
                      onClick={handleConfirmDeleteFolderOnly}
                    >
                      {t("episodePanel.deleteConfirm.deleteFolderOnly")}
                    </button>
                  )}
                  <button
                    className="episode-modal-btn danger"
                    onClick={handleConfirmDelete}
                    disabled={confirmDelete.links === null}
                  >
                    {hasFolderEpisodes
                      ? t("episodePanel.deleteConfirm.deleteFolderAndEpisodes")
                      : t("common:delete")}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        <EpisodePanelContextMenus
          contextMenu={contextMenu}
          folderContextMenu={folderContextMenu}
          panelContextMenu={panelContextMenu}
          multiSelectedIds={multiSelectedIds}
          episodeFolders={episodeFolders}
          setContextMenu={setContextMenu}
          setFolderContextMenu={setFolderContextMenu}
          setPanelContextMenu={setPanelContextMenu}
          setMultiSelectedIds={setMultiSelectedIds}
          openNewFolderModal={openNewFolderModal}
          openRenameEpisodeModal={openRenameEpisodeModal}
          openRenameFolderModal={openRenameFolderModal}
          onRevealEpisode={handleRevealEpisode}
          onFindCharacters={(episodeIds) => useCharacterStore.getState().openModal(episodeIds)}
          contextMenuDetectionMethod={resolvedContextMenuDetection}
          onRedetectEpisode={handleRedetectEpisode}
          onDeleteEpisode={(id) => {
            if (multiSelectedIds.size > 1 && multiSelectedIds.has(id)) {
              confirmDeleteEpisodes([...multiSelectedIds]);
            } else {
              confirmDeleteEpisode(id);
            }
          }}
          onDeleteFolder={(id) => confirmDeleteFolder(id)}
          onMoveEpisodeToFolder={handleMoveEpisodeToFolder}
        />
      </div>
    </div>
  );
}
