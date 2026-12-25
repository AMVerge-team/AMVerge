import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { FaCheck, FaChevronRight, FaDatabase, FaEdit, FaEye, FaEyeSlash, FaFolderOpen, FaPlus, FaRedo, FaSearch, FaSpinner, FaSyncAlt, FaTimes, FaTrashAlt, FaVideo, QueueAddIcon } from '../icons/animated';
import { FiDatabase } from '../icons/animated';
import { DatabaseImportIcon } from "../icons/ToolbarIcons";

import ModalShell from "../common/ModalShell";
import Tooltip from "../common/Tooltip";
import ContextMenu from "../common/ContextMenu";
import HoverMarqueeText from "../common/HoverMarqueeText";
import { useEscapeToClose } from "../common/useEscapeToClose";
import { isScoutDatabaseReady, samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useContextMenuStore } from "../../stores/contextMenuStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { getRevealInFileManagerLabel } from "../../utils/platformUtils";
import { ConfirmModal } from "../settings/general/ConfirmModal";
import {
  computePendingDatabaseSyncs,
  ensureScoutVideosLoaded,
  hasMergedOrSplitClips,
  pendingSyncSignature,
  redetectScoutVideos,
  syncDatabaseNewClips,
  useEpisodeListForSync,
  useRedetectedSyncStore,
  type PendingDatabaseSync,
} from "../../features/sceneScout/clipSync";
import type { ScoutDatabase, ScoutVideo } from "../../features/sceneScout/types";
import { useCreateScoutDatabase } from "./useCreateScoutDatabase";
import { EpisodeVisibilityPopover } from "./EpisodeVisibilityPopover";

const SONICFREAK_URL = "https://www.youtube.com/@sonicfreak1111";

/**
 * Clicks on any of these keep the collection outline. A collection with its episodes, every kind of
 * control (add videos, help, the search bar, match, menus), and dialogs; anything else is "outside".
 */
const KEEPS_COLLECTION_HIGHLIGHT = [
  ".episode-panel-folder",
  "button, input, textarea, select, a, [role='button'], [role='checkbox']",
  ".episode-context-menu",
  ".scout-visibility-pop",
  ".app-modal",
].join(",");

type PanelMenu =
  | { kind: "db"; paths: string[]; x: number; y: number }
  | { kind: "video"; database: ScoutDatabase; videos: ScoutVideo[]; x: number; y: number }
  | { kind: "panel"; x: number; y: number };

/** sidebar panel for the databases and their episodes, on the same shell as the episode and scenepacks panels */
export function SceneScoutPanel() {
  const databases = useSceneScoutStore((s) => s.databases);
  const opened = useSceneScoutStore((s) => s.openedDatabase);
  const videos = useSceneScoutStore((s) => s.videos);
  const videosByDatabase = useSceneScoutStore((s) => s.videosByDatabase);
  const expandedDatabases = useSceneScoutStore((s) => s.expandedDatabases);
  const selectedDatabases = useSceneScoutStore((s) => s.selectedDatabases);
  const hiddenVideos = useSceneScoutStore((s) => s.hiddenVideos);
  const loading = useSceneScoutStore((s) => s.loading);
  const indexing = useSceneScoutStore((s) => s.indexing);
  const loadDatabases = useSceneScoutStore((s) => s.loadDatabases);
  const toggleDatabaseExpanded = useSceneScoutStore((s) => s.toggleDatabaseExpanded);
  const addToSearch = useSceneScoutStore((s) => s.addToSearch);
  const removeFromSearch = useSceneScoutStore((s) => s.removeFromSearch);
  const setActiveDatabase = useSceneScoutStore((s) => s.setActiveDatabase);
  const loadVideos = useSceneScoutStore((s) => s.loadVideos);
  const openExistingDatabase = useSceneScoutStore((s) => s.openExistingDatabase);
  const deleteDatabase = useSceneScoutStore((s) => s.deleteDatabase);
  const deleteVideo = useSceneScoutStore((s) => s.deleteVideo);
  const unloadDatabase = useSceneScoutStore((s) => s.unloadDatabase);
  const renameDatabase = useSceneScoutStore((s) => s.renameDatabase);
  const setVideosHidden = useSceneScoutStore((s) => s.setVideosHidden);
  const refresh = useSceneScoutStore((s) => s.refresh);
  const displayNames = useSceneScoutStore((s) => s.displayNames);
  const upgradingPaths = useSceneScoutStore((s) => s.upgradingPaths);
  const upgradeDatabase = useSceneScoutStore((s) => s.upgradeDatabase);
  const defaultBackupBeforeUpgrade = useGeneralSettingsStore((s) => s.scoutBackupBeforeUpgrade);

  const openQueueModal = useSceneScoutStore((s) => s.openQueueModal);
  const dragHoverDatabase = useSceneScoutStore((s) => s.dragHoverDatabase);
  const { startCreate, modal: createModal, error: createError } = useCreateScoutDatabase((path) => {
    addToSearch([path]);
    setActiveDatabase(path);
    setHighlightPaths([path]);
  });
  const [panelError, setError] = useState("");
  const error = panelError || createError;
  const [searchQuery, setSearchQuery] = useState("");
  const [isOpening, setIsOpening] = useState(false);
  const [openingName, setOpeningName] = useState<string | null>(null);
  const [databaseToDelete, setDatabaseToDelete] = useState<ScoutDatabase | null>(null);
  const [databaseToUpgrade, setDatabaseToUpgrade] = useState<ScoutDatabase | null>(null);
  const [upgradeBackup, setUpgradeBackup] = useState(true);
  const [isUpgradingModal, setIsUpgradingModal] = useState(false);
  const [databaseToRename, setDatabaseToRename] = useState<ScoutDatabase | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [videosToDelete, setVideosToDelete] = useState<{ videos: ScoutVideo[]; database: ScoutDatabase } | null>(null);
  const [isDeletingVideo, setIsDeletingVideo] = useState(false);
  const [videosDeleted, setVideosDeleted] = useState(0);
  const [syncPrompt, setSyncPrompt] = useState<PendingDatabaseSync | null>(null);
  const [dismissedSyncSigs, setDismissedSyncSigs] = useState<Record<string, string>>({});
  const episodes = useEpisodeListForSync();
  const redetectedByPath = useRedetectedSyncStore((s) => s.redetectedByPath);
  const hasAnyModifiedClips = useMemo(
    () => hasMergedOrSplitClips(episodes) || Object.keys(redetectedByPath).length > 0,
    [episodes, redetectedByPath]
  );

  useEffect(() => {
    if (!hasAnyModifiedClips) return;
    void ensureScoutVideosLoaded();
  }, [hasAnyModifiedClips, databases.length]);

  const pendingSyncs = useMemo(
    () => computePendingDatabaseSyncs(databases, displayNames, videosByDatabase, episodes, redetectedByPath),
    [databases, displayNames, videosByDatabase, episodes, redetectedByPath]
  );
  // explorer-style highlight for click, ctrl and shift; separate from which databases are searched.
  // lives in the store so the hero's Add Videos button can follow it
  const highlightPaths = useSceneScoutStore((s) => s.highlightedDatabases);
  const setHighlightPaths = useSceneScoutStore((s) => s.setHighlightedDatabases);
  const [menu, setMenu] = useState<PanelMenu | null>(null);
  // highlighted episodes, for removing several at once; never changes what is searched
  const [picked, setPicked] = useState<{ database: string; paths: string[] }>({ database: "", paths: [] });
  // the searched database whose episode visibility popover is open, and its eye button
  const [visibilityFor, setVisibilityFor] = useState<{ database: ScoutDatabase; anchor: HTMLElement } | null>(null);

  // clicking anywhere but an episode row drops the highlight
  useEffect(() => {
    if (picked.paths.length === 0) return;
    const onDown = (e: MouseEvent) => {
      if ((e.target as Element).closest?.(".scout-video-row")) return;
      setPicked({ database: "", paths: [] });
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [picked.paths.length]);

  // the same for the collection outline: a click anywhere else in the app clears it. Clicks on a
  // collection (or its episodes) and on any control keep it, so add videos, help, the search bar,
  // match, menus and dialogs never drop a selection that was just made.
  useEffect(() => {
    if (highlightPaths.length === 0) return;
    const onDown = (e: MouseEvent) => {
      if ((e.target as Element).closest?.(KEEPS_COLLECTION_HIGHLIGHT)) return;
      setHighlightPaths([]);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [highlightPaths.length]);

  const pickVideo = (database: string, path: string, e: React.MouseEvent, order: string[]) => {
    setPicked((prev) => {
      const base = prev.database === database ? prev.paths : [];
      if (e.ctrlKey || e.metaKey) {
        const has = base.some((p) => samePath(p, path));
        return { database, paths: has ? base.filter((p) => !samePath(p, path)) : [...base, path] };
      }
      if (e.shiftKey && base.length) {
        const a = order.findIndex((p) => samePath(p, base[base.length - 1]));
        const b = order.findIndex((p) => samePath(p, path));
        if (a >= 0 && b >= 0) return { database, paths: order.slice(Math.min(a, b), Math.max(a, b) + 1) };
      }
      return { database, paths: [path] };
    });
  };

  const claimMenu = useContextMenuStore((s) => s.openContextMenu);
  const activeContextMenu = useContextMenuStore((s) => s.activeMenu);

  const labelFor = (path: string, fallback: string) => displayNames[path] ?? fallback;
  const inSearch = (path: string) => selectedDatabases.some((p) => samePath(p, path));
  const isHighlighted = (path: string) => highlightPaths.some((p) => samePath(p, path));
  const targetsFor = (path: string) => (isHighlighted(path) ? highlightPaths : [path]);

  const toggleSearch = (paths: string[], active: boolean) => {
    if (active) {
      const eligible = paths.filter((p) => {
        if (inSearch(p)) return false;
        const db = databases.find((d) => samePath(d.path, p));
        return db ? isScoutDatabaseReady(db) : true;
      });
      if (eligible.length > 0) addToSearch(eligible);
    } else {
      removeFromSearch(paths);
    }
  };

  useEffect(() => {
    void loadDatabases();
  }, [loadDatabases]);

  // the eye on a database shows whether any of its episodes are hidden, which needs its episode list
  useEffect(() => {
    if (hiddenVideos.length === 0) return;
    for (const db of databases) {
      if (!useSceneScoutStore.getState().videosByDatabase[db.path]) void loadVideos(db.path);
    }
  }, [hiddenVideos.length, databases, loadVideos]);

  // another menu took the slot, so this one is stale
  useEffect(() => {
    if (activeContextMenu !== "scene-scout-database") setMenu(null);
  }, [activeContextMenu]);

  // contextmenu as well as click: a right-click fires no click event
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [menu]);

  useEscapeToClose(() => setMenu(null), menu !== null);

  // filters the panel's own lists, not scenes
  const visible = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return databases;
    return databases.filter((database) =>
      labelFor(database.path, database.name).toLowerCase().includes(q)
    );
  }, [databases, searchQuery, displayNames]);

  const onRowClick = (path: string, order: string[]) => (e: React.MouseEvent) => {
    // the browser only reports a dblclick for the second click of a pair. Keep clicking without moving
    // and the running count goes 3, 4, 5... with no dblclick at all, which is why a second double-click
    // on the same spot did nothing until the pointer left the row. The click event carries that count,
    // so every even click is the double-click here and the row needs no onDoubleClick.
    if (e.detail >= 2) {
      if (e.detail % 2 === 0) toggleSearch(targetsFor(path), !inSearch(path));
      return;
    }
    // the last clicked collection is where add videos indexes into
    setActiveDatabase(path);
    const prev = highlightPaths;
    if (e.ctrlKey || e.metaKey) {
      const has = prev.some((p) => samePath(p, path));
      setHighlightPaths(has ? prev.filter((p) => !samePath(p, path)) : [...prev, path]);
      return;
    }
    if (e.shiftKey && prev.length) {
      const anchor = prev[prev.length - 1];
      const a = order.findIndex((p) => samePath(p, anchor));
      const b = order.findIndex((p) => samePath(p, path));
      if (a >= 0 && b >= 0) {
        const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
        setHighlightPaths([...range.filter((p) => !samePath(p, anchor)), anchor]);
        return;
      }
    }
    setHighlightPaths([path]);
    const pending = pendingSyncs[path];
    if (pending && dismissedSyncSigs[path] !== pendingSyncSignature(pending)) {
      setSyncPrompt(pending);
    }
  };

  const openMenu = (path: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const paths = targetsFor(path);
    if (!isHighlighted(path)) setHighlightPaths([path]);
    claimMenu("scene-scout-database");
    setMenu({ kind: "db", paths, x: e.clientX, y: e.clientY });
  };

  const openVideoMenu = (database: ScoutDatabase, videosForMenu: ScoutVideo[]) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    claimMenu("scene-scout-database");
    setMenu({ kind: "video", database, videos: videosForMenu, x: e.clientX, y: e.clientY });
  };

  const openPanelMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    claimMenu("scene-scout-database");
    setMenu({ kind: "panel", x: e.clientX, y: e.clientY });
  };

  const revealPath = (targetPath: string) => {
    void invoke("reveal_in_file_manager", { filePath: targetPath }).catch((err) => {
      console.error("reveal_in_file_manager failed", err);
    });
  };

  const startOpen = async () => {
    setError("");

    const picked = await open({
      title: "Open Scene Scout Database",
      multiple: false,
      directory: false,
      filters: [
        {
          name: "Scene Scout Database (*.scoutdb, *.db, *.scdb)",
          extensions: ["scoutdb", "db", "scdb"],
        },
        { name: "All Files (*.*)", extensions: ["*"] },
      ],
    });
    if (!picked || typeof picked !== "string") return;

    const name = picked.split(/[/\\]/).pop() || picked;
    setIsOpening(true);
    setOpeningName(name);
    try {
      const result = await openExistingDatabase(picked);
      if (!result.ok) {
        setError(result.message || "Could not open the database.");
      } else if (result.database?.path) {
        addToSearch([result.database.path]);
        setActiveDatabase(result.database.path);
        setHighlightPaths([result.database.path]);
      }
    } finally {
      setIsOpening(false);
      setOpeningName(null);
    }
  };

  // picking episodes only highlights them (e.g. to remove several); the eye decides what is searched
  const renderVideos = (database: ScoutDatabase) => {
    const dbVideos = videosByDatabase[database.path] ?? (samePath(opened, database.path) ? videos : []);
    const allDbVideoPaths = dbVideos.map((v) => v.filepath);
    const isIndexingVideo = (video: ScoutVideo) =>
      video.status === "indexing" || (indexing !== null && samePath(indexing.video, video.filepath));
    const isPicked = (video: ScoutVideo) =>
      samePath(picked.database, database.path) && picked.paths.some((p) => samePath(p, video.filepath));
    const pickedHere = dbVideos.filter((video) => isPicked(video) && !isIndexingVideo(video));
    return dbVideos.map((video) => {
      const isVideoSelected = isPicked(video);
      const isVideoIndexing = isIndexingVideo(video);
      const isHidden = hiddenVideos.some((h) => samePath(h, video.filepath));
      // a selected row's trash takes the whole selection in this database with it
      const deleteTargets = isVideoSelected && pickedHere.length > 1 ? pickedHere : [video];
      let videoRowClass = "episode-panel-row episode-row scout-video-row";
      if (isVideoSelected) videoRowClass += " is-focused is-selected";
      if (isHidden) videoRowClass += " is-search-hidden";

      return (
        <div
          key={video.id}
          className={videoRowClass}
          style={{ paddingLeft: "32px" }}
          title={isHidden ? "Hidden from searches" : undefined}
          onClick={(e) => {
            e.stopPropagation();
            pickVideo(database.path, video.filepath, e, allDbVideoPaths);
          }}
          onContextMenu={openVideoMenu(database, deleteTargets)}
        >
          <FaVideo className="episode-panel-import-icon scene-scout-row-icon" data-static-icon="true" aria-hidden="true" />
          <HoverMarqueeText
            text={video.name}
            className="episode-panel-episode-name"
            hoverTargetSelector=".episode-panel-row"
          />
          <span className="episode-panel-count">
            {video.status === "indexing" ? "..." : video.sceneCount}
          </span>
          <Tooltip content={getRevealInFileManagerLabel()} side="right">
            <button
              type="button"
              className="episode-panel-import-icon episode-folder-btn episode-row-hover-action"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                revealPath(video.filepath);
              }}
              aria-label={getRevealInFileManagerLabel()}
            >
              <FaFolderOpen aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip
            content={
              isVideoIndexing
                ? "Cannot delete while indexing"
                : deleteTargets.length > 1
                ? `Remove ${deleteTargets.length} videos from database`
                : "Remove video from database"
            }
          >
            <button
              type="button"
              className="episode-panel-import-icon episode-folder-btn episode-delete-btn episode-row-hover-action"
              disabled={isVideoIndexing}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setVideosToDelete({ videos: deleteTargets, database });
              }}
              aria-label={
                deleteTargets.length > 1
                  ? `Remove ${deleteTargets.length} videos from ${database.name}`
                  : `Remove ${video.name} from ${database.name}`
              }
            >
              <FaTrashAlt aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      );
    });
  };

  const renderDbRow = (database: ScoutDatabase, order: string[]) => {
    const path = database.path;
    const isExpanded = Boolean(expandedDatabases[path]);
    const lit = isHighlighted(path);
    const searched = inSearch(path);
    const ready = isScoutDatabaseReady(database);
    const needsUpgrade = database.schemaStatus === "needs_upgrade";
    const unsupportedNewer = database.schemaStatus === "unsupported_newer";
    const isUpgrading = upgradingPaths.some((p) => samePath(p, path));
    const stop = (e: React.SyntheticEvent) => e.stopPropagation();

    const isDragTarget = dragHoverDatabase !== null && samePath(dragHoverDatabase, path);
    let rowClass = "episode-panel-row episode-row scene-scout-db-row";
    if (lit) rowClass += highlightPaths.length > 1 ? " is-multi-selected is-selected" : " is-selected";
    if (isExpanded) rowClass += " is-open";
    if (searched) rowClass += " is-search-active";
    if (isDragTarget) rowClass += " is-drag-drop-target";
    if (!ready) rowClass += " is-unsupported";

    const hiddenHere = (videosByDatabase[path] ?? []).filter((v) =>
      hiddenVideos.some((h) => samePath(h, v.filepath))
    ).length;

    const toggleTooltip = needsUpgrade
      ? `Legacy schema v${database.schemaVersion ?? 3} — upgrade to search`
      : unsupportedNewer
        ? `Unsupported schema v${database.schemaVersion ?? "?"} — update AMVerge`
        : searched
          ? "Included in search"
          : "Excluded from search";

    const openUpgradePrompt = (e: React.MouseEvent) => {
      e.stopPropagation();
      setError("");
      setUpgradeBackup(defaultBackupBeforeUpgrade);
      setDatabaseToUpgrade(database);
    };

    return (
      <div key={path} className="episode-panel-folder">
        <div
          className={rowClass}
          data-scout-db-path={ready ? path : undefined}
          onClick={onRowClick(path, order)}
          onContextMenu={openMenu(path)}
        >
          <button
            type="button"
            className={`episode-panel-caret${isExpanded ? " is-expanded" : ""}`}
            onDoubleClick={stop}
            onClick={(e) => {
              e.stopPropagation();
              void toggleDatabaseExpanded(path);
            }}
            aria-label={isExpanded ? "Collapse collection" : "Expand collection"}
          >
            <FaChevronRight className="episode-panel-caret-icon" aria-hidden="true" />
          </button>
          <Tooltip content={toggleTooltip}>
            {ready ? (
              <button
                type="button"
                className={`scout-active-toggle${searched ? " is-active" : ""}`}
                onDoubleClick={stop}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSearch([path], !searched);
                  if (!searched) setActiveDatabase(path);
                }}
                aria-label={searched ? `Stop searching ${database.name}` : `Search ${database.name}`}
                aria-pressed={searched}
              >
                {searched && <FaCheck aria-hidden="true" />}
              </button>
            ) : (
              <span className="tooltip-anchor">
                <button
                  type="button"
                  className="scout-active-toggle"
                  disabled
                  onDoubleClick={stop}
                  onClick={stop}
                  aria-label={toggleTooltip}
                  aria-pressed={false}
                />
              </span>
            )}
          </Tooltip>
          {database.videoCount === 0 ? (
            <FiDatabase className="episode-panel-import-icon scene-scout-row-icon" aria-hidden="true" />
          ) : (
            <FaDatabase className="episode-panel-import-icon scene-scout-row-icon" aria-hidden="true" />
          )}
          <HoverMarqueeText
            text={labelFor(path, database.name)}
            className="episode-panel-episode-name"
            hoverTargetSelector=".episode-panel-row"
          />
          {isUpgrading ? (
            <span className="scout-schema-badge is-upgrade">Upgrading…</span>
          ) : needsUpgrade ? (
            <Tooltip content={`Legacy schema v${database.schemaVersion ?? 3} — click to upgrade to v4`}>
              <button
                type="button"
                className="scout-schema-badge is-upgrade"
                onDoubleClick={stop}
                onClick={openUpgradePrompt}
                aria-label={`Upgrade ${labelFor(path, database.name)} to schema v4`}
              >
                Upgrade
              </button>
            </Tooltip>
          ) : unsupportedNewer ? (
            <Tooltip content={`Unsupported schema v${database.schemaVersion ?? "?"} — created by a newer AMVerge version`}>
              <span className="scout-schema-badge is-unsupported">v{database.schemaVersion ?? "?"}</span>
            </Tooltip>
          ) : null}
          {pendingSyncs[path] && (
            <Tooltip
              content={
                pendingSyncs[path].hasReplace && !pendingSyncs[path].hasAppend
                  ? `${pendingSyncs[path].totalNewClips} updated ${
                      pendingSyncs[path].totalNewClips === 1 ? "clip" : "clips"
                    } from re-detection to embed`
                  : `${pendingSyncs[path].totalNewClips} new ${
                      pendingSyncs[path].totalNewClips === 1 ? "clip" : "clips"
                    } to embed`
              }
            >
              <button
                type="button"
                className="scout-sync-badge"
                onDoubleClick={stop}
                onClick={(e) => {
                  e.stopPropagation();
                  setSyncPrompt(pendingSyncs[path]);
                }}
                aria-label={`Update ${labelFor(path, database.name)} with ${pendingSyncs[path].totalNewClips} new clips`}
              >
                <span>+{pendingSyncs[path].totalNewClips}</span>
              </button>
            </Tooltip>
          )}
          <span className="episode-panel-count">{database.sceneCount}</span>
          <Tooltip content={hiddenHere > 0 ? `${hiddenHere} episodes hidden from searches` : "Choose which episodes are searched"}>
            <button
              type="button"
              className={`episode-panel-import-icon episode-folder-btn scout-visibility-btn scout-row-hover-action episode-row-hover-action${hiddenHere > 0 ? " has-hidden" : ""}`}
              onDoubleClick={stop}
              onClick={(e) => {
                e.stopPropagation();
                const anchor = e.currentTarget;
                setVisibilityFor((current) =>
                  current && samePath(current.database.path, path) ? null : { database, anchor }
                );
              }}
              aria-label={`Episodes searched in ${database.name}`}
            >
              {hiddenHere > 0 ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
            </button>
          </Tooltip>
          <Tooltip content={getRevealInFileManagerLabel()} side="right">
            <button
              type="button"
              className="episode-panel-import-icon episode-folder-btn scout-row-hover-action episode-row-hover-action"
              onPointerDown={stop}
              onMouseDown={stop}
              onDoubleClick={stop}
              onClick={(e) => {
                e.stopPropagation();
                revealPath(path);
              }}
              aria-label={getRevealInFileManagerLabel()}
            >
              <FaFolderOpen aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip content="Delete collection from disk">
            <button
              type="button"
              className="episode-panel-import-icon episode-folder-btn episode-delete-btn scout-row-hover-action episode-row-hover-action"
              onDoubleClick={stop}
              onClick={(e) => {
                e.stopPropagation();
                setDatabaseToDelete(database);
              }}
              aria-label={`Delete ${database.name}`}
            >
              <FaTrashAlt aria-hidden="true" />
            </button>
          </Tooltip>
        </div>

        {isExpanded && (
          <div className="episode-panel-folder-children">{renderVideos(database)}</div>
        )}
      </div>
    );
  };

  return (
    <div className="eps-container">
      <div className="episode-panel">
        <div className="episode-panel-header">
          <div className="episode-panel-title">
            Scene Scout
            {/* upstream author, credited where the feature actually lives */}
            <span className="scene-scout-credit">
              By{" "}
              <button type="button" className="scene-scout-credit-link" onClick={() => void openUrl(SONICFREAK_URL)}>
                Mark Shun/Sonicfreak1111
              </button>
            </span>
          </div>
          <div className="episode-panel-actions" data-scout-tour="db-actions">
            <Tooltip content={isOpening ? "Opening collection" : "Import a collection file (.scoutdb)"}>
              <button
                type="button"
                className="episode-panel-action icon-only"
                onClick={() => void startOpen()}
                disabled={isOpening}
                aria-label="Import a collection file"
              >
                {isOpening ? <FaSpinner className="spinner" aria-hidden="true" /> : <DatabaseImportIcon />}
              </button>
            </Tooltip>
            <Tooltip content="New collection">
              <button
                type="button"
                className="episode-panel-action icon-only"
                onClick={() => void startCreate()}
                aria-label="New collection"
              >
                <FaPlus aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="scenepack-search">
          <FaSearch className="scenepack-search-icon" />
          <input
            type="text"
            className="scenepack-search-input"
            placeholder="Filter collections..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <Tooltip content="Clear search">
              <button
                className="scenepack-search-clear"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
              >
                <FaTimes />
              </button>
            </Tooltip>
          )}
        </div>

        {error && <p className="events-error scene-scout-panel-error">{error}</p>}

        {databases.length === 0 ? (
        <div className="episode-panel-list" data-scout-tour="db-empty">
          {loading ? (
            <div className="scenepacks-empty-cta">
              <FaSpinner
                className="scenepack-spinner"
                style={{ fontSize: 24, opacity: 0.4 }}
                aria-hidden="true"
              />
              <span style={{ fontSize: 13, opacity: 0.5 }}>Loading collections...</span>
            </div>
          ) : (
            <div className="scenepacks-empty-cta">
              <FaDatabase style={{ fontSize: 28, opacity: 0.3 }} aria-hidden="true" />
              <span style={{ fontSize: 15, opacity: 0.6 }}>No collections yet</span>
              <span style={{ fontSize: 12, opacity: 0.4 }}>
                Create collections to search through
              </span>
              <button
                className="episode-modal-btn primary"
                onClick={() => void startCreate()}
                style={{ marginTop: 8, fontSize: 14 }}
              >
                Create a Collection
              </button>
            </div>
          )}
        </div>
        ) : (
        <div
          data-scout-tour="searching"
          className="episode-panel-list scene-scout-db-box"
          style={{ flex: 1, minHeight: 0 }}
          onContextMenu={openPanelMenu}
        >
          <div className="scene-scout-section-label">
            Collections · {selectedDatabases.length} active / {databases.length}
          </div>
          {isOpening && openingName && (
            <div className="episode-panel-row episode-row" style={{ opacity: 0.75, pointerEvents: "none" }}>
              <FaSpinner className="episode-panel-import-icon spinner" style={{ animation: "spin 1s linear infinite" }} />
              <span className="episode-panel-episode-name">Opening {openingName}</span>
              <span className="episode-panel-count">loading</span>
            </div>
          )}
          {visible.length === 0 ? (
            <div className="episode-panel-empty">No collections match that search.</div>
          ) : (
            visible.map((database) => renderDbRow(database, visible.map((d) => d.path)))
          )}
        </div>
        )}
      </div>

      {visibilityFor && (
        <EpisodeVisibilityPopover
          database={visibilityFor.database}
          anchor={visibilityFor.anchor}
          onClose={() => setVisibilityFor(null)}
        />
      )}

      {menu && (() => {
        const close = () => setMenu(null);

        if (menu.kind === "panel") {
          return (
            <ContextMenu
              id="scene-scout-database"
              x={menu.x}
              y={menu.y}
              onClose={close}
              className="scene-scout-db-menu"
            >
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  close();
                  void startCreate();
                }}
              >
                <FaPlus aria-hidden="true" />
                New Collection
              </button>
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  close();
                  void startOpen();
                }}
              >
                <FaFolderOpen aria-hidden="true" />
                Import Collection (.scoutdb)
              </button>
              <div className="episode-context-menu-separator" />
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  close();
                  void refresh();
                }}
              >
                <FaRedo aria-hidden="true" />
                Refresh Collections
              </button>
            </ContextMenu>
          );
        }

        if (menu.kind === "video") {
          const paths = menu.videos.map((v) => v.filepath);
          const allHidden = paths.every((p) => hiddenVideos.some((h) => samePath(h, p)));
          const singleVideo = menu.videos.length === 1 ? menu.videos[0] : null;
          // each video only offers the detection method it was not indexed with
          const detectors = menu.videos.map((v) => v.detector ?? "");
          const allKeyframe = detectors.every((d) => d === "keyframe" || d === "keyframe_detection");
          const allAi = detectors.every((d) => d === "transnetv2" || d === "transnetv2_gpu");
          const showRedetectAi = allKeyframe;
          const showRedetectKeyframe = allAi;
          return (
            <ContextMenu
              id="scene-scout-database"
              x={menu.x}
              y={menu.y}
              onClose={close}
              className="scene-scout-db-menu"
            >
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  setVideosHidden(paths, !allHidden);
                  close();
                }}
              >
                {allHidden ? <FaEye aria-hidden="true" /> : <FaEyeSlash aria-hidden="true" />}
                {allHidden ? "Show in searches" : "Hide from searches"}
              </button>
              {singleVideo && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    revealPath(singleVideo.filepath);
                    close();
                  }}
                >
                  <FaFolderOpen aria-hidden="true" />
                  {getRevealInFileManagerLabel()}
                </button>
              )}
              {showRedetectAi && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    const targetDb = menu.database;
                    const targetVideos = menu.videos;
                    close();
                    void redetectScoutVideos(targetDb, targetVideos, "transnetv2_gpu");
                  }}
                >
                  <FaSyncAlt aria-hidden="true" />
                  Re-detect with AI
                </button>
              )}
              {showRedetectKeyframe && (
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    const targetDb = menu.database;
                    const targetVideos = menu.videos;
                    close();
                    void redetectScoutVideos(targetDb, targetVideos, "keyframe_detection");
                  }}
                >
                  <FaSyncAlt aria-hidden="true" />
                  Re-detect with Keyframe
                </button>
              )}
              <div className="episode-context-menu-separator" />
              <button
                type="button"
                className="episode-context-menu-item danger"
                onClick={() => {
                  setVideosToDelete({ videos: menu.videos, database: menu.database });
                  close();
                }}
              >
                <FaTrashAlt aria-hidden="true" />
                {menu.videos.length > 1
                  ? `Remove ${menu.videos.length} videos from collection`
                  : "Remove from collection"}
              </button>
            </ContextMenu>
          );
        }

        const n = menu.paths.length;
        const single = n === 1 ? databases.find((d) => samePath(d.path, menu.paths[0])) ?? null : null;
        const singleReady = single ? isScoutDatabaseReady(single) : false;
        const singleNeedsUpgrade = single?.schemaStatus === "needs_upgrade";
        const readyPaths = menu.paths.filter((p) => {
          const db = databases.find((d) => samePath(d.path, p));
          return db ? isScoutDatabaseReady(db) : true;
        });
        const toAdd = readyPaths.filter((p) => !inSearch(p));
        const allActive = readyPaths.length > 0 && toAdd.length === 0;
        return (
          <ContextMenu
            id="scene-scout-database"
            x={menu.x}
            y={menu.y}
            onClose={close}
            className="scene-scout-db-menu"
          >
            {singleNeedsUpgrade && single && (
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  setError("");
                  setUpgradeBackup(defaultBackupBeforeUpgrade);
                  setDatabaseToUpgrade(single);
                  close();
                }}
              >
                <FaSyncAlt aria-hidden="true" />
                Upgrade Collection to v4
              </button>
            )}
            {single && singleReady && (
              <button
                type="button"
                className="episode-context-menu-item"
                onClick={() => {
                  setActiveDatabase(single.path);
                  close();
                  void openQueueModal(single.path);
                }}
              >
                <QueueAddIcon size={14} aria-hidden="true" />
                Open Collection Queue
              </button>
            )}
            <button
              type="button"
              className="episode-context-menu-item"
              disabled={readyPaths.length === 0}
              onClick={() => {
                toggleSearch(readyPaths, !allActive);
                close();
              }}
            >
              {allActive ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
              {allActive
                ? n > 1
                  ? `Exclude ${n} collections from search`
                  : "Exclude from search"
                : n > 1
                  ? `Include ${n} collections in search`
                  : "Include in search"}
            </button>
            {single && (
              <>
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    setDatabaseToRename(single);
                    setRenameDraft(labelFor(single.path, single.name));
                    close();
                  }}
                >
                  <FaEdit aria-hidden="true" />
                  Rename
                </button>
                <button
                  type="button"
                  className="episode-context-menu-item"
                  onClick={() => {
                    revealPath(single.path);
                    close();
                  }}
                >
                  <FaFolderOpen aria-hidden="true" />
                  {getRevealInFileManagerLabel()}
                </button>
              </>
            )}
            <div className="episode-context-menu-separator" />
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                menu.paths.forEach((p) => unloadDatabase(p));
                setHighlightPaths([]);
                close();
              }}
            >
              <FaTimes aria-hidden="true" />
              {n > 1 ? `Remove ${n} collections from list` : "Remove from list"}
            </button>
            {single && (
              <button
                type="button"
                className="episode-context-menu-item danger"
                onClick={() => {
                  setDatabaseToDelete(single);
                  close();
                }}
              >
                <FaTrashAlt aria-hidden="true" />
                Delete from disk
              </button>
            )}
          </ContextMenu>
        );
      })()}

      {createModal}

      {databaseToUpgrade && (
        <ModalShell
          open
          onClose={() => !isUpgradingModal && setDatabaseToUpgrade(null)}
          label="Upgrade collection"
          className="scene-scout-delete-modal"
        >
          <div className="denial-notice">
            <FaDatabase aria-hidden="true" className="denial-notice-icon" style={{ color: "#fbbf24" }} />
            <h2>Upgrade Collection to v4?</h2>
            <p className="events-subtitle ban-notice-note scene-scout-delete-question" style={{ color: "rgba(255,255,255,0.85)" }}>
              <strong>{labelFor(databaseToUpgrade.path, databaseToUpgrade.name)}</strong> uses legacy schema v{databaseToUpgrade.schemaVersion ?? 3} and must be upgraded before searching or adding videos.
            </p>
            <div className="scout-upgrade-warning-box">
              Upgrading migrates this collection file in place to schema v4. Older versions of AMVerge will not be able to open the upgraded file.
            </div>
            <label className="scout-upgrade-backup-check">
              <input
                type="checkbox"
                checked={upgradeBackup}
                disabled={isUpgradingModal}
                onChange={(e) => setUpgradeBackup(e.target.checked)}
              />
              <span>Create a backup copy before upgrading</span>
            </label>
            <div className="denial-notice-actions">
              <button
                type="button"
                className="event-host-btn"
                style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)" }}
                disabled={isUpgradingModal}
                onClick={() => setDatabaseToUpgrade(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="event-host-btn"
                disabled={isUpgradingModal}
                onClick={async () => {
                  const target = databaseToUpgrade;
                  setIsUpgradingModal(true);
                  try {
                    const res = await upgradeDatabase(target.path, upgradeBackup);
                    if (!res.ok && res.message) setError(res.message);
                    setDatabaseToUpgrade(null);
                  } finally {
                    setIsUpgradingModal(false);
                  }
                }}
              >
                {isUpgradingModal ? "Upgrading…" : "Upgrade to v4"}
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {databaseToRename && (
        <ModalShell
          open
          onClose={() => setDatabaseToRename(null)}
          label="Rename collection"
          className="scene-scout-name-modal"
        >
          <div className="denial-notice">
            <FaDatabase aria-hidden="true" className="denial-notice-icon" />
            <h2>Rename Collection</h2>
            <input
              autoFocus
              className="scene-scout-name-input"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && renameDraft.trim()) {
                  renameDatabase(databaseToRename.path, renameDraft.trim());
                  setDatabaseToRename(null);
                }
              }}
            />
            <div className="denial-notice-actions">
              <button
                type="button"
                className="event-host-btn"
                style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)" }}
                onClick={() => setDatabaseToRename(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="event-host-btn"
                disabled={!renameDraft.trim()}
                onClick={() => {
                  renameDatabase(databaseToRename.path, renameDraft.trim());
                  setDatabaseToRename(null);
                }}
              >
                Save
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {databaseToDelete && (
        <ModalShell
          open
          onClose={() => setDatabaseToDelete(null)}
          label="Delete database"
          className="scene-scout-delete-modal"
        >
          <div className="denial-notice">
            <FaTrashAlt aria-hidden="true" className="denial-notice-icon" style={{ color: "#ef4444" }} />
            <h2>Delete Collection from System?</h2>

            <p className="events-subtitle ban-notice-note scene-scout-delete-question" style={{ color: "rgba(255,255,255,0.85)" }}>
              Are you sure you want to permanently delete <strong>{databaseToDelete.name}</strong> from your system?
            </p>

            <div className="scene-scout-delete-details">
              <div style={{ color: "rgba(255,255,255,0.5)", marginBottom: "4px" }}>File path:</div>
              <div style={{ fontFamily: "monospace", color: "rgba(255,255,255,0.9)" }}>{databaseToDelete.path}</div>
              <div style={{ marginTop: "6px", color: "rgba(255,255,255,0.6)" }}>
                {databaseToDelete.videoCount} {databaseToDelete.videoCount === 1 ? "video" : "videos"} · {databaseToDelete.sceneCount} {databaseToDelete.sceneCount === 1 ? "scene" : "scenes"}
              </div>
            </div>

            <p className="scene-scout-delete-warning">
              This permanently deletes the Scene Scout collection file and its saved scene index from disk, and cannot be undone. Your cached clips in the Episode Panel and original video files on disk will be kept. If you only want to remove it from this list without deleting the file, right-click it and choose Remove from list instead.
            </p>

            <div className="denial-notice-actions">
              <button
                type="button"
                className="event-host-btn"
                style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)" }}
                onClick={() => setDatabaseToDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="event-host-btn"
                style={{ background: "#ef4444", borderColor: "#ef4444", color: "white" }}
                onClick={async () => {
                  const db = databaseToDelete;
                  setDatabaseToDelete(null);
                  await deleteDatabase(db.path);
                }}
              >
                Delete Database
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {videosToDelete && (
        <ModalShell
          open
          onClose={() => !isDeletingVideo && setVideosToDelete(null)}
          label={videosToDelete.videos.length > 1 ? "Remove videos from database" : "Remove video from database"}
          className="scene-scout-delete-modal"
        >
          <div className="denial-notice">
            <FaTrashAlt aria-hidden="true" className="denial-notice-icon" style={{ color: "#ef4444" }} />
            <h2>{videosToDelete.videos.length > 1 ? `Remove ${videosToDelete.videos.length} Videos from Database?` : "Remove Video from Database?"}</h2>

            <p className="events-subtitle ban-notice-note scene-scout-delete-question" style={{ color: "rgba(255,255,255,0.85)" }}>
              Are you sure you want to remove{" "}
              <strong>
                {videosToDelete.videos.length > 1
                  ? `${videosToDelete.videos.length} videos`
                  : (videosToDelete.videos[0].name.split(/[/\\]/).pop() || videosToDelete.videos[0].name).replace(/\.[^./\\]+$/, "")}
              </strong>{" "}
              from <strong>{labelFor(videosToDelete.database.path, videosToDelete.database.name)}</strong>?
            </p>

            <div className="scene-scout-delete-details">
              {videosToDelete.videos.length > 1 ? (
                <div className="scene-scout-delete-list">
                  {videosToDelete.videos.map((video) => (
                    <div key={video.id} title={video.filepath}>{video.name}</div>
                  ))}
                </div>
              ) : (
                <>
                  <div style={{ color: "rgba(255,255,255,0.5)", marginBottom: "4px" }}>File path:</div>
                  <div style={{ fontFamily: "monospace", color: "rgba(255,255,255,0.9)" }}>{videosToDelete.videos[0].filepath}</div>
                </>
              )}
              <div style={{ marginTop: "6px", color: "rgba(255,255,255,0.6)" }}>
                {(() => {
                  const scenes = videosToDelete.videos.reduce((sum, video) => sum + video.sceneCount, 0);
                  return `${scenes} indexed ${scenes === 1 ? "scene" : "scenes"}`;
                })()}
              </div>
            </div>

            <p className="scene-scout-delete-warning">
              {videosToDelete.videos.length > 1
                ? "This will remove these videos and their saved scene data and thumbnails from this collection. The video files on your computer will NOT be deleted."
                : "This will remove this video and its saved scene data and thumbnails from this collection. The video file on your computer will NOT be deleted."}
            </p>

            <div className="denial-notice-actions">
              <button
                type="button"
                className="event-host-btn"
                style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)" }}
                onClick={() => setVideosToDelete(null)}
                disabled={isDeletingVideo}
              >
                Cancel
              </button>
              <button
                type="button"
                className="event-host-btn"
                style={{ background: "#ef4444", borderColor: "#ef4444", color: "white" }}
                disabled={isDeletingVideo}
                onClick={async () => {
                  const target = videosToDelete;
                  setIsDeletingVideo(true);
                  setVideosDeleted(0);
                  try {
                    // one at a time: each is its own cli run against the same database file
                    for (const video of target.videos) {
                      await deleteVideo(target.database.path, video.id);
                      setVideosDeleted((count) => count + 1);
                    }
                    setVideosToDelete(null);
                  } finally {
                    setIsDeletingVideo(false);
                  }
                }}
              >
                {isDeletingVideo
                  ? videosToDelete.videos.length > 1
                    ? `Removing ${videosDeleted}/${videosToDelete.videos.length}...`
                    : "Removing..."
                  : videosToDelete.videos.length > 1
                  ? `Remove ${videosToDelete.videos.length} Videos`
                  : "Remove Video"}
              </button>
            </div>
          </div>
        </ModalShell>
      )}
      {syncPrompt && (
        <ConfirmModal
          title="Update collection with new clips?"
          message={
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <p style={{ margin: 0 }}>
                <strong>{syncPrompt.databaseName}</strong> includes{" "}
                {syncPrompt.episodes.length === 1 ? "an episode" : `${syncPrompt.episodes.length} episodes`} with{" "}
                <strong>
                  {syncPrompt.totalNewClips}{" "}
                  {syncPrompt.hasReplace && !syncPrompt.hasAppend
                    ? syncPrompt.totalNewClips === 1
                      ? "re-detected clip"
                      : "re-detected clips"
                    : syncPrompt.hasReplace && syncPrompt.hasAppend
                      ? syncPrompt.totalNewClips === 1
                        ? "new or re-detected clip"
                        : "new or re-detected clips"
                      : syncPrompt.totalNewClips === 1
                        ? "newly merged or split clip"
                        : "newly merged or split clips"}
                </strong>
                .{" "}
                {syncPrompt.hasReplace && !syncPrompt.hasAppend
                  ? "The updated scenes will replace this episode's previous clips in this collection."
                  : syncPrompt.hasReplace && syncPrompt.hasAppend
                    ? "New merged/split clips and updated re-detected scenes will be embedded into this collection."
                    : "Only those new clips will be embedded using this collection's original method."}
              </p>
              <ul style={{ margin: 0, paddingLeft: 18, color: "rgba(255,255,255,0.72)", fontSize: 12.5 }}>
                {syncPrompt.episodes.map((ep) => (
                  <li key={`${ep.videoPath}-${ep.mode}`}>
                    {ep.episodeName} · {ep.ranges.length}{" "}
                    {ep.mode === "replace"
                      ? `re-detected ${ep.ranges.length === 1 ? "clip" : "clips"} (${
                          ep.method === "transnetv2_gpu" ? "AI" : "Keyframe"
                        })`
                      : `new ${ep.ranges.length === 1 ? "clip" : "clips"}`}
                  </li>
                ))}
              </ul>
            </div>
          }
          confirmLabel="Embed new clips"
          cancelLabel="Later"
          onConfirm={() => {
            const target = syncPrompt;
            setSyncPrompt(null);
            void syncDatabaseNewClips(target);
          }}
          onClose={() => {
            const target = syncPrompt;
            setDismissedSyncSigs((prev) => ({
              ...prev,
              [target.databasePath]: pendingSyncSignature(target),
            }));
            setSyncPrompt(null);
          }}
        />
      )}
    </div>
  );
}

export default SceneScoutPanel;
