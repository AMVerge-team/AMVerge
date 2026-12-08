import { useTranslation } from "react-i18next";
import Tooltip from "../common/Tooltip";
import { QueueAddIcon } from "../icons/animated";
import { isScoutDatabaseReady, useSceneScoutStore } from "../../stores/sceneScoutStore";

/** scene scout's add videos / live queue button, styled like home's import button */
export function AddEpisodeButton({
  label,
  hint,
  onClick,
  disabled,
}: {
  /** overrides the default "Add Videos", e.g. "Create Collection" when there is nothing to add to */
  label?: string;
  hint: string;
  onClick: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("scout");
  const queueRunState = useSceneScoutStore((s) => s.queueRunState);
  const queueSession = useSceneScoutStore((s) => s.queueSession);
  const databases = useSceneScoutStore((s) => s.databases);

  const isRunning = queueRunState === "running" || queueRunState === "pausing";
  const totalQueued = databases
    .filter(isScoutDatabaseReady)
    .reduce((sum, d) => sum + (d.queuePendingCount ?? 0) + (d.queueFailedCount ?? 0), 0);

  const doneCount = queueSession.completedCount + queueSession.failedCount;
  const totalSession = doneCount + totalQueued;

  const buttonText =
    queueRunState === "pausing"
      ? t("addEpisode.pausing")
      : isRunning
        ? t("addEpisode.queueProgress", { done: doneCount, total: Math.max(1, totalSession) })
        : (label ?? t("addEpisode.label"));

  const tooltipText = isRunning
    ? t("addEpisode.openMonitor")
    : totalQueued > 0
      ? t("addEpisode.queuedHint", { count: totalQueued })
      : hint;

  return (
    // wrapper span: a disabled button fires no pointer events, so the tooltip listens on it instead
    <Tooltip content={tooltipText}>
      <span className="tooltip-anchor" data-scout-tour="add-episode">
        <button
          type="button"
          className={`import-button icon-action-button import-text-button scout-queue-trigger-btn${isRunning ? " is-running" : ""}`}
          onClick={onClick}
          disabled={disabled && !isRunning}
        >
          <QueueAddIcon size={16} aria-hidden="true" />
          <span>{buttonText}</span>
        </button>
      </span>
    </Tooltip>
  );
}
