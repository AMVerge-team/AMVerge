import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { FaDatabase } from '../icons/animated';

import ModalShell from "../common/ModalShell";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { logScopedError } from "../../utils/errorHandling";

export type MovePendingOption = {
  count: number;
  fromName: string;
};

export type StartCreateOptions = {
  initialName?: string;
  movePendingOption?: MovePendingOption | null;
  onCancel?: () => void;
};

export type CreateDatabaseMeta = {
  movePending: boolean;
};

/** 1-step database creation inside amverge's managed scene scout folder, with an optional custom file path picker */
export function useCreateScoutDatabase(onCreated?: (path: string, meta: CreateDatabaseMeta) => void) {
  const { t } = useTranslation("scout");
  const createDatabase = useSceneScoutStore((s) => s.createDatabase);
  const renameDatabase = useSceneScoutStore((s) => s.renameDatabase);
  const openDatabase = useSceneScoutStore((s) => s.openDatabase);

  const [naming, setNaming] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [customPath, setCustomPath] = useState<string | null>(null);
  const [defaultDir, setDefaultDir] = useState<string>("");
  const [movePendingOption, setMovePendingOption] = useState<MovePendingOption | null>(null);
  const [movePending, setMovePending] = useState(false);
  const [error, setError] = useState("");
  const creatingRef = useRef(false);
  const onCancelRef = useRef<(() => void) | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!naming || !inputRef.current) return;
    if (inputRef.current.value) {
      inputRef.current.select();
    }
  }, [naming]);

  const startCreate = async (options?: StartCreateOptions) => {
    setError("");
    setDraftName(options?.initialName ?? "");
    setCustomPath(null);
    setMovePendingOption(options?.movePendingOption ?? null);
    setMovePending(false);
    setCreating(false);
    creatingRef.current = false;
    onCancelRef.current = options?.onCancel;
    const customEpisodesPath = useGeneralSettingsStore.getState().episodesPath || null;
    const cachedRoot = useSceneScoutStore.getState().status?.root;
    if (cachedRoot) {
      setDefaultDir(cachedRoot);
    } else if (customEpisodesPath) {
      const sep = customEpisodesPath.includes("\\") ? "\\" : "/";
      const base = customEpisodesPath.replace(/[\\/]+$/, "");
      setDefaultDir(`${base}${sep}amverge-scene-scout`);
    }
    try {
      const dir = await invoke<string>("scout_default_dir", { customPath: customEpisodesPath });
      if (dir) setDefaultDir(dir);
    } catch (err) {
      logScopedError("useCreateScoutDatabase.tsx:scout_default_dir", err, { level: "warn" });
    }
    setNaming(true);
  };

  const pickCustomLocation = async () => {
    const suggested = (draftName.trim() || "My Series") + ".scoutdb";
    const sep = defaultDir.includes("\\") ? "\\" : "/";
    const picked = await save({
      title: t("createDb.dialogTitle"),
      defaultPath: defaultDir ? `${defaultDir}${sep}${suggested}` : suggested,
      filters: [{ name: t("createDb.filter"), extensions: ["scoutdb"] }],
    });
    if (!picked) return;
    setCustomPath(picked);
    if (!draftName.trim()) {
      setDraftName(picked.split(/[/\\]/).pop()?.replace(/\.scoutdb$/i, "") ?? "Database");
    }
  };

  const confirmCreate = async () => {
    if (creatingRef.current) return;
    const name = draftName.trim();
    const target = customPath || name;
    if (!target) return;

    creatingRef.current = true;
    setCreating(true);
    setError("");
    try {
      const result = await createDatabase(target);
      if (!result.ok || !result.path) {
        setError(result.message || t("createDb.failed"));
        return;
      }
      if (name) renameDatabase(result.path, name);
      const shouldMove = Boolean(movePendingOption && movePending);
      onCancelRef.current = undefined;
      setNaming(false);
      setMovePendingOption(null);
      setMovePending(false);
      void openDatabase(result.path);
      onCreated?.(result.path, { movePending: shouldMove });
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const modal = naming ? (
    <ModalShell
      open
      onClose={() => {
        if (!creating) {
          setNaming(false);
          setMovePendingOption(null);
          setMovePending(false);
          const cb = onCancelRef.current;
          onCancelRef.current = undefined;
          cb?.();
        }
      }}
      label={t("createDb.dialogTitle")}
      className="scene-scout-name-modal"
    >
      <div className="denial-notice" data-scout-tour="create-modal">
        <FaDatabase aria-hidden="true" className="denial-notice-icon" />
        <h2>{t("createDb.dialogTitle")}</h2>

        <p className="events-subtitle ban-notice-note">
          A collection holds the searchable scenes for a series or clip pack. One per series works best.
        </p>

        {(() => {
          const sep = defaultDir.includes("\\") ? "\\" : "/";
          const rawName = draftName.trim();
          const fileStem = rawName
            ? rawName
                .replace(/[^A-Za-z0-9._-]+/g, "_")
                .replace(/^[._-]+|[._-]+$/g, "")
                .slice(0, 64) || "database"
            : "collection";
          const shownPath = customPath || (defaultDir ? `${defaultDir}${sep}${fileStem}.scoutdb` : `${fileStem}.scoutdb`);
          return (
            <div className="scene-scout-name-group">
              <input
                ref={inputRef}
                autoFocus
                className="scene-scout-name-input"
                value={draftName}
                placeholder="e.g. Naruto Shippuden or Flow Clips"
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void confirmCreate();
                }}
              />
              <div className="scene-scout-location-box" title={shownPath}>
                {shownPath}
              </div>
              {movePendingOption && movePendingOption.count > 0 && (
                <label className="scout-queue-check scene-scout-create-move-check">
                  <span className="custom-checkbox">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={movePending}
                      onChange={(e) => setMovePending(e.target.checked)}
                    />
                    <span className="checkmark" />
                  </span>
                  <span>
                    {t("createDb.movePending", {
                      count: movePendingOption.count,
                      name: movePendingOption.fromName,
                    })}
                  </span>
                </label>
              )}
            </div>
          );
        })()}

        <div className="denial-notice-actions">
          <button
            type="button"
            className="event-host-btn"
            style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)" }}
            onClick={() => void pickCustomLocation()}
            disabled={creating}
          >
            Change location
          </button>
          <button
            type="button"
            className="event-host-btn"
            onClick={() => void confirmCreate()}
            disabled={creating || (!draftName.trim() && !customPath)}
          >
            {creating ? (
              <>
                <span className="loading-spinner scene-scout-create-spinner" aria-hidden="true" />
                Creating…
              </>
            ) : (
              t("createDb.done")
            )}
          </button>
        </div>
      </div>
    </ModalShell>
  ) : null;

  return { startCreate, modal, error };
}
