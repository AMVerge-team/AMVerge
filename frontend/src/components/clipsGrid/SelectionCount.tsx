import { useTranslation } from "react-i18next";
import { useAppStateStore } from "../../stores/appStore";

/** text-only "Select all" / "Deselect all" toggle in a grid's toolbar when clips are present */
export function SelectionCount() {
  const { t } = useTranslation("library");
  const clips = useAppStateStore((s) => s.clips);
  const selectedClips = useAppStateStore((s) => s.selectedClips);
  const setSelectedClips = useAppStateStore((s) => s.setSelectedClips);
  if (clips.length === 0) return null;

  const allSelected =
    selectedClips.size >= clips.length && clips.every((c) => selectedClips.has(c.id));

  return (
    <button
      type="button"
      className="selection-select-all"
      onClick={() =>
        setSelectedClips(allSelected ? new Set() : new Set(clips.map((c) => c.id)))
      }
    >
      {allSelected ? t("selection.deselectAll", "Deselect all") : t("selection.selectAll", "Select all")}
    </button>
  );
}
