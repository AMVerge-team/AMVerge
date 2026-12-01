import {
  FaPlay,
  FaFolder,
  FaLayerGroup,
  FaBolt,
  FaFolderOpen,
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
      id: "scout-mode-text",
      category: "sceneScout",
      feature: "sceneScout",
      title: t("shell:commands.scoutText.title"),
      subtitle: t("shell:commands.scoutText.subtitle"),
      icon: FaSearchPlus,
      action: () => {
        d.closePalette();
        d.openScoutMode("search");
      },
    },
    {
      id: "scout-mode-flow",
      category: "sceneScout",
      feature: "sceneScout",
      title: t("shell:commands.scoutFlow.title"),
      subtitle: t("shell:commands.scoutFlow.subtitle"),
      icon: FaWater,
      action: () => {
        d.closePalette();
        d.openScoutMode("flow");
      },
    },
    {
      id: "scout-flow-input",
      category: "sceneScout",
      feature: "sceneScout",
      title: t("shell:commands.scoutFlowInput.title"),
      subtitle: t("shell:commands.scoutFlowInput.subtitle"),
      icon: FaFolderOpen,
      action: () => {
        d.closePalette();
        d.openScoutMode("flow");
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
      title: t("shell:commands.deselectAll.title"),
      subtitle: t("shell:commands.deselectAll.subtitle", { count: d.selectedClips.size }),
      icon: FaTimes,
      action: () => {
        d.closePalette();
        d.setSelectedClips(new Set());
      },
    },
    {
      id: "act-toggle-sidebar",
      category: "actions",
      title: t(d.sidebarEnabled ? "shell:commands.sidebar.hide" : "shell:commands.sidebar.show"),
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
      title: t(d.previewCollapsed ? "shell:commands.preview.expand" : "shell:commands.preview.collapse"),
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
      title: t(d.pinned ? "shell:commands.pin.unpin" : "shell:commands.pin.pin"),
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
      title: t(d.audioPlaybackHover ? "shell:commands.audioHover.disable" : "shell:commands.audioHover.enable"),
      subtitle: t("shell:commands.audioHover.subtitle"),
      icon: d.audioPlaybackHover ? FaVolumeMute : FaVolumeUp,
      action: () => {
        d.closePalette();
        d.setAudioPlaybackHover(!d.audioPlaybackHover);
      },
    },
    {
      id: "act-grid-inc",
      category: "actions",
      title: t("shell:commands.gridInc.title"),
      subtitle: t("shell:commands.gridInc.subtitle", { cols: d.cols }),
      icon: FaBolt,
      action: () => {
        d.closePalette();
        if (d.cols < MAX_COLS) d.setCols(d.cols + 1);
      },
    },
    {
      id: "act-grid-dec",
      category: "actions",
      title: t("shell:commands.gridDec.title"),
      subtitle: t("shell:commands.gridDec.subtitle", { cols: d.cols }),
      icon: FaBolt,
      action: () => {
        d.closePalette();
        if (d.cols > MIN_COLS) d.setCols(d.cols - 1);
      },
    },
  ];

  return items;
}

function settingsCommands(d: CommandDeps): CommandItem[] {
  const settingsTitle = t("shell:settingsPage.title");
  return SETTINGS_TABS.map((tab) => ({
    id: `set-${tab.key}`,
    category: "settings",
    title: `${settingsTitle}: ${t(`shell:settingsPage.tabs.${tab.key}`)}`,
    icon: tab.icon,
    action: () => {
      d.closePalette();
      d.openSettings(tab.key);
    },
  }));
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
