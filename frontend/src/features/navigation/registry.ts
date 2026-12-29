import type React from "react";
import {
  FaBug,
  FaCalendarAlt,
  FaCog,
  FaDiscord,
  FaFileExport,
  FaFolder,
  FaHistory,
  FaInfoCircle,
  FaLayerGroup,
  FaSlidersH,
  FaTerminal,
  FaToolbox,
  FaUsers,
  IoLibrary,
  SceneScoutIcon,
} from "../../components/icons/animated";
import type { Page } from "../../components/sidebar/types";
import type { FeatureId } from "../featureToggles";

export type NavIcon = React.ComponentType<{ className?: string; style?: React.CSSProperties }>;

export interface AppPageDef {
  page: Page;
  nameKey: string;
  icon: NavIcon;
  feature?: FeatureId;
}

export const APP_PAGES: readonly AppPageDef[] = [
  // shown as "library"; the page id stays "home" so saved ui state keeps working
  { nameKey: "sidebar.library", page: "home", icon: IoLibrary },
  { nameKey: "sidebar.scenepacks", page: "scenepacks", icon: FaLayerGroup, feature: "scenepacks" },
  { nameKey: "sidebar.sceneScout", page: "sceneScout", icon: SceneScoutIcon, feature: "sceneScout" },
  { nameKey: "sidebar.events", page: "events", icon: FaCalendarAlt },
];

export type SettingsTabId = "general" | "export" | "storage" | "appearance" | "features" | "discord";

export interface SettingsTabDef {
  key: SettingsTabId;
  icon: NavIcon;
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  { key: "general", icon: FaSlidersH },
  { key: "export", icon: FaFileExport },
  { key: "storage", icon: FaFolder },
  { key: "appearance", icon: FaCog },
  { key: "features", icon: FaToolbox },
  { key: "discord", icon: FaDiscord },
];

export type MenuTabId = "about" | "console" | "logs" | "credits" | "resources" | "bugreport";

export interface MenuTabDef {
  key: MenuTabId;
  icon: NavIcon;
}

export const MENU_TABS: readonly MenuTabDef[] = [
  { key: "about", icon: FaInfoCircle },
  { key: "console", icon: FaTerminal },
  { key: "logs", icon: FaHistory },
  { key: "credits", icon: FaUsers },
  { key: "resources", icon: FaToolbox },
  { key: "bugreport", icon: FaBug },
];
