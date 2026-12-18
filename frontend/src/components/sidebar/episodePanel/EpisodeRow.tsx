import { getRevealInFileManagerLabel } from "../../../utils/platformUtils";
import type React from "react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { FaFolderOpen, FaImage, FaPlay, FaTrashAlt, FaVideo } from '../../icons/animated';
import { FaCheck } from "react-icons/fa";
import Tooltip from "../../common/Tooltip";
import HoverMarqueeText from "../../common/HoverMarqueeText";
import { useAppStateStore } from "../../../stores/appStore";
import { useEpisodePanelMetadataStore } from "../../../stores/episodeStore";
import { isEpisodePaused } from "../../../features/import/resumeEpisode";
import { resumeEpisode } from "../../../features/import/reencodeQueue";
import { useWebpLoadingStore } from "../../../stores/webpLoadingStore";
import type { EpisodePanelProps, PointerDragSource } from "../types";

type Episode = EpisodePanelProps["episodes"][number];

type EpisodeRowProps = {
  episode: Episode;
  folderId: string | null;
  depth?: number;

  isOpen: boolean;
  isSelected: boolean;
  isMultiSelected: boolean;
  isDropTarget: boolean;

  beginPointerDrag: (
    source: PointerDragSource
  ) => (e: React.PointerEvent) => void;

  handleEpisodeClick: (episodeId: string) => (e: React.MouseEvent) => void;
  openContextMenu: (episodeId: string, e: React.MouseEvent) => void;
  onOpenEpisode: (episodeId: string) => void;
  onRevealEpisode?: (episodeId: string) => void;
  onDeleteEpisode?: (episodeId: string) => void;
};

// memoized: a big library re-rendered every row on each selection and each frame of an import
export default memo(function EpisodeRow({
  episode,
  folderId,
  depth = 0,
  isOpen,
  isSelected,
  isMultiSelected,
  isDropTarget,
  beginPointerDrag,
  handleEpisodeClick,
  openContextMenu,
  onOpenEpisode,
  onRevealEpisode,
  onDeleteEpisode,
}: EpisodeRowProps) {
  const { t } = useTranslation("library");

  let rowClass = "episode-panel-row episode-row";
  if (isOpen) rowClass += " is-open";
  else if (isSelected) rowClass += " is-focused";
  if (isMultiSelected) rowClass += " is-multi-selected";
  if (isDropTarget) rowClass += " is-drop-target";

  const paddingLeft =
    folderId === null ? undefined : `${8 + depth * 12 + 28}px`;

  // episodes from before the import-method field are inferred from whether their clips have cut files
  const isWebpEpisode =
    episode.importMethod === "webp_files" ||
    (episode.importMethod === undefined &&
      !episode.clips.some((clip) => Boolean(clip.clipPath)));

  const handleReveal = (e: React.MouseEvent) => {
    e.stopPropagation();
    onRevealEpisode?.(episode.id);
  };

  // paused: its import stopped early (mini window or app closed) with clips left to cut
  const liveImportEpisodeIds = useAppStateStore((s) => s.liveImportEpisodeIds);
  const reencodeQueue = useAppStateStore((s) => s.reencodeQueue);
  const selectedClipIds = useAppStateStore((s) => s.selectedClipsByEpisode[episode.id]);
  const selectedCount = selectedClipIds?.length ?? 0;
  const isExported = useEpisodePanelMetadataStore((s) => Boolean(s.exportedEpisodeIds[episode.id]));
  // a webp episode pauses its preview encodes instead, when its progress card is closed
  const webpPaused = useWebpLoadingStore((s) => s.pausedEpisodeId === episode.id);
  const isPaused = webpPaused || isEpisodePaused(episode, liveImportEpisodeIds, reencodeQueue);

  const handleResume = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (webpPaused) useWebpLoadingStore.getState().resume();
    else void resumeEpisode(episode.id);
  };

  return (
    <div
      className={rowClass}
      data-episode-id={episode.id}
      data-episode-folder-id={folderId ?? ""}
      style={paddingLeft ? { paddingLeft } : undefined}
      onPointerDown={beginPointerDrag({ type: "episode", id: episode.id })}
      onClick={handleEpisodeClick(episode.id)}
      onDoubleClick={() => onOpenEpisode(episode.id)}
      onContextMenu={(e) => openContextMenu(episode.id, e)}
    >
      <Tooltip
        content={isWebpEpisode ? t("episodePanel.row.importedWebp") : t("episodePanel.row.importedVideo")}
        side="right"
      >
        <span
          className="episode-panel-media-icon"
          aria-label={isWebpEpisode ? t("episodePanel.row.webpEpisode") : t("episodePanel.row.videoEpisode")}
        >
          {isWebpEpisode ? <FaImage /> : <FaVideo />}
        </span>
      </Tooltip>

      <HoverMarqueeText
        text={episode.displayName}
        className="episode-panel-episode-name"
        hoverTargetSelector=".episode-panel-row"
      />
      <Tooltip
        content={
          selectedCount > 0
            ? t("episodePanel.row.selectedClips", { count: selectedCount })
            : t("episodePanel.row.clipCount", { count: episode.clips.length })
        }
        side="right"
      >
        <span className={selectedCount > 0 ? "episode-panel-selected-badge" : "episode-panel-count"}>
          {selectedCount > 0 ? selectedCount : episode.clips.length}
        </span>
      </Tooltip>
      {isExported && (
        <Tooltip content={t("episodePanel.row.exported")} side="right">
          <span className="episode-panel-exported-icon" aria-label={t("episodePanel.row.exported")}>
            <FaCheck />
          </span>
        </Tooltip>
      )}
      {isPaused && (
        // stays enabled while something else runs: resuming then asks whether to stop it
        <Tooltip content={t("episodePanel.row.pausedResume")} side="right">
          <span>
            <button
              type="button"
              className="episode-panel-import-icon episode-resume-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={handleResume}
              aria-label={t("episodePanel.row.resume")}
            >
              <FaPlay />
            </button>
          </span>
        </Tooltip>
      )}
      <Tooltip content={getRevealInFileManagerLabel()} side="right">
        <button
          type="button"
          className="episode-panel-import-icon episode-folder-btn episode-row-hover-action"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={handleReveal}
          aria-label={getRevealInFileManagerLabel()}
        >
          <FaFolderOpen aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip content={t("common:delete")} side="right">
        <button
          type="button"
          className="episode-panel-import-icon episode-folder-btn episode-delete-btn episode-row-hover-action"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDeleteEpisode?.(episode.id);
          }}
          aria-label={t("common:delete")}
        >
          <FaTrashAlt aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
});