import { invoke } from "@tauri-apps/api/core";
import { logScopedError } from "../../utils/errorHandling";
import type { ResolveClipSpec, ResolveTimelineAddResult } from "./resolveSpecs";

export type DavinciDetection = { installed: boolean; path: string | null };
export type { ResolveClipSpec, ResolveTimelineAddResult };

// one probe per run: a filesystem lookup that can't change while the app is open
let detectionPromise: Promise<DavinciDetection> | null = null;

export function detectDavinciResolve(): Promise<DavinciDetection> {
  if (!detectionPromise) {
    detectionPromise = invoke<DavinciDetection>("detect_davinci_resolve").catch((err) => {
      logScopedError("resolveImport.ts:detect_davinci_resolve", err, { level: "warn" });
      return {
        installed: false,
        path: null,
      };
    });
  }
  return detectionPromise;
}

/** pushes exported files into resolve's media pool and timeline; rejects with resolve's own diagnostic */
export function importClipsToDavinci(paths: string[]): Promise<string> {
  return invoke<string>("import_clips_to_davinci", { clipPaths: paths });
}

/** places original source clips directly on the open resolve timeline with in/out points (no export) */
export function addClipsToDavinciTimeline(params: {
  clips: ResolveClipSpec[];
  asCompoundClip?: boolean;
  compoundClipName?: string;
}): Promise<ResolveTimelineAddResult> {
  return invoke<ResolveTimelineAddResult>("add_clips_to_davinci_timeline", {
    clips: params.clips,
    asCompoundClip: Boolean(params.asCompoundClip),
    compoundClipName: params.compoundClipName ?? null,
  });
}
