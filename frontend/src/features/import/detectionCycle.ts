import type { SceneDetectionMethod } from "../../stores/settingsStore";

/** "install_ai" means AI is next but its pack is missing, so the caller must ask to install it first */
export type CycleStep = SceneDetectionMethod | "install_ai";

/** what the library's detection button switches to: keyframe, then AI, then no detection, then keyframe again */
export function nextDetectionMethod(current: SceneDetectionMethod, aiReady: boolean): CycleStep {
  if (current === "none") return "keyframe_detection";
  if (current === "transnetv2_gpu") return "none";
  return aiReady ? "transnetv2_gpu" : "install_ai";
}
