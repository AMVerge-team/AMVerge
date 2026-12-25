import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { showNotice } from "../features/notice/notice";
import { useAppStateStore } from "../stores/appStore";
import { formatUserError, logScopedError } from "./errorHandling";

type ProgressPayload = {
  percent: number;
  message: string;
};

/**
 * Opens a Save dialog for MP3/WAV and runs either direct FFmpeg audio extraction
 * or AI voiceline isolation (`amverge vocals extract`), revealing the saved file on success.
 */
export async function exportAudioDialog(
  sourcePath: string,
  startSec?: number,
  endSec?: number,
  isolateVocals = false,
  defaultBaseName?: string
): Promise<string | null> {
  const baseName =
    defaultBaseName ||
    (sourcePath.split(/[\\/]/).pop() || "audio").replace(/\.[^./\\]+$/, "");
  const suffix = isolateVocals ? "_vocals" : "";
  const defaultPath = `${baseName}${suffix}.mp3`;

  const savePath = await save({
    defaultPath,
    filters: [
      { name: "MP3 Audio (320 kbps)", extensions: ["mp3"] },
      { name: "WAV Audio (Lossless)", extensions: ["wav"] },
    ],
  });

  if (!savePath) return null;

  const format = savePath.toLowerCase().endsWith(".wav") ? "wav" : "mp3";
  const appState = useAppStateStore.getState();
  const prevLoading = appState.loading;
  const setLoading = appState.setLoading;
  const setProgressMsg = appState.setProgressMsg;
  const setProgress = appState.setProgress;
  const setActiveOperation = appState.setActiveOperation;
  const setBatchCurrentFile = appState.setBatchCurrentFile;

  const sourceFileName = (sourcePath.split(/[\\/]/).pop() || sourcePath).trim();
  let unlisten: (() => void) | null = null;
  if (isolateVocals) {
    setActiveOperation("vocals");
    setBatchCurrentFile(sourceFileName);
  }
  setLoading(true);
  if (isolateVocals) {
    setProgress(5);
    setProgressMsg("Isolating voicelines (AI)...");
    unlisten = await listen<ProgressPayload>("vocals_progress", (event) => {
      setProgress(Math.max(5, event.payload.percent));
      setProgressMsg(event.payload.message || "Isolating voicelines (AI)...");
    });
  } else {
    setProgress(25);
    setProgressMsg(`Exporting ${format.toUpperCase()} audio...`);
  }

  try {
    const command = isolateVocals ? "export_vocals_clip" : "export_audio_clip";
    const outputPath = await invoke<string>(command, {
      sourcePath,
      startSec: startSec ?? null,
      endSec: endSec ?? null,
      outputPath: savePath,
      format,
    });

    setProgress(100);
    setProgressMsg(
      isolateVocals ? "Voicelines exported!" : `${format.toUpperCase()} audio exported!`
    );
    window.setTimeout(() => {
      if (!useAppStateStore.getState().loading) {
        useAppStateStore.getState().setProgressMsg("");
      }
    }, 3000);

    try {
      await invoke("reveal_in_file_manager", { filePath: outputPath });
    } catch {
      // ignore if file manager reveal is unavailable
    }

    return outputPath;
  } catch (err) {
    const scope = isolateVocals
      ? "exportAudio.ts:export_vocals_clip"
      : "exportAudio.ts:export_audio_clip";
    logScopedError(scope, err, {
      reportCategory: isolateVocals ? "vocals_export_error" : "audio_export_error",
      videoPath: sourcePath,
      context: { format, savePath },
    });
    setProgressMsg("");
    void showNotice(
      isolateVocals ? "Voiceline Isolation Failed" : "Audio Export Failed",
      formatUserError(
        isolateVocals ? "Could not isolate voicelines" : `Could not export ${format.toUpperCase()} audio`,
        err,
        "Verify the source video has an audio track and the destination folder is writable."
      )
    );
    return null;
  } finally {
    if (isolateVocals) {
      setActiveOperation(null);
      setBatchCurrentFile("");
    }
    if (!prevLoading) {
      setLoading(false);
    }
    if (unlisten) {
      unlisten();
    }
  }
}
