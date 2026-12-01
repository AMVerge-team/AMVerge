import {
  FaPlay,
  FaFolder,
  FaLayerGroup,
  FaBolt,
  FaThLarge,
  FaTimes,
  FaThumbtack,
  FaColumns,
  FaVolumeUp,
  FaVolumeMute,
  FaExpand,
  FaCalendarAlt,
  FaSearchPlus,
  FaWater,
  FaDatabase,
  FaWrench,
  FaCalendarPlus,
} from "../icons/animated";
import { CommandItem } from "./types";
import { ClipItem, EpisodeEntry, ScenepackEntry } from "../../types/domain";
import type { ScoutDatabase } from "../../features/sceneScout/types";
import type { FeatureId } from "../../features/featureToggles";
import type { Page } from "../sidebar/types";
import type { ToolKind } from "../../stores/toolsStore";
import {
  APP_PAGES,
  MENU_TABS,
  SETTINGS_TABS,
  type MenuTabId,
} from "../../features/navigation/registry";
import { t } from "../../i18n";

const MIN_COLS = 1;
const MAX_COLS = 9;

export interface PaletteEventSummary {
  id: string;
  title: string;
  category?: string | null;
}

export type CommandDeps = {
  episodes: EpisodeEntry[];
  episodeNamesById: Record<string, string>;
  scenepacks: ScenepackEntry[];
  scoutDatabases: ScoutDatabase[];
  scoutDisplayNames: Record<string, string>;
  clips: ClipItem[];
  selectedClips: Set<string>;
  pinned: boolean;
  sidebarEnabled: boolean;
  previewCollapsed: boolean;
  cols: number;
  audioPlaybackHover: boolean;
  activeEvents: PaletteEventSummary[];
  closePalette: () => void;
  openEpisode: (id: string) => void;
  setActivePage: (page: Page) => void;
  setSelectedScenepackId: (id: string) => void;
  setOpenedScenepackId: (id: string) => void;
  setSelectedClips: (clips: Set<string>) => void;
  setSidebarEnabled: (enabled: boolean) => void;
  setPreviewCollapsed: (collapsed: boolean) => void;
  setCols: (cols: number) => void;
  setAudioPlaybackHover: (enabled: boolean) => void;
  togglePinned: () => void;
  openMenu: (tab?: MenuTabId) => void;
  openSettings: (tab?: string) => void;
  openTools: (kind?: ToolKind) => void;
  openEvent: (id: string) => void;
  openHostEvent: () => void;
  onImportClick: () => void;
  openScoutDatabase: (path: string) => void;
  openScoutMode: (mode: "search" | "flow") => void;
  inputFlowFile: () => void;
  featureState: (id: FeatureId) => { enabled: boolean; hidden: boolean };
};

function episodeCommands(d: CommandDeps): CommandItem[] {
  return d.episodes.map((ep) => {
    const name =
      d.episodeNamesById[ep.id] ||
      ep.displayName ||
      ep.videoPath?.split(/[/\\]/).pop() ||
      t("shell:commands.episode.fallbackName", { id: ep.id });
    const clipCount = ep.clips?.length || 0;
    return {
      id: `ep-${ep.id}`,
      category: "episodes",
      title: name,
      subtitle: t("shell:commands.episode.subtitle", {
        count: clipCount,
        path: ep.videoPath || t("shell:commands.episode.readyInWorkspace"),
      }),
      icon: FaPlay,
      filePath: ep.videoPath,
      action: () => {
        d.closePalette();
        d.setActivePage("home");
        d.openEpisode(ep.id);
      },
    };
  });
}

function scenepackCommands(d: CommandDeps): CommandItem[] {
  return d.scenepacks.map((pack) => {
    const count = pack.clips?.length ?? 0;
    return {
      id: `pack-${pack.id}`,
      category: "scenepacks",
      feature: "scenepacks",
      title: pack.name,
      subtitle: t("shell:commands.scenepack.subtitle", { count }),
      icon: FaLayerGroup,
      action: () => {
        d.closePalette();
        d.setActivePage("scenepacks");
        d.setSelectedScenepackId(pack.id);
        d.setOpenedScenepackId(pack.id);
      },
    };
  });
}

function sceneScoutCommands(d: CommandDeps): CommandItem[] {
  const modeItems: CommandItem[] = [
    {
      id: "scout-search",
      category: "sceneScout",
      feature: "sceneScout",
      title: t("shell:commands.scoutSearch.title"),
      subtitle: t("shell:commands.scoutSearch.subtitle"),
      icon: FaSearchPlus,
      action: () => {
        d.closePalette();
        d.openScoutMode("search");
      },
    },
    {
      id: "scout-flow",
      category: "sceneScout",
      feature: "sceneScout",
      title: t("shell:commands.scoutFlow.title"),
      subtitle: t("shell:commands.scoutFlow.subtitle"),
      icon: FaWater,
      action: () => {
        d.closePalette();
        d.inputFlowFile();
      },
    },
  ];

  const dbItems: CommandItem[] = d.scoutDatabases.map((db) => {
    const name = d.scoutDisplayNames[db.path] || db.name;
    return {
      id: `scout-db-${db.path}`,
      category: "sceneScout",
      feature: "sceneScout",
      title: name,
      subtitle: t("shell:commands.scoutDb.subtitle", {
        episodes: t("shell:commands.scoutDb.episodes", { count: db.videoCount }),
        scenes: t("shell:commands.scoutDb.scenes", { count: db.sceneCount }),
      }),
      icon: FaDatabase,
      filePath: db.path,
      action: () => {
        d.closePalette();
        d.openScoutDatabase(db.path);
      },
    };
  });

  return [...modeItems, ...dbItems];
}

function actionCommands(d: CommandDeps): CommandItem[] {
  const items: CommandItem[] = [
    {
      id: "act-import",
      category: "actions",
      title: t("shell:commands.import.title"),
      subtitle: t("shell:commands.import.subtitle"),
      icon: FaFolder,
      shortcut: "Ctrl+I",
      action: () => {
        d.closePalette();
        d.onImportClick();
      },
    },
    {
      id: "act-tools",
      category: "actions",
      title: "Open Tools",
      subtitle: "Upscale a clip or generate a depth map",
      icon: FaWrench,
      action: () => {
        d.closePalette();
        d.openTools();
      },
    },
    {
      id: "act-tools-upscale",
      category: "actions",
      parentId: "act-tools",
      feature: "upscalePass",
      title: "Tools: Upscale Video",
      subtitle: "AI super-resolution for a single clip",
      icon: FaWrench,
      action: () => {
        d.closePalette();
        d.openTools("upscale");
      },
    },
    {
      id: "act-tools-depth",
      category: "actions",
      parentId: "act-tools",
      feature: "depthPass",
      title: "Tools: Depth Map",
      subtitle: "Generate a depth map for a single clip",
      icon: FaWrench,
      action: () => {
        d.closePalette();
        d.openTools("depth");
      },
    },
    {
      id: "act-host-event",
      category: "actions",
      title: "Host an Event",
      subtitle: "Submit a community editing event or MEP",
      icon: FaCalendarPlus,
      action: () => {
        d.closePalette();
        d.openHostEvent();
      },
    },
    {
      id: "act-select-all",
      category: "actions",
      title: t("shell:commands.selectAll.title"),
      subtitle: t("shell:commands.selectAll.subtitle", { count: d.clips.length }),
      icon: FaThLarge,
      shortcut: "Ctrl+A",
      action: () => {
        d.closePalette();
        d.setSelectedClips(new Set(d.clips.map((c) => c.id)));
      },
    },
    {
      id: "act-deselect-all",
      category: "actions",
      title: t("shell:commands.clearSelection.title"),
      subtitle: t("shell:commands.clearSelection.subtitle", { count: d.selectedClips.size }),
      icon: FaTimes,
      action: () => {
        d.closePalette();
        d.setSelectedClips(new Set());
      },
    },
    {
      id: "act-toggle-sidebar",
      category: "actions",
      title: d.sidebarEnabled ? t("shell:commands.sidebar.hideTitle") : t("shell:commands.sidebar.showTitle"),
      subtitle: t("shell:commands.sidebar.subtitle"),
      icon: FaColumns,
      action: () => {
        d.closePalette();
        d.setSidebarEnabled(!d.sidebarEnabled);
      },
    },
    {
      id: "act-toggle-preview",
      category: "actions",
      title: d.previewCollapsed ? t("shell:commands.preview.showTitle") : t("shell:commands.preview.hideTitle"),
      subtitle: t("shell:commands.preview.subtitle"),
      icon: FaExpand,
      action: () => {
        d.closePalette();
        d.setPreviewCollapsed(!d.previewCollapsed);
      },
    },
    {
      id: "act-toggle-pin",
      category: "actions",
      title: d.pinned ? t("shell:commands.pin.unpinTitle") : t("shell:commands.pin.pinTitle"),
      subtitle: t("shell:commands.pin.subtitle"),
      icon: FaThumbtack,
      action: () => {
        d.closePalette();
        d.togglePinned();
      },
    },
    {
      id: "act-toggle-audio",
      category: "actions",
      title: d.audioPlaybackHover ? t("shell:commands.audio.muteTitle") : t("shell:commands.audio.enableTitle"),
      subtitle: t("shell:commands.audio.subtitle"),
      icon: d.audioPlaybackHover ? FaVolumeMute : FaVolumeUp,
      action: () => {
        d.closePalette();
        d.setAudioPlaybackHover(!d.audioPlaybackHover);
      },
    },
    {
      id: "act-grid-inc",
      category: "actions",
      title: t("shell:commands.zoomIn.title"),
      subtitle: t("shell:commands.columns", { count: d.cols }),
      icon: FaBolt,
      action: () => {
        d.closePalette();
        if (d.cols < MAX_COLS) d.setCols(d.cols + 1);
      },
    },
    {
      id: "act-grid-dec",
      category: "actions",
      title: t("shell:commands.zoomOut.title"),
      subtitle: t("shell:commands.columns", { count: d.cols }),
      icon: FaBolt,
      action: () => {
        d.closePalette();
        if (d.cols > MIN_COLS) d.setCols(d.cols - 1);
      },
    },
  ];

  return items;
}

const SEARCHABLE_SETTINGS: readonly {
  id: string;
  tab: (typeof SETTINGS_TABS)[number]["key"];
  labelKey: string;
  descKey?: string;
}[] = [
  // General
  { id: "language", tab: "general", labelKey: "common:language.label", descKey: "common:language.description" },
  { id: "scene-detection", tab: "general", labelKey: "settings:general.import.sceneDetection.label", descKey: "settings:general.import.sceneDetection.description" },
  { id: "gpu-decoding", tab: "general", labelKey: "settings:general.import.gpuDecoding.label", descKey: "settings:general.import.gpuDecoding.description" },
  { id: "preview-method", tab: "general", labelKey: "settings:general.preview.method.label", descKey: "settings:general.preview.method.description" },
  { id: "reencode-previews", tab: "general", labelKey: "settings:general.preview.reencode.label", descKey: "settings:general.preview.reencode.description" },
  { id: "audio-hover", tab: "general", labelKey: "settings:general.preview.audioHover.label", descKey: "settings:general.preview.audioHover.description" },
  { id: "playback-volume", tab: "general", labelKey: "settings:general.preview.volume.label", descKey: "settings:general.preview.volume.description" },
  // Export
  { id: "export-profile", tab: "export", labelKey: "settings:export.profile.active.label", descKey: "settings:export.profile.active.description" },
  { id: "export-workflow", tab: "export", labelKey: "settings:export.workflow.label", descKey: "settings:export.workflow.description" },
  { id: "export-codec", tab: "export", labelKey: "settings:export.codec.label", descKey: "settings:export.codec.description" },
  { id: "export-open-folder", tab: "export", labelKey: "settings:export.openLocation.label", descKey: "settings:export.openLocation.description" },
  // Appearance
  { id: "accent-color", tab: "appearance", labelKey: "settings:appearance.colors.accent.label", descKey: "settings:appearance.colors.accent.description" },
  { id: "bg-gradient", tab: "appearance", labelKey: "settings:appearance.colors.gradient.label", descKey: "settings:appearance.colors.gradient.description" },
  { id: "episode-panel-color", tab: "appearance", labelKey: "settings:appearance.colors.episodePanel.label", descKey: "settings:appearance.colors.episodePanel.description" },
  { id: "bg-media", tab: "appearance", labelKey: "settings:appearance.background.media.label", descKey: "settings:appearance.background.media.description" },
  { id: "bg-opacity", tab: "appearance", labelKey: "settings:appearance.background.opacity.label", descKey: "settings:appearance.background.opacity.description" },
  { id: "bg-blur", tab: "appearance", labelKey: "settings:appearance.background.blur.label", descKey: "settings:appearance.background.blur.description" },
  { id: "app-font", tab: "appearance", labelKey: "settings:appearance.text.font.label", descKey: "settings:appearance.text.font.description" },
  { id: "text-size", tab: "appearance", labelKey: "settings:appearance.text.size.label", descKey: "settings:appearance.text.size.description" },
  { id: "preview-speed", tab: "appearance", labelKey: "settings:appearance.clipTiles.previewSpeed.label", descKey: "settings:appearance.clipTiles.previewSpeed.description" },
  { id: "download-btn", tab: "appearance", labelKey: "settings:appearance.clipTiles.downloadButton.label", descKey: "settings:appearance.clipTiles.downloadButton.description" },
  { id: "clip-timestamps", tab: "appearance", labelKey: "settings:appearance.clipTiles.timestamps.label", descKey: "settings:appearance.clipTiles.timestamps.description" },
  { id: "clip-end-time", tab: "appearance", labelKey: "settings:appearance.clipTiles.endTime.label", descKey: "settings:appearance.clipTiles.endTime.description" },
  { id: "clip-duration", tab: "appearance", labelKey: "release202:showDuration", descKey: "release202:showDurationDescription" },
  { id: "widescreen-tiles", tab: "appearance", labelKey: "settings:appearance.clipTiles.widescreen.label", descKey: "settings:appearance.clipTiles.widescreen.description" },
];

function settingsCommands(d: CommandDeps): CommandItem[] {
  const settingsTitle = t("shell:settingsPage.title");
  const result: CommandItem[] = [];

  for (const tab of SETTINGS_TABS) {
    const parentId = `set-${tab.key}`;
    const tabLabel = t(`shell:settingsPage.tabs.${tab.key}`);
    result.push({
      id: parentId,
      category: "settings",
      title: `${settingsTitle}: ${tabLabel}`,
      icon: tab.icon,
      action: () => {
        d.closePalette();
        d.openSettings(tab.key);
      },
    });

    for (const item of SEARCHABLE_SETTINGS) {
      if (item.tab !== tab.key) continue;
      const desc = item.descKey ? t(item.descKey) : "";
      result.push({
        id: `set-item-${item.id}`,
        category: "settings",
        parentId,
        title: t(item.labelKey),
        subtitle: desc ? `${tabLabel} · ${desc}` : tabLabel,
        icon: tab.icon,
        action: () => {
          d.closePalette();
          d.openSettings(item.tab);
        },
      });
    }
  }

  return result;
}

function menuCommands(d: CommandDeps): CommandItem[] {
  const pageItems: CommandItem[] = APP_PAGES.map((p) => ({
    id: `page-${p.page}`,
    category: "menu",
    feature: p.feature,
    title: t(`shell:${p.nameKey}`),
    icon: p.icon,
    action: () => {
      d.closePalette();
      d.setActivePage(p.page);
    },
  }));

  const menuTabItems: CommandItem[] = MENU_TABS.map((tab) => ({
    id: `menu-${tab.key}`,
    category: "menu",
    title: t(`shell:menuPage.tabs.${tab.key}`),
    icon: tab.icon,
    action: () => {
      d.closePalette();
      d.openMenu(tab.key);
    },
  }));

  const eventItems: CommandItem[] = d.activeEvents.map((ev) => ({
    id: `event-${ev.id}`,
    category: "menu",
    title: ev.title,
    subtitle: ev.category || t("shell:sidebar.events"),
    icon: FaCalendarAlt,
    action: () => {
      d.closePalette();
      d.openEvent(ev.id);
    },
  }));

  return [...pageItems, ...menuTabItems, ...eventItems];
}

// a switched-off feature's commands are left out when hidden, otherwise greyed out and point to settings › features
function applyFeatureToggles(commands: CommandItem[], d: CommandDeps): CommandItem[] {
  return commands.flatMap((cmd) => {
    if (!cmd.feature) return [cmd];
    const { enabled, hidden } = d.featureState(cmd.feature);
    if (enabled) return [cmd];
    if (hidden) return [];
    return [
      {
        ...cmd,
        disabled: true,
        subtitle: t("shell:features.turnOn", { feature: t(`shell:features.${cmd.feature}`) }),
        action: () => {
          d.closePalette();
          d.openSettings("features");
        },
      },
    ];
  });
}

export function buildCommands(deps: CommandDeps): CommandItem[] {
  return applyFeatureToggles(
    [
      ...episodeCommands(deps),
      ...scenepackCommands(deps),
      ...sceneScoutCommands(deps),
      ...actionCommands(deps),
      ...settingsCommands(deps),
      ...menuCommands(deps),
    ],
    deps
  );
}
