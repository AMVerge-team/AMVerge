import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { showNotice } from "../features/notice/notice";
import { formatUserError, logScopedError } from "./errorHandling";

function formatFrameTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, "0")}-${String(secs).padStart(2, "0")}`;
}

export async function exportVideoFrameDialog(sourcePath: string, timestampSec: number): Promise<void> {
  const safeTime = Number.isFinite(timestampSec) && timestampSec > 0 ? timestampSec : 0;
  const outputPath = await save({
    defaultPath: `frame_${formatFrameTimestamp(safeTime)}.png`,
    filters: [
      { name: "PNG Image", extensions: ["png"] },
      { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
    ],
  });
  if (!outputPath) return;

  try {
    await invoke<string>("export_video_frame", {
      sourcePath,
      timestampSec: safeTime,
      outputPath,
    });
    await invoke("reveal_in_file_manager", { filePath: outputPath }).catch((err) =>
      logScopedError("exportVideoFrame.ts:reveal_in_file_manager", err, {
        level: "warn",
        context: { outputPath },
      })
    );
  } catch (err) {
    logScopedError("exportVideoFrame.ts:export_video_frame", err, {
      reportCategory: "frame_export_error",
      videoPath: sourcePath,
      context: { timestampSec: safeTime, outputPath },
    });
    showNotice(
      "Export Frame Failed",
      formatUserError(
        "Could not save frame image",
        err,
        "Check that the video file is readable and the destination folder allows writing."
      )
    );
  }
}
