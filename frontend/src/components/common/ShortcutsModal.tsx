import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FaKeyboard, FaPlus, FaUndo } from "react-icons/fa";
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
  resolveShortcutCombos,
} from "../../features/shortcuts/matcher";

export const OPEN_SHORTCUTS_EVENT = "amverge:open-shortcuts";

export function openShortcutsModal(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SHORTCUTS_EVENT));
}

interface RecordingTarget {
  id: ShortcutId;
  mode: number | "add";
}

interface PendingConflict {
  targetId: ShortcutId;
  mode: number | "add";
  combo: string;
  conflict: ShortcutDefinition;
}

function getDefaultCombos(def: ShortcutDefinition): string[] {
  return [def.defaultCombo, ...(def.altCombos ?? [])];
}

function combosEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function dedupeCombos(combos: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of combos) {
    if (!seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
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
  const [recording, setRecording] = useState<RecordingTarget | null>(null);
  const [inlineError, setInlineError] = useState<{ id: ShortcutId; message: string } | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);

  const shortcutOverrides = useGeneralSettingsStore((s) => s.shortcutOverrides);
  const setShortcutOverride = useGeneralSettingsStore((s) => s.setShortcutOverride);
  const resetShortcutOverride = useGeneralSettingsStore((s) => s.resetShortcutOverride);
  const resetAllShortcuts = useGeneralSettingsStore((s) => s.resetAllShortcuts);

  const applyCombos = useCallback(
    (id: ShortcutId, rawCombos: string[]) => {
      const nextCombos = dedupeCombos(rawCombos);
      const def = SHORTCUT_REGISTRY.find((item) => item.id === id);
      if (def && combosEqual(nextCombos, getDefaultCombos(def))) {
        resetShortcutOverride(id);
      } else {
        setShortcutOverride(id, nextCombos);
      }
    },
    [resetShortcutOverride, setShortcutOverride]
  );

  useEscapeToClose(onClose, open && recording === null);

  useEffect(() => {
    if (!open) {
      setRecording(null);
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
    if (!recording) return;

    const onCaptureKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        setRecording(null);
        setInlineError(null);
        setPendingConflict(null);
        return;
      }

      const combo = eventToCombo(e);
      if (!combo) return;

      if (isReservedCombo(combo)) {
        setInlineError({ id: recording.id, message: "That key is reserved by the system." });
        return;
      }

      const currentOverrides = useGeneralSettingsStore.getState().shortcutOverrides;
      const currentCombos = resolveShortcutCombos(recording.id, currentOverrides);

      if (
        (recording.mode === "add" && currentCombos.includes(combo)) ||
        (typeof recording.mode === "number" && currentCombos[recording.mode] === combo)
      ) {
        setRecording(null);
        setInlineError(null);
        setPendingConflict(null);
        return;
      }

      const conflict = findShortcutConflict(recording.id, combo, currentOverrides);
      if (conflict) {
        setPendingConflict({
          targetId: recording.id,
          mode: recording.mode,
          combo,
          conflict,
        });
        setRecording(null);
        setInlineError(null);
        return;
      }

      const nextCombos =
        recording.mode === "add"
          ? [...currentCombos, combo]
          : currentCombos.map((c, i) => (i === recording.mode ? combo : c));

      applyCombos(recording.id, nextCombos);
      setRecording(null);
      setInlineError(null);
      setPendingConflict(null);
    };

    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => window.removeEventListener("keydown", onCaptureKeyDown, true);
  }, [recording, applyCombos]);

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
              const resolved = resolveShortcutCombos(item.id, shortcutOverrides);
              const tokens = resolved
                .map((c) => formatComboTokens(c, isMac).join(" "))
                .join(" ")
                .toLowerCase();
              return (
                item.label.toLowerCase().includes(q) ||
                tokens.includes(q) ||
                (item.keywords?.toLowerCase().includes(q) ?? false)
              );
            });
        return { ...group, items };
      })
      .filter((group) => group.items.length > 0);
  }, [groups, query, shortcutOverrides, isMac]);

  const overrideCount = Object.keys(shortcutOverrides).length;

  const startRecording = (id: ShortcutId, mode: number | "add") => {
    setRecording({ id, mode });
    setInlineError(null);
    setPendingConflict(null);
  };

  const handleRemoveBinding = (id: ShortcutId, index: number) => {
    const currentCombos = resolveShortcutCombos(id, shortcutOverrides);
    const nextCombos = currentCombos.filter((_, i) => i !== index);
    applyCombos(id, nextCombos);
    if (recording?.id === id) setRecording(null);
    if (pendingConflict?.targetId === id) setPendingConflict(null);
  };

  const handleConfirmOverwrite = () => {
    if (!pendingConflict) return;
    const { targetId, mode, combo, conflict } = pendingConflict;

    // Remove the conflicting combo from the other shortcut's bindings
    const conflictCombos = resolveShortcutCombos(conflict.id, shortcutOverrides);
    const conflictNext = conflictCombos.filter((c) => c !== combo);
    applyCombos(conflict.id, conflictNext);

    // Apply the new combo to the target shortcut
    const targetCombos = resolveShortcutCombos(targetId, shortcutOverrides);
    const targetNext =
      mode === "add"
        ? [...targetCombos, combo]
        : targetCombos.map((c, i) => (i === mode ? combo : c));
    applyCombos(targetId, targetNext);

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
                  setRecording(null);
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
                      const isRowRecording = recording?.id === item.id;
                      const isOverridden = shortcutOverrides[item.id] !== undefined;
                      const resolvedCombos = resolveShortcutCombos(item.id, shortcutOverrides);
                      const rowError = inlineError?.id === item.id ? inlineError.message : null;
                      const rowConflict =
                        pendingConflict?.targetId === item.id ? pendingConflict : null;

                      return (
                        <li
                          key={item.id}
                          className={`shortcuts-row${isRowRecording ? " is-recording" : ""}`}
                        >
                          <div className="shortcuts-row-main">
                            <span className="shortcuts-row-label">{item.label}</span>
                            <span className="shortcuts-row-keys">
                              {customizable ? (
                                <>
                                  {resolvedCombos.length === 0 &&
                                    !(isRowRecording && recording.mode === "add") && (
                                      <span className="shortcuts-unassigned">Unassigned</span>
                                    )}

                                  {resolvedCombos.map((combo, idx) => (
                                    <span key={`${combo}-${idx}`} className="shortcuts-combo">
                                      {idx > 0 && <span className="shortcuts-combo-sep">/</span>}
                                      {isRowRecording && recording.mode === idx ? (
                                        <button
                                          type="button"
                                          className="shortcuts-recording-pill"
                                          onClick={() => setRecording(null)}
                                          title="Press Esc or click to cancel"
                                        >
                                          Press keys...
                                        </button>
                                      ) : (
                                        <span
                                          className={`shortcuts-binding-pill${isOverridden ? " is-overridden" : ""}`}
                                        >
                                          <button
                                            type="button"
                                            className="shortcuts-remap-btn"
                                            title="Click to remap"
                                          onClick={() => startRecording(item.id, idx)}
                                        >
                                          {renderComboDisplay(combo, isMac)}
                                        </button>
                                        <button
                                          type="button"
                                          className="shortcuts-binding-remove"
                                          title="Remove binding"
                                          aria-label={`Remove ${combo} from ${item.label}`}
                                          onClick={() => handleRemoveBinding(item.id, idx)}
                                        >
                                          <FaTimes aria-hidden="true" />
                                        </button>
                                      </span>
                                      )}
                                    </span>
                                  ))}

                                  {isRowRecording && recording.mode === "add" ? (
                                    <button
                                      type="button"
                                      className="shortcuts-recording-pill"
                                      onClick={() => setRecording(null)}
                                      title="Press Esc or click to cancel"
                                    >
                                      Press keys...
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className={`shortcuts-add-btn${resolvedCombos.length === 0 ? " is-always-visible" : ""}`}
                                      title="Add binding"
                                      aria-label={`Add binding for ${item.label}`}
                                      onClick={() => startRecording(item.id, "add")}
                                    >
                                      <FaPlus aria-hidden="true" />
                                    </button>
                                  )}

                                  {isOverridden && !isRowRecording && (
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
                                </>
                              ) : (
                                resolvedCombos.map((combo, idx) => (
                                  <span key={`${combo}-${idx}`} className="shortcuts-static-combo">
                                    {idx > 0 && <span className="shortcuts-combo-sep">/</span>}
                                    {renderComboDisplay(combo, isMac)}
                                  </span>
                                ))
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
          <span className="shortcuts-modal-hint">Click any binding to remap, or + to add another</span>
          <button
            type="button"
            className="shortcuts-reset-all-btn"
            disabled={overrideCount === 0}
            onClick={() => {
              resetAllShortcuts();
              setRecording(null);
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
