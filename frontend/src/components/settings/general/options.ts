import type { DropdownOption } from "../../common/Dropdown";
import { t } from "../../../i18n";
import type {
  importMethod,
  PreviewTranscodeMode,
  PreviewTranscodeQuality,
  SceneDetectionMethod,
  ScoutComputeDevice,
  ScoutIndexingQuality,
} from "../../../stores/settingsStore";

function allSceneDetectionOptions(includeNone: boolean): DropdownOption<SceneDetectionMethod>[] {
  const options: DropdownOption<SceneDetectionMethod>[] = [
    {
      value: "transnetv2_gpu",
      label: t("settings:options.sceneDetection.ai.label"),
      description: t("settings:options.sceneDetection.ai.description"),
    },
    {
      value: "keyframe_detection",
      label: t("settings:options.sceneDetection.keyframe.label"),
      description: t("settings:options.sceneDetection.keyframe.description"),
    },
  ];
  if (includeNone) {
    options.push({
      value: "none",
      label: t("settings:options.sceneDetection.none.label"),
      description: t("settings:options.sceneDetection.none.description"),
    });
  }
  return options;
}

/** the detection choices; "none" only where videos can be imported without cuts (not scene scout) */
export function sceneDetectionOptions(
  aiAvailable: boolean,
  includeNone = false
): DropdownOption<SceneDetectionMethod>[] {
  return allSceneDetectionOptions(includeNone).map((option) =>
    option.value === "transnetv2_gpu" && !aiAvailable
      ? { ...option, muted: true }
      : option
  );
}

export function previewMethodOptions(): DropdownOption<importMethod>[] {
  return [
    {
      value: "video_files",
      label: t("settings:options.previewMethod.video.label"),
      description: t("settings:options.previewMethod.video.description"),
    },
    {
      value: "webp_files",
      label: t("settings:options.previewMethod.webp.label"),
      description: t("settings:options.previewMethod.webp.description"),
    },
  ];
}

export function previewTranscodeModeOptions(): DropdownOption<PreviewTranscodeMode>[] {
  return [
    {
      value: "off",
      label: t("common:off"),
      description: t("settings:options.transcodeMode.off.description"),
    },
    {
      value: "hevc",
      label: t("settings:options.transcodeMode.hevc.label"),
      description: t("settings:options.transcodeMode.hevc.description"),
    },
    {
      value: "always",
      label: t("settings:options.transcodeMode.always.label"),
      description: t("settings:options.transcodeMode.always.description"),
    },
  ];
}

export function previewTranscodeQualityOptions(): DropdownOption<PreviewTranscodeQuality>[] {
  return [
    { value: "360p", label: "360p", trailingLabel: t("settings:options.transcodeQuality.360p") },
    { value: "480p", label: "480p", trailingLabel: t("settings:options.transcodeQuality.480p") },
    { value: "720p", label: "720p", trailingLabel: t("settings:options.transcodeQuality.720p") },
    { value: "1080p", label: "1080p", trailingLabel: t("settings:options.transcodeQuality.1080p") },
  ];
}

export function scoutIndexingQualityOptions(): DropdownOption<ScoutIndexingQuality>[] {
  return [
    {
      value: "instant",
      label: t("settings:options.scoutIndexingQuality.instant.label"),
      description: t("settings:options.scoutIndexingQuality.instant.description"),
    },
    {
      value: "fast",
      label: t("settings:options.scoutIndexingQuality.fast.label"),
      description: t("settings:options.scoutIndexingQuality.fast.description"),
    },
    {
      value: "balanced",
      label: t("settings:options.scoutIndexingQuality.balanced.label"),
      description: t("settings:options.scoutIndexingQuality.balanced.description"),
    },
    {
      value: "thorough",
      label: t("settings:options.scoutIndexingQuality.thorough.label"),
      description: t("settings:options.scoutIndexingQuality.thorough.description"),
    },
  ];
}

export function scoutComputeDeviceOptions(): DropdownOption<ScoutComputeDevice>[] {
  return [
    {
      value: "auto",
      label: t("settings:options.scoutComputeDevice.auto.label"),
      description: t("settings:options.scoutComputeDevice.auto.description"),
    },
    {
      value: "gpu",
      label: t("settings:options.scoutComputeDevice.gpu.label"),
      description: t("settings:options.scoutComputeDevice.gpu.description"),
    },
    {
      value: "cpu",
      label: t("settings:options.scoutComputeDevice.cpu.label"),
      description: t("settings:options.scoutComputeDevice.cpu.description"),
    },
  ];
}
