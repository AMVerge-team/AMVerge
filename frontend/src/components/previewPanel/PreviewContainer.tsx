import VideoPlayer from "./VideoPlayer.tsx"
import React from "react";
import { SendToAfterEffects } from "./SendToAfterEffects";
import { ResolveTimelineBar } from "./ResolveTimelineBar";
import { logScopedError } from "../../utils/errorHandling";
import { useTranslation } from "react-i18next";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { FaFolderOpen, FaFileExport, FaPencilAlt } from '../icons/animated';
import { SiDavinciresolve } from '../icons/animated';
import Dropdown from "../common/Dropdown";
import { useDavinciAvailable } from "../../features/davinci/useDavinciAvailable.ts";
import Tooltip from "../common/Tooltip";
import { useEscapeToClose } from "../common/useEscapeToClose";
import { useAppStateStore } from "../../stores/appStore.ts";
import { useAppPersistedStore } from "../../stores/appStore.ts";
import { useUIStateStore } from "../../stores/UIStore.ts";
import { useGeneralSettingsStore } from "../../stores/settingsStore.ts";
import { usePreviewTranscode } from "../../features/preview/usePreviewTranscode.ts";
import { buildMergeSegments, isMergedClip, syncEpisodeClips } from "../../features/clips/mergeClips.ts";
import {
  clipPlayWindow,
  refreshClipThumbnailAsync,
  resetTrimInList,
  restoreSplitGroupInList,
  splitClipInList,
  trimClipInList,
} from "../../features/clips/splitTrimClips.ts";
import { ClipFilmstripBar } from "./ClipFilmstripBar.tsx";
import LoadingSpinner from "../common/LoadingSpinner";
import { imageThumbnail, mediaSrc, mediaSrcVersioned } from "../../utils/mediaSrc";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore.ts";
import { useScenePreviewStore } from "../../stores/scenePreviewStore.ts";
import { clampWebpEnd, webpFpsForRange } from "../clipsGrid/webpQueueUtils.ts";
import useImportExport from "../../hooks/useImportExport";
import { renderProfileIcon } from "../../features/export/profileIconUtils.tsx";
import {
  getActiveExportProfile,
  getExportProfileSummary,
} from "../../features/export/profiles.ts";
import { useFeature } from "../../features/featureToggles.ts";

type PreviewAudioStream = {
  audioStreamIndex: number;
  label: string;
  /** just the language name, e.g. "english" */
  languageLabel: string;
  /** the track's own title, which is what tells two same-language tracks apart */
  title: string;
  language: string;
};

type PreviewContainerProps = {
  sourceClip: string | null;
  sourceClipThumbnail: string | null;
  onTimeUpdate?: (time: number) => void;
  /** false when this preview belongs to a mounted-but-hidden page; the video
   * player is skipped so two pages can't play the same clip's audio at once */
  active?: boolean;
};

export default function PreviewContainer(props: PreviewContainerProps) {
  const { t } = useTranslation("preview");
  const [showMergeNameModal, setShowMergeNameModal] = React.useState(false);
  useEscapeToClose(() => setShowMergeNameModal(false), showMergeNameModal);
  const mergeNameInputRef = React.useRef<HTMLInputElement | null>(null);

  const clips = useAppStateStore(s => s.clips);
  const selectedClips = useAppStateStore(s => s.selectedClips);
  const selectedClipsByEpisode = useAppStateStore(s => s.selectedClipsByEpisode);
  const importedVideoPath = useAppStateStore(s => s.importedVideoPath);
  const focusedClipId = useAppStateStore(s => s.focusedClipId);

  const importToken = useAppStateStore(s => s.importToken);
  const exportDir = useAppPersistedStore(s => s.exportDir);
  const setExportDir = useAppPersistedStore(s => s.setExportDir);
  const openSettings = useUIStateStore(s => s.openSettings);
  const generalSettings = useGeneralSettingsStore();
  const setActiveExportProfileId = useGeneralSettingsStore(s => s.setActiveExportProfileId);
  const mergeClipsEnabled = useGeneralSettingsStore(s => s.mergeClipsEnabled);
  const setMergeClipsEnabled = useGeneralSettingsStore(s => s.setMergeClipsEnabled);
  const postExportPassesEnabled = useGeneralSettingsStore(s => s.postExportPassesEnabled);
  const setPostExportPassesEnabled = useGeneralSettingsStore(s => s.setPostExportPassesEnabled);
  const depthFeature = useFeature("depthPass");
  const upscaleFeature = useFeature("upscalePass");
  const postPassesHidden = depthFeature.hidden && upscaleFeature.hidden;
  const davinciExportSelected = useGeneralSettingsStore(s => s.davinciExportSelected);
  const setDavinciExportSelected = useGeneralSettingsStore(s => s.setDavinciExportSelected);
  const previewAudioStreamIndex = useGeneralSettingsStore(s => s.previewAudioStreamIndex);
  const setPreviewAudioLanguage = useGeneralSettingsStore(s => s.setPreviewAudioLanguage);
  const setPreviewAudioStreamIndex = useGeneralSettingsStore(s => s.setPreviewAudioStreamIndex);
  const importMethod = useGeneralSettingsStore(s => s.importMethod);
  const davinciAvailable = useDavinciAvailable();
  const { handleExport, handleBatchExport, handlePickExportDir } = useImportExport();
  const [audioStreams, setAudioStreams] = React.useState<PreviewAudioStream[]>([]);
  const openedEpisodeId = useEpisodePanelRuntimeStore(s => s.openedEpisodeId);
  const episodes = useEpisodePanelRuntimeStore(s => s.episodes);
  const openedEpisode = React.useMemo(
    () => episodes.find((episode) => episode.id === openedEpisodeId),
    [episodes, openedEpisodeId]
  );
  const previewMethod = openedEpisode?.importMethod ?? importMethod;
  // pack clips are always materialized videos, whatever import method their episode used
  const activePageForPreview = useUIStateStore(s => s.activePage);
  const webpPreviewMode =
    activePageForPreview === "scenepacks" || activePageForPreview === "sceneScout"
      ? false
      : previewMethod === "webp_files";

  const activeExportProfile = React.useMemo(
    () => getActiveExportProfile(generalSettings.exportProfiles, generalSettings.activeExportProfileId),
    [generalSettings.exportProfiles, generalSettings.activeExportProfileId]
  );
  const exportProfileOptions = React.useMemo(
    () =>
      generalSettings.exportProfiles.map((profile) => ({
        value: profile.id,
        label: profile.name.trim() || t("export.untitledProfile"),
        description: getExportProfileSummary(profile),
        icon: renderProfileIcon(profile),
      })),
    [generalSettings.exportProfiles, t]
  );

  const audioStreamOptions = React.useMemo(
    () =>
      audioStreams.map((stream) => ({
        value: stream.audioStreamIndex,
        // the language alone keeps the closed picker short; the title moves to the option description
        label: stream.languageLabel || stream.label,
        description: stream.title || undefined,
      })),
    [audioStreams]
  );

  const { totalSelectedAcrossEpisodes, selectedEpisodeCount, firstSelectedEpisodeName } = React.useMemo(() => {
    if (activePageForPreview !== "home") {
      return { totalSelectedAcrossEpisodes: 0, selectedEpisodeCount: 0, firstSelectedEpisodeName: null as string | null };
    }
    let total = 0;
    let epCount = 0;
    let firstName: string | null = null;
    for (const ep of episodes) {
      const ids = selectedClipsByEpisode[ep.id];
      if (!ids || ids.length === 0) continue;
      const validIds = new Set(ep.clips.map((c) => c.id));
      let count = 0;
      for (const id of ids) {
        if (validIds.has(id)) count++;
      }
      if (count > 0) {
        if (!firstName) firstName = ep.displayName;
        total += count;
        epCount++;
      }
    }
    return { totalSelectedAcrossEpisodes: total, selectedEpisodeCount: epCount, firstSelectedEpisodeName: firstName };
  }, [activePageForPreview, episodes, selectedClipsByEpisode]);

  const isMultiEpisodeExport = activePageForPreview === "home" && selectedEpisodeCount > 1;
  const isOtherEpisodeOnlyExport =
    activePageForPreview === "home" && selectedClips.size === 0 && totalSelectedAcrossEpisodes > 0;
  const defaultMergedName = isMultiEpisodeExport
    ? "{episode}_merged"
    : isOtherEpisodeOnlyExport && firstSelectedEpisodeName
      ? `${firstSelectedEpisodeName.replace(/\.[^./\\]+$/, "")}_merged`
      : (clips[0]?.originalName || "episode").replace(/\.[^./\\]+$/, "") + "_merged";
  const selectedResolveCount =
    activePageForPreview === "home"
      ? (totalSelectedAcrossEpisodes > 0 ? totalSelectedAcrossEpisodes : selectedClips.size)
      : selectedClips.size;
  const hasSelectedClips = selectedResolveCount > 0;

  // only the focused clip's preview, so grid webp results don't re-render the panel
  const previewImageSrc = useScenePreviewStore(s =>
    focusedClipId ? (s.animatedByClipId[focusedClipId] ?? null) : null
  );

  const sourceClipObj = React.useMemo(
    () => (focusedClipId ? clips.find(c => c.id === focusedClipId) ?? null : null),
    [clips, focusedClipId]
  );
  const focusedClipIndex = React.useMemo(
    () => (focusedClipId ? clips.findIndex(c => c.id === focusedClipId) : -1),
    [clips, focusedClipId]
  );
  const stepFocusedClip = React.useCallback(
    (delta: -1 | 1) => {
      const nextIdx = focusedClipIndex + delta;
      if (focusedClipIndex < 0 || nextIdx < 0 || nextIdx >= clips.length) return;
      const target = clips[nextIdx];
      const state = useAppStateStore.getState();
      state.setSelectedClips(new Set([target.id]));
      state.setFocusedClip(target.src);
      state.setFocusedClipId(target.id);
    },
    [clips, focusedClipIndex]
  );
  const hasPrevClip = focusedClipIndex > 0;
  const hasNextClip = focusedClipIndex >= 0 && focusedClipIndex < clips.length - 1;
  const hasSource = !!props.sourceClip && !!sourceClipObj;

  // the clip's jpg poster covers the panel while its video loads, so a click never shows black
  const posterPath = imageThumbnail(sourceClipObj?.thumbnail);
  const previewPoster = posterPath ? mediaSrcVersioned(posterPath, importToken) : undefined;

  const activePage = useUIStateStore((s) => s.activePage);
  const { needed: configuredTranscode, preset: transcodePreset } = usePreviewTranscode();

  // unified in-grid merged clip: build/reuse a cached merged MP4 so the player plays every segment in order
  const mergedSegments = isMergedClip(sourceClipObj) && sourceClipObj ? buildMergeSegments(sourceClipObj) : null;
  const mergedPreviewKey = mergedSegments
    ? `merged|${mergedSegments.map((s) => `${s.path}@${s.startSec ?? ""}..${s.endSec ?? ""}`).join("|")}|${previewAudioStreamIndex ?? "default"}|${transcodePreset.height}|${transcodePreset.crf}`
    : null;
  const [mergedPreviewCut, setMergedPreviewCut] = React.useState<{ key: string; path: string } | null>(null);
  const mergedPreviewSrc = mergedPreviewCut && mergedPreviewCut.key === mergedPreviewKey ? mergedPreviewCut.path : null;
  const [mergedPreviewErrorKey, setMergedPreviewErrorKey] = React.useState<string | null>(null);
  const mergedPreviewFailed = mergedPreviewKey !== null && mergedPreviewErrorKey === mergedPreviewKey;
  const [encodeProgress, setEncodeProgress] = React.useState<{ key: string; percent: number; message: string } | null>(null);

  React.useEffect(() => {
    if (!mergedSegments || !mergedPreviewKey) return;
    let cancelled = false;
    invoke<string>("ensure_merged_range_preview", {
      segments: mergedSegments,
      audioStreamIndex: previewAudioStreamIndex ?? undefined,
      previewHeight: transcodePreset.height,
      previewCrf: transcodePreset.crf,
      progressKey: mergedPreviewKey,
    })
      .then((path) => {
        if (!cancelled && path) setMergedPreviewCut({ key: mergedPreviewKey, path });
      })
      .catch((err) => {
        console.warn("merged range preview failed", err);
        if (!cancelled) setMergedPreviewErrorKey(mergedPreviewKey);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergedPreviewKey, previewAudioStreamIndex, transcodePreset]);

  // an uncut scene plays straight from its source episode, seeked to its range, which is instant
  // only a scout result or a source the webview can't decode (10-bit hevc, xvid) waits on the short
  // x264 range cut; doing that for every uncut clip ran an ffmpeg encode per click during imports
  const sceneRange =
    !mergedSegments &&
    !sourceClipObj?.clipPath &&
    !webpPreviewMode &&
    (Boolean(sourceClipObj?.database) || configuredTranscode) &&
    sourceClipObj?.startSec !== undefined &&
    sourceClipObj?.endSec !== undefined &&
    sourceClipObj.endSec > sourceClipObj.startSec
      ? { videoPath: sourceClipObj.src, startSec: sourceClipObj.startSec, endSec: sourceClipObj.endSec }
      : null;
  const sceneRangeKey = sceneRange ? `${sceneRange.videoPath}|${sceneRange.startSec}|${sceneRange.endSec}` : null;
  const [sceneRangeCut, setSceneRangeCut] = React.useState<{ key: string; path: string } | null>(null);
  const sceneRangeSrc = sceneRangeCut && sceneRangeCut.key === sceneRangeKey ? sceneRangeCut.path : null;
  const [sceneRangeErrorKey, setSceneRangeErrorKey] = React.useState<string | null>(null);
  const [sceneRangeSeekFallbackKey, setSceneRangeSeekFallbackKey] = React.useState<string | null>(null);
  const sceneRangeFailed = sceneRangeKey !== null && sceneRangeErrorKey === sceneRangeKey;
  const inSceneRangeSeekFallback =
    sceneRange !== null && sceneRangeKey !== null && sceneRangeSeekFallbackKey === sceneRangeKey && !sceneRangeFailed;

  const previewVideoSrc = mergedSegments
    ? mergedPreviewSrc
    : sceneRange
      ? sceneRangeSrc
      : (sourceClipObj?.clipPath || props.sourceClip);
  // range previews and merged previews start at zero like materialized clips
  const isCutClip = Boolean(mergedSegments) || Boolean(sourceClipObj?.clipPath) || (Boolean(sceneRange) && !inSceneRangeSeekFallback);
  const [playerTime, setPlayerTime] = React.useState(0);
  const [playerDuration, setPlayerDuration] = React.useState(0);
  const [seekRequest, setSeekRequest] = React.useState<{ time: number; seq: number } | null>(null);
  const [draftTrimRange, setDraftTrimRange] = React.useState<{ start: number; end: number } | null>(null);
  const [filmstripScrubbing, setFilmstripScrubbing] = React.useState(false);

  React.useEffect(() => {
    setPlayerTime(0);
    setPlayerDuration(0);
    setDraftTrimRange(null);
  }, [sourceClipObj?.id]);

  const activeWindow = React.useMemo(() => {
    if (!sourceClipObj) return { start: 0, end: 0 };
    if (Boolean(sceneRange) && !inSceneRangeSeekFallback) {
      return { start: 0, end: playerDuration > 0 ? playerDuration : Math.max(0, (sourceClipObj.endSec ?? 0) - (sourceClipObj.startSec ?? 0)) };
    }
    return clipPlayWindow(sourceClipObj, playerDuration);
  }, [sourceClipObj, sceneRange, inSceneRangeSeekFallback, playerDuration]);

  const hasMaterializedTrim =
    Boolean(sourceClipObj?.clipPath) &&
    (typeof sourceClipObj?.trimStartSec === "number" || typeof sourceClipObj?.trimEndSec === "number");
  const baseStartTime = hasMaterializedTrim
    ? sourceClipObj?.trimStartSec
    : isCutClip
      ? undefined
      : sourceClipObj?.startSec;
  const baseEndTime = hasMaterializedTrim
    ? sourceClipObj?.trimEndSec
    : isCutClip
      ? undefined
      : sourceClipObj?.endSec;
  const sceneStartTime = draftTrimRange ? draftTrimRange.start : baseStartTime;
  const sceneEndTime = draftTrimRange ? draftTrimRange.end : baseEndTime;

  const isSupportedAfterEffectsPage =
    activePageForPreview === "home" ||
    activePageForPreview === "scenepacks" ||
    activePageForPreview === "sceneScout";

  const afterEffectsScene = React.useMemo(() => {
    if (!hasSource || !sourceClipObj || !isSupportedAfterEffectsPage) return null;

    if (sourceClipObj.database) {
      return sceneRange;
    }

    if (mergedSegments) {
      if (
        mergedSegments.length === 1 &&
        typeof mergedSegments[0].startSec === "number" &&
        typeof mergedSegments[0].endSec === "number" &&
        mergedSegments[0].endSec > mergedSegments[0].startSec
      ) {
        return {
          videoPath: mergedSegments[0].path,
          startSec: mergedSegments[0].startSec,
          endSec: mergedSegments[0].endSec,
        };
      }
      if (mergedPreviewSrc && playerDuration > 0) {
        return { videoPath: mergedPreviewSrc, startSec: 0, endSec: playerDuration };
      }
      return null;
    }

    if (sceneRange) {
      const startSec = draftTrimRange ? sceneRange.startSec + draftTrimRange.start : sceneRange.startSec;
      const endSec = draftTrimRange ? sceneRange.startSec + draftTrimRange.end : sceneRange.endSec;
      return endSec > startSec ? { videoPath: sceneRange.videoPath, startSec, endSec } : null;
    }

    const playWin = clipPlayWindow(sourceClipObj, playerDuration);
    const startSec = draftTrimRange ? draftTrimRange.start : playWin.start;
    const endSec = draftTrimRange ? draftTrimRange.end : playWin.end;
    const videoPath = sourceClipObj.clipPath || sourceClipObj.originalPath || sourceClipObj.src;
    if (
      !videoPath ||
      videoPath.startsWith("http://") ||
      videoPath.startsWith("https://") ||
      !(endSec > startSec)
    ) {
      return null;
    }
    return { videoPath, startSec, endSec };
  }, [
    hasSource,
    sourceClipObj,
    isSupportedAfterEffectsPage,
    sceneRange,
    mergedSegments,
    mergedPreviewSrc,
    playerDuration,
    draftTrimRange,
  ]);

  const handleFilmstripSeek = React.useCallback((absTime: number) => {
    setSeekRequest((prev) => ({ time: absTime, seq: (prev?.seq ?? 0) + 1 }));
    setPlayerTime(absTime);
  }, []);

  const handlePlayerTimeUpdate = React.useCallback(
    (time: number) => {
      setPlayerTime(time);
      props.onTimeUpdate?.(time);
    },
    [props.onTimeUpdate],
  );

  const handleSplitAt = React.useCallback(
    (relSplitSec: number, clipDuration: number) => {
      if (!sourceClipObj) return;
      const state = useAppStateStore.getState();
      const res = splitClipInList(state.clips, sourceClipObj.id, relSplitSec, clipDuration);
      if (!res) return;
      const epId = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
      syncEpisodeClips(epId, res.nextClips);
      state.setSelectedClips(new Set());
      state.setFocusedClip(res.left.src);
      state.setFocusedClipId(res.left.id);
      refreshClipThumbnailAsync(epId, res.right);
    },
    [sourceClipObj],
  );

  const handleTrimCommit = React.useCallback(
    (relIn: number, relOut: number, clipDuration: number, keepCutParts: boolean) => {
      if (!sourceClipObj) return;
      const state = useAppStateStore.getState();
      const res = trimClipInList(state.clips, sourceClipObj.id, relIn, relOut, clipDuration, keepCutParts);
      if (!res) return;
      const epId = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
      syncEpisodeClips(epId, res.nextClips);
      setDraftTrimRange(null);
      state.setSelectedClips(new Set([res.kept.id]));
      state.setFocusedClip(res.kept.src);
      state.setFocusedClipId(res.kept.id);
      refreshClipThumbnailAsync(epId, res.kept);
      for (const extra of res.created) {
        refreshClipThumbnailAsync(epId, extra);
      }
    },
    [sourceClipObj],
  );

  const handleResetTrim = React.useCallback(() => {
    if (!sourceClipObj) return;
    const state = useAppStateStore.getState();
    const res = resetTrimInList(state.clips, sourceClipObj.id);
    if (!res) return;
    const epId = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
    syncEpisodeClips(epId, res.nextClips);
    setDraftTrimRange(null);
    state.setFocusedClip(res.restored.src);
    state.setFocusedClipId(res.restored.id);
  }, [sourceClipObj]);

  const handleRestoreSplit = React.useCallback(() => {
    if (!sourceClipObj) return;
    const state = useAppStateStore.getState();
    const res = restoreSplitGroupInList(state.clips, sourceClipObj.id);
    if (!res) return;
    const epId = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
    syncEpisodeClips(epId, res.nextClips);
    setDraftTrimRange(null);
    state.setSelectedClips(new Set([res.restored.id]));
    state.setFocusedClip(res.restored.src);
    state.setFocusedClipId(res.restored.id);
  }, [sourceClipObj]);

  // a non-default preview language needs its audio track remuxed in
  const selectedMappedAudioStreamIndex =
    previewAudioStreamIndex !== null && previewAudioStreamIndex > 0 ? previewAudioStreamIndex : null;
  const [languageProxy, setLanguageProxy] = React.useState<{ key: string; path: string } | null>(null);
  const [proxyErrorKey, setProxyErrorKey] = React.useState<string | null>(null);

  const [decodeErrorSource, setDecodeErrorSource] = React.useState<string | null>(null);
  const isRemoteVideo = Boolean(
    previewVideoSrc?.startsWith("http://") || previewVideoSrc?.startsWith("https://")
  );
  const needsPreviewTranscode =
    !isRemoteVideo && (configuredTranscode || (previewVideoSrc !== null && decodeErrorSource === previewVideoSrc));

  // match the grid's quality settings to reuse its cached range preview
  React.useEffect(() => {
    if (webpPreviewMode || !sceneRange || !sceneRangeKey) return;
    let cancelled = false;
    invoke<string>("ensure_scene_range_preview", {
      videoPath: sceneRange.videoPath,
      startSec: sceneRange.startSec,
      endSec: sceneRange.endSec,
      previewHeight: transcodePreset.height,
      previewCrf: transcodePreset.crf,
      progressKey: sceneRangeKey,
    })
      .then((path) => {
        if (!cancelled && path) {
          setSceneRangeCut({ key: sceneRangeKey, path });
          setSceneRangeSeekFallbackKey((prev) => (prev === sceneRangeKey ? null : prev));
        }
      })
      .catch((err) => {
        console.warn("scene range preview failed", err);
        if (cancelled) return;
        // missing source files cannot be seeked directly; other failures fall back to seeking in the source
        if (String(err).startsWith("Video not found")) {
          setSceneRangeErrorKey(sceneRangeKey);
        } else {
          setSceneRangeSeekFallbackKey(sceneRangeKey);
        }
      });
    return () => { cancelled = true; };
    // scenerange is rebuilt every render; its key is what identifies it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneRangeKey, webpPreviewMode, transcodePreset]);

  const activeEncodeKey = mergedPreviewKey ?? sceneRangeKey ?? null;
  React.useEffect(() => {
    if (!activeEncodeKey) {
      setEncodeProgress(null);
      return;
    }
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen<{ key: string; percent: number; message: string }>("preview_encode_progress", (e) => {
      if (disposed || e.payload.key !== activeEncodeKey) return;
      setEncodeProgress(e.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [activeEncodeKey]);

  const previewProxyKey = previewVideoSrc && !sceneRange && !mergedSegments
    ? `${previewVideoSrc}|${selectedMappedAudioStreamIndex ?? "default"}|${needsPreviewTranscode}|${transcodePreset.height}|${transcodePreset.crf}`
    : null;
  const languageProxySrc = languageProxy?.key === previewProxyKey ? languageProxy?.path ?? null : null;
  const previewFailed = mergedPreviewFailed || sceneRangeFailed || (previewProxyKey !== null && proxyErrorKey === previewProxyKey);

  // build only the focused clip's proxy, keyed by source, audio and quality
  React.useEffect(() => {
    if (webpPreviewMode) return;
    if (sceneRange || mergedSegments) return;
    if (!previewVideoSrc || isRemoteVideo) return;
    if (selectedMappedAudioStreamIndex === null && !needsPreviewTranscode) return;
    let cancelled = false;
    invoke<string>("ensure_preview_proxy", {
      clipPath: previewVideoSrc,
      audioStreamIndex: selectedMappedAudioStreamIndex,
      transcodeVideo: needsPreviewTranscode,
      previewHeight: transcodePreset.height,
      previewCrf: transcodePreset.crf,
    })
      .then((path) => { if (!cancelled && path && previewProxyKey) setLanguageProxy({ key: previewProxyKey, path }); })
      .catch((err) => {
        console.warn("preview proxy failed", err);
        if (!cancelled) setProxyErrorKey(previewProxyKey);
      });
    return () => { cancelled = true; };
  }, [
    previewVideoSrc,
    selectedMappedAudioStreamIndex,
    webpPreviewMode,
    needsPreviewTranscode,
    transcodePreset,
    previewProxyKey,
  ]);

  // the raw clip renders black while a transcode is pending, so the player waits for the proxy
  const playableVideoSrc = mergedSegments
    ? mergedPreviewSrc
    : sceneRange
      ? (inSceneRangeSeekFallback ? sceneRange.videoPath : sceneRangeSrc)
      : needsPreviewTranscode
        ? languageProxySrc
        : (languageProxySrc ?? previewVideoSrc);

  // source-anchored time window for the focused scene (mirrors the grid's webp window)
  const sourcePath = sourceClipObj ? (sourceClipObj.originalPath || sourceClipObj.src) : null;
  const { start: sceneStart, end: sceneEnd } = clampWebpEnd(sourceClipObj?.startSec, sourceClipObj?.endSec);

  // generate the animated webp for the focused clip on demand (never play the original video)
  React.useEffect(() => {
    if (!webpPreviewMode) return;
    if (!focusedClipId || !sourcePath || previewImageSrc) return;
    let cancelled = false;
    invoke<{ path?: string }>("generate_scene_webp", {
      sceneId: focusedClipId,
      sourcePath,
      start: sceneStart,
      end: sceneEnd,
      fps: webpFpsForRange(sceneStart, sceneEnd),
      episodeCacheId: openedEpisodeId ?? null,
      customPath: generalSettings.episodesPath ?? null,
      kind: "animated",
    })
      .then((res) => {
        if (cancelled || !res?.path) return;
        useScenePreviewStore.getState().setAnimated(focusedClipId, res.path);
      })
      .catch((err) => {
        logScopedError("PreviewContainer.tsx:generate_clip_webp_preview", err, {
          level: "warn",
          context: { focusedClipId },
        });
      });
    return () => {
      cancelled = true;
    };
  }, [focusedClipId, sourcePath, previewImageSrc, sceneStart, sceneEnd, openedEpisodeId, generalSettings.episodesPath, webpPreviewMode]);

  React.useEffect(() => {
    if (showMergeNameModal) {
      requestAnimationFrame(() => {
        mergeNameInputRef.current?.focus();
        mergeNameInputRef.current?.select();
      });
    }
  }, [showMergeNameModal]);

  // one clip per source episode, capped
  const scenepackProbeKey = React.useMemo(() => {
    if (activePageForPreview !== "scenepacks") return "";
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const clip of clips) {
      if (!clip.clipPath) continue;
      const key = clip.episodeId ?? clip.clipPath;
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push(clip.clipPath);
      if (paths.length >= 8) break;
    }
    return paths.join("|");
  }, [activePageForPreview, clips]);

  React.useEffect(() => {
    const sources = importedVideoPath
      ? [importedVideoPath]
      : activePageForPreview === "home" && openedEpisode?.videoPath
        ? [openedEpisode.videoPath]
        : scenepackProbeKey.split("|").filter(Boolean);
    if (sources.length === 0) {
      setAudioStreams([]);
      return;
    }

    let cancelled = false;

    Promise.all(
      sources.map((videoPath) =>
        invoke<PreviewAudioStream[]>("get_audio_streams", { videoPath }).catch((err) => {
          logScopedError("PreviewContainer.tsx:get_audio_streams", err, {
            level: "warn",
            context: { videoPath },
          });
          return [];
        })
      )
    )
      .then((results) => {
        if (cancelled) return;
        // union by language, since track order varies per file; export resolves the language per clip
        const byLanguage = new Map<string, PreviewAudioStream>();
        for (const streams of results) {
          for (const stream of streams ?? []) {
            const key = stream.language || `#${stream.audioStreamIndex}`;
            if (!byLanguage.has(key)) byLanguage.set(key, stream);
          }
        }
        setAudioStreams([...byLanguage.values()]);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn("get_audio_streams failed", err);
        setAudioStreams([]);
      });

    return () => {
      cancelled = true;
    };
  }, [importedVideoPath, activePageForPreview, openedEpisode?.videoPath, scenepackProbeKey]);

  React.useEffect(() => {
    if (audioStreams.length === 0) {
      setPreviewAudioStreamIndex(null);
      return;
    }

    const current = audioStreams.find(
      (stream) => stream.audioStreamIndex === previewAudioStreamIndex
    );
    const chosen = current ?? audioStreams[0];
    setPreviewAudioStreamIndex(chosen.audioStreamIndex);
    setPreviewAudioLanguage(chosen.language || null);
  }, [
    audioStreams,
    previewAudioStreamIndex,
    setPreviewAudioStreamIndex,
    setPreviewAudioLanguage,
  ]);

  const onExportClick = () => {
    if (!hasSelectedClips) return;
    if (mergeClipsEnabled) {
      setShowMergeNameModal(true);
      return;
    }
    if (isMultiEpisodeExport || isOtherEpisodeOnlyExport) {
      void handleBatchExport(false);
      return;
    }
    handleExport(selectedClips, false);
  };

  const confirmMergeExport = () => {
    const value = (mergeNameInputRef.current?.value ?? "").trim();
    if (!value) return;
    setShowMergeNameModal(false);
    if (isMultiEpisodeExport || isOtherEpisodeOnlyExport) {
      void handleBatchExport(true, value);
    } else {
      handleExport(selectedClips, true, value);
    }
  };

  return (
    <main className="preview-container" >
      <div className="preview-windows-layout single" data-scout-tour="preview-panel" data-scenepacks-tour="preview-panel">
        {hasSource && (
          <div className="preview-window-wrapper source" key="source-wrapper">
            <div className="preview-window">
              {webpPreviewMode && previewImageSrc ? (
                <img
                  className="preview-webp"
                  src={`${convertFileSrc(previewImageSrc)}?v=${importToken}`}
                  draggable={false}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  style={{ width: "100%", height: "100%", objectFit: "contain" }}
                  alt=""
                />
              ) : !webpPreviewMode && playableVideoSrc && !previewFailed && props.active !== false ? (
                <VideoPlayer
                  key={`${playableVideoSrc}-${importToken}`}
                  src={mediaSrc(playableVideoSrc)}
                  volume={generalSettings.playbackVolume}
                  clipId={sourceClipObj?.id}
                  startTime={sceneStartTime}
                  endTime={sceneEndTime}
                  sourcePath={
                    mergedSegments
                      ? (mergedPreviewSrc ?? undefined)
                      : sceneRange
                        ? sceneRange.videoPath
                        : (sourceClipObj?.clipPath || sourcePath || undefined)
                  }
                  sourceTimeOffset={
                    sceneRange && !inSceneRangeSeekFallback ? sceneRange.startSec : 0
                  }
                  onTimeUpdate={handlePlayerTimeUpdate}
                  onDurationChange={setPlayerDuration}
                  seekRequest={seekRequest}
                  scrubbing={filmstripScrubbing}
                  poster={previewPoster}
                  onPrevClip={() => stepFocusedClip(-1)}
                  onNextClip={() => stepFocusedClip(1)}
                  hasPrevClip={hasPrevClip}
                  hasNextClip={hasNextClip}
                  onError={() => {
                    if (sceneRangeKey) {
                      if (inSceneRangeSeekFallback) setSceneRangeErrorKey(sceneRangeKey);
                      else setSceneRangeSeekFallbackKey(sceneRangeKey);
                    }
                    else if (languageProxySrc) setProxyErrorKey(previewProxyKey);
                    else if (previewVideoSrc) setDecodeErrorSource(previewVideoSrc);
                  }}
                />
              ) : (
                <div className="preview-window empty">
                  {previewFailed ? (
                    <p>{t("preview.sceneLoadFailed")}</p>
                  ) : (
                    <>
                      {previewPoster && (
                        <img className="preview-loading-poster" src={previewPoster} alt="" draggable={false} />
                      )}
                      {activeEncodeKey ? (
                        <div className="preview-encode-progress" role="status" aria-live="polite">
                          <div className="progress-bar preview-encode-bar">
                            <div
                              className="progress-fill"
                              style={{
                                width: `${Math.max(
                                  4,
                                  Math.min(100, encodeProgress?.key === activeEncodeKey ? encodeProgress.percent : 4)
                                )}%`,
                              }}
                            />
                          </div>
                          <span className="preview-encode-message">
                            {encodeProgress?.key === activeEncodeKey
                              ? encodeProgress.message
                              : mergedSegments
                                ? "Combining clips…"
                                : "Re-encoding clip…"}
                          </span>
                        </div>
                      ) : (
                        <LoadingSpinner label={t("preview.loading")} />
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            {!webpPreviewMode &&
              activePage === "home" &&
              sourceClipObj &&
              playableVideoSrc &&
              !previewFailed &&
              !isMergedClip(sourceClipObj) && (
                <ClipFilmstripBar
                  clip={sourceClipObj}
                  videoPath={playableVideoSrc}
                  windowStart={activeWindow.start}
                  windowEnd={activeWindow.end}
                  currentTime={playerTime}
                  onSeek={handleFilmstripSeek}
                  onDraftRangeChange={setDraftTrimRange}
                  onScrubbingChange={setFilmstripScrubbing}
                  onSplitAt={handleSplitAt}
                  onTrimCommit={handleTrimCommit}
                  onResetTrim={handleResetTrim}
                  onRestoreSplit={handleRestoreSplit}
                />
              )}
          </div>
        )}

        {!hasSource && (
          <div className="preview-window empty" key="empty-preview">
            <p className="preview-empty-title">{t("preview.noClip")}</p>
          </div>
        )}
      </div>
      <div className={`export-panel${davinciAvailable ? " has-davinci" : ""}`}>
        <div className="export-header">
          <FaFileExport className="header-icon" />
          <span className="export-title">{t("export.title")}</span>
          {isSupportedAfterEffectsPage && /Windows/i.test(navigator.userAgent) && (
            <SendToAfterEffects scene={afterEffectsScene} active={props.active !== false} />
          )}
        </div>

        <div className="export-settings-row">
          <div className="export-setting-group export-profile-group">
            <label className="export-label">
            </label>
            <div className="export-dir-row">
              <Dropdown
                className="export-profile-select"
                options={exportProfileOptions}
                value={activeExportProfile.id}
                onChange={setActiveExportProfileId}
                preferredDirection="down"
                showTriggerDescription={false}
              />
              <Tooltip content={t("export.editSettings")}>
                <button
                  className="buttons export-dir-browse"
                  onClick={() => openSettings("export")}
                  aria-label={t("export.editSettings")}
                >
                  <FaPencilAlt />
                </button>
              </Tooltip>
            </div>
          </div>
        </div>

        <div className="export-path-section">
          <label className="export-label">
          </label>
          <div className="export-dir-row">
            <input
              type="text"
              className="export-dir-input"
              placeholder={t("export.destinationPlaceholder")}
              value={exportDir || ""}
              onChange={(e) => setExportDir(e.target.value)}
            />
            <Tooltip content={t("export.browseFolder")}>
              <button
                className="buttons export-dir-browse"
                onClick={handlePickExportDir}
                aria-label={t("export.browseFolder")}
              >
                <FaFolderOpen />
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="export-options-row">
          <div className="export-dir-row">
            <div className="export-dir-item export-merge-option">
              <span className="merge-clips-label" aria-hidden="true">
                {t("export.mergeClips")}
              </span>
              <button
                type="button"
                className="export-merge-switch"
                role="switch"
                aria-label={t("export.mergeClips")}
                aria-checked={mergeClipsEnabled}
                onClick={() => setMergeClipsEnabled(!mergeClipsEnabled)}
              />
            </div>
            {!postPassesHidden && (
              <div className="export-dir-item export-post-passes-option">
                <Tooltip content={t("export.postPassesHint")}>
                  <span className="merge-clips-label" aria-hidden="true">
                    {t("export.postPasses")}
                  </span>
                </Tooltip>
                <button
                  type="button"
                  className="export-merge-switch"
                  role="switch"
                  aria-label={t("export.postPassesToggle")}
                  aria-checked={postExportPassesEnabled}
                  onClick={() => setPostExportPassesEnabled(!postExportPassesEnabled)}
                />
              </div>
            )}
            {davinciAvailable && (
              <div className="export-dir-item">
                <Tooltip
                  content={
                    davinciExportSelected
                      ? t("export.davinciOn")
                      : t("export.davinciOff")
                  }
                >
                  <button
                    type="button"
                    className={`davinci-export-toggle${davinciExportSelected ? " is-active" : ""}`}
                    aria-pressed={davinciExportSelected}
                    aria-label={t("export.davinciAria")}
                    onClick={() => setDavinciExportSelected(!davinciExportSelected)}
                  >
                    <SiDavinciresolve />
                  </button>
                </Tooltip>
              </div>
            )}
            <div className="export-dir-item export-language-option">
              <div className="audio-stream-field" aria-label={t("export.previewLanguageAria")}>
                <span className="audio-stream-label" aria-hidden="true">
                  {t("export.previewLanguage")}
                </span>

                <Dropdown
                  className="audio-stream-select"
                  options={audioStreamOptions}
                  value={previewAudioStreamIndex ?? (audioStreams[0]?.audioStreamIndex ?? 0)}
                  onChange={(index) => {
                    setPreviewAudioStreamIndex(index);
                    setPreviewAudioLanguage(
                      audioStreams.find((s) => s.audioStreamIndex === index)?.language || null
                    );
                  }}
                  preferredDirection="up"
                  // the closed picker shows the language; the title stays in the open list
                  showTriggerDescription={false}
                  disabled={audioStreamOptions.length === 0}
                />
              </div>
            </div>
          </div>
        </div>

        {/* wrapper span: with no selection the button is disabled and fires no
            pointer events, which is exactly when its hint matters most */}
        <Tooltip
          content={!hasSelectedClips ? t("export.selectAtLeastOne") : t("export.exportSelected")}
        >
          <span className="tooltip-anchor export-main-anchor">
            <button
              className="buttons export-main-button"
              disabled={!hasSelectedClips}
              onClick={onExportClick}
            >
              {isMultiEpisodeExport
                ? t("export.exportAll", {
                    clips: totalSelectedAcrossEpisodes,
                    episodes: selectedEpisodeCount,
                  })
                : t("export.exportNow")}
            </button>
          </span>
        </Tooltip>

        {davinciAvailable && (
          <ResolveTimelineBar
            hasSelectedClips={hasSelectedClips}
            selectedCount={selectedResolveCount}
          />
        )}
      </div>

      {showMergeNameModal && (
        <div
          className="episode-modal-overlay"
          onMouseDown={() => setShowMergeNameModal(false)}
        >
          <div
            className="episode-modal"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="episode-modal-title">{t("mergeModal.title")}</div>
            <input
              ref={mergeNameInputRef}
              className="episode-modal-input"
              placeholder={t("mergeModal.placeholder")}
              defaultValue={defaultMergedName}
              onKeyDown={(e) => {
                if (e.key === "Enter") confirmMergeExport();
              }}
            />
            <div className="episode-modal-actions">
              <button
                type="button"
                className="episode-modal-btn"
                onClick={() => setShowMergeNameModal(false)}
              >
                {t("common:cancel")}
              </button>
              <button
                type="button"
                className="episode-modal-btn primary"
                onClick={confirmMergeExport}
              >
                {t("mergeModal.export")}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
