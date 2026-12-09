import { useGeneralSettingsStore } from "../../stores/settingsStore";
import {
  SHORTCUT_BY_ID,
  SHORTCUT_REGISTRY,
  type ShortcutDefinition,
  type ShortcutId,
} from "./registry";

export type KeyboardEventLike = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

const STANDALONE_MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "OS"]);

const RESERVED_COMBOS = new Set([
  "Escape",
  "Tab",
  "Shift+Tab",
  "Mod+Q",
  "Mod+W",
  "Mod+C",
  "Mod+V",
  "Mod+X",
  "Mod+A",
]);

const SPECIAL_KEY_MAP: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Escape: "Escape",
  Esc: "Escape",
  Enter: "Enter",
  Delete: "Delete",
  Del: "Delete",
  Backspace: "Backspace",
  Home: "Home",
  End: "End",
  Tab: "Tab",
  "?": "?",
};

const DISPLAY_TOKEN_MAP: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Escape: "Esc",
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = (navigator.platform || navigator.userAgent || "").toLowerCase();
  return platform.includes("mac");
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  );
}

function normalizeEventKey(e: KeyboardEventLike): string | null {
  if (STANDALONE_MODIFIERS.has(e.key)) return null;

  // Handle macOS Option dead-keys / alternate symbols by reading e.code
  if (e.altKey && e.code) {
    if (e.code.startsWith("Key") && e.code.length === 4) {
      return e.code.slice(3).toUpperCase();
    }
    if (e.code.startsWith("Digit") && e.code.length === 6) {
      return e.code.slice(5);
    }
  }

  if (e.code === "Space" || e.key === " ") return "Space";

  if (e.key in SPECIAL_KEY_MAP) {
    return SPECIAL_KEY_MAP[e.key];
  }

  if (/^F([1-9]|1[0-2])$/i.test(e.key)) {
    return e.key.toUpperCase();
  }

  if (e.key.length === 1) {
    return e.key.toUpperCase();
  }

  return e.key || null;
}

export function eventToCombo(e: KeyboardEventLike): string | null {
  const key = normalizeEventKey(e);
  if (!key) return null;

  const isMac = isMacPlatform();
  const hasMod = isMac ? e.metaKey : e.ctrlKey;
  const parts: string[] = [];

  if (hasMod) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  // '?' inherently requires Shift on standard keyboards, so keep it as '?'
  if (e.shiftKey && key !== "?") parts.push("Shift");

  parts.push(key);
  return parts.join("+");
}

export function isReservedCombo(combo: string): boolean {
  return RESERVED_COMBOS.has(combo);
}

export function resolveShortcutCombo(
  id: ShortcutId,
  overrides?: Partial<Record<string, string>>
): string {
  const def = SHORTCUT_BY_ID[id];
  const override = overrides?.[id];
  return override && override.trim() ? override : def.defaultCombo;
}

export function matchesShortcut(
  e: KeyboardEventLike,
  id: ShortcutId,
  overrides?: Partial<Record<string, string>>
): boolean {
  const combo = eventToCombo(e);
  if (!combo) return false;

  const resolvedOverrides = overrides ?? useGeneralSettingsStore.getState().shortcutOverrides;
  const primary = resolveShortcutCombo(id, resolvedOverrides);
  if (combo === primary) return true;

  // Match secondary aliases only when the user has not remapped the primary shortcut
  if (!resolvedOverrides?.[id]) {
    const altCombos = SHORTCUT_BY_ID[id].altCombos;
    if (altCombos?.includes(combo)) return true;
  }

  return false;
}

export function findShortcutConflict(
  id: ShortcutId,
  combo: string,
  overrides?: Partial<Record<string, string>>
): ShortcutDefinition | null {
  const target = SHORTCUT_BY_ID[id];
  if (!target) return null;

  for (const entry of SHORTCUT_REGISTRY) {
    if (entry.id === id) continue;
    if (entry.customizable === false) continue;

    const scopesOverlap =
      entry.scope === target.scope ||
      entry.scope === "global" ||
      target.scope === "global";

    if (!scopesOverlap) continue;

    if (resolveShortcutCombo(entry.id, overrides) === combo) {
      return entry;
    }
  }

  return null;
}

export function formatComboTokens(combo: string, isMac: boolean): string[] {
  return combo.split("+").map((part) => {
    if (part === "Mod") return isMac ? "⌘" : "Ctrl";
    if (part in DISPLAY_TOKEN_MAP) return DISPLAY_TOKEN_MAP[part];
    return part;
  });
}
