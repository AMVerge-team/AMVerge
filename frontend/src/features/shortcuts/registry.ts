export type ShortcutScope = "global" | "player" | "splitTrim" | "library" | "events";

export type ShortcutGroupId = "global" | "player" | "trim" | "library";

export type ShortcutId =
  | "global.commandPalette"
  | "global.quickMenu"
  | "global.shortcuts"
  | "global.switchTabs"
  | "global.paletteFilter"
  | "global.paletteReveal"
  | "player.togglePlay"
  | "player.rewind"
  | "player.cycleSpeed"
  | "player.mute"
  | "player.fullscreen"
  | "player.prevClip"
  | "player.nextClip"
  | "splitTrim.step1"
  | "splitTrim.step10"
  | "splitTrim.jumpHandles"
  | "splitTrim.setIn"
  | "splitTrim.setOut"
  | "splitTrim.split"
  | "splitTrim.commit"
  | "splitTrim.commitKeep"
  | "splitTrim.reset"
  | "library.rename"
  | "library.delete"
  | "events.navigateList"
  | "events.navigateGrid";

export interface ShortcutDefinition {
  id: ShortcutId;
  groupId: ShortcutGroupId;
  scope: ShortcutScope;
  label: string;
  defaultCombo: string;
  altCombos?: string[];
  customizable?: boolean;
  keywords?: string;
}

export const SHORTCUT_GROUPS: ReadonlyArray<{ id: ShortcutGroupId; title: string }> = [
  { id: "global", title: "Global & Navigation" },
  { id: "player", title: "Preview Player" },
  { id: "trim", title: "Clip Split & Trim" },
  { id: "library", title: "Library & Events" },
];

export const SHORTCUT_REGISTRY: ReadonlyArray<ShortcutDefinition> = [
  // Global & Navigation
  {
    id: "global.commandPalette",
    groupId: "global",
    scope: "global",
    label: "Open Command Palette",
    defaultCombo: "Mod+K",
    keywords: "search spotlight",
  },
  {
    id: "global.quickMenu",
    groupId: "global",
    scope: "global",
    label: "Open Quick Menu / close modal",
    defaultCombo: "Escape",
    customizable: false,
    keywords: "escape menu",
  },
  {
    id: "global.shortcuts",
    groupId: "global",
    scope: "global",
    label: "Show Keyboard Shortcuts",
    defaultCombo: "?",
    keywords: "help keys cheat sheet",
  },
  {
    id: "global.switchTabs",
    groupId: "global",
    scope: "global",
    label: "Switch Settings or Menu tabs",
    defaultCombo: "ArrowLeft / ArrowRight",
    altCombos: ["1-9"],
    customizable: false,
    keywords: "navigate",
  },
  {
    id: "global.paletteFilter",
    groupId: "global",
    scope: "global",
    label: "Cycle Command Palette filter",
    defaultCombo: "Tab",
    altCombos: ["Shift+Tab"],
    customizable: false,
    keywords: "category",
  },
  {
    id: "global.paletteReveal",
    groupId: "global",
    scope: "global",
    label: "Reveal file in file manager",
    defaultCombo: "Alt+Enter",
    keywords: "finder explorer",
  },

  // Preview Player
  {
    id: "player.togglePlay",
    groupId: "player",
    scope: "player",
    label: "Play or pause",
    defaultCombo: "Space",
    altCombos: ["K"],
    keywords: "toggle video",
  },
  {
    id: "player.rewind",
    groupId: "player",
    scope: "player",
    label: "Rewind 1 second",
    defaultCombo: "J",
    keywords: "seek back",
  },
  {
    id: "player.cycleSpeed",
    groupId: "player",
    scope: "player",
    label: "Play or cycle speed (1x to 4x)",
    defaultCombo: "L",
    keywords: "fast forward rate",
  },
  {
    id: "player.mute",
    groupId: "player",
    scope: "player",
    label: "Mute or unmute audio",
    defaultCombo: "M",
    keywords: "sound volume",
  },
  {
    id: "player.fullscreen",
    groupId: "player",
    scope: "player",
    label: "Toggle fullscreen",
    defaultCombo: "F",
    keywords: "expand player",
  },
  {
    id: "player.prevClip",
    groupId: "player",
    scope: "player",
    label: "Previous clip",
    defaultCombo: "P",
    keywords: "navigate back",
  },
  {
    id: "player.nextClip",
    groupId: "player",
    scope: "player",
    label: "Next clip",
    defaultCombo: "N",
    keywords: "navigate forward",
  },

  // Clip Split & Trim
  {
    id: "splitTrim.step1",
    groupId: "trim",
    scope: "splitTrim",
    label: "Step 1 frame back / forward",
    defaultCombo: "ArrowLeft / ArrowRight",
    altCombos: [", / .", "PageUp / PageDown"],
    customizable: false,
    keywords: "frame scrub",
  },
  {
    id: "splitTrim.step10",
    groupId: "trim",
    scope: "splitTrim",
    label: "Step 10 frames back / forward",
    defaultCombo: "Shift+ArrowLeft / Shift+ArrowRight",
    altCombos: ["Shift+PageUp / Shift+PageDown"],
    customizable: false,
    keywords: "jump frames",
  },
  {
    id: "splitTrim.jumpHandles",
    groupId: "trim",
    scope: "splitTrim",
    label: "Jump to In / Out point",
    defaultCombo: "Home",
    altCombos: ["End"],
    customizable: false,
    keywords: "start end",
  },
  {
    id: "splitTrim.setIn",
    groupId: "trim",
    scope: "splitTrim",
    label: "Set trim In point",
    defaultCombo: "I",
    altCombos: ["B", "Alt+["],
    keywords: "work area start",
  },
  {
    id: "splitTrim.setOut",
    groupId: "trim",
    scope: "splitTrim",
    label: "Set trim Out point",
    defaultCombo: "O",
    altCombos: ["N", "Alt+]"],
    keywords: "work area end",
  },
  {
    id: "splitTrim.split",
    groupId: "trim",
    scope: "splitTrim",
    label: "Split clip at playhead",
    defaultCombo: "S",
    altCombos: ["Mod+Shift+D", "Mod+Shift+K"],
    keywords: "cut slice",
  },
  {
    id: "splitTrim.commit",
    groupId: "trim",
    scope: "splitTrim",
    label: "Apply trim (keep selected range)",
    defaultCombo: "Enter",
    keywords: "commit crop",
  },
  {
    id: "splitTrim.commitKeep",
    groupId: "trim",
    scope: "splitTrim",
    label: "Trim and keep cut-off sides",
    defaultCombo: "Shift+Enter",
    keywords: "split keep",
  },
  {
    id: "splitTrim.reset",
    groupId: "trim",
    scope: "splitTrim",
    label: "Reset pending trim handles",
    defaultCombo: "Escape",
    customizable: false,
    keywords: "cancel",
  },

  // Library & Events
  {
    id: "library.rename",
    groupId: "library",
    scope: "library",
    label: "Rename selected episode or folder",
    defaultCombo: "F2",
    keywords: "edit name sidebar",
  },
  {
    id: "library.delete",
    groupId: "library",
    scope: "library",
    label: "Remove selected episodes",
    defaultCombo: "Delete",
    keywords: "remove sidebar",
  },
  {
    id: "events.navigateList",
    groupId: "library",
    scope: "events",
    label: "Navigate events (list view)",
    defaultCombo: "ArrowUp / ArrowDown",
    customizable: false,
    keywords: "browse",
  },
  {
    id: "events.navigateGrid",
    groupId: "library",
    scope: "events",
    label: "Navigate events (grid view)",
    defaultCombo: "ArrowLeft / ArrowRight",
    customizable: false,
    keywords: "browse",
  },
];

export const SHORTCUT_BY_ID: Record<ShortcutId, ShortcutDefinition> = SHORTCUT_REGISTRY.reduce(
  (acc, def) => {
    acc[def.id] = def;
    return acc;
  },
  {} as Record<ShortcutId, ShortcutDefinition>
);
