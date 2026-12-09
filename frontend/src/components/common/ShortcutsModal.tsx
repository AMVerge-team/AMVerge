import { useEffect, useMemo, useRef, useState } from "react";
import { FaKeyboard } from "react-icons/fa";
import { FaSearch, FaTimes } from "../icons/animated";
import { useEscapeToClose } from "./useEscapeToClose";

export const OPEN_SHORTCUTS_EVENT = "amverge:open-shortcuts";

export function openShortcutsModal(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}

type KeyCombo = string[];

interface ShortcutEntry {
  id: string;
  label: string;
  combos: KeyCombo[];
  keywords?: string;
}

interface ShortcutGroup {
  id: string;
  title: string;
  items: ShortcutEntry[];
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = (navigator.platform || navigator.userAgent || "").toLowerCase();
  return platform.includes("mac");
}

function buildGroups(mod: string): ShortcutGroup[] {
  return [
    {
      id: "global",
      title: "Global & Navigation",
      items: [
        { id: "cmd-palette", label: "Open Command Palette", combos: [[mod, "K"]], keywords: "search spotlight" },
        { id: "quick-menu", label: "Open Quick Menu / close modal", combos: [["Esc"]], keywords: "escape menu" },
        { id: "shortcuts", label: "Show Keyboard Shortcuts", combos: [["?"]], keywords: "help keys cheat sheet" },
        { id: "switch-tabs", label: "Switch Settings or Menu tabs", combos: [["←", "→"], ["1–9"]], keywords: "navigate" },
        { id: "palette-filter", label: "Cycle Command Palette filter", combos: [["Tab"], ["Shift", "Tab"]], keywords: "category" },
        { id: "palette-reveal", label: "Reveal file in file manager", combos: [["Alt", "Enter"]], keywords: "finder explorer" },
      ],
    },
    {
      id: "player",
      title: "Preview Player",
      items: [
        { id: "play-pause", label: "Play or pause", combos: [["Space"], ["K"]], keywords: "toggle video" },
        { id: "rewind", label: "Rewind 1 second", combos: [["J"]], keywords: "seek back" },
        { id: "speed", label: "Play or cycle speed (1x to 4x)", combos: [["L"]], keywords: "fast forward rate" },
        { id: "mute", label: "Mute or unmute audio", combos: [["M"]], keywords: "sound volume" },
        { id: "fullscreen", label: "Toggle fullscreen", combos: [["F"]], keywords: "expand player" },
        { id: "prev-clip", label: "Previous clip", combos: [["P"]], keywords: "navigate back" },
        { id: "next-clip", label: "Next clip", combos: [["N"]], keywords: "navigate forward" },
      ],
    },
    {
      id: "trim",
      title: "Clip Split & Trim",
      items: [
        { id: "step-1", label: "Step 1 frame back / forward", combos: [["←", "→"], [",", "."], ["PgUp", "PgDn"]], keywords: "frame scrub" },
        { id: "step-10", label: "Step 10 frames back / forward", combos: [["Shift", "←", "→"], ["Shift", "PgUp", "PgDn"]], keywords: "jump frames" },
        { id: "jump-handles", label: "Jump to In / Out point", combos: [["Home"], ["End"]], keywords: "start end" },
        { id: "set-in", label: "Set trim In point", combos: [["I"], ["B"], ["Alt", "["]], keywords: "work area start" },
        { id: "set-out", label: "Set trim Out point", combos: [["O"], ["N"], ["Alt", "]"]], keywords: "work area end" },
        { id: "split", label: "Split clip at playhead", combos: [["S"], [mod, "Shift", "D"], [mod, "Shift", "K"]], keywords: "cut slice" },
        { id: "trim-commit", label: "Apply trim (keep selected range)", combos: [["Enter"]], keywords: "commit crop" },
        { id: "trim-keep", label: "Trim and keep cut-off sides", combos: [["Shift", "Enter"]], keywords: "split keep" },
        { id: "trim-reset", label: "Reset pending trim handles", combos: [["Esc"]], keywords: "cancel" },
      ],
    },
    {
      id: "library",
      title: "Library & Events",
      items: [
        { id: "rename", label: "Rename selected episode or folder", combos: [["F2"]], keywords: "edit name sidebar" },
        { id: "delete", label: "Remove selected episodes", combos: [["Delete"]], keywords: "remove sidebar" },
        { id: "events-list", label: "Navigate events (list view)", combos: [["↑", "↓"]], keywords: "browse" },
        { id: "events-grid", label: "Navigate events (grid view)", combos: [["←", "→"]], keywords: "browse" },
      ],
    },
  ];
}

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export default function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<string>("global");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEscapeToClose(onClose, open);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const modKey = useMemo(() => (isMacPlatform() ? "⌘" : "Ctrl"), []);
  const groups = useMemo(() => buildGroups(modKey), [modKey]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((group) => {
        const groupMatch = group.title.toLowerCase().includes(q);
        const items = groupMatch
          ? group.items
          : group.items.filter((item) => {
              const keysText = item.combos.flat().join(" ").toLowerCase();
              return (
                item.label.toLowerCase().includes(q) ||
                keysText.includes(q) ||
                (item.keywords?.toLowerCase().includes(q) ?? false)
              );
            });
        return { ...group, items };
      })
      .filter((group) => group.items.length > 0);
  }, [groups, query]);

  if (!open) return null;

  return (
    <div
      className="app-modal-overlay modal-overlay shortcuts-modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
      >
        <div className="shortcuts-modal-header">
          <div className="shortcuts-modal-heading">
            <FaKeyboard className="shortcuts-modal-header-icon" aria-hidden="true" />
            <h2 className="shortcuts-modal-title">Keyboard Shortcuts</h2>
          </div>
          <button
            type="button"
            className="app-modal-close shortcuts-modal-close"
            onClick={onClose}
            aria-label="Close"
          >
            <FaTimes aria-hidden="true" />
          </button>
        </div>

        <div className="shortcuts-modal-search">
          <FaSearch className="shortcuts-modal-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="shortcuts-modal-search-input"
            placeholder="Filter by action or key..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="shortcuts-modal-search-clear"
              onClick={() => setQuery("")}
              aria-label="Clear filter"
            >
              <FaTimes aria-hidden="true" />
            </button>
          )}
        </div>

        {!query.trim() && (
          <div className="shortcuts-modal-tabs" role="tablist" aria-label="Shortcut categories">
            {groups.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={activeTab === g.id}
                className={`shortcuts-tab-btn${activeTab === g.id ? " is-active" : ""}`}
                onClick={() => setActiveTab(g.id)}
              >
                {g.title}
                <span className="shortcuts-tab-count">{g.items.length}</span>
              </button>
            ))}
          </div>
        )}

        <div className="shortcuts-modal-body">
          {filteredGroups.length === 0 ? (
            <div className="shortcuts-modal-empty">
              No shortcuts match &ldquo;{query.trim()}&rdquo;
            </div>
          ) : (
            <div className="shortcuts-modal-pages">
              {(query.trim()
                ? filteredGroups
                : filteredGroups.filter((g) => g.id === activeTab)
              ).map((group) => (
                <section key={group.id} className="shortcuts-group">
                  {query.trim() && <h3 className="shortcuts-group-title">{group.title}</h3>}
                  <ul className="shortcuts-list">
                    {group.items.map((item) => (
                      <li key={item.id} className="shortcuts-row">
                        <span className="shortcuts-row-label">{item.label}</span>
                        <span className="shortcuts-row-keys">
                          {item.combos.map((combo, cIdx) => (
                            <span key={cIdx} className="shortcuts-combo">
                              {cIdx > 0 && <span className="shortcuts-combo-sep">/</span>}
                              {combo.map((key, kIdx) => (
                                <span key={kIdx} className="shortcuts-key-part">
                                  {kIdx > 0 && <span className="shortcuts-key-plus">+</span>}
                                  <kbd className="shortcuts-kbd">{key}</kbd>
                                </span>
                              ))}
                            </span>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
