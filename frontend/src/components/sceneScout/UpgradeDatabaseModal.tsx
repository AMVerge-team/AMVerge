import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FaDatabase } from "../icons/animated";

import ModalShell from "../common/ModalShell";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import type { ScoutDatabase } from "../../features/sceneScout/types";

function fileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

export function UpgradeDatabaseModal() {
  const { t } = useTranslation("scout");
  const pendingUpgradePrompt = useSceneScoutStore((s) => s.pendingUpgradePrompt);
  const dismissUpgradePrompt = useSceneScoutStore((s) => s.dismissUpgradePrompt);
  const upgradeDatabase = useSceneScoutStore((s) => s.upgradeDatabase);
  const addToSearch = useSceneScoutStore((s) => s.addToSearch);
  const setHighlightedDatabases = useSceneScoutStore((s) => s.setHighlightedDatabases);
  const setActiveDatabase = useSceneScoutStore((s) => s.setActiveDatabase);
  const setQueueActiveTab = useSceneScoutStore((s) => s.setQueueActiveTab);
  const enqueuePaths = useSceneScoutStore((s) => s.enqueuePaths);
  const openQueueModal = useSceneScoutStore((s) => s.openQueueModal);
  const setSearchError = useSceneScoutStore((s) => s.setSearchError);
  const clearAutoUpgradeFailures = useSceneScoutStore((s) => s.clearAutoUpgradeFailures);
  const loadDatabases = useSceneScoutStore((s) => s.loadDatabases);
  const promptDatabaseUpgrade = useSceneScoutStore((s) => s.promptDatabaseUpgrade);

  const backupSetting = useGeneralSettingsStore((s) => s.scoutBackupBeforeUpgrade);

  const [createBackup, setCreateBackup] = useState(backupSetting);
  const [autoUpgradeFuture, setAutoUpgradeFuture] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState("");

  useEffect(() => {
    if (!pendingUpgradePrompt) return;
    setCreateBackup(useGeneralSettingsStore.getState().scoutBackupBeforeUpgrade);
    setAutoUpgradeFuture(false);
    setError("");
    setProgress({ done: 0, total: pendingUpgradePrompt.databases.length });
  }, [pendingUpgradePrompt !== null]);

  if (!pendingUpgradePrompt || pendingUpgradePrompt.databases.length === 0) {
    return null;
  }

  const dbs = pendingUpgradePrompt.databases;
  const isMany = dbs.length > 1;

  const handleConfirm = async () => {
    if (upgrading) return;
    setUpgrading(true);
    setError("");
    setProgress({ done: 0, total: dbs.length });

    useGeneralSettingsStore.setState((prev) => ({
      ...prev,
      scoutBackupBeforeUpgrade: createBackup,
      ...(autoUpgradeFuture ? { scoutAutoUpgradeDatabases: true } : {}),
    }));

    const upgradedPaths: string[] = [];
    const failed: { db: ScoutDatabase; message: string }[] = [];
    const pendingQueuePaths = pendingUpgradePrompt.pendingQueuePaths;

    try {
      for (let i = 0; i < dbs.length; i += 1) {
        const db = dbs[i];
        setProgress({ done: i, total: dbs.length });
        const res = await upgradeDatabase(db.path, createBackup, {
          preserveSearchSelection: true,
        });
        if (res.ok && res.database?.path) {
          upgradedPaths.push(res.database.path);
        } else {
          failed.push({
            db,
            message: res.message || `Could not upgrade ${fileName(db.path)}.`,
          });
        }
      }

      if (upgradedPaths.length > 0) {
        addToSearch(upgradedPaths);
        setHighlightedDatabases(upgradedPaths);
        const lastPath = upgradedPaths[upgradedPaths.length - 1];
        setActiveDatabase(lastPath);
        if (useSceneScoutStore.getState().queueModalOpen) {
          await setQueueActiveTab(lastPath);
        }
      }

      if (autoUpgradeFuture) {
        clearAutoUpgradeFailures();
        void loadDatabases();
      }

      if (failed.length === 0) {
        dismissUpgradePrompt();
        if (pendingQueuePaths && pendingQueuePaths.length > 0 && upgradedPaths.length > 0) {
          const targetDb = upgradedPaths[upgradedPaths.length - 1];
          const res = await enqueuePaths(targetDb, pendingQueuePaths, {
            recursive: useSceneScoutStore.getState().settings.queueRecursive ?? true,
          });
          if (
            res &&
            (res.added > 0 || res.skippedAlreadyIndexed > 0 || res.skippedDuplicates > 0)
          ) {
            setActiveDatabase(targetDb);
            await openQueueModal(targetDb, { preserveLastResult: true });
          } else if (res && !useSceneScoutStore.getState().error) {
            setSearchError(t("queue.dropNoSupported"));
          }
        }
      } else {
        dismissUpgradePrompt();
        promptDatabaseUpgrade(
          failed.map((f) => f.db),
          upgradedPaths.length === 0 ? pendingQueuePaths : undefined
        );
        setError(failed.map((f) => f.message).join(" "));
      }
    } finally {
      setUpgrading(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={() => {
        if (!upgrading) dismissUpgradePrompt();
      }}
      label={isMany ? t("upgradeModal.titleMany", { count: dbs.length }) : t("upgradeModal.titleOne")}
      className="scene-scout-delete-modal scene-scout-upgrade-modal"
    >
      <div className="denial-notice">
        <FaDatabase aria-hidden="true" className="denial-notice-icon" />
        <h2>
          {isMany ? t("upgradeModal.titleMany", { count: dbs.length }) : t("upgradeModal.titleOne")}
        </h2>

        <p className="events-subtitle ban-notice-note scene-scout-upgrade-note">
          {isMany ? t("upgradeModal.bodyMany") : t("upgradeModal.bodyOne")}
        </p>

        <div className="scene-scout-delete-details scene-scout-upgrade-list">
          {dbs.map((db) => (
            <div key={db.path} className="scene-scout-upgrade-item" title={db.path}>
              <div className="scene-scout-upgrade-item-header">
                <span className="scene-scout-upgrade-item-name">{fileName(db.path)}</span>
                <span className="scene-scout-upgrade-version">
                  v{db.schemaVersion ?? "?"} → v4
                </span>
              </div>
              <div className="scene-scout-upgrade-item-meta">
                {db.videoCount} {db.videoCount === 1 ? "video" : "videos"} · {db.sceneCount}{" "}
                {db.sceneCount === 1 ? "scene" : "scenes"}
              </div>
            </div>
          ))}
        </div>

        <div className="scene-scout-upgrade-options">
          <label className="scene-scout-upgrade-check">
            <span className="custom-checkbox">
              <input
                type="checkbox"
                className="checkbox"
                checked={createBackup}
                disabled={upgrading}
                onChange={(e) => setCreateBackup(e.target.checked)}
              />
              <span className="checkmark" />
            </span>
            <span>{t("upgradeModal.backupOption")}</span>
          </label>
          <label className="scene-scout-upgrade-check">
            <span className="custom-checkbox">
              <input
                type="checkbox"
                className="checkbox"
                checked={autoUpgradeFuture}
                disabled={upgrading}
                onChange={(e) => setAutoUpgradeFuture(e.target.checked)}
              />
              <span className="checkmark" />
            </span>
            <span>{t("upgradeModal.autoUpgradeOption")}</span>
          </label>
        </div>

        {error && <p className="events-error scene-scout-upgrade-error">{error}</p>}

        <div className="denial-notice-actions">
          <button
            type="button"
            className="event-host-btn"
            style={{
              background: "rgba(255,255,255,0.08)",
              border: "1px solid rgba(255,255,255,0.15)",
            }}
            onClick={dismissUpgradePrompt}
            disabled={upgrading}
          >
            {t("upgradeModal.cancel")}
          </button>
          <button
            type="button"
            className="event-host-btn"
            onClick={() => void handleConfirm()}
            disabled={upgrading}
          >
            {upgrading ? (
              <>
                <span className="loading-spinner scene-scout-create-spinner" aria-hidden="true" />
                {isMany
                  ? t("upgradeModal.upgradingMany", {
                      done: Math.min(progress.done + 1, progress.total),
                      total: progress.total,
                    })
                  : t("upgradeModal.upgradingOne")}
              </>
            ) : isMany ? (
              t("upgradeModal.confirmMany", { count: dbs.length })
            ) : (
              t("upgradeModal.confirmOne")
            )}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
