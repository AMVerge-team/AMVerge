import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { t } from "../i18n";
import { showNotice } from "../features/notice/notice";
import { ClipItem } from "../types/domain";
import { runPostExportPasses, type PassTarget } from "../features/export/runPostExportPasses";
import {
  anyPassEnabled,
  PASS_SUFFIX,
  POST_EXPORT_PASS_KINDS,
  type PostExportPassKind,
  type PostExportPasses,
} from "../features/export/postPasses";
import { pickPassTargets, type PassClipPicks } from "../features/export/passTargets";
import { clipExportSpecs, needsReencodeProfile, separateExportNumbers, singleClipBaseName } from "../features/export/clipSpecs";
import { flattenLeafClips, isMergedClip } from "../features/clips/mergeClips";
import { deliverExportedFiles } from "../features/export/deliverExports";
import { claimProcess } from "../features/processes/singleProcess";
import { remuxAudioModeForSource, remuxContainerForSource, type ExportSourceStreams } from "../features/export/remuxPolicy";
import type { ExportAudioMode } from "../features/export/profileTypes";
import {
  buildExportOptionsPayload,
  errorMessage,
  findActiveProfile,
  pathSeparatorFor,
  resolveExportFormat,
  sanitizeExportBaseName,
  type ExportOptionsPayload,
} from "../features/export/exportOptions";
import { useAppStateStore, useAppPersistedStore } from "../stores/appStore";
import { useEpisodePanelMetadataStore, useEpisodePanelRuntimeStore } from "../stores/episodeStore";
import { useUIStateStore } from "../stores/UIStore";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { truncateFileName } from "../utils/episodeUtils";
import { formatUserError, logScopedError } from "../utils/errorHandling";

const ERROR_MESSAGE_TIMEOUT_MS = 8000;
// what export_clips rejects with after an abort (rust export.rs)
const EXPORT_CANCELED = "Export canceled.";

/** the clip id behind each export spec, in order: the cli returns one file per spec, in spec order */
function specOwners(clips: ClipItem[]): string[] {
  return clips.flatMap((c) => clipExportSpecs(c).map(() => c.id));
}

type Params = {
  onRPCUpdate?: (data: any) => void;
};

/** checks both global merge and any unified in-grid merged clips when global merge is off */
export function selectionNeedsReencodeProfile(
  clips: ClipItem[],
  options: { workflow: string; codec: string } | null | undefined,
  mergeEnabled: boolean
): boolean {
  if (mergeEnabled) {
    return needsReencodeProfile(clips.flatMap(flattenLeafClips), options, true);
  }
  return clips.some((c) => isMergedClip(c) && needsReencodeProfile(flattenLeafClips(c), options, true));
}

function clearExportedSelection(
  openedEpisodeAtStart: string | null,
  pageAtStart: ReturnType<typeof useUIStateStore.getState>["activePage"]
): void {
  if (openedEpisodeAtStart) {
    // clears selectedClipsByEpisode and only clears selectedClips if still on Home with that episode open
    useAppStateStore.getState().clearEpisodeSelection(openedEpisodeAtStart);
    return;
  }
  if (useUIStateStore.getState().activePage === pageAtStart) {
    useAppStateStore.getState().setSelectedClips(new Set());
  }
}

export function useExport({ onRPCUpdate }: Params) {
  const setLoading = useAppStateStore((s) => s.setLoading);
  const setActiveOperation = useAppStateStore((s) => s.setActiveOperation);

  const rpcFinished = useCallback(() => {
    const showMiniIcons = useGeneralSettingsStore.getState().rpcShowMiniIcons;
    onRPCUpdate?.({
      type: "update",
      details: "Export Finished!",
      state: "Success",
      large_image: "amverge_logo",
      small_image: showMiniIcons ? "check_icon_new" : undefined,
      small_text: showMiniIcons ? "Done" : undefined,
    });
  }, [onRPCUpdate]);

  const reportFailure = useCallback(
    (err: unknown, logLabel: string, notifyRPC: boolean, videoPath?: string) => {
      const message = errorMessage(err);
      // a stop the user asked for (✕, or the job conflict prompt) is not a failure to report
      if (message === EXPORT_CANCELED) {
        console.info("Export canceled by the user");
        return;
      }
      logScopedError("useExport.ts:reportFailure", err, {
        reportCategory: "export_error",
        videoPath,
        context: { logLabel },
      });
      const userMessage = formatUserError(
        "Export could not complete",
        err,
        "Check Console for details, or verify source file access and output folder permissions."
      );
      useAppStateStore.getState().setProgressMsg(t("jobs:export.failedMsg", { message }));
      // the terminal closes in the caller's finally, so every failure gets a notice that stays
      void showNotice(t("jobs:export.failedTitle"), userMessage);
      if (notifyRPC) {
        const showMiniIcons = useGeneralSettingsStore.getState().rpcShowMiniIcons;
        onRPCUpdate?.({
          type: "update",
          details: "Export Failed",
          state: message.slice(0, 120),
          large_image: "amverge_logo",
          small_image: showMiniIcons ? "edit_icon_new" : undefined,
          small_text: showMiniIcons ? "Error" : undefined,
        });
      }
      setTimeout(() => {
        useAppStateStore.getState().setProgressMsg("");
      }, ERROR_MESSAGE_TIMEOUT_MS);
    },
    [onRPCUpdate]
  );

  // profile-derived values every export path needs
  const exportContext = useCallback(() => {
    const { exportProfiles, activeExportProfileId } = useGeneralSettingsStore.getState();
    const activeProfile = findActiveProfile(exportProfiles, activeExportProfileId);
    return {
      exportOptions: buildExportOptionsPayload(exportProfiles, activeExportProfileId),
      format: resolveExportFormat(activeProfile),
    };
  }, []);

  const exportContextForClips = useCallback(async (clips: ClipItem[]) => {
    const context = exportContext();
    const options = context.exportOptions;
    if (!options || options.workflow !== "video_remux") return context;

    const sourcePath = clips.flatMap(clipExportSpecs)[0]?.input;
    if (!sourcePath) return context;
    let source: ExportSourceStreams = { videoCodec: null, audioCodecs: [] };
    try {
      source = await invoke<ExportSourceStreams>("probe_export_source_streams", { videoPath: sourcePath });
    } catch (error) {
      // falls back to mp4; the cli's preflight explains anything it can't copy
      console.warn("Could not inspect remux source streams", error);
    }
    const container = remuxContainerForSource(sourcePath, source.videoCodec);
    return {
      format: container,
      exportOptions: {
        ...options,
        audioMode: remuxAudioModeForSource(options.audioMode as ExportAudioMode, container, source.audioCodecs),
      },
    };
  }, [exportContext]);

  const runExportClips = useCallback(
    (
      clips: unknown[],
      savePath: string,
      mergeEnabled: boolean,
      exportOptions?: ExportOptionsPayload,
      audioTrackOverride?: number | null
    ) => {
      const { previewAudioStreamIndex, previewAudioLanguage } = useGeneralSettingsStore.getState();
      return invoke<string[]>("export_clips", {
        clips,
        savePath,
        mergeEnabled,
        exportOptions,
        audioTrack: audioTrackOverride !== undefined ? audioTrackOverride : previewAudioStreamIndex,
        audioLanguage: previewAudioLanguage,
      });
    },
    []
  );

  // never overwrite: an existing merged file bumps the name to "name (1)", "name (2)", 
  const mergeBaseName = (selected: ClipItem[], dir: string, format: string, mergeFileName?: string) => {
    const stem = (selected[0]?.originalName || "episode").replace(/\.[^./\\]+$/, "");
    return invoke<string>("unique_export_base_name", {
      dir,
      base: sanitizeExportBaseName(mergeFileName || `${stem}_merged`),
      extension: format,
      suffixes: Object.values(PASS_SUFFIX),
    });
  };

  /** merge with a pass on only some clips */
  const exportMergedWithPasses = useCallback(
    async (
      selected: ClipItem[],
      dir: string,
      mergeFileName: string | undefined,
      passes: PostExportPasses,
      picks: PassClipPicks,
      openedEpisodeAtStart: string | null,
      pageAtStart: ReturnType<typeof useUIStateStore.getState>["activePage"]
    ) => {
      const sep = pathSeparatorFor(dir);
      let stagingDir: string | null = null;
      let mergedFiles: string[] = [];

      // one loading span across phases, or the terminal remounts and loses its log
      useAppStateStore.setState({ exportMerges: true });
      setActiveOperation("export");
      setLoading(true);

      try {
        const { exportOptions, format } = await exportContextForClips(selected);
        const baseName = await mergeBaseName(selected, dir, format, mergeFileName);
        const finalSavePath = `${dir}${sep}${baseName}.${format}`;

        // partial pass sources are staged elsewhere, so the picked folder only receives merged results
        stagingDir = await invoke<string>("create_export_staging_dir");
        const stagingSep = pathSeparatorFor(stagingDir);

        // both go through the cli's merge, which keeps the profile's codec and fits mixed sizes with black bars
        mergedFiles = await runExportClips(selected.flatMap(clipExportSpecs), finalSavePath, true, exportOptions);
        if (mergedFiles.length === 0) throw new Error(t("jobs:export.noFiles"));

        const covers = (kind: PostExportPassKind) => picks[kind].size === selected.length;
        const targets: PassTarget[] = [];
        // a pass covering every clip just uses the full merge
        if (POST_EXPORT_PASS_KINDS.some(covers)) {
          targets.push({ path: mergedFiles[0], depth: covers("depth"), upscale: covers("upscale") });
        }
        for (const kind of POST_EXPORT_PASS_KINDS) {
          if (picks[kind].size === 0 || covers(kind)) continue;
          const [source] = await runExportClips(
            selected.filter((clip) => picks[kind].has(clip.id)).flatMap(clipExportSpecs),
            `${stagingDir}${stagingSep}${baseName}_${kind}.${format}`,
            true,
            exportOptions
          );
          targets.push({
            path: source,
            depth: kind === "depth",
            upscale: kind === "upscale",
            outputStem: `${dir}${sep}${baseName}`,
          });
        }

        // the staging folder goes in the finally below, so passes run here, inside the export's loading span
        await runPostExportPasses(targets, passes);

        await deliverExportedFiles(mergedFiles);
        if (openedEpisodeAtStart) {
          useEpisodePanelMetadataStore.getState().markEpisodeExported(openedEpisodeAtStart);
        }
        clearExportedSelection(openedEpisodeAtStart, pageAtStart);
        rpcFinished();
      } catch (err) {
        const videoPath = selected[0]?.originalPath || selected[0]?.src;
        reportFailure(err, "Export failed:", true, videoPath);
      } finally {
        setLoading(false);
        setActiveOperation(null);
        // the staging folder always goes; merged outputs went straight to the user's folder
        if (stagingDir) {
          try {
            await invoke("delete_export_staging_dir", { dir: stagingDir });
          } catch (err) {
            console.warn("Failed to remove export staging folder:", err);
          }
        }
      }
    },
    [exportContextForClips, runExportClips, rpcFinished, reportFailure, setActiveOperation, setLoading]
  );

  const handleExport = useCallback(
    async (selectedClips: Set<string>, mergeEnabled: boolean, mergeFileName?: string) => {
      if (selectedClips.size === 0) return;
      const selected = useAppStateStore
        .getState()
        .clips.filter((c: ClipItem) => selectedClips.has(c.id));
      if (selected.length === 0) return;

      if (selectionNeedsReencodeProfile(selected, exportContext().exportOptions, mergeEnabled)) {
        await showNotice(t("jobs:export.mixedCutsTitle"), t("jobs:export.mixedCutsMsg"));
        return;
      }

      const persisted = useAppPersistedStore.getState();
      let dir = persisted.exportDir;
      if (!dir) {
        const picked = await open({ directory: true, multiple: false });
        if (!picked) return;
        dir = picked as string;
        persisted.setExportDir(dir);
      }

      const { postExportPasses, postExportPassesEnabled } = useGeneralSettingsStore.getState();
      // when post-export is toggled on, ask which clips get depth/upscale and their model options
      const selection = await pickPassTargets(
        selected,
        postExportPasses,
        postExportPassesEnabled,
        mergeEnabled
      );
      if (!selection) return;
      const { picks, passes: passesSnapshot } = selection;

      const pageAtStart = useUIStateStore.getState().activePage;
      const openedEpisodeAtStart =
        pageAtStart === "home"
          ? useEpisodePanelRuntimeStore.getState().openedEpisodeId
          : null;

      // one long job at a time: asks to stop whatever runs, or keeps it and drops this export
      if (!(await claimProcess("export"))) return;

      // a direct merge only fits when each pass (if any) covers every clip
      const partialPass = POST_EXPORT_PASS_KINDS.some(
        (kind) => picks[kind].size > 0 && picks[kind].size < selected.length
      );
      if (mergeEnabled && partialPass) {
        await exportMergedWithPasses(selected, dir, mergeFileName, passesSnapshot, picks, openedEpisodeAtStart, pageAtStart);
        return;
      }

      // fed to the passes once the export loader closes; empty on failure so no passes run
      let producedFiles: string[] = [];
      let producedOwners: string[] | null = null;

      try {
        useAppStateStore.setState({ exportMerges: mergeEnabled });
        setActiveOperation("export");
        setLoading(true);
        const sep = pathSeparatorFor(dir);
        const { exportOptions, format } = await exportContextForClips(selected);
        let clipArray = selected.flatMap(clipExportSpecs);

        let savePath: string;
        if (mergeEnabled) {
          savePath = `${dir}${sep}${await mergeBaseName(selected, dir, format, mergeFileName)}.${format}`;
          producedFiles = await runExportClips(clipArray, savePath, true, exportOptions);
        } else if (selected.some(isMergedClip)) {
          // each unified in-grid clip always exports as one merged file even when global merge is off
          const normalClips = selected.filter((c) => !isMergedClip(c));
          const mergedClips = selected.filter(isMergedClip);
          const allProduced: string[] = [];
          const allOwners: string[] = [];
          for (const mc of mergedClips) {
            const mSpecs = clipExportSpecs(mc);
            const mBase = await mergeBaseName([mc], dir, format);
            const mSavePath = `${dir}${sep}${mBase}.${format}`;
            const out = await runExportClips(mSpecs, mSavePath, true, exportOptions);
            allProduced.push(...out);
            allOwners.push(...out.map(() => mc.id));
          }
          if (normalClips.length > 0) {
            const firstFile = (normalClips[0]?.src || "").split(/[/\\]/).pop() || `episode_0000.${format}`;
            const defaultBase = firstFile.replace(/\.[^/.]+$/, "").replace(/_\d{4}$/, "");
            const numbers = separateExportNumbers(normalClips);
            const nSpecs = normalClips.flatMap(clipExportSpecs).map((spec, i) => ({ ...spec, scene_index: numbers[i] }));
            const tails = numbers.map((n) => `_${String(n).padStart(4, "0")}`);
            const base = await invoke<string>("unique_export_base_name", {
              dir,
              base: sanitizeExportBaseName(defaultBase),
              extension: format,
              suffixes: tails.flatMap((tail) => [tail, ...Object.values(PASS_SUFFIX).map((pass) => `${tail}${pass}`)]),
            });
            const nSavePath = `${dir}${sep}${base}_####.${format}`;
            const out = await runExportClips(nSpecs, nSavePath, false, exportOptions);
            allProduced.push(...out);
            allOwners.push(...specOwners(normalClips));
          }
          producedFiles = allProduced;
          producedOwners = allOwners;
        } else {
          const firstFile = (selected[0]?.src || "").split(/[/\\]/).pop() || `episode_0000.${format}`;
          const defaultBase = firstFile.replace(/\.[^/.]+$/, "").replace(/_\d{4}$/, "");
          const numbers = separateExportNumbers(selected);
          clipArray = clipArray.map((spec, i) => ({ ...spec, scene_index: numbers[i] }));
          // never overwrite: any of these files (or their pass outputs) existing bumps the name to "name (1)", ...
          const tails = numbers.map((n) => `_${String(n).padStart(4, "0")}`);
          const base = await invoke<string>("unique_export_base_name", {
            dir,
            base: sanitizeExportBaseName(defaultBase),
            extension: format,
            suffixes: tails.flatMap((tail) => [tail, ...Object.values(PASS_SUFFIX).map((pass) => `${tail}${pass}`)]),
          });
          savePath = `${dir}${sep}${base}_####.${format}`;
          producedFiles = await runExportClips(clipArray, savePath, false, exportOptions);
        }
        await deliverExportedFiles(producedFiles);
        if (openedEpisodeAtStart) {
          useEpisodePanelMetadataStore.getState().markEpisodeExported(openedEpisodeAtStart);
        }
        clearExportedSelection(openedEpisodeAtStart, pageAtStart);
        rpcFinished();
      } catch (err) {
        const videoPath = selected[0]?.originalPath || selected[0]?.src;
        reportFailure(err, "Export failed:", true, videoPath);
      } finally {
        setLoading(false);
        setActiveOperation(null);
      }

      // the export loader is closed now, and the passes modal drives itself
      if (producedFiles.length > 0 && anyPassEnabled(passesSnapshot)) {
        const owners = mergeEnabled ? [] : (producedOwners ?? specOwners(selected));
        const targets: PassTarget[] = producedFiles.map((path, i) =>
          mergeEnabled
            ? { path, depth: picks.depth.size > 0, upscale: picks.upscale.size > 0 }
            : {
                path,
                depth: picks.depth.has(owners[i] ?? ""),
                upscale: picks.upscale.has(owners[i] ?? ""),
              }
        );
        void runPostExportPasses(targets, passesSnapshot);
      }
    },
    [
      exportContext,
      exportMergedWithPasses,
      exportContextForClips,
      runExportClips,
      rpcFinished,
      reportFailure,
      setActiveOperation,
      setLoading,
    ]
  );

  const handlePickExportDir = useCallback(async () => {
    // opens where the last export went, which tools' exports update too
    const persisted = useAppPersistedStore.getState();
    const dir = await open({ directory: true, multiple: false, defaultPath: persisted.exportDir ?? undefined });
    if (dir) persisted.setExportDir(dir as string);
  }, []);

  const handleDownloadSingleClip = useCallback(
    async (clip: ClipItem) => {
      let started = false;
      try {
        const srcs = clipExportSpecs(clip);
        const { exportOptions, format } = await exportContextForClips([clip]);
        if (selectionNeedsReencodeProfile([clip], exportOptions, srcs.length > 1)) {
          await showNotice(t("jobs:export.mixedCutsTitle"), t("jobs:export.mixedCutsMsg"));
          return;
        }
        const fileName = singleClipBaseName(clip);
        const savePath = await save({
          defaultPath: `${fileName}.${format}`,
          filters: [{ name: t("jobs:dialog.videoFilter"), extensions: [format] }],
        });
        if (!savePath) return;

        if (!(await claimProcess("export"))) return;

        started = true;
        useAppStateStore.setState({ exportMerges: srcs.length > 1 });
        setActiveOperation("export");
        setLoading(true);

        const exportedFiles = await runExportClips(srcs, savePath, srcs.length > 1, exportOptions);
        await deliverExportedFiles(exportedFiles);
      } catch (err) {
        const videoPath = clip.originalPath || clip.src;
        reportFailure(err, "Single clip download failed:", false, videoPath);
      } finally {
        if (started) {
          setLoading(false);
          setActiveOperation(null);
        }
      }
    },
    [exportContextForClips, runExportClips, reportFailure, setActiveOperation, setLoading]
  );

  const handleBatchExport = useCallback(
    async (mergeEnabled: boolean, mergeFileName?: string) => {
      const { selectedClipsByEpisode } = useAppStateStore.getState();
      const { episodes, openedEpisodeId } = useEpisodePanelRuntimeStore.getState();

      const batchItems: { episode: (typeof episodes)[number]; clips: ClipItem[] }[] = [];
      for (const episode of episodes) {
        const ids = selectedClipsByEpisode[episode.id];
        if (!ids || ids.length === 0) continue;
        const idSet = new Set(ids);
        const validClips = episode.clips.filter((c) => idSet.has(c.id));
        if (validClips.length > 0) {
          batchItems.push({ episode, clips: validClips });
        }
      }
      if (batchItems.length === 0) return;

      // single opened episode delegates to the standard path
      if (batchItems.length === 1 && batchItems[0].episode.id === openedEpisodeId) {
        await handleExport(new Set(batchItems[0].clips.map((c) => c.id)), mergeEnabled, mergeFileName);
        return;
      }

      // preflight: validate re-encode profile requirement across all episodes up front
      const baseOptions = exportContext().exportOptions;
      for (const item of batchItems) {
        if (selectionNeedsReencodeProfile(item.clips, baseOptions, mergeEnabled)) {
          await showNotice(t("jobs:export.mixedCutsTitle"), t("jobs:export.mixedCutsMsg"));
          return;
        }
      }

      const persisted = useAppPersistedStore.getState();
      let dir = persisted.exportDir;
      if (!dir) {
        const picked = await open({ directory: true, multiple: false });
        if (!picked) return;
        dir = picked as string;
        persisted.setExportDir(dir);
      }

      const { postExportPasses: passesSnapshot, postExportPassesEnabled } = useGeneralSettingsStore.getState();
      const runPasses = postExportPassesEnabled && anyPassEnabled(passesSnapshot);

      if (!(await claimProcess("export"))) return;

      const sep = pathSeparatorFor(dir);
      const usedFolderNames = new Set<string>();
      const allProducedFiles: string[] = [];
      const allPassTargets: PassTarget[] = [];
      let batchInterrupted = false;

      const uniqueFolderName = (displayName: string) => {
        const base = sanitizeExportBaseName(displayName);
        let candidate = base;
        let suffix = 2;
        while (usedFolderNames.has(candidate.toLowerCase())) {
          candidate = `${base} (${suffix++})`;
        }
        usedFolderNames.add(candidate.toLowerCase());
        return candidate;
      };

      try {
        useAppStateStore.setState({
          exportMerges: mergeEnabled,
          batchTotal: batchItems.length,
          batchDone: 0,
          batchCurrentFile: null,
          progress: 0,
        });
        setActiveOperation("export");
        setLoading(true);

        for (let i = 0; i < batchItems.length; i++) {
          const { episode, clips: epClips } = batchItems[i];
          useAppStateStore.setState({
            batchDone: i,
            batchCurrentFile: truncateFileName(episode.displayName),
            progress: 0,
          });

          const epDir = `${dir}${sep}${uniqueFolderName(episode.displayName)}`;
          const { exportOptions, format } = await exportContextForClips(epClips);
          // only the opened episode matches previewAudioStreamIndex; others resolve by audioLanguage
          const audioTrackOverride = episode.id === openedEpisodeId ? undefined : null;

          let epProduced: string[] = [];
          try {
            if (mergeEnabled) {
              const requestedBase = mergeFileName?.trim()
                ? sanitizeExportBaseName(
                    mergeFileName.replace(/\{episode\}/gi, episode.displayName)
                  )
                : sanitizeExportBaseName(episode.displayName);
              const base = await mergeBaseName(
                epClips,
                epDir,
                format,
                requestedBase
              );
              const savePath = `${epDir}${sep}${base}.${format}`;
              epProduced = await runExportClips(
                epClips.flatMap(clipExportSpecs),
                savePath,
                true,
                exportOptions,
                audioTrackOverride
              );
            } else if (epClips.some(isMergedClip)) {
              const normalClips = epClips.filter((c) => !isMergedClip(c));
              const mergedClips = epClips.filter(isMergedClip);
              const produced: string[] = [];
              for (const mc of mergedClips) {
                const mSpecs = clipExportSpecs(mc);
                const mBase = await mergeBaseName([mc], epDir, format);
                const mSavePath = `${epDir}${sep}${mBase}.${format}`;
                const out = await runExportClips(mSpecs, mSavePath, true, exportOptions, audioTrackOverride);
                produced.push(...out);
              }
              if (normalClips.length > 0) {
                const firstFile = (normalClips[0]?.src || "").split(/[/\\]/).pop() || `episode_0000.${format}`;
                const defaultBase = firstFile.replace(/\.[^/.]+$/, "").replace(/_\d{4}$/, "");
                const numbers = separateExportNumbers(normalClips);
                const nSpecs = normalClips
                  .flatMap(clipExportSpecs)
                  .map((spec, idx) => ({ ...spec, scene_index: numbers[idx] }));
                const tails = numbers.map((n) => `_${String(n).padStart(4, "0")}`);
                const base = await invoke<string>("unique_export_base_name", {
                  dir: epDir,
                  base: sanitizeExportBaseName(defaultBase),
                  extension: format,
                  suffixes: tails.flatMap((tail) => [
                    tail,
                    ...Object.values(PASS_SUFFIX).map((pass) => `${tail}${pass}`),
                  ]),
                });
                const nSavePath = `${epDir}${sep}${base}_####.${format}`;
                const out = await runExportClips(nSpecs, nSavePath, false, exportOptions, audioTrackOverride);
                produced.push(...out);
              }
              epProduced = produced;
            } else {
              const firstFile = (epClips[0]?.src || "").split(/[/\\]/).pop() || `episode_0000.${format}`;
              const defaultBase = firstFile.replace(/\.[^/.]+$/, "").replace(/_\d{4}$/, "");
              const numbers = separateExportNumbers(epClips);
              const clipArray = epClips
                .flatMap(clipExportSpecs)
                .map((spec, idx) => ({ ...spec, scene_index: numbers[idx] }));
              const tails = numbers.map((n) => `_${String(n).padStart(4, "0")}`);
              const base = await invoke<string>("unique_export_base_name", {
                dir: epDir,
                base: sanitizeExportBaseName(defaultBase),
                extension: format,
                suffixes: tails.flatMap((tail) => [
                  tail,
                  ...Object.values(PASS_SUFFIX).map((pass) => `${tail}${pass}`),
                ]),
              });
              const savePath = `${epDir}${sep}${base}_####.${format}`;
              epProduced = await runExportClips(clipArray, savePath, false, exportOptions, audioTrackOverride);
            }
          } catch (err) {
            batchInterrupted = true;
            if (errorMessage(err) === EXPORT_CANCELED) {
              console.info("Batch export canceled by the user");
              break;
            }
            const videoPath = epClips[0]?.originalPath || epClips[0]?.src;
            reportFailure(err, "Batch export failed:", true, videoPath);
            break;
          }

          allProducedFiles.push(...epProduced);
          if (runPasses) {
            for (const path of epProduced) {
              allPassTargets.push({
                path,
                depth: passesSnapshot.depth.enabled,
                upscale: passesSnapshot.upscale.enabled,
              });
            }
          }
          useEpisodePanelMetadataStore.getState().markEpisodeExported(episode.id);
          useAppStateStore.getState().clearEpisodeSelection(episode.id);
          useAppStateStore.setState({
            batchDone: i + 1,
            progress: i + 1 < batchItems.length ? 0 : 100,
          });
        }

        if (!batchInterrupted && allProducedFiles.length > 0) {
          try {
            await deliverExportedFiles(allProducedFiles);
            rpcFinished();
          } catch (err) {
            reportFailure(err, "Batch export delivery failed:", true, allProducedFiles[0]);
          }
        }
      } finally {
        setLoading(false);
        setActiveOperation(null);
        useAppStateStore.setState({
          batchTotal: 0,
          batchDone: 0,
          batchCurrentFile: null,
        });
      }

      if (!batchInterrupted && runPasses && allPassTargets.length > 0) {
        void runPostExportPasses(allPassTargets, passesSnapshot);
      }
    },
    [
      handleExport,
      exportContext,
      exportContextForClips,
      runExportClips,
      reportFailure,
      rpcFinished,
      setActiveOperation,
      setLoading,
    ]
  );

  return { handleExport, handleBatchExport, handlePickExportDir, handleDownloadSingleClip };
}
