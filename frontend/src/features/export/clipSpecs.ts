import type { ClipItem } from "../../types/domain";

/** matches rust's `clipspec` (commands/export.rs): `export_clips` rejects bare paths */
export type ClipExportSpec = {
  input: string;
  start_sec?: number;
  end_sec?: number;
  /** fills the "####" in a separate export's file name; the cli numbers by position without it */
  scene_index?: number;
};

/** the save dialog's default name for one clip: the episode name without its extension, then _####, the clip's scene number */
export function singleClipBaseName(c: ClipItem): string {
  const named = c.originalName || c.src.split(/[\\/]/).pop() || "clip";
  const rawStem = named.replace(/\.[^./\\]+$/, "");
  const stem = c.originalName ? rawStem : rawStem.replace(/_\d{4}$/, "");
  const n = c.sceneIndex;
  // an imported video is its own file, so it keeps its own name
  if (c.clipMode === "source" || c.mergedClips?.length || c.mergedSrcs?.length) return rawStem;
  if (n === undefined || !Number.isInteger(n) || n < 0) return rawStem;
  return `${stem}_${String(n).padStart(4, "0")}`;
}

/** each spec's file number for a separate export */
export function separateExportNumbers(clips: ClipItem[]): number[] {
  const own = clips.map((c) => (clipExportSpecs(c).length === 1 ? c.sceneIndex : undefined));
  const usable =
    own.every((n): n is number => Number.isInteger(n) && (n as number) >= 0) &&
    own.every((n, i) => i === 0 || n > own[i - 1]!);
  // outputs come back sorted by number, so numbers out of grid order would mismatch the pass targets
  return usable ? own : clips.flatMap(clipExportSpecs).map((_, i) => i);
}

/** a cut clip exports whole from the library unless trimmed/split; webp and uncut scenes read a source range */
export function clipExportSpecs(c: ClipItem): ClipExportSpec[] {
  if (c.mergedClips && c.mergedClips.length > 0) return c.mergedClips.flatMap(clipExportSpecs);
  if (c.mergedSrcs && c.mergedSrcs.length > 0) return c.mergedSrcs.map((input) => ({ input }));
  if (c.clipPath) {
    const hasTrim = c.trimStartSec !== undefined || c.trimEndSec !== undefined;
    return [
      {
        input: c.clipPath,
        start_sec: hasTrim ? c.trimStartSec : undefined,
        end_sec: hasTrim ? c.trimEndSec : undefined,
      },
    ];
  }
  return [{ input: c.src, start_sec: c.startSec, end_sec: c.endSec }];
}

/** true when the whole-file clips were cut both ways: some stream-copied, some re-encoded */
export function hasMixedCutModes(clips: ClipItem[]): boolean {
  const modes = new Set<string>();
  for (const c of clips) {
    const whole = clipExportSpecs(c).every((spec) => spec.start_sec === undefined);
    if (whole && c.clipMode) modes.add(c.clipMode);
  }
  return modes.has("copy") && modes.has("reencode");
}

/** a stream-copy profile, which is also what an export with no profile does */
export function isStreamCopyExport(options?: { workflow: string; codec: string } | null): boolean {
  if (!options) return true;
  return options.workflow.includes("remux") || options.codec === "copy";
}

/** a merged stream copy cannot join clips cut both ways, so the user must pick a re-encode profile */
export function needsReencodeProfile(
  clips: ClipItem[],
  options: { workflow: string; codec: string } | null | undefined,
  merge: boolean
): boolean {
  return merge && isStreamCopyExport(options) && hasMixedCutModes(clips);
}
