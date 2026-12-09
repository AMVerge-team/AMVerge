export type ShortcutScope = "global" | "player" | "splitTrim" | "library" | "events";

export type ShortcutGroupId = "global" | "player" | "trim" | "library";

export type ShortcutId =
  | "global.commandPalette"
  | "global.quickMenu"
  | "global.shortcuts"
  | "global.prevTab"
  | "global.nextTab"
  | "global.cycleFilter"
  | "global.revealFile"
  | "player.togglePlay"
  | "player.rewind"
  | "player.cycleSpeed"
  | "player.mute"
  | "player.fullscreen"
  | "player.prevClip"
  | "player.nextClip"
  | "trim.stepBack"
  | "trim.stepForward"
  | "trim.step10Back"
  | "trim.step10Forward"
  | "trim.jumpIn"
  | "trim.jumpOut"
  | "splitTrim.setIn"
  | "splitTrim.setOut"
  | "splitTrim.split"
  | "splitTrim.commit"
  | "splitTrim.commitKeep"
  | "trim.reset"
  | "library.rename"
  | "library.delete"
  | "events.prev"
  | "events.next";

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
    id: "global.prevTab",
    groupId: "global",
    scope: "global",
    label: "Previous Settings or Menu tab",
    defaultCombo: "ArrowLeft",
    keywords: "navigate tab",
  },
  {
    id: "global.nextTab",
    groupId: "global",
    scope: "global",
    label: "Next Settings or Menu tab",
    defaultCombo: "ArrowRight",
    keywords: "navigate tab",
  },
  {
    id: "global.cycleFilter",
    groupId: "global",
    scope: "global",
    label: "Cycle Command Palette filter",
    defaultCombo: "Tab",
    altCombos: ["Shift+Tab"],
    keywords: "category",
  },
  {
    id: "global.revealFile",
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
    id: "trim.stepBack",
    groupId: "trim",
    scope: "splitTrim",
    label: "Step 1 frame back",
    defaultCombo: "ArrowLeft",
    altCombos: [",", "PageUp"],
    keywords: "frame scrub back",
  },
  {
    id: "trim.stepForward",
    groupId: "trim",
    scope: "splitTrim",
    label: "Step 1 frame forward",
    defaultCombo: "ArrowRight",
    altCombos: [".", "PageDown"],
    keywords: "frame scrub forward",
  },
  {
    id: "trim.step10Back",
    groupId: "trim",
    scope: "splitTrim",
    label: "Step 10 frames back",
    defaultCombo: "Shift+ArrowLeft",
    altCombos: ["Shift+PageUp"],
    keywords: "jump frames back",
  },
  {
    id: "trim.step10Forward",
    groupId: "trim",
    scope: "splitTrim",
    label: "Step 10 frames forward",
    defaultCombo: "Shift+ArrowRight",
    altCombos: ["Shift+PageDown"],
    keywords: "jump frames forward",
  },
  {
    id: "trim.jumpIn",
    groupId: "trim",
    scope: "splitTrim",
    label: "Jump to In point",
    defaultCombo: "Home",
    keywords: "start handle",
  },
  {
    id: "trim.jumpOut",
    groupId: "trim",
    scope: "splitTrim",
    label: "Jump to Out point",
    defaultCombo: "End",
    keywords: "end handle",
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
    id: "trim.reset",
    groupId: "trim",
    scope: "splitTrim",
    label: "Reset pending trim handles",
    defaultCombo: "Escape",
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
    id: "events.prev",
    groupId: "library",
    scope: "events",
    label: "Previous event",
    defaultCombo: "ArrowUp",
    altCombos: ["ArrowLeft"],
    keywords: "browse previous",
  },
  {
    id: "events.next",
    groupId: "library",
    scope: "events",
    label: "Next event",
    defaultCombo: "ArrowDown",
    altCombos: ["ArrowRight"],
    keywords: "browse next",
  },
];

export const SHORTCUT_BY_ID: Record<ShortcutId, ShortcutDefinition> = SHORTCUT_REGISTRY.reduce(
  (acc, def) => {
    acc[def.id] = def;
    return acc;
  },
  {} as Record<ShortcutId, ShortcutDefinition>
);
