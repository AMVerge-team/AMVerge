import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { errorText, showNotice } from "../features/notice/notice";
import { errorStack, reportCrashError } from "./crashReporter";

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
    await invoke("reveal_in_file_manager", { path: outputPath }).catch(() => {});
  } catch (err) {
    const message = errorText(err);
    void reportCrashError({
      category: "frame_export_error",
      message,
      stack: errorStack(err),
      videoPath: sourcePath,
    });
    showNotice("Export Frame Failed", message);
  }
}
