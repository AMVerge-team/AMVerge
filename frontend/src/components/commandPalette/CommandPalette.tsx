import React, { useEffect, useState, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { FaSearch, FaTimes, FaArrowUp, FaArrowDown, FaFolderOpen, FaChevronRight } from "../icons/animated";
import { MdKeyboardReturn } from "../icons/animated";
import { selectOverlayOpen, useUIStateStore } from "../../stores/UIStore";
import { useEpisodePanelRuntimeStore, useEpisodePanelMetadataStore } from "../../stores/episodeStore";
import { useScenepacksStore } from "../../stores/scenepackStore";
import { useAppStateStore } from "../../stores/appStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useEventsStore } from "../../stores/eventsStore";
import { useToolsStore } from "../../stores/toolsStore";
import { featureDef, type FeatureId } from "../../features/featureToggles";
import { pickFlowClip } from "../../features/sceneScout/pickFlowClip";
import { openEpisodeById } from "../../hooks/useEpisodePanelState";
import useImportExport from "../../hooks/useImportExport";
import { CATEGORY_CHIPS, CategoryFilter, PREFIX_FILTERS } from "./types";
import { buildCommands } from "./buildCommands";
import { openShortcutsModal } from "../common/ShortcutsModal";
import { isMacPlatform, matchesShortcut } from "../../features/shortcuts/matcher";

const FOCUS_DELAY_MS = 40;

// the palette must not open on top of these, since they own the keyboard
const BLOCKING_OVERLAYS =
  ".episode-modal-overlay, .crop-modal-overlay, .pxm-overlay, .startup-notification-overlay";

export default function CommandPalette() {
  const { t, i18n } = useTranslation("shell");
  const open = useUIStateStore((s: any) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useUIStateStore((s: any) => s.setCommandPaletteOpen);
  const openMenu = useUIStateStore((s) => s.openMenu);
  const openSettings = useUIStateStore((s) => s.openSettings);
  const openTools = useUIStateStore((s) => s.openTools);
  const setActivePage = useUIStateStore((s) => s.setActivePage);
  const pinned = useUIStateStore((s: any) => s.pinned);
  const togglePinned = useUIStateStore((s: any) => s.togglePinned);
  const sidebarEnabled = useUIStateStore((s: any) => s.sidebarEnabled);
  const setSidebarEnabled = useUIStateStore((s: any) => s.setSidebarEnabled);
  const previewCollapsed = useUIStateStore((s: any) => s.previewCollapsed);
  const setPreviewCollapsed = useUIStateStore((s: any) => s.setPreviewCollapsed);
  const cols = useUIStateStore((s: any) => s.cols);
  const setCols = useUIStateStore((s: any) => s.setCols);

  const episodes = useEpisodePanelRuntimeStore((s) => s.episodes);
  const episodeNamesById = useEpisodePanelMetadataStore((s) => s.episodeNamesById);
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const setSelectedScenepackId = useScenepacksStore((s) => s.setSelectedScenepackId);
  const setOpenedScenepackId = useScenepacksStore((s) => s.setOpenedScenepackId);

  const scoutDatabases = useSceneScoutStore((s) => s.databases);
  const scoutDisplayNames = useSceneScoutStore((s) => s.displayNames);

  const clips = useAppStateStore((s) => s.clips);
  const selectedClips = useAppStateStore((s) => s.selectedClips);
  const setSelectedClips = useAppStateStore((s) => s.setSelectedClips);

  const activeEvents = useEventsStore((s) => s.active);
  const openEventDetail = useEventsStore((s) => s.openDetail);
  const openHostForm = useEventsStore((s) => s.openHostForm);

  const generalSettings = useGeneralSettingsStore();
  const { onImportClick } = useImportExport();

  const featureState = (id: FeatureId) => {
    const enabled = generalSettings[featureDef(id).setting];
    return { enabled, hidden: !enabled && generalSettings.hideDisabledFeatures };
  };
  const visibleChips = CATEGORY_CHIPS.filter((chip) => !chip.feature || !featureState(chip.feature).hidden);

  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<CategoryFilter>("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultsContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, "global.commandPalette")) return;
      e.preventDefault();
      const state = useUIStateStore.getState();
      if (selectOverlayOpen(state) || document.querySelector(BLOCKING_OVERLAYS)) return;
      setCommandPaletteOpen(!state.commandPaletteOpen);
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [setCommandPaletteOpen]);

  useEffect(() => {
    if (!open) return;
    setSearchQuery("");
    setActiveFilter("all");
    setSelectedIndex(0);
    setExpandedIds(new Set());
    setTimeout(() => inputRef.current?.focus(), FOCUS_DELAY_MS);
    // databases load when scene scout is first visited; the palette lists them too
    if (generalSettings.sceneScoutEnabled) void useSceneScoutStore.getState().loadDatabases();
  }, [open]);

  const { effectiveFilter, cleanQuery } = useMemo(() => {
    const trimmed = searchQuery.trim();
    const prefixed = PREFIX_FILTERS[trimmed[0]];
    if (prefixed) return { effectiveFilter: prefixed, cleanQuery: trimmed.slice(1).trim() };
    return { effectiveFilter: activeFilter, cleanQuery: trimmed };
  }, [searchQuery, activeFilter]);

  // nothing to show while closed; building it then reran for every clip and episode update
  const allCommands = useMemo(
    () =>
      !open
        ? []
        : buildCommands({
            episodes,
            episodeNamesById,
            scenepacks,
            scoutDatabases,
            scoutDisplayNames,
            clips,
            selectedClips,
            pinned,
            sidebarEnabled,
            previewCollapsed,
            cols,
            audioPlaybackHover: generalSettings.audioPlaybackHover,
            activeEvents,
            closePalette: () => setCommandPaletteOpen(false),
            openEpisode: openEpisodeById,
            setActivePage,
            setSelectedScenepackId,
            setOpenedScenepackId,
            setSelectedClips,
            setSidebarEnabled,
            setPreviewCollapsed,
            setCols,
            setAudioPlaybackHover: generalSettings.setAudioPlaybackHover,
            togglePinned,
            openMenu,
            openSettings,
            openTools: (kind) => {
              if (kind) useToolsStore.getState().setKind(kind);
              openTools();
            },
            openShortcuts: openShortcutsModal,
            openEvent: (id) => {
              setActivePage("events");
              openEventDetail(id);
            },
            openHostEvent: () => {
              setActivePage("events");
              openHostForm();
            },
            onImportClick,
            openScoutDatabase: (path) => {
              const scout = useSceneScoutStore.getState();
              scout.selectDatabase(path, "single");
              scout.setActiveDatabase(path);
              setActivePage("sceneScout");
            },
            openScoutMode: (mode) => {
              useSceneScoutStore.getState().setMode(mode);
              setActivePage("sceneScout");
            },
            inputFlowFile: async () => {
              const source = await pickFlowClip();
              if (source) void useSceneScoutStore.getState().startFlowSearch(source);
            },
            featureState,
          }),
    [
      open,
      episodes,
      episodeNamesById,
      scenepacks,
      scoutDatabases,
      scoutDisplayNames,
      clips,
      selectedClips,
      pinned,
      sidebarEnabled,
      previewCollapsed,
      cols,
      generalSettings,
      activeEvents,
      onImportClick,
      setSelectedScenepackId,
      setOpenedScenepackId,
      openMenu,
      openSettings,
      openTools,
      openEventDetail,
      openHostForm,
      setActivePage,
      setSelectedClips,
      setCommandPaletteOpen,
      setSidebarEnabled,
      setPreviewCollapsed,
      setCols,
      togglePinned,
      // commands carry translated text, so a language switch rebuilds them
      i18n.language,
    ]
  );

  const isSearching = cleanQuery.length > 0;

  const parentsWithChildren = useMemo(() => {
    const set = new Set<string>();
    for (const cmd of allCommands) {
      if (cmd.parentId && (effectiveFilter === "all" || cmd.category === effectiveFilter)) {
        set.add(cmd.parentId);
      }
    }
    return set;
  }, [allCommands, effectiveFilter]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredCommands = useMemo(() => {
    const lower = cleanQuery.toLowerCase();
    return allCommands.filter((cmd) => {
      if (effectiveFilter !== "all" && cmd.category !== effectiveFilter) return false;
      if (!lower) return !cmd.parentId || expandedIds.has(cmd.parentId);
      return (
        cmd.title.toLowerCase().includes(lower) ||
        cmd.subtitle?.toLowerCase().includes(lower)
      );
    });
  }, [allCommands, cleanQuery, effectiveFilter, expandedIds]);

  // -1 once the pointer leaves the list, so nothing stays highlighted
  const activeCommand = filteredCommands[selectedIndex] ?? null;

  const revealPath = (filePath: string) => {
    void invoke("reveal_in_file_manager", { filePath }).catch((err) => {
      console.error("Failed to reveal path:", err);
    });
  };

  const selectFilter = (nextFilter: CategoryFilter) => {
    setActiveFilter(nextFilter);
    setSelectedIndex(0);
    // strip a leading prefix char (@, #, !, >, ?, /) so it doesn't override the chosen filter
    setSearchQuery((prev) => {
      const trimmed = prev.trimStart();
      return trimmed && PREFIX_FILTERS[trimmed[0]] ? trimmed.slice(1).trimStart() : prev;
    });
  };

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (filteredCommands.length === 0) return -1;
      if (prev >= filteredCommands.length) return filteredCommands.length - 1;
      return prev;
    });
  }, [filteredCommands.length]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filteredCommands.length === 0) return;
      setSelectedIndex((prev) => (prev + 1 < filteredCommands.length ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filteredCommands.length === 0) return;
      setSelectedIndex((prev) => (prev - 1 >= 0 ? prev - 1 : filteredCommands.length - 1));
    } else if (e.key === "ArrowRight" && !isSearching && activeCommand && parentsWithChildren.has(activeCommand.id)) {
      e.preventDefault();
      if (!expandedIds.has(activeCommand.id)) toggleExpand(activeCommand.id);
    } else if (e.key === "ArrowLeft" && !isSearching && activeCommand) {
      if (expandedIds.has(activeCommand.id)) {
        e.preventDefault();
        toggleExpand(activeCommand.id);
      } else if (activeCommand.parentId) {
        e.preventDefault();
        const parentIdx = filteredCommands.findIndex((c) => c.id === activeCommand.parentId);
        if (parentIdx >= 0) setSelectedIndex(parentIdx);
      }
    } else if (matchesShortcut(e, "global.revealFile") && activeCommand?.filePath) {
      e.preventDefault();
      revealPath(activeCommand.filePath);
    } else if (e.key === "Enter") {
      e.preventDefault();
      activeCommand?.action();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setCommandPaletteOpen(false);
    } else if (matchesShortcut(e, "global.cycleFilter")) {
      e.preventDefault();
      const idx = visibleChips.findIndex((c) => c.id === effectiveFilter);
      const step = e.shiftKey ? -1 : 1;
      const nextIdx = (idx + step + visibleChips.length) % visibleChips.length;
      selectFilter(visibleChips[nextIdx].id);
    }
  };

  useEffect(() => {
    resultsContainerRef.current
      ?.querySelector(".spotlight-pro-item.is-selected")
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!open) return null;

  const showGroupHeaders = effectiveFilter === "all";

  return (
    <div
      className="quick-menu-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCommandPaletteOpen(false);
      }}
    >
      <div
        className="spotlight-pro-container"
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.ariaLabel")}
        onKeyDown={handleKeyDown}
      >
        <div className="spotlight-pro-header">
          <FaSearch className="spotlight-pro-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="spotlight-pro-input"
            placeholder={t("palette.placeholder")}
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSelectedIndex(0);
            }}
          />
          {searchQuery && (
            <button
              type="button"
              className="spotlight-pro-clear-btn"
              aria-label={t("palette.clear")}
              onClick={() => {
                setSearchQuery("");
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
            >
              <FaTimes />
            </button>
          )}
          <button
            type="button"
            className="spotlight-esc-kbd"
            onClick={() => setCommandPaletteOpen(false)}
          >
            ESC
          </button>
        </div>

        <div className="spotlight-pro-chips-bar">
          {visibleChips.map((chip) => {
            const ChipIcon = chip.icon;
            return (
              <button
                key={chip.id}
                type="button"
                className={`spotlight-chip${effectiveFilter === chip.id ? " active" : ""}`}
                onClick={() => {
                  selectFilter(chip.id);
                  inputRef.current?.focus();
                }}
              >
                <ChipIcon className="chip-icon" />
                <span>{t(`palette.chips.${chip.id}`)}</span>
              </button>
            );
          })}
        </div>

        <div className="spotlight-pro-body">
          <div
            className="spotlight-pro-list-pane"
            ref={resultsContainerRef}
            onMouseLeave={() => setSelectedIndex(-1)}
          >
            {filteredCommands.length === 0 ? (
              <div className="spotlight-pro-empty">
                <FaSearch className="empty-icon" />
                <h4>{t("palette.emptyTitle")}</h4>
                <p>{t("palette.emptyHint")}</p>
              </div>
            ) : (
              filteredCommands.map((cmd, idx) => {
                const Icon = cmd.icon;
                const isSelected = idx === selectedIndex;
                const prevCategory = idx > 0 ? filteredCommands[idx - 1].category : null;
                const showHeading = showGroupHeaders && cmd.category !== prevCategory;
                const filePath = cmd.filePath;
                const hasKids = !isSearching && parentsWithChildren.has(cmd.id);
                const isExpanded = hasKids && expandedIds.has(cmd.id);
                const isChild = !isSearching && Boolean(cmd.parentId);

                return (
                  <React.Fragment key={cmd.id}>
                    {showHeading && (
                      <div className="spotlight-pro-group-label">
                        {t(`palette.chips.${cmd.category}`)}
                      </div>
                    )}
                    <div
                      className={`spotlight-pro-item${isSelected ? " is-selected" : ""}${cmd.disabled ? " is-disabled" : ""}${isChild ? " is-child" : ""}`}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => cmd.action()}
                    >
                      <span className="spotlight-pro-item-icon">
                        <Icon />
                      </span>
                      <div className="spotlight-pro-item-main">
                        <span className="item-title">{cmd.title}</span>
                        {cmd.subtitle && <span className="item-sub">{cmd.subtitle}</span>}
                      </div>
                      <div className="spotlight-pro-item-right">
                        {hasKids && (
                          <button
                            type="button"
                            className={`spotlight-expand-btn${isExpanded ? " is-open" : ""}`}
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? "Collapse" : "Expand"}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleExpand(cmd.id);
                            }}
                          >
                            <FaChevronRight />
                          </button>
                        )}
                        {isSelected && filePath && (
                          <button
                            type="button"
                            className="spotlight-reveal-btn"
                            title={filePath}
                            aria-label={t("palette.open")}
                            onClick={(e) => {
                              e.stopPropagation();
                              revealPath(filePath);
                            }}
                          >
                            <FaFolderOpen />
                          </button>
                        )}
                        {cmd.shortcut ? (
                          <kbd className="spotlight-item-kbd">{cmd.shortcut}</kbd>
                        ) : isSelected ? (
                          <span className="spotlight-enter-hint" aria-hidden="true">
                            <MdKeyboardReturn />
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </React.Fragment>
                );
              })
            )}
          </div>
        </div>

        <div className="spotlight-pro-footer">
          <div className="footer-keys">
            <span>
              <kbd><FaArrowUp /></kbd>
              <kbd><FaArrowDown /></kbd> {t("palette.navigate")}
            </span>
            <span>
              <kbd><MdKeyboardReturn /></kbd> {t("palette.open")}
            </span>
            <span>
              <kbd>TAB</kbd> {t("palette.nextFilter")}
            </span>
            {activeCommand?.filePath && (
              <span>
                <kbd>{isMacPlatform() ? "⌥" : "ALT"}</kbd>
                <kbd><MdKeyboardReturn /></kbd> Reveal
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
