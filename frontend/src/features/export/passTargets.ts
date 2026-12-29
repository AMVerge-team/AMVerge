import { create } from "zustand";

import type { ClipItem } from "../../types/domain";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { isFeatureEnabled } from "../featureToggles";
import { POST_EXPORT_PASS_KINDS, type PostExportPassKind, type PostExportPasses } from "./postPasses";

// which selected clips get each post-export pass; asked in passtargetsmodal before an export starts

export type PassTargetKind = PostExportPassKind;

/** clip ids picked for each pass; a pass that won't run has none */
export type PassClipPicks = Record<PassTargetKind, Set<string>>;

/** passes visible in the post-export modal: shown unless hidden by hidedisabledfeatures */
export function visiblePassKinds(): PassTargetKind[] {
  const hideDisabled = useGeneralSettingsStore.getState().hideDisabledFeatures;
  if (!hideDisabled) return [...POST_EXPORT_PASS_KINDS];
  const kinds: PassTargetKind[] = [];
  if (isFeatureEnabled("depthPass")) kinds.push("depth");
  if (isFeatureEnabled("upscalePass")) kinds.push("upscale");
  return kinds;
}

/** the passes that will run: switched on in settings > features and in the pass's own toggle */
export function activePassKinds(passes: PostExportPasses): PassTargetKind[] {
  const kinds: PassTargetKind[] = [];
  if (passes.depth.enabled && isFeatureEnabled("depthPass")) kinds.push("depth");
  if (passes.upscale.enabled && isFeatureEnabled("upscalePass")) kinds.push("upscale");
  return kinds;
}

export type PassTargetsResult = {
  picks: PassClipPicks;
  passes: PostExportPasses;
};

type Request = {
  clips: ClipItem[];
  kinds: PassTargetKind[];
  mergeEnabled: boolean;
  resolve: (result: PassTargetsResult | null) => void;
};

export const usePassTargetsStore = create<{ request: Request | null }>(() => ({ request: null }));

function emptyPicks(): PassClipPicks {
  return { depth: new Set(), upscale: new Set() };
}

/**
 * opens passtargetsmodal whenever the post-export switch is on so the user can choose
 * which clips get depth/upscale and configure pass models. uninstalled passes prompt
 * to install their ai pack on demand when confirmed. returns null if cancelled.
 */
export function pickPassTargets(
  clips: ClipItem[],
  passes: PostExportPasses,
  enabled: boolean,
  mergeEnabled: boolean,
): Promise<PassTargetsResult | null> {
  if (!enabled) {
    return Promise.resolve({
      picks: emptyPicks(),
      passes: {
        depth: { ...passes.depth, enabled: false },
        upscale: { ...passes.upscale, enabled: false },
      },
    });
  }
  const kinds = visiblePassKinds();
  if (kinds.length === 0) {
    return Promise.resolve({
      picks: emptyPicks(),
      passes: {
        depth: { ...passes.depth, enabled: false },
        upscale: { ...passes.upscale, enabled: false },
      },
    });
  }
  // a second export while the picker is open is dropped
  if (usePassTargetsStore.getState().request) return Promise.resolve(null);
  return new Promise((resolve) => {
    usePassTargetsStore.setState({ request: { clips, kinds, mergeEnabled, resolve } });
  });
}
