import { useEffect, useMemo, useRef, useState } from "react";
import { FaKeyboard, FaUndo } from "react-icons/fa";
import { FaSearch, FaTimes } from "../icons/animated";
import { useEscapeToClose } from "./useEscapeToClose";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import {
  SHORTCUT_GROUPS,
  SHORTCUT_REGISTRY,
  type ShortcutDefinition,
  type ShortcutGroupId,
  type ShortcutId,
} from "../../features/shortcuts/registry";
import {
  eventToCombo,
  findShortcutConflict,
  formatComboTokens,
  isMacPlatform,
  isReservedCombo,
  resolveShortcutCombo,
} from "../../features/shortcuts/matcher";

export const OPEN_SHORTCUTS_EVENT = "amverge:open-shortcuts";

export function openShortcutsModal(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}

interface PendingConflict {
  targetId: ShortcutId;
  combo: string;
  conflict: ShortcutDefinition;
}

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

function renderComboDisplay(combo: string, isMac: boolean) {
  const parts = combo.split(" / ");
  return parts.map((part, pIdx) => {
    const tokens = formatComboTokens(part.trim(), isMac);
    return (
      <span key={pIdx} className="shortcuts-combo">
        {pIdx > 0 && <span className="shortcuts-combo-sep">/</span>}
        {tokens.map((token, tIdx) => (
          <span key={tIdx} className="shortcuts-key-part">
            {tIdx > 0 && <span className="shortcuts-key-plus">+</span>}
            <kbd className="shortcuts-kbd">{token}</kbd>
          </span>
        ))}
      </span>
    );
  });
}

export default function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<ShortcutGroupId>("global");
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [inlineError, setInlineError] = useState<{ id: ShortcutId; message: string } | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);

  const shortcutOverrides = useGeneralSettingsStore((s) => s.shortcutOverrides);
  const setShortcutOverride = useGeneralSettingsStore((s) => s.setShortcutOverride);
  const resetShortcutOverride = useGeneralSettingsStore((s) => s.resetShortcutOverride);
  const resetAllShortcuts = useGeneralSettingsStore((s) => s.resetAllShortcuts);

  useEscapeToClose(onClose, open && recordingId === null);

  useEffect(() => {
    if (!open) {
      setRecordingId(null);
      setInlineError(null);
      setPendingConflict(null);
      return;
    }
    setQuery("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!inlineError) return;
    const timer = window.setTimeout(() => setInlineError(null), 2600);
    return () => window.clearTimeout(timer);
  }, [inlineError]);

  useEffect(() => {
    if (!recordingId) return;

    const onCaptureKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        setRecordingId(null);
        setInlineError(null);
        setPendingConflict(null);
        return;
      }

      const combo = eventToCombo(e);
      if (!combo) return;

      if (isReservedCombo(combo)) {
        setInlineError({ id: recordingId, message: "That key is reserved by the system." });
        return;
      }

      const currentOverrides = useGeneralSettingsStore.getState().shortcutOverrides;
      const conflict = findShortcutConflict(recordingId, combo, currentOverrides);
      if (conflict) {
        setPendingConflict({ targetId: recordingId, combo, conflict });
        setRecordingId(null);
        setInlineError(null);
        return;
      }

      const def = SHORTCUT_REGISTRY.find((item) => item.id === recordingId);
      if (def && combo === def.defaultCombo) {
        resetShortcutOverride(recordingId);
      } else {
        setShortcutOverride(recordingId, combo);
      }
      setRecordingId(null);
      setInlineError(null);
      setPendingConflict(null);
    };

    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => window.removeEventListener("keydown", onCaptureKeyDown, true);
  }, [recordingId, setShortcutOverride, resetShortcutOverride]);

  const isMac = useMemo(() => isMacPlatform(), []);

  const groups = useMemo(() => {
    return SHORTCUT_GROUPS.map((group) => ({
      ...group,
      items: SHORTCUT_REGISTRY.filter((item) => item.groupId === group.id),
    }));
  }, []);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((group) => {
        const groupMatch = group.title.toLowerCase().includes(q);
        const items = groupMatch
          ? group.items
          : group.items.filter((item) => {
              const resolved = resolveShortcutCombo(item.id, shortcutOverrides);
              const tokens = formatComboTokens(resolved, isMac).join(" ").toLowerCase();
              const alts = (item.altCombos ?? [])
                .map((c) => formatComboTokens(c, isMac).join(" "))
                .join(" ")
                .toLowerCase();
              return (
                item.label.toLowerCase().includes(q) ||
                tokens.includes(q) ||
                alts.includes(q) ||
                (item.keywords?.toLowerCase().includes(q) ?? false)
              );
            });
        return { ...group, items };
      })
      .filter((group) => group.items.length > 0);
  }, [groups, query, shortcutOverrides, isMac]);

  const overrideCount = Object.keys(shortcutOverrides).length;

  const handleConfirmOverwrite = () => {
    if (!pendingConflict) return;
    const { targetId, combo, conflict } = pendingConflict;
    const targetDef = SHORTCUT_REGISTRY.find((item) => item.id === targetId);
    const previousTargetCombo = resolveShortcutCombo(targetId, shortcutOverrides);

    // Swap the conflicting shortcut to the target's previous combo
    if (previousTargetCombo === conflict.defaultCombo) {
      resetShortcutOverride(conflict.id);
    } else {
      setShortcutOverride(conflict.id, previousTargetCombo);
    }

    if (targetDef && combo === targetDef.defaultCombo) {
      resetShortcutOverride(targetId);
    } else {
      setShortcutOverride(targetId, combo);
    }

    setPendingConflict(null);
  };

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
                onClick={() => {
                  setActiveTab(g.id);
                  setRecordingId(null);
                  setPendingConflict(null);
                }}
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
                    {group.items.map((item) => {
                      const customizable = item.customizable !== false;
                      const isRecording = recordingId === item.id;
                      const isOverridden = Boolean(shortcutOverrides[item.id]);
                      const resolvedCombo = resolveShortcutCombo(item.id, shortcutOverrides);
                      const rowError = inlineError?.id === item.id ? inlineError.message : null;
                      const rowConflict =
                        pendingConflict?.targetId === item.id ? pendingConflict : null;

                      return (
                        <li
                          key={item.id}
                          className={`shortcuts-row${isRecording ? " is-recording" : ""}`}
                        >
                          <div className="shortcuts-row-main">
                            <span className="shortcuts-row-label">{item.label}</span>
                            <span className="shortcuts-row-keys">
                              {isRecording ? (
                                <button
                                  type="button"
                                  className="shortcuts-recording-pill"
                                  onClick={() => setRecordingId(null)}
                                  title="Press Esc or click to cancel"
                                >
                                  Press keys...
                                </button>
                              ) : customizable ? (
                                <button
                                  type="button"
                                  className={`shortcuts-remap-btn${isOverridden ? " is-overridden" : ""}`}
                                  title="Click to remap"
                                  onClick={() => {
                                    setRecordingId(item.id);
                                    setInlineError(null);
                                    setPendingConflict(null);
                                  }}
                                >
                                  {renderComboDisplay(resolvedCombo, isMac)}
                                </button>
                              ) : (
                                <span className="shortcuts-static-combo">
                                  {renderComboDisplay(resolvedCombo, isMac)}
                                </span>
                              )}

                              {!isOverridden &&
                                !isRecording &&
                                item.altCombos?.map((alt, aIdx) => (
                                  <span key={aIdx} className="shortcuts-combo">
                                    <span className="shortcuts-combo-sep">/</span>
                                    {renderComboDisplay(alt, isMac)}
                                  </span>
                                ))}

                              {isOverridden && !isRecording && (
                                <button
                                  type="button"
                                  className="shortcuts-reset-btn"
                                  title="Reset to default"
                                  aria-label={`Reset ${item.label} to default`}
                                  onClick={() => resetShortcutOverride(item.id)}
                                >
                                  <FaUndo aria-hidden="true" />
                                </button>
                              )}
                            </span>
                          </div>

                          {rowError && (
                            <div className="shortcuts-inline-error" role="alert">
                              {rowError}
                            </div>
                          )}

                          {rowConflict && (
                            <div className="shortcuts-conflict-banner" role="alert">
                              <span className="shortcuts-conflict-text">
                                Already used by <strong>{rowConflict.conflict.label}</strong>
                              </span>
                              <span className="shortcuts-conflict-actions">
                                <button
                                  type="button"
                                  className="shortcuts-conflict-btn is-overwrite"
                                  onClick={handleConfirmOverwrite}
                                >
                                  Overwrite
                                </button>
                                <button
                                  type="button"
                                  className="shortcuts-conflict-btn"
                                  onClick={() => setPendingConflict(null)}
                                >
                                  Cancel
                                </button>
                              </span>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>

        <div className="shortcuts-modal-footer">
          <span className="shortcuts-modal-hint">Click any shortcut to remap</span>
          <button
            type="button"
            className="shortcuts-reset-all-btn"
            disabled={overrideCount === 0}
            onClick={() => {
              resetAllShortcuts();
              setRecordingId(null);
              setInlineError(null);
              setPendingConflict(null);
            }}
          >
            Reset All to Defaults
          </button>
        </div>
      </div>
    </div>
  );
}
