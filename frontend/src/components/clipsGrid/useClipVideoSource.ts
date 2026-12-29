import { RefObject, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ClipItem } from "../../types/domain";
import { LazyClipProps } from "./types.ts";
import { usePreviewTranscode } from "../../features/preview/usePreviewTranscode.ts";
import { queueGridVideoPreview } from "./gridVideoPreviewQueue.ts";
import { buildMergeSegments, isMergedClip } from "../../features/clips/mergeClips.ts";

type Params = {
  clip: ClipItem;
  index: number;
  isVideoMode: boolean;
  isVisible: boolean;
  isHovered: boolean;
  gridPreview: boolean;
  staggerReady: boolean;
  showVideo: boolean;
  importToken: unknown;
  needsDecodeProxy: boolean;
  audioPlaybackHover: boolean;
  previewAudioStreamIndex: number | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  requestProxySequential: LazyClipProps["requestProxySequential"];
  reportProxyDemand: LazyClipProps["reportProxyDemand"];
  /** set for a tile that points into a full source video instead of a cut clip */
  rangeStart?: number;
  rangeEnd?: number;
};

function restartPlayback(videoRef: RefObject<HTMLVideoElement | null>) {
  setTimeout(() => {
    const v = videoRef.current;
    if (!v) return;
    v.load();
    v.play().catch(() => {});
  }, 0);
}

// which file the <video> plays: the source, an hevc or audio-mapped proxy, or a merged-clip concat
export function useClipVideoSource({
  clip,
  index,
  isVideoMode,
  isVisible,
  isHovered,
  gridPreview,
  staggerReady,
  showVideo,
  importToken,
  needsDecodeProxy,
  audioPlaybackHover,
  previewAudioStreamIndex,
  videoRef,
  requestProxySequential,
  reportProxyDemand,
  rangeStart,
  rangeEnd,
}: Params) {
  const originalPath = clip.src;
  const [effectiveSrc, setEffectiveSrc] = useState(clip.src);
  const [videoProxy, setVideoProxy] = useState<{ key: string; path: string } | null>(null);
  const [rangeProxy, setRangeProxy] = useState<{ key: string; path: string } | null>(null);
  const [rangeFailedKey, setRangeFailedKey] = useState<string | null>(null);
  // the source file itself is gone, so there is nothing to fall back to either
  const [sourceMissingKey, setSourceMissingKey] = useState<string | null>(null);

  // refs, not state, so a second request in the same tick sees the guard
  const proxyInFlightRef = useRef(false);
  const mergedInFlightRef = useRef(false);
  const mergedFetchedKeyRef = useRef<string | null>(null);

  const { needed: configuredTranscode, preset: transcodePreset } = usePreviewTranscode();
  const isRemoteClip = Boolean(clip.clipPath?.startsWith("http://") || clip.clipPath?.startsWith("https://"));
  const needsPreviewTranscode = !isRemoteClip && configuredTranscode;

  const selectedMappedAudioStreamIndex =
    previewAudioStreamIndex !== null && previewAudioStreamIndex > 0 ? previewAudioStreamIndex : null;

  // excludes ishovered so hovering does not rebuild the proxy
  const proxyAudioStreamIndex =
    selectedMappedAudioStreamIndex !== null && audioPlaybackHover ? selectedMappedAudioStreamIndex : null;
  const wantsPlayback = isHovered || staggerReady;

  // the exact proxy this tile wants, so a quality or language change rebuilds it
  const targetVideoPath = clip.clipPath ?? clip.src;
  const videoProxyKey =
    isVideoMode && targetVideoPath
      ? `${targetVideoPath}::${proxyAudioStreamIndex ?? "na"}::${
          needsPreviewTranscode ? `x264_${transcodePreset.height}p${transcodePreset.crf}` : "copy"
        }`
      : null;
  const videoProxySrc = videoProxy && videoProxy.key === videoProxyKey ? videoProxy.path : null;

  const clipIsMerged = isMergedClip(clip);
  const mergedSegments = clipIsMerged ? buildMergeSegments(clip) : null;
  const mergedRangeKey = mergedSegments
    ? `merged:${mergedSegments.map((s) => `${s.path}@${s.startSec ?? ""}..${s.endSec ?? ""}`).join("|")}::audio:${previewAudioStreamIndex ?? "default"}::${transcodePreset.height}p${transcodePreset.crf}`
    : null;
  const [mergedRangeProxy, setMergedRangeProxy] = useState<{ key: string; path: string } | null>(null);
  const mergedRangeProxySrc =
    mergedRangeProxy && mergedRangeProxy.key === mergedRangeKey ? mergedRangeProxy.path : null;

  // a short x264 cut of just the scene, so a tile never decodes the whole source episode
  const rangeKey =
    !clipIsMerged && isVideoMode && !clip.clipPath && clip.src && rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart
      ? `${clip.src}::${rangeStart}::${rangeEnd}::${transcodePreset.height}p${transcodePreset.crf}`
      : null;
  const rangeProxySrc = mergedRangeProxySrc ?? (rangeProxy && rangeProxy.key === rangeKey ? rangeProxy.path : null);
  const rangeFailed = rangeKey !== null && rangeFailedKey === rangeKey;
  const sourceMissing = rangeKey !== null && sourceMissingKey === rangeKey;

  const mergedSrcsKey = clip.mergedSrcs
    ? `${clip.mergedSrcs.join("|")}::audio:${previewAudioStreamIndex ?? "default"}`
    : null;

  const ensurePreviewProxyPath = useCallback(
    async (clipPath: string, priority: boolean, transcodeVideo: boolean): Promise<string> => {
      if (selectedMappedAudioStreamIndex === null) {
        return gridPreview
          ? requestProxySequential(clipPath, priority)
          : invoke<string>("ensure_preview_proxy", {
              clipPath,
              transcodeVideo,
              previewHeight: transcodePreset.height,
              previewCrf: transcodePreset.crf,
            });
      }

      return invoke<string>("ensure_preview_proxy", {
        clipPath,
        transcodeVideo,
        audioStreamIndex: selectedMappedAudioStreamIndex,
        previewHeight: transcodePreset.height,
        previewCrf: transcodePreset.crf,
      });
    },
    [gridPreview, requestProxySequential, selectedMappedAudioStreamIndex, transcodePreset]
  );

  // reset when the clip, import, or audio stream changes
  useEffect(() => {
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.muted = true;
      try {
        v.currentTime = 0;
      } catch {}
    }
    proxyInFlightRef.current = false;
    mergedInFlightRef.current = false;
    mergedFetchedKeyRef.current = null;
    setEffectiveSrc(clip.src);
    setVideoProxy(null);
  }, [clip.src, importToken, previewAudioStreamIndex]);

  // demand registration for the shared hevc proxy queue
  useEffect(() => {
    const clear = () => reportProxyDemand(originalPath, null);
    if (isVideoMode || !gridPreview) {
      clear();
      return;
    }

    // gated on decodability, not the transcode preference, or webp mode would queue encodes it never plays
    const wantsProxyNow = needsDecodeProxy && isVisible && effectiveSrc === originalPath;
    if (wantsProxyNow) {
      reportProxyDemand(originalPath, { order: index, priority: isHovered });
    } else {
      clear();
    }

    // withdrawn on unmount, or the queue keeps entries for tiles scrolled away
    return clear;
  }, [
    gridPreview,
    isVideoMode,
    needsDecodeProxy,
    isVisible,
    effectiveSrc,
    originalPath,
    index,
    isHovered,
    reportProxyDemand,
  ]);

  // video mode proxies the cut clip once, covering both an undecodable codec and a non-default language
  useEffect(() => {
    const clipPath = clip.clipPath;
    if (!isVideoMode || !clipPath || !videoProxyKey || isRemoteClip) return;
    if (videoProxySrc) return;

    const wantsAudioMapped = proxyAudioStreamIndex !== null && isHovered;
    if (!needsPreviewTranscode && !wantsAudioMapped) return;
    // mirrors shouldmountvideo; keying off visibility queued an encode per tile and froze the app
    if (!wantsPlayback) return;

    return queueGridVideoPreview(
      `clip:${videoProxyKey}`,
      (cacheOnly) => invoke<string>("ensure_preview_proxy", {
        clipPath,
        cacheOnly,
        audioStreamIndex: proxyAudioStreamIndex,
        transcodeVideo: needsPreviewTranscode,
        previewHeight: transcodePreset.height,
        previewCrf: transcodePreset.crf,
      }),
      {
        order: index,
        hovered: isHovered,
        onReady: (path) => { if (path) setVideoProxy({ key: videoProxyKey, path }); },
        onError: (err) => console.warn("video preview proxy failed", err),
      },
    );
  }, [
    isVideoMode,
    clip.clipPath,
    videoProxyKey,
    videoProxySrc,
    proxyAudioStreamIndex,
    needsPreviewTranscode,
    transcodePreset,
    isHovered,
    wantsPlayback,
    index,
  ]);

  // same gate as the cut-clip proxy above: hover, or this tile's turn in preview-all
  useEffect(() => {
    if (!rangeKey || rangeProxySrc || rangeFailed) return;
    if (!wantsPlayback) return;

    return queueGridVideoPreview(
      `range:${rangeKey}`,
      (cacheOnly) => invoke<string>("ensure_scene_range_preview", {
        videoPath: clip.src,
        cacheOnly,
        startSec: rangeStart,
        endSec: rangeEnd,
        previewHeight: transcodePreset.height,
        previewCrf: transcodePreset.crf,
      }),
      {
        order: index,
        hovered: isHovered,
        onReady: (path) => { if (path) setRangeProxy({ key: rangeKey, path }); },
        onError: (err) => {
          console.warn("scene range preview failed", err);
          setRangeFailedKey(rangeKey);
          if (String(err).startsWith("Video not found")) setSourceMissingKey(rangeKey);
        },
      },
    );
  }, [rangeKey, rangeProxySrc, rangeFailed, clip.src, rangeStart, rangeEnd, transcodePreset, isHovered, wantsPlayback, index]);

  // webp mode proxies the source video instead
  useEffect(() => {
    if (isVideoMode) return;

    const needsAudioMappedProxy =
      selectedMappedAudioStreamIndex !== null && isHovered && audioPlaybackHover;
    if (!needsPreviewTranscode && !needsAudioMappedProxy) return;
    if (!isVisible || !showVideo || !originalPath) return;

    void (async () => {
      try {
        if (proxyInFlightRef.current) return;
        if (effectiveSrc !== originalPath) return;

        proxyInFlightRef.current = true;
        const proxyPath = await ensurePreviewProxyPath(originalPath, isHovered, needsPreviewTranscode);
        if (proxyPath) {
          setEffectiveSrc(proxyPath);
          restartPlayback(videoRef);
        }
      } catch (err) {
        console.warn("ensure_preview_proxy failed", err);
      } finally {
        proxyInFlightRef.current = false;
      }
    })();
  }, [
    isVideoMode,
    needsPreviewTranscode,
    selectedMappedAudioStreamIndex,
    audioPlaybackHover,
    isVisible,
    isHovered,
    showVideo,
    effectiveSrc,
    originalPath,
    ensurePreviewProxyPath,
  ]);

  // unified in-grid merged clip preview (range-aware, cached in 1 GB LRU preview cache)
  useEffect(() => {
    if (!mergedRangeKey || !mergedSegments || mergedRangeProxySrc) return;
    if (!wantsPlayback) return;

    return queueGridVideoPreview(
      mergedRangeKey,
      () =>
        invoke<string>("ensure_merged_range_preview", {
          segments: mergedSegments,
          audioStreamIndex: previewAudioStreamIndex ?? undefined,
          previewHeight: transcodePreset.height,
          previewCrf: transcodePreset.crf,
        }),
      {
        order: index,
        hovered: isHovered,
        onReady: (path) => {
          if (path) {
            setMergedRangeProxy({ key: mergedRangeKey, path });
            setEffectiveSrc(path);
          }
        },
        onError: (err) => console.warn("ensure_merged_range_preview failed", err),
      },
    );
  }, [
    mergedRangeKey,
    mergedRangeProxySrc,
    wantsPlayback,
    index,
    isHovered,
    previewAudioStreamIndex,
    transcodePreset,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  // stream-copy concat preview for legacy merged clips (hevc is covered by the proxy above)
  useEffect(() => {
    if (clipIsMerged) return;
    if (!mergedSrcsKey || !clip.mergedSrcs) return;
    if (needsDecodeProxy || !isVisible) return;
    if (mergedFetchedKeyRef.current === mergedSrcsKey || mergedInFlightRef.current) return;

    mergedFetchedKeyRef.current = mergedSrcsKey;
    mergedInFlightRef.current = true;

    invoke<string>("ensure_merged_preview", {
      srcs: clip.mergedSrcs,
      audioStreamIndex: previewAudioStreamIndex ?? undefined,
    })
      .then((path) => {
        if (path) setEffectiveSrc(path);
      })
      .catch((err) => {
        console.warn("ensure_merged_preview failed", err);
        mergedFetchedKeyRef.current = null;
      })
      .finally(() => {
        mergedInFlightRef.current = false;
      });
  }, [mergedSrcsKey, needsDecodeProxy, isVisible, clip.mergedSrcs, previewAudioStreamIndex]);

  // stable, since the stall-check effect lists it as a dependency and would otherwise rerun every render
  const restart = useCallback(() => restartPlayback(videoRef), [videoRef]);

  return {
    originalPath,
    effectiveSrc,
    setEffectiveSrc,
    videoProxySrc,
    rangeProxySrc,
    rangeFailed,
    sourceMissing,
    needsPreviewTranscode,
    proxyInFlightRef,
    ensurePreviewProxyPath,
    restartPlayback: restart,
  };
}
