import { memo, useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { FaCheck, FaPlus, FaTrashAlt } from '../icons/animated';
import { LazyClipProps } from "./types.ts";
import type { ClipItem } from "../../types/domain.ts";
import { DownloadButton } from "./DownloadButton.tsx";
import Tooltip from "../common/Tooltip.tsx";
import LoadingSpinner from "../common/LoadingSpinner.tsx";
import { useWebpPreview } from "./useWebpPreview.ts";
import { useClipStagger } from "./useClipStagger.ts";
import { useClipVideoSource } from "./useClipVideoSource.ts";
import { useClipVideoElement } from "./useClipVideoElement.ts";
import { useDownloadTone } from "./useDownloadTone.ts";
import {
  formatClipDuration,
  formatClipTime,
  formatClipTimeframe,
  formatScoreWithConfidence,
} from "./clipFormat.ts";
import { imageThumbnail, mediaSrcVersioned } from "../../utils/mediaSrc.ts";
import { useAppStateStore } from "../../stores/appStore.ts";
import { selectOverlayOpen, useUIStateStore } from "../../stores/UIStore.ts";
import { useGeneralSettingsStore, useThemeSettingsStore } from "../../stores/settingsStore.ts";
import { useScenePreviewStore } from "../../stores/scenePreviewStore.ts";
import { useContextMenuStore } from "../../stores/contextMenuStore.ts";
import { AddToScenepackModal } from "./AddToScenepackModal.tsx";
import { ScenepackPickerMenu } from "./ScenepackPickerMenu.tsx";
import { clipExportSpecs, singleClipBaseName } from "../../features/export/clipSpecs";
import { exportAudioDialog } from "../../utils/exportAudio";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore.ts";
import { useScenepacksStore } from "../../stores/scenepackStore.ts";
import { removeClipsFromScenepack } from "../../utils/scenepackStorage.ts";
import { canFindFlowFrom, describeMotion, flowSourceForClip } from "../../features/sceneScout/motion.ts";
import { useSceneScoutStore } from "../../stores/sceneScoutStore.ts";
import { useMergeModeStore } from "../../stores/mergeModeStore.ts";
import {
  buildMergeSegments,
  isMergedClip,
  mergeClipsInList,
  mergedDurationSec,
  mergedSceneLabel,
  syncEpisodeClips,
  unmergeClipInList,
} from "../../features/clips/mergeClips.ts";
import {
  isSplitClip,
  isTrimmedClip,
  resetTrimInList,
  restoreSplitGroupInList,
} from "../../features/clips/splitTrimClips.ts";
import { isGridScrolling, whenGridScrollSettles } from "./gridScroll.ts";
import { scheduleIdle } from "../../utils/idle.ts";

const VIDEO_THUMB_MAX_RETRIES = 2;

// decodes in idle time once loaded, so an overscan row is ready before it scrolls into view
function predecode(img: HTMLImageElement) {
  scheduleIdle(() => {
    img.decode?.().catch(() => {});
  });
}

// one grid tile; playback, proxying, stagger and tone sampling live in their own hooks
export const LazyClip = memo(function LazyClip({
  clip,
  index,
  videoPreviewMode,
  requestProxySequential,
  reportProxyDemand,
  reportWebpDemand,
  downgradeWebpDemand,
  onClipClick,
  onClipDoubleClick,
  onToggleSelection,
  reportStaggerDemand,
  onDownloadClip,
  onClipContextMenu,
  appearDelayMs,
  active = true,
}: LazyClipProps) {
  const { t } = useTranslation("library");
  const importToken = useAppStateStore((s) => s.importToken);
  const previewWebpPath = useScenePreviewStore((s) => s.animatedByClipId[clip.id]);
  const isSelected = useAppStateStore((s) => s.selectedClips.has(clip.id));
  const isFocused = useAppStateStore((s) => s.focusedClipId === clip.id);
  const settingsOpen = useDeferredValue(useUIStateStore(selectOverlayOpen));
  const gridPreview = useUIStateStore((s) => s.gridPreview) && !settingsOpen && active;
  const previewCollapsed = useUIStateStore((s) => s.previewCollapsed);
  const activePage = useUIStateStore((s) => s.activePage);
  const videoIsHEVC = useAppStateStore((s) => s.videoIsHEVC);
  const userHasHEVC = useAppStateStore((s) => s.userHasHEVC);
  const videoNeedsProxy = useAppStateStore((s) => s.videoNeedsProxy);
  const audioPlaybackHover = useGeneralSettingsStore((s) => s.audioPlaybackHover);
  const previewAudioStreamIndex = useGeneralSettingsStore((s) => s.previewAudioStreamIndex);
  const playbackVolume = useGeneralSettingsStore((s) => s.playbackVolume);
  const scenepacksEnabled = useGeneralSettingsStore((s) => s.scenepacksEnabled);
  const sceneScoutEnabled = useGeneralSettingsStore((s) => s.sceneScoutEnabled);
  const playbackSpeed = useGeneralSettingsStore((s) => s.playbackSpeed ?? 1);
  const showDownloadButton = useThemeSettingsStore((s) => s.showDownloadButton);
  const showClipTimestamps = useThemeSettingsStore((s) => s.showClipTimestamps);
  const showClipEndTime = useThemeSettingsStore((s) => s.showClipEndTime ?? true);
  const showClipDuration = useThemeSettingsStore((s) => s.showClipDuration ?? false);

  const openedEpisodeId = useEpisodePanelRuntimeStore((s) => s.openedEpisodeId);
  const episodeId = clip.episodeId ?? openedEpisodeId ?? clip.id.split("_").slice(0, -1).join("_");

  const [isVisible, setIsVisible] = useState(false);
  const [isOnScreen, setIsOnScreen] = useState(false);
  const [hovered, setIsHovered] = useState(false);
  useEffect(() => {
    if (!active) setIsHovered(false);
  }, [active]);
  const isHovered = hovered && !settingsOpen && active;
  // when this tile is actively playing inside videoplayer, mute hover audio so two players never echo
  const hoverAudioActive =
    isHovered && audioPlaybackHover && !(isFocused && !previewCollapsed && active);
  const [showScenepackModal, setShowScenepackModal] = useState(false);
  const [scenepackMenu, setScenepackMenu] = useState<{ x: number; y: number } | null>(null);
  // fixed when the menu opens, so the modal it leads to adds the same clips
  const [scenepackTargets, setScenepackTargets] = useState<ClipItem[]>([clip]);
  const [dragOver, setDragOver] = useState(false);
  // the select and download buttons stay invisible until hover, so they mount on first hover or selection and then stay
  const [controlsMounted, setControlsMounted] = useState(false);
  const [videoThumbFailed, setVideoThumbFailed] = useState(false);
  const [videoThumbRetry, setVideoThumbRetry] = useState(0);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const thumbnailRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // a hover that arrived mid-scroll, waiting for the scroll to settle
  const pendingHoverRef = useRef<(() => void) | null>(null);
  useEffect(() => () => pendingHoverRef.current?.(), []);

  // another menu claimed the slot, so this tile's menu is stale
  const activeContextMenu = useContextMenuStore((s) => s.activeMenu);
  useEffect(() => {
    if (activeContextMenu !== "clip-scenepack-picker") setScenepackMenu(null);
  }, [activeContextMenu]);

  const isVideoMode = Boolean(clip.clipPath) && clip.clipMode !== "failed";
  const isUncutScene =
    (videoPreviewMode || Boolean(clip.database)) &&
    !clip.clipPath &&
    Boolean(clip.src) &&
    clip.startSec !== undefined &&
    clip.endSec !== undefined &&
    clip.endSec > clip.startSec;
  const clipIsMergedEarly = isMergedClip(clip);
  const isVideoPlayable = (isVideoMode || isUncutScene || clipIsMergedEarly) && clip.clipMode !== "failed";
  const usesRangePreview = isUncutScene || clipIsMergedEarly;
  const isProcessing =
    clip.originalName === "Merging..." ||
    clip.originalName === "Splitting..." ||
    clip.originalName === "Adding...";
  const isAdding = clip.originalName === "Adding...";
  const isPending =
    clip.id.startsWith("pending_") ||
    clip.pendingProgress !== undefined ||
    isAdding ||
    clip.clipMode === "failed";
  const canReorderInScenepack = activePage === "scenepacks" && !isPending;
  // the placeholder name is a marker value; only its display is translated
  const processingLabel =
    clip.originalName === "Merging..."
      ? t("clip.status.merging")
      : clip.originalName === "Splitting..."
        ? t("clip.status.splitting")
        : clip.originalName === "Adding..."
          ? t("clip.status.adding")
          : clip.originalName;
  const needsDecodeProxy = (videoIsHEVC === true && userHasHEVC === false) || videoNeedsProxy;
  const resetKey = `${clip.src}::${importToken}::${previewAudioStreamIndex ?? "default"}`;

  useEffect(() => {
    setVideoThumbFailed(false);
    setVideoThumbRetry(0);
  }, [resetKey]);

  const staggerReady = useClipStagger({
    clipId: clip.id,
    index,
    enabled: gridPreview && isOnScreen && (isVideoPlayable || Boolean(previewWebpPath)),
    reportStaggerDemand,
  });

  const source = useClipVideoSource({
    clip,
    index,
    isVideoMode: isVideoPlayable,
    isVisible,
    isHovered,
    gridPreview,
    staggerReady,
    showVideo: isVideoPlayable,
    importToken,
    needsDecodeProxy,
    audioPlaybackHover,
    previewAudioStreamIndex,
    videoRef,
    requestProxySequential,
    reportProxyDemand,
    rangeStart: usesRangePreview ? clip.startSec : undefined,
    rangeEnd: usesRangePreview ? clip.endSec : undefined,
  });

  // play a short range preview for uncut scenes. only hover may fall back to the full source.
  const hasMaterializedTrim =
    Boolean(clip.clipPath) &&
    (typeof clip.trimStartSec === "number" || typeof clip.trimEndSec === "number");
  const seekIntoSource = (isUncutScene && !source.rangeProxySrc) || hasMaterializedTrim;

  // mount on hover or preview-all only, so live decoders stay bounded
  const shouldMountVideo =
    active &&
    isVideoPlayable &&
    (isHovered || (gridPreview && staggerReady)) &&
    (usesRangePreview
      ? Boolean(source.rangeProxySrc) || (source.rangeFailed && !source.sourceMissing && isHovered)
      : !source.needsPreviewTranscode || Boolean(source.videoProxySrc));

  // one source of truth for the src, shared with the media-release effect
  const rawVideoPath = source.rangeProxySrc ?? source.videoProxySrc ?? clip.clipPath ?? clip.src;
  const videoSrcUrl = shouldMountVideo
    ? mediaSrcVersioned(rawVideoPath, importToken)
    : null;

  const video = useClipVideoElement({
    clip,
    isVideoMode: isVideoPlayable,
    isHovered,
    gridPreview,
    staggerReady,
    showVideo: isVideoPlayable,
    shouldMountVideo,
    videoSrcUrl,
    effectiveSrc: source.effectiveSrc,
    originalPath: source.originalPath,
    videoIsHEVC,
    audioPlaybackHover: hoverAudioActive,
    playbackVolume,
    gridPreviewSpeed: playbackSpeed,
    resetKey,
    videoRef,
    setEffectiveSrc: source.setEffectiveSrc,
    ensurePreviewProxyPath: source.ensurePreviewProxyPath,
    proxyInFlightRef: source.proxyInFlightRef,
    restartPlayback: source.restartPlayback,
    startTime: hasMaterializedTrim ? clip.trimStartSec : seekIntoSource ? clip.startSec : undefined,
    endTime: hasMaterializedTrim ? clip.trimEndSec : seekIntoSource ? clip.endSec : undefined,
  });

  const { tone: downloadTone, sample: sampleDownloadTone } = useDownloadTone();

  // all thumbnail and animated-webp state lives in this hook
  const webp = useWebpPreview({
    clip,
    index,
    importToken,
    isVisible,
    isHovered,
    videoPreviewMode,
    isVideoMode: isVideoPlayable,
    episodeId,
    previewWebpPath,
    reportWebpDemand,
    downgradeWebpDemand,
  });

  const shouldShowWebpOverlay = webp.hasAnimatedWebp && (isHovered || staggerReady);
  const staticThumbnail = webp.webpThumbnail ??
    (webp.thumbnailSrc ? mediaSrcVersioned(webp.thumbnailSrc, importToken) : undefined);

  const shouldShowThumbnail = !shouldMountVideo || !video.isVideoReady;
  // a video-mode clip not cut yet shows a skeleton until clip_ready
  const videoClipPending =
    videoPreviewMode &&
    !isVideoPlayable &&
    clip.clipMode !== "failed" &&
    clip.thumbnailReady !== true;
  const showTileLoadingOverlay = isVideoPlayable
    ? clip.thumbnailReady === false || videoThumbFailed
    : clip.thumbnailReady === false || !webp.thumbnailLoaded || webp.thumbnailFailed;

  // preload thumbnails near the viewport without granting playback there
  useEffect(() => {
    if (!active) {
      setIsVisible(false);
      return;
    }
    const el = wrapperRef.current;
    if (!el) return;
    const root = el.closest(".clips-container") as HTMLElement | null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // a 0x0 rect means an ancestor went display:none, not a scroll-off
        const rect = entry.boundingClientRect;
        if (rect.width === 0 && rect.height === 0) return;
        setIsVisible(entry.isIntersecting);
      },
      { root, rootMargin: "300px", threshold: 0 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    setIsOnScreen(false);
    const el = wrapperRef.current;
    if (!gridPreview || !el) return;
    const root = el.closest(".clips-container");
    const observer = new IntersectionObserver(([entry]) => {
      setIsOnScreen(entry.isIntersecting && entry.intersectionRatio >= 0.01);
    }, { root, threshold: 0.01 });
    observer.observe(el);
    return () => observer.disconnect();
  }, [gridPreview]);

  useEffect(() => {
    if (!showDownloadButton) return;
    const img = thumbnailRef.current;
    if (img?.complete) sampleDownloadTone(img);
  }, [webp.displayThumbnailPath, importToken, showDownloadButton, sampleDownloadTone]);

  // a cached image can finish before onload attaches, so the complete case is caught when the ref attaches
  const setThumbnailEl = useCallback(
    (el: HTMLImageElement | null) => {
      thumbnailRef.current = el;
      if (!el) return;
      if (el.complete && el.naturalWidth > 0) {
        webp.setThumbnailLoaded(true);
        if (showDownloadButton) sampleDownloadTone(el);
      }
    },
    [webp.setThumbnailLoaded, showDownloadButton, sampleDownloadTone]
  );

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (clip.thumbnailReady === false) return;
      onClipClick(clip.id, clip.src, index, e);
    },
    [clip.id, clip.src, clip.thumbnailReady, index, onClipClick]
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (clip.thumbnailReady === false) return;
      onClipDoubleClick(clip.id, clip.src, index, e);
    },
    [clip.id, clip.src, clip.thumbnailReady, index, onClipDoubleClick]
  );

  const beginHover = () => {
    // the intersectionobserver can lag a tick; hovering must mount immediately
    setIsVisible(true);
    setIsHovered(true);
    setControlsMounted(true);
    // a tile whose poster gave up gets another chance on interaction
    if (videoThumbFailed) {
      setVideoThumbFailed(false);
      setVideoThumbRetry(0);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // adding to a pack is a right-click on home; the scenepacks page has its own menu
    if (activePage === "home" && scenepacksEnabled) {
      e.preventDefault();
      e.stopPropagation();
      useContextMenuStore.getState().openContextMenu("clip-scenepack-picker");
      // right-clicking part of a selection adds all of it, in grid order; anything else adds just this clip
      const { selectedClips, clips } = useAppStateStore.getState();
      setScenepackTargets(
        selectedClips.has(clip.id) && selectedClips.size > 1 ? clips.filter((c) => selectedClips.has(c.id)) : [clip]
      );
      setScenepackMenu({ x: e.clientX, y: e.clientY });
      return;
    }
    onClipContextMenu?.(e, clip);
  };

  const stopDrag = (e: React.DragEvent | React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const isScout = activePage === "sceneScout";
  const mergeActive = useMergeModeStore((s) => activePage === "home" && s.active);
  const mergeOrderPos = useMergeModeStore((s) =>
    activePage === "home" && s.active ? s.order.indexOf(clip.id) + 1 : 0
  );
  const isJustMerged = useMergeModeStore((s) => s.justMergedId === clip.id);
  const clipIsMerged = isMergedClip(clip);
  // single continuous audio spec for a tile: full contiguous source range for merged clips, omitted for disjoint merges
  const singleAudioSpec = (() => {
    if (clipIsMerged) {
      const segments = buildMergeSegments(clip);
      if (segments.length !== 1) return null;
      return {
        input: segments[0].path,
        start_sec: segments[0].startSec,
        end_sec: segments[0].endSec,
      };
    }
    return clipExportSpecs(clip)[0] ?? null;
  })();
  const mergedCount = clip.mergedClips?.length ?? clip.mergedSrcs?.length ?? 0;
  const mergedDur = clipIsMerged ? mergedDurationSec(clip) : null;
  const durationLabel = showClipDuration && (activePage === "home" || isScout)
    ? mergedDur !== null
      ? formatClipDuration(0, mergedDur)
      : formatClipDuration(clip.startSec, clip.endSec)
    : null;
  const startTimeLabel = !clipIsMerged && showClipTimestamps ? formatClipTime(clip.startSec) : null;
  const endTimeLabel = startTimeLabel && showClipEndTime &&
    clip.startSec !== undefined && clip.endSec !== undefined && clip.endSec > clip.startSec
    ? formatClipTime(clip.endSec)
    : null;
  const scoutTooltip = isScout
    ? [
        clip.originalName,
        t("clip.tooltip.timeframe", { timeframe: formatClipTimeframe(clip.startSec, clip.endSec, true) }),
        clip.score !== undefined
          ? formatScoreWithConfidence(clip.score, clip.scoreKind, {
              textScore: clip.textScore,
              imageScore: clip.imageScore,
            })
          : null,
        clip.motion ? t("clip.tooltip.starts", { motion: describeMotion(clip.motion.start) }) : null,
        clip.motion ? t("clip.tooltip.ends", { motion: describeMotion(clip.motion.end) }) : null,
      ]
        .filter(Boolean)
        .join("\n")
    : clipIsMerged
      ? `Merged ×${mergedCount} (${mergedSceneLabel(clip)})`
      : undefined;

  return (
    <div
      ref={wrapperRef}
      className={`clip-wrapper ${isFocused ? "focused" : ""} ${isSelected || mergeOrderPos > 0 ? "selected" : ""} ${mergeActive ? "merge-mode-tile" : ""} ${isJustMerged ? "clip-just-merged" : ""} ${dragOver ? "scenepack-drag-over" : ""} ${appearDelayMs !== null ? "clip-appear" : ""}`}
      style={appearDelayMs !== null ? { ["--appear-delay" as any]: `${appearDelayMs}ms` } : undefined}
      title={scoutTooltip}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      draggable={canReorderInScenepack}
      onDragStart={(e) => {
        if (!canReorderInScenepack) return;
        e.dataTransfer.setData("text/plain", String(clip.sceneIndex ?? index));
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        if (!canReorderInScenepack) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!canReorderInScenepack) return;
        e.preventDefault();
        setDragOver(false);
        const raw = e.dataTransfer.getData("text/plain").trim();
        if (!/^\d+$/.test(raw)) return;
        const fromIdx = Number(raw);
        const toIdx = clip.sceneIndex ?? index;
        if (!Number.isInteger(toIdx) || toIdx < 0 || fromIdx === toIdx) return;
        const spId = useScenepacksStore.getState().openedScenepackId;
        if (spId) useScenepacksStore.getState().reorderScenepackClips(spId, fromIdx, toIdx);
      }}
      onDragEnd={() => setDragOver(false)}
      onMouseEnter={() => {
        if (isGridScrolling()) {
          // still under the pointer once scrolling stops: hover then
          pendingHoverRef.current?.();
          pendingHoverRef.current = whenGridScrollSettles(() => {
            pendingHoverRef.current = null;
            if (wrapperRef.current?.matches(":hover")) beginHover();
          });
          return;
        }
        beginHover();
      }}
      onMouseLeave={() => {
        pendingHoverRef.current?.();
        pendingHoverRef.current = null;
        setIsHovered(false);
        video.resetOnLeave();
      }}
    >
      {(controlsMounted || isSelected || mergeActive) && (
        <Tooltip
          content={
            mergeActive
              ? mergeOrderPos > 0
                ? `Merge position #${mergeOrderPos} (click to remove)`
                : "Add to merge order"
              : isSelected
                ? t("clip.deselect")
                : t("clip.select")
          }
        >
          <button
            className={`clip-selected ${isSelected || mergeOrderPos > 0 ? "active" : ""} ${mergeOrderPos > 0 ? "merge-order-badge" : ""}`}
            onClick={(e) => onToggleSelection(clip.id, e)}
            aria-label={isSelected ? t("clip.deselect") : t("clip.select")}
          >
            {mergeActive ? (mergeOrderPos > 0 ? <span>{mergeOrderPos}</span> : <FaPlus />) : isSelected ? <FaCheck /> : <FaPlus />}
          </button>
        </Tooltip>
      )}

      {clipIsMerged && (
        <div className="clip-merged-badge" title={`Merged scenes ${mergedSceneLabel(clip)}`}>
          Merged ×{mergedCount}
        </div>
      )}

      {!clipIsMerged && (isTrimmedClip(clip) || isSplitClip(clip)) && (
        <div className="clip-merged-badge">
          {isTrimmedClip(clip) ? "Trimmed" : "Split"}
        </div>
      )}

      {videoClipPending ? (
        <div className="clip clip-skeleton" style={{ borderRadius: "var(--radius-xl)" }} />
      ) : (
        <>
          {/* webp mode static thumbnail; video mode uses the poster below instead */}
          {!isVideoPlayable &&
            !webp.thumbnailFailed &&
            clip.thumbnailReady !== false &&
            staticThumbnail && (
              <img
                ref={setThumbnailEl}
                className="clip"
                src={staticThumbnail}
                style={{ opacity: shouldShowThumbnail ? 1 : 0 }}
                draggable={false}
                onLoad={(e) => {
                  webp.setThumbnailLoaded(true);
                  if (showDownloadButton) sampleDownloadTone(e.currentTarget);
                  predecode(e.currentTarget);
                }}
                onError={webp.handleThumbnailError}
                onDragStart={stopDrag}
              />
            )}

          {/* video mode poster: a still at rest, the <video> mounts only on hover */}
          {isVideoPlayable && clip.thumbnailReady !== false && !videoThumbFailed && imageThumbnail(clip.thumbnail) && (
            <img
              className="clip"
              onLoad={(e) => predecode(e.currentTarget)}
              src={`${mediaSrcVersioned(clip.thumbnail, importToken)}${videoThumbRetry > 0 ? `&r=${videoThumbRetry}` : ""}`}
              style={{ opacity: shouldShowThumbnail ? 1 : 0 }}
              draggable={false}
              onError={() => {
                // poster jpgs fail transiently on a full grid reload, so retry with a cache-buster
                setVideoThumbRetry((attempt) => {
                  if (attempt >= VIDEO_THUMB_MAX_RETRIES) {
                    setVideoThumbFailed(true);
                    return attempt;
                  }
                  return attempt + 1;
                });
              }}
              onDragStart={stopDrag}
            />
          )}

          {showTileLoadingOverlay && (
            <div
              className="clip clip-skeleton clip-thumb-loading-overlay"
              style={{ opacity: shouldShowThumbnail ? 1 : 0 }}
            />
          )}

          {shouldMountVideo && videoSrcUrl && (
            <video
              className="clip"
              src={videoSrcUrl}
              muted={!hoverAudioActive}
              loop={!seekIntoSource}
              autoPlay
              playsInline
              preload="metadata"
              ref={video.setVideoRef}
              style={{ position: "absolute", inset: 0 }}
              draggable={false}
              onDragStart={stopDrag}
              onLoadedMetadata={video.handleLoadedMetadata}
              onPlaying={(e) => video.requestFirstFrame(e.currentTarget)}
              onLoadedData={video.handleLoadedData}
              onTimeUpdate={video.handleTimeUpdate}
              onEnded={video.handleEnded}
              onError={video.handleError}
            />
          )}

          {shouldShowWebpOverlay && previewWebpPath && (
            <img
              className="clip"
              style={{ position: "absolute", inset: 0, objectFit: "cover", zIndex: 3 }}
              src={`${convertFileSrc(previewWebpPath)}?v=${importToken}`}
              draggable={false}
              onDragStart={stopDrag}
            />
          )}

          {isProcessing && (
            <div className="clip-status-overlay">
              {isAdding ? (
                <LoadingSpinner label={t("clip.status.adding")} />
              ) : (
                <span className="status-text">{processingLabel}</span>
              )}
            </div>
          )}

          {(durationLabel || startTimeLabel) && (
            <div className="clip-timing-overlay">
              {durationLabel && <div className="clip-timing-badge clip-duration-badge">{durationLabel}</div>}
              {startTimeLabel && (
                <div className="clip-timing-badge clip-original-timestamp">
                  <span className="clip-timestamp-line">
                    <span className="clip-timestamp-start">{startTimeLabel}</span>
                    {endTimeLabel && <span className="clip-timestamp-end">{` - ${endTimeLabel}`}</span>}
                  </span>
                </div>
              )}
            </div>
          )}

          {showDownloadButton && controlsMounted && (
            <DownloadButton tone={downloadTone} onClick={() => onDownloadClip(clip)} />
          )}

          {scenepackMenu && (
            <ScenepackPickerMenu
              clip={clip}
              clips={scenepackTargets}
              episodeId={episodeId}
              anchor={scenepackMenu}
              onClose={() => setScenepackMenu(null)}
              onCreateNew={() => setShowScenepackModal(true)}
              onFindFlow={
                canFindFlowFrom(clip, activePage, sceneScoutEnabled)
                  ? () => {
                      const source = flowSourceForClip(clip);
                      if (source) void useSceneScoutStore.getState().startFlowSearch(source, { pick: true });
                    }
                  : undefined
              }
              onExportAudio={
                singleAudioSpec
                  ? () => {
                      void exportAudioDialog(
                        singleAudioSpec.input,
                        singleAudioSpec.start_sec,
                        singleAudioSpec.end_sec,
                        false,
                        singleClipBaseName(clip)
                      );
                    }
                  : undefined
              }
              onExportVocals={
                singleAudioSpec
                  ? () => {
                      void exportAudioDialog(
                        singleAudioSpec.input,
                        singleAudioSpec.start_sec,
                        singleAudioSpec.end_sec,
                        true,
                        singleClipBaseName(clip)
                      );
                    }
                  : undefined
              }
              onMergeClips={
                activePage === "home" && scenepackTargets.length >= 2
                  ? () => {
                      const state = useAppStateStore.getState();
                      const res = mergeClipsInList(
                        state.clips,
                        scenepackTargets.map((c) => c.id),
                      );
                      if (!res) return;
                      syncEpisodeClips(episodeId, res.nextClips);
                      state.setSelectedClips(new Set());
                      state.setFocusedClip(res.unified.src);
                      state.setFocusedClipId(res.unified.id);
                      useMergeModeStore.getState().setJustMergedId(res.unified.id);
                      window.setTimeout(() => {
                        if (useMergeModeStore.getState().justMergedId === res.unified.id) {
                          useMergeModeStore.getState().setJustMergedId(null);
                        }
                      }, 450);
                    }
                  : undefined
              }
              onEnterMergeMode={
                activePage === "home"
                  ? () => {
                      const ids = scenepackTargets.map((c) => c.id);
                      useAppStateStore.getState().setSelectedClips(new Set());
                      useMergeModeStore.getState().enter(ids);
                    }
                  : undefined
              }
              onUnmergeClip={
                activePage === "home" && scenepackTargets.length === 1 && clipIsMerged
                  ? () => {
                      const state = useAppStateStore.getState();
                      const res = unmergeClipInList(state.clips, clip.id);
                      if (!res) return;
                      syncEpisodeClips(episodeId, res.nextClips);
                      state.setSelectedClips(new Set());
                      const first = res.restored[0];
                      if (first) {
                        state.setFocusedClip(first.src);
                        state.setFocusedClipId(first.id);
                      }
                    }
                  : undefined
              }
              onResetTrim={
                activePage === "home" && scenepackTargets.length === 1 && isTrimmedClip(clip)
                  ? () => {
                      const state = useAppStateStore.getState();
                      const res = resetTrimInList(state.clips, clip.id);
                      if (!res) return;
                      syncEpisodeClips(episodeId, res.nextClips);
                      useScenePreviewStore.getState().clearClip(clip.id);
                      useScenePreviewStore.getState().clearClip(res.restored.id);
                      state.setFocusedClip(res.restored.src);
                      state.setFocusedClipId(res.restored.id);
                    }
                  : undefined
              }
              onRestoreSplit={
                activePage === "home" && scenepackTargets.length === 1 && isSplitClip(clip)
                  ? () => {
                      const state = useAppStateStore.getState();
                      const res = restoreSplitGroupInList(state.clips, clip.id);
                      if (!res) return;
                      syncEpisodeClips(episodeId, res.nextClips);
                      useScenePreviewStore.getState().clearClip(clip.id);
                      useScenePreviewStore.getState().clearClip(res.restored.id);
                      state.setSelectedClips(new Set([res.restored.id]));
                      state.setFocusedClip(res.restored.src);
                      state.setFocusedClipId(res.restored.id);
                    }
                  : undefined
              }
            />
          )}

          {activePage === "scenepacks" && (
            <Tooltip content={t("clip.removeFromScenepack")}>
              <button
                className="clip-remove-from-scenepack"
                onClick={(e) => {
                  e.stopPropagation();
                  const spId = useScenepacksStore.getState().openedScenepackId;
                  if (!spId) return;
                  // same path as the right-click menu, so removal and file cleanup stay in one place
                  void removeClipsFromScenepack(spId, [
                    { index: clip.sceneIndex ?? 0, clipPath: clip.clipPath },
                  ]);
                }}
                aria-label={t("clip.removeFromScenepack")}
              >
                <FaTrashAlt />
              </button>
            </Tooltip>
          )}

          {showScenepackModal && (
            <AddToScenepackModal
              clips={scenepackTargets}
              episodeId={episodeId}
              onClose={() => setShowScenepackModal(false)}
            />
          )}
        </>
      )}
    </div>
  );
});
