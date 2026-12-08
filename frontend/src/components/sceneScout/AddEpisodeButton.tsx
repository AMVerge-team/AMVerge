import { useTranslation } from "react-i18next";
import Tooltip from "../common/Tooltip";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";

/** scene scout's add episode, styled like home's import button */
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
  const indexing = useSceneScoutStore((s) => s.indexing);
  return (
    // wrapper span: a disabled button fires no pointer events, so the tooltip listens on it instead
    <Tooltip content={indexing ? t("addEpisode.indexing") : hint}>
      <span className="tooltip-anchor" data-scout-tour="add-episode">
        <button
          type="button"
          className="import-button icon-action-button import-text-button"
          onClick={onClick}
          disabled={disabled || Boolean(indexing)}
        >
          {label ?? t("addEpisode.label")}
        </button>
      </span>
    </Tooltip>
  );
}
