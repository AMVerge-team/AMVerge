import { useCallback, startTransition } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { t } from "../i18n";
import { showNotice } from "../features/notice/notice";
import { ClipItem, EpisodeEntry } from "../types/domain";
import { fileNameFromPath, truncateFileName } from "../utils/episodeUtils";
import { buildEpisodeCacheId, logImportError } from "../features/import/manifest";
import {
  DETECT_CANCELED,
  discardEpisodeCache,
  hasLanded,
  runImportPipeline as runEpisodeImport,
} from "../features/import/importPipeline";
import { dropFromReencodeQueue, queueReencode } from "../features/import/reencodeQueue";
import {
  decideSourceMove,
  PLAIN_IMPORT_CANCELED,
  plainClipItems,
  plainEpisodeEntry,
  plainEpisodeName,
  type PlainClip,
} from "../features/import/plainImport";
import { askPlainSource } from "../features/import/plainImportPrompts";
import { claimProcess } from "../features/processes/singleProcess";
import { useAiDepsStore } from "../stores/aiDepsStore";
import { useAppStateStore } from "../stores/appStore";
import { useEpisodePanelMetadataStore, useEpisodePanelRuntimeStore } from "../stores/episodeStore";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { ensureScoutVideosLoaded, markVideoRedetected } from "../features/sceneScout/clipSync";
import { VIDEO_EXTENSIONS } from "../utils/videoExtensions";


type Params = {
  abortedRef: React.RefObject<boolean>;
};

// preserves any clip_ready/thumbnail_ready patches that landed once reencode started before import resolved
function mergeLiveClipPatches(snapshot: ClipItem[], liveClips?: ClipItem[]): ClipItem[] {
  if (!liveClips || liveClips.length === 0) return snapshot;
  const byId = new Map(liveClips.map((c) => [c.id, c]));
  return snapshot.map((clip) => {
    const live = byId.get(clip.id);
    if (!live) return clip;
    return {
      ...clip,
      clipPath: clip.clipPath ?? live.clipPath,
      clipMode: clip.clipMode ?? live.clipMode,
      thumbnailReady: clip.thumbnailReady || live.thumbnailReady,
    };
  });
}

// shared across all useImportExport mount sites so a stale aborted run never clears a newer import's loader
let activeImportGen = 0;

function isDetectCanceled(err: unknown, aborted: boolean): boolean {
  if (aborted) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg === DETECT_CANCELED;
}

export function useImportPipeline({ abortedRef }: Params) {
  const setLoading = useAppStateStore((s) => s.setLoading);
  const setActiveOperation = useAppStateStore((s) => s.setActiveOperation);
  const setBgImportProgress = useAppStateStore((s) => s.setBgImportProgress);
  const setImportToken = useAppStateStore((s) => s.setImportToken);
  const setBatchTotal = useAppStateStore((s) => s.setBatchTotal);
  const setBatchDone = useAppStateStore((s) => s.setBatchDone);
  const setBatchCurrentFile = useAppStateStore((s) => s.setBatchCurrentFile);

  // a batch streams every episode but only the first one takes the view
  const runImportPipeline = useCallback(
    (file: string, episodeId: string, focusGrid = true) => {
      const { importMethod, sceneDetectionMethod } = useGeneralSettingsStore.getState();
      const { selectedFolderId } = useEpisodePanelRuntimeStore.getState();
      return runEpisodeImport(file, episodeId, {
        focusGrid,
        folderId: selectedFolderId,
        importMethod,
        detection: sceneDetectionMethod,
        // the ✕ during the handoff stops everything, so nothing is queued after it
        onUncut: () => {
          if (!abortedRef.current) queueReencode(episodeId);
        },
      });
    },
    [abortedRef]
  );

  // no detection: every video (folders searched) lands as one clip each in a single library entry
  const handlePlainImport = useCallback(
    async (inputs: string[]) => {
      if (inputs.length === 0) return;
      let videos: string[];
      let move: boolean | null;
      try {
        videos = await invoke<string[]>("list_plain_import_videos", { paths: inputs });
        if (videos.length === 0) {
          await showNotice(t("jobs:plainImport.noVideosTitle"), t("jobs:plainImport.noVideosMsg"));
          return;
        }
        move = await decideSourceMove(videos);
      } catch (err) {
        logImportError("plain.prepare", err, { inputs: inputs.length });
        return;
      }
      if (move === null) return;
      // asked last, so a running job is only questioned once there is something to start
      if (!(await claimProcess("import"))) return;

      const name = plainEpisodeName(videos);
      const episodeId = buildEpisodeCacheId(name);
      const gen = ++activeImportGen;
      abortedRef.current = false;
      console.info("[import] start", { mode: "plain", videos: videos.length, move });

      try {
        const app = useAppStateStore.getState();
        const { episodesPath } = useGeneralSettingsStore.getState();
        app.setProgress(0);
        app.setProgressMsg(t("jobs:import.starting"));
        useAppStateStore.setState({
          activeDetectionMethod: "none",
          activeImportMethod: null,
          batchCurrentFile: truncateFileName(name),
        });
        setActiveOperation("import");
        setLoading(true);
        app.setSelectedClips(new Set());
        app.setFocusedClip(null);
        app.setFocusedClipId(null);
        app.setVideoIsHEVC(null);
        setImportToken(Date.now().toString());

        const imported = await invoke<PlainClip[]>("import_plain_videos", {
          episodeCacheId: episodeId,
          paths: videos,
          moveToStorage: move,
          customPath: episodesPath,
        });
        const epStore = useEpisodePanelRuntimeStore.getState();
        const clips = plainClipItems(episodeId, imported);
        const entry = plainEpisodeEntry(episodeId, name, epStore.selectedFolderId, clips);

        epStore.setEpisodes((prev) => [entry, ...prev.filter((ep) => ep.id !== episodeId)]);
        epStore.setSelectedEpisodeId(episodeId);
        epStore.setOpenedEpisodeId(episodeId);
        useAppStateStore.getState().setImportedVideoPath(entry.videoPath);
        useAppStateStore.setState({ clips });
        console.info("[import] plain import completed", { episodeId, clips: clips.length });
      } catch (err) {
        if (activeImportGen !== gen) return;
        const message = err instanceof Error ? err.message : String(err);
        if (message !== PLAIN_IMPORT_CANCELED) {
          logImportError("plain.import_plain_videos", err, { episodeId, videos: videos.length });
          void showNotice(t("jobs:plainImport.failedTitle"), message);
        }
      } finally {
        if (activeImportGen === gen) {
          useAppStateStore.setState({
            activeDetectionMethod: null,
            activeImportMethod: null,
            batchCurrentFile: null,
          });
          setLoading(false);
          setActiveOperation(null);
        }
        console.info("[import] finished", { mode: "plain", episodeId, importGeneration: gen });
      }
    },
    [abortedRef, setActiveOperation, setLoading, setImportToken]
  );

  const handleImport = useCallback(
    async (file: string | null) => {
      if (!file) return;
      if (useGeneralSettingsStore.getState().sceneDetectionMethod === "none") {
        await handlePlainImport([file]);
        return;
      }
      // one long job at a time: asks to stop whatever runs, or keeps it and drops this import
      if (!(await claimProcess("import"))) return;

      const episodeId = buildEpisodeCacheId(file);
      const gen = ++activeImportGen;
      abortedRef.current = false;
      const { episodesPath, sceneDetectionMethod, importMethod } = useGeneralSettingsStore.getState();
      console.info("[import] start", {
        mode: "single",
        file,
        episodePath: episodesPath,
      });

      try {
        const app = useAppStateStore.getState();
        app.setProgress(0);
        app.setProgressMsg(t("jobs:import.starting"));
        useAppStateStore.setState({
          activeDetectionMethod: sceneDetectionMethod,
          activeImportMethod: importMethod,
          batchCurrentFile: truncateFileName(fileNameFromPath(file)),
        });
        setActiveOperation("import");
        setLoading(true);
        app.setSelectedClips(new Set());
        app.setFocusedClip(null);
        app.setFocusedClipId(null);
        app.setImportedVideoPath(file);
        app.setVideoIsHEVC(null);
        setImportToken(Date.now().toString());

        const { episodeEntry, sceneCount } = await runImportPipeline(file, episodeId);

        // replace, not duplicate, the entry the streaming listener may have added
        const epStore = useEpisodePanelRuntimeStore.getState();
        let finalClips = episodeEntry.clips;
        epStore.setEpisodes((prev) => {
          const live = prev.find((ep) => ep.id === episodeId);
          finalClips = mergeLiveClipPatches(episodeEntry.clips, live?.clips);
          return [
            { ...episodeEntry, clips: finalClips },
            ...prev.filter((ep) => ep.id !== episodeId),
          ];
        });
        epStore.setSelectedEpisodeId(episodeId);
        epStore.setOpenedEpisodeId(episodeId);
        useAppStateStore.setState({ clips: finalClips });

        console.info("[import] detect_scenes completed", {
          mode: "single",
          episodeId,
          clips: episodeEntry.clips.length,
          scenes: sceneCount,
        });
      } catch (err) {
        if (activeImportGen !== gen) return;
        if (isDetectCanceled(err, abortedRef.current)) {
          console.info("[import] single import canceled by user", { episodeId });
        } else {
          logImportError("single.detect_scenes", err, {
            file,
            episodeId,
            episodePath: episodesPath,
            importGeneration: gen,
          });
        }
        useAppStateStore.setState({ bgProgress: null });
      } finally {
        if (activeImportGen === gen) {
          useAppStateStore.setState({
            activeDetectionMethod: null,
            activeImportMethod: null,
            batchCurrentFile: null,
          });
          setLoading(false);
          setActiveOperation(null);
        }
        console.info("[import] finished", { mode: "single", file, episodeId, importGeneration: gen });
      }
    },
    [abortedRef, runImportPipeline, handlePlainImport, setActiveOperation, setLoading, setImportToken]
  );

  const handleBatchImport = useCallback(
    async (files: string[]) => {
      if (files.length === 0) return;
      if (useGeneralSettingsStore.getState().sceneDetectionMethod === "none") {
        await handlePlainImport(files);
        return;
      }
      if (!(await claimProcess("import"))) return;

      const gen = ++activeImportGen;
      abortedRef.current = false;
      const completedEpisodes: EpisodeEntry[] = [];
      const { episodesPath, sceneDetectionMethod, importMethod } = useGeneralSettingsStore.getState();
      console.info("[import] start", {
        mode: "batch",
        files: files.length,
        episodePath: episodesPath,
      });

      try {
        const app = useAppStateStore.getState();
        app.setProgress(0);
        app.setProgressMsg(t("jobs:import.starting"));
        useAppStateStore.setState({
          activeDetectionMethod: sceneDetectionMethod,
          activeImportMethod: importMethod,
        });
        setActiveOperation("import");
        // batch shows the minimizable full loader; bgimportprogress lets closing the card abort the rest
        setLoading(true);
        app.setSelectedClips(new Set());
        app.setFocusedClip(null);
        app.setFocusedClipId(null);
        app.setVideoIsHEVC(null);
        useAppStateStore.setState({ bgProgress: null });
        setBgImportProgress({ done: 0, total: files.length });
        setImportToken(Date.now().toString());
        setBatchTotal(files.length);
        setBatchDone(0);
        setBatchCurrentFile("");

        for (let i = 0; i < files.length; i++) {
          if (abortedRef.current) break;
          if (activeImportGen !== gen) return;

          const file = files[i];
          const episodeId = buildEpisodeCacheId(file);
          const fileName = fileNameFromPath(file);
          setBatchDone(i);
          setBatchCurrentFile(truncateFileName(fileName));
          useAppStateStore.getState().setProgress(0);
          useAppStateStore.getState().setProgressMsg(t("jobs:import.starting"));
          // only clear bgProgress before Episode 0 finishes; later episodes must not wipe Episode 0's Phase-2 bar
          if (completedEpisodes.length === 0) {
            useAppStateStore.setState({ bgProgress: null });
          }
          console.info("[import] batch file begin", {
            index: i + 1,
            total: files.length,
            file,
            episodeId,
          });

          try {
            // each episode appears when its preview phase completes; only the first takes the grid
            const { episodeEntry, sceneCount } = await runImportPipeline(
              file,
              episodeId,
              completedEpisodes.length === 0
            );
            console.info("[import] manifest verified", {
              mode: "batch",
              episodeId,
              scenes: sceneCount,
            });

            if (abortedRef.current || activeImportGen !== gen) {
              if (!hasLanded(episodeId)) discardEpisodeCache(episodeId);
              break;
            }

            const epStore = useEpisodePanelRuntimeStore.getState();
            completedEpisodes.push(episodeEntry);
            // replaces the entry the streaming listener inserted, preserving live clip patches
            epStore.setEpisodes((prev) => {
              const live = prev.find((ep) => ep.id === episodeEntry.id);
              const mergedClips = mergeLiveClipPatches(episodeEntry.clips, live?.clips);
              return [
                { ...episodeEntry, clips: mergedClips },
                ...prev.filter((ep) => ep.id !== episodeEntry.id),
              ];
            });
            setBgImportProgress({ done: i + 1, total: files.length });

            // the first finished episode opens and the loader minimizes; later ones only fill the sidebar
            if (completedEpisodes.length === 1) {
              epStore.setSelectedEpisodeId(episodeEntry.id);
              epStore.setOpenedEpisodeId(episodeEntry.id);
              useAppStateStore.getState().setImportedVideoPath(episodeEntry.videoPath);
              setImportToken(Date.now().toString());
              startTransition(() => {
                const latest = useEpisodePanelRuntimeStore.getState().episodes.find((ep) => ep.id === episodeEntry.id);
                useAppStateStore.getState().setClips(latest?.clips ?? episodeEntry.clips);
              });
              setLoading(false);
            }

            console.info("[import] batch file success", {
              index: i + 1,
              total: files.length,
              episodeId,
              clips: episodeEntry.clips.length,
            });
          } catch (err) {
            if (!(abortedRef.current && hasLanded(episodeId))) discardEpisodeCache(episodeId);
            if (isDetectCanceled(err, abortedRef.current)) break;
            logImportError("batch.detect_scenes", err, {
              index: i + 1,
              total: files.length,
              file,
              fileName,
              episodeId,
              episodePath: episodesPath,
            });
            setBgImportProgress({ done: i + 1, total: files.length });
          }
        }
      } finally {
        if (activeImportGen === gen) {
          useAppStateStore.setState({
            activeDetectionMethod: null,
            activeImportMethod: null,
          });
          setLoading(false);
          setActiveOperation(null);
          setBgImportProgress(null);
          useAppStateStore.setState({ bgProgress: null });
          setBatchTotal(0);
          setBatchDone(0);
          setBatchCurrentFile(null);
        }
        console.info("[import] finished", {
          mode: "batch",
          requested: files.length,
          completed: completedEpisodes.length,
          importGeneration: gen,
        });
      }
    },
    [abortedRef, setBgImportProgress, runImportPipeline, handlePlainImport, setActiveOperation, setLoading, setImportToken, setBatchTotal, setBatchDone, setBatchCurrentFile]
  );

  // the picker comes first: a running job is only questioned once there is something to start
  const onImportClick = useCallback(async () => {
    try {
      // no detection also takes folders, which a file picker cannot offer alongside files
      if (useGeneralSettingsStore.getState().sceneDetectionMethod === "none") {
        const kind = await askPlainSource();
        if (!kind) return;
        const picked =
          kind === "folder"
            ? await open({ directory: true, multiple: true })
            : await open({
                multiple: true,
                filters: [{ name: t("jobs:dialog.videoFilter"), extensions: VIDEO_EXTENSIONS }],
              });
        if (!picked) return;
        await handlePlainImport(Array.isArray(picked) ? picked : [picked]);
        return;
      }
      const files = await open({
        multiple: true,
        filters: [{ name: t("jobs:dialog.videoFilter"), extensions: VIDEO_EXTENSIONS }],
      });
      if (!files) {
        console.info("[import] picker canceled");
        return;
      }

      const fileList = Array.isArray(files) ? files : [files];
      if (fileList.length === 0) {
        console.warn("[import] picker returned no files");
        return;
      }

      if (fileList.length === 1) await handleImport(fileList[0]);
      else await handleBatchImport(fileList);
    } catch (err) {
      logImportError("picker.open", err);
    }
  }, [handleImport, handleBatchImport, handlePlainImport]);

  const handleRedetectEpisode = useCallback(
    async (episodeId: string, targetMethod: "keyframe_detection" | "transnetv2_gpu") => {
      const episode = useEpisodePanelRuntimeStore
        .getState()
        .episodes.find((ep) => ep.id === episodeId);
      if (!episode || !episode.videoPath) return;

      const exists = await invoke<boolean>("path_exists", { path: episode.videoPath }).catch(() => false);
      if (!exists) {
        await showNotice(
          t("library:episodePanel.menu.redetectMissingSourceTitle"),
          t("library:episodePanel.menu.redetectMissingSourceMsg", { name: episode.displayName })
        );
        return;
      }

      if (targetMethod === "transnetv2_gpu") {
        if (!(await useAiDepsStore.getState().ensurePack("ml"))) return;
        if (!useGeneralSettingsStore.getState().aiSceneDetectionEnabled) {
          useGeneralSettingsStore.setState({ aiSceneDetectionEnabled: true });
        }
      }

      if (!(await claimProcess("import"))) return;

      await dropFromReencodeQueue(episodeId);

      const newEpisodeId = buildEpisodeCacheId(episode.videoPath);
      const gen = ++activeImportGen;
      let redetectedEntry: EpisodeEntry | null = null;
      abortedRef.current = false;
      const { episodesPath, importMethod } = useGeneralSettingsStore.getState();
      console.info("[import] start", {
        mode: "redetect",
        episodeId,
        newEpisodeId,
        targetMethod,
        file: episode.videoPath,
        episodePath: episodesPath,
      });

      try {
        const redetectImportMethod = episode.importMethod ?? importMethod;
        const app = useAppStateStore.getState();
        app.setProgress(0);
        app.setProgressMsg(t("jobs:import.starting"));
        useAppStateStore.setState({
          activeDetectionMethod: targetMethod,
          activeImportMethod: redetectImportMethod,
          batchCurrentFile: truncateFileName(fileNameFromPath(episode.videoPath)),
        });
        setActiveOperation("import");
        setLoading(true);
        app.setSelectedClips(new Set());
        app.setFocusedClip(null);
        app.setFocusedClipId(null);
        app.setImportedVideoPath(episode.videoPath);
        app.setVideoIsHEVC(null);
        setImportToken(Date.now().toString());

        const { episodeEntry, sceneCount } = await runEpisodeImport(episode.videoPath, newEpisodeId, {
          focusGrid: true,
          folderId: episode.folderId,
          importMethod: redetectImportMethod,
          detection: targetMethod,
          displayName: episode.displayName,
          replaceEpisodeId: episodeId,
          onUncut: () => {
            if (!abortedRef.current) queueReencode(newEpisodeId);
          },
        });

        const mergedEntry: EpisodeEntry = {
          ...episodeEntry,
          displayName: episode.displayName,
          folderId: episode.folderId,
          skipRanges: episode.skipRanges,
        };
        redetectedEntry = mergedEntry;

        const epStore = useEpisodePanelRuntimeStore.getState();
        let finalClips = mergedEntry.clips;
        epStore.setEpisodes((prev) => {
          const live = prev.find((ep) => ep.id === newEpisodeId);
          finalClips = mergeLiveClipPatches(mergedEntry.clips, live?.clips);
          const entryWithLiveClips: EpisodeEntry = { ...mergedEntry, clips: finalClips };
          const oldIdx = prev.findIndex((ep) => ep.id === episodeId);
          if (oldIdx !== -1) {
            const next = prev.filter((ep) => ep.id !== newEpisodeId);
            const replaceIdx = next.findIndex((ep) => ep.id === episodeId);
            if (replaceIdx !== -1) {
              next[replaceIdx] = entryWithLiveClips;
              return next;
            }
          }
          const newIdx = prev.findIndex((ep) => ep.id === newEpisodeId);
          if (newIdx !== -1) {
            const next = [...prev];
            next[newIdx] = entryWithLiveClips;
            return next;
          }
          return [entryWithLiveClips, ...prev];
        });

        epStore.setSelectedEpisodeId(newEpisodeId);
        epStore.setOpenedEpisodeId(newEpisodeId);
        useAppStateStore.getState().clearEpisodeSelection(episodeId);
        useEpisodePanelMetadataStore.getState().clearEpisodeExported(episodeId);
        useEpisodePanelMetadataStore.getState().setLastOpenedEpisodeId(newEpisodeId);
        useAppStateStore.setState({ clips: finalClips });

        console.info("[import] redetect completed", {
          episodeId,
          newEpisodeId,
          targetMethod,
          clips: mergedEntry.clips.length,
          scenes: sceneCount,
        });

        // delete the previous episode's cache folder to free disk space
        for (let attempt = 1; attempt <= 4; attempt++) {
          try {
            await invoke("delete_episode_cache", {
              episodeCacheId: episodeId,
              customPath: useGeneralSettingsStore.getState().episodesPath,
            });
            break;
          } catch (err) {
            if (attempt < 4) {
              await new Promise((resolve) => setTimeout(resolve, 400));
              continue;
            }
            console.error("[episode] failed to delete previous cache folder after redetect", {
              episodeId,
              err,
            });
          }
        }
      } catch (err) {
        if (!hasLanded(newEpisodeId)) discardEpisodeCache(newEpisodeId);
        if (activeImportGen !== gen) return;
        if (isDetectCanceled(err, abortedRef.current)) {
          console.info("[import] redetect canceled by user", { episodeId, newEpisodeId });
        } else {
          logImportError("redetect.detect_scenes", err, {
            file: episode.videoPath,
            episodeId,
            newEpisodeId,
            targetMethod,
            episodePath: episodesPath,
            importGeneration: gen,
          });
        }
        useAppStateStore.setState({ bgProgress: null });
      } finally {
        if (activeImportGen === gen) {
          useAppStateStore.setState({
            activeDetectionMethod: null,
            activeImportMethod: null,
            batchCurrentFile: null,
          });
          setLoading(false);
          setActiveOperation(null);
        }
        console.info("[import] finished", {
          mode: "redetect",
          episodeId,
          newEpisodeId,
          importGeneration: gen,
        });
      }

      if (redetectedEntry && !abortedRef.current && activeImportGen === gen) {
        markVideoRedetected(episode.videoPath, targetMethod);
        void ensureScoutVideosLoaded();
      }
    },
    [
      abortedRef,
      setActiveOperation,
      setLoading,
      setImportToken,
    ]
  );

  return { onImportClick, handleImport, handleBatchImport, handlePlainImport, handleRedetectEpisode };
}
