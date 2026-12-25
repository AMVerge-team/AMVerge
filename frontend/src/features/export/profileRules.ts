import {
  ExportAudioMode,
  ExportCodec,
  ExportCodecFamily,
  ExportContainer,
  ExportEditorTarget,
  ExportHardwareMode,
  ExportProfile,
  ExportProfileIcon,
  ExportWorkflow,
  GpuEncoderCapabilities,
  NvidiaEncoderProfile,
} from "./profileTypes";
import { t } from "../../i18n";
import {
  CODEC_FAMILY_TO_CODECS,
  CODEC_LABELS,
  DEFAULT_EXPORT_PROFILE,
  EXPORT_AUDIO_VALUES,
  EXPORT_CODEC_OPTIONS,
  EXPORT_CONTAINER_OPTIONS,
  EXPORT_PROFILE_ICON_VALUES,
  LEGACY_AUDIO_MODE_MAP,
  LEGACY_CODEC_MAP,
  LEGACY_PROFILE_ICON_MAP,
  LEGACY_WORKFLOW_MAP,
  NVIDIA_ENCODER_PROFILE_OPTIONS,
  getAudioModeLabel,
} from "./profileOptions";

export function coerceExportCodec(codec: string | undefined | null): ExportCodec {
  if (!codec) return "h264_high";
  if ((EXPORT_CODEC_OPTIONS as { value: string }[]).some((option) => option.value === codec)) {
    return codec as ExportCodec;
  }
  return LEGACY_CODEC_MAP[codec] ?? "h264_high";
}

export function coerceExportProfileIcon(icon: string | undefined | null): ExportProfileIcon {
  if (!icon) return "video";
  if ((EXPORT_PROFILE_ICON_VALUES as string[]).includes(icon)) {
    return icon as ExportProfileIcon;
  }
  return LEGACY_PROFILE_ICON_MAP[icon] ?? "video";
}

export function coerceExportAudioMode(audioMode: string | undefined | null): ExportAudioMode {
  if (!audioMode) return "copy";
  if ((EXPORT_AUDIO_VALUES as string[]).includes(audioMode)) {
    return audioMode as ExportAudioMode;
  }
  return LEGACY_AUDIO_MODE_MAP[audioMode] ?? "copy";
}

export function getExportCodecLabel(codec: ExportCodec): string {
  return CODEC_LABELS[codec] ?? t("settingsExport:codec.unknown");
}

export function getCodecFamily(codec: ExportCodec): ExportCodecFamily {
  const normalized = coerceExportCodec(codec);

  if (normalized.startsWith("h264_")) return "h264";
  if (normalized.startsWith("h265_")) return "h265";
  if (normalized === "av1_main") return "h265";
  if (normalized.startsWith("prores_")) return "prores";
  return "h264";
}

export function getCodecOptionsForFamily(
  family: ExportCodecFamily
): { value: ExportCodec; label: string }[] {
  const allowed = CODEC_FAMILY_TO_CODECS[family];
  return EXPORT_CODEC_OPTIONS.filter((option) => allowed.includes(option.value));
}

export function coerceExportContainer(container: string | undefined | null): ExportContainer {
  if (!container) return "mp4";
  if (container === "mp3" || container === "wav") {
    return container;
  }
  if ((EXPORT_CONTAINER_OPTIONS as { value: string }[]).some((option) => option.value === container)) {
    return container as ExportContainer;
  }
  return "mp4";
}

export function usesEncoding(workflow: ExportWorkflow): boolean {
  return workflow === "video_encode";
}

export function usesEditorTarget(workflow: ExportWorkflow): boolean {
  switch (workflow) {
    case "video_encode":
    case "video_remux":
      return false;
    default:
      return false;
  }
}

export function supportsClipMerge(workflow: ExportWorkflow): boolean {
  switch (workflow) {
    case "video_encode":
    case "video_remux":
      return true;
    default:
      return false;
  }
}

export function supportsAudioMode(workflow: ExportWorkflow): boolean {
  switch (workflow) {
    case "video_encode":
    case "video_remux":
      return true;
    default:
      return false;
  }
}

export function supportsContainerSelection(workflow: ExportWorkflow): boolean {
  switch (workflow) {
    case "video_encode":
    case "audio_only":
      return true;
    // a stream copy follows the source container, so a stored profile must not override it
    case "video_remux":
      return false;
    default:
      return false;
  }
}

export function isQuickDownloadCompatibleWorkflow(workflow: ExportWorkflow): boolean {
  switch (workflow) {
    case "video_encode":
    case "video_remux":
    case "audio_only":
      return true;
    default:
      return false;
  }
}

export function isExportCodecContainerCompatible(
  codec: ExportCodec,
  container: ExportContainer
): boolean {
  const family = getCodecFamily(codec);

  switch (container) {
    case "avi":
      return family === "h264" || family === "h265";
    case "mp4":
      return family === "h264" || family === "h265" || family === "av1";
    case "mov":
      return family === "h264" || family === "h265" || family === "av1" || family === "prores";
    case "mxf":
      return family === "prores";
    default:
      return true;
  }
}

export function getRecommendedContainerForCodec(codec: ExportCodec): ExportContainer {
  const family = getCodecFamily(codec);
  if (family === "prores") return "mov";
  return "mp4";
}

export function coerceExportWorkflow(workflow: string | undefined | null): ExportWorkflow {
  if (!workflow) return "video_encode";
  if (workflow === "video_encode" || workflow === "video_remux" || workflow === "audio_only") {
    return workflow;
  }
  return LEGACY_WORKFLOW_MAP[workflow] ?? "video_encode";
}

export function getNvidiaEncoderProfile(profile: NvidiaEncoderProfile) {
  return (
    NVIDIA_ENCODER_PROFILE_OPTIONS.find((option) => option.value === profile) ??
    NVIDIA_ENCODER_PROFILE_OPTIONS[0]
  );
}

export function inferNvidiaProfileFromGpuName(gpuName: string | null | undefined): NvidiaEncoderProfile {
  const normalized = (gpuName ?? "").trim().toLowerCase();
  if (!normalized.includes("nvidia")) return "unsupported";

  if (normalized.includes("rtx 50") || normalized.includes("blackwell")) return "blackwell";
  if (
    normalized.includes("rtx 40") ||
    normalized.includes(" ada") ||
    normalized.includes(" l40") ||
    normalized.includes(" l4")
  ) {
    return "ada";
  }
  if (
    normalized.includes("rtx 30") ||
    normalized.includes("rtx a2000") ||
    normalized.includes("rtx a3000") ||
    normalized.includes("rtx a4000") ||
    normalized.includes("rtx a4500") ||
    normalized.includes("rtx a5000") ||
    normalized.includes("rtx a5500") ||
    normalized.includes("rtx a6000") ||
    normalized.includes("a10") ||
    normalized.includes("a16") ||
    normalized.includes("a2") ||
    normalized.includes("a30") ||
    normalized.includes("a40") ||
    normalized.includes("ampere")
  ) {
    return "ampere";
  }
  if (
    normalized.includes("rtx 20") ||
    normalized.includes("gtx 16") ||
    normalized.includes("titan rtx") ||
    normalized.includes("quadro rtx") ||
    normalized.includes("t4") ||
    normalized.includes("turing")
  ) {
    return "turing";
  }
  if (normalized.includes("gtx 10") || normalized.includes("p40") || normalized.includes("p4") || normalized.includes("pascal")) {
    return "pascal";
  }
  if (normalized.includes("gtx 9") || normalized.includes("maxwell")) return "maxwell_2";

  return "unknown";
}

export function isCodecGpuEligible(
  codec: ExportCodec,
  gpuCapabilities?: GpuEncoderCapabilities | null
): boolean {
  const normalized = coerceExportCodec(codec);
  if (
    normalized === "h264_main" ||
    normalized === "h264_high" ||
    normalized === "h264_high10" ||
    normalized === "h264_high422" ||
    normalized === "h265_main" ||
    normalized === "h265_main10" ||
    normalized === "h265_main12" ||
    normalized === "h265_main422_10" ||
    normalized === "av1_main"
  ) {
    return true;
  }
  if (getCodecFamily(normalized) === "prores") {
    return Boolean(gpuCapabilities && resolveGpuEncoderForCodec(normalized, gpuCapabilities));
  }
  return false;
}

export const isCodecNvencEligible = isCodecGpuEligible;

export function isCodecSupportedByNvidiaProfile(
  codec: ExportCodec,
  nvidiaProfile: NvidiaEncoderProfile
): boolean {
  const support = getNvidiaEncoderProfile(nvidiaProfile);
  return support.supportedCodecs.includes(coerceExportCodec(codec));
}

const MAX_PARALLEL_EXPORTS = 12;

type GpuCodecFamily = "h264" | "h265" | "av1" | "prores";

const BACKEND_ENCODER_NAMES: Record<string, Partial<Record<GpuCodecFamily, string>>> = {
  nvidia: { h264: "h264_nvenc", h265: "hevc_nvenc", av1: "av1_nvenc" },
  amd: { h264: "h264_amf", h265: "hevc_amf", av1: "av1_amf" },
  intel: { h264: "h264_qsv", h265: "hevc_qsv", av1: "av1_qsv" },
  videotoolbox: {
    h264: "h264_videotoolbox",
    h265: "hevc_videotoolbox",
    prores: "prores_videotoolbox",
  },
  vaapi: { h264: "h264_vaapi", h265: "hevc_vaapi", av1: "av1_vaapi" },
};

function gpuCodecFamily(codec: ExportProfile["codec"]): GpuCodecFamily | null {
  switch (codec) {
    case "h264_main":
    case "h264_high":
    case "h264":
      return "h264";
    case "h265_main":
    case "h265_main10":
    case "h265":
      return "h265";
    case "av1_main":
    case "av1":
      return "av1";
    case "prores_422_lt":
    case "prores_422":
    case "prores_422_hq":
    case "prores_4444":
    case "prores_4444_xq":
      return "prores";
    default:
      return null;
  }
}

function probedEncoderForBackend(
  backend: string,
  family: GpuCodecFamily,
  capabilities: GpuEncoderCapabilities
): string | null {
  const expected = BACKEND_ENCODER_NAMES[backend]?.[family] ?? null;
  if (!expected) return null;

  const perBackend = capabilities.backendEncoders;
  if (perBackend && Object.prototype.hasOwnProperty.call(perBackend, backend)) {
    return perBackend[backend].includes(expected) ? expected : null;
  }

  if (family === "h264") {
    return capabilities.availableBackends.includes(backend) ? expected : null;
  }
  const probed =
    family === "h265"
      ? capabilities.h265Encoder
      : family === "av1"
        ? capabilities.av1Encoder
        : capabilities.proresEncoder ?? null;
  return probed === expected ? probed : null;
}

export function resolveGpuBackendAndEncoderForCodec(
  codec: ExportProfile["codec"],
  capabilities: GpuEncoderCapabilities,
  selectedBackend?: string
): { backend: string; encoder: string } | null {
  const family = gpuCodecFamily(codec);
  if (!family) return null;

  const normalizedSelection = selectedBackend?.trim().toLowerCase();
  if (normalizedSelection && normalizedSelection !== "auto") {
    const encoder = probedEncoderForBackend(normalizedSelection, family, capabilities);
    return encoder ? { backend: normalizedSelection, encoder } : null;
  }

  for (const backend of capabilities.availableBackends) {
    const encoder = probedEncoderForBackend(backend, family, capabilities);
    if (encoder) {
      return { backend, encoder };
    }
  }

  // Fallback for minimal capability payloads without availableBackends populated
  const fallback =
    family === "h264"
      ? capabilities.h264Encoder
      : family === "h265"
        ? capabilities.h265Encoder
        : family === "av1"
          ? capabilities.av1Encoder
          : capabilities.proresEncoder ?? null;
  return fallback ? { backend: capabilities.preferredBackend, encoder: fallback } : null;
}

export function resolveGpuEncoderForCodec(
  codec: ExportProfile["codec"],
  capabilities: GpuEncoderCapabilities,
  effectiveBackend?: string
): string | null {
  return (
    resolveGpuBackendAndEncoderForCodec(codec, capabilities, effectiveBackend)?.encoder ?? null
  );
}

export function getParallelExportLimit(
  profile: ExportProfile,
  gpuCapabilities?: GpuEncoderCapabilities | null
): number {
  if (!usesEncoding(profile.workflow) || profile.hardwareMode === "cpu") return 1;

  const codec = coerceExportCodec(profile.codec);
  if (getCodecFamily(codec) === "prores") return 1;
  if (!isCodecGpuEligible(codec, gpuCapabilities)) return 1;

  if (gpuCapabilities) {
    const resolved = resolveGpuBackendAndEncoderForCodec(
      codec,
      gpuCapabilities,
      profile.gpuBackend
    );
    if (!gpuCapabilities.hasGpuEncoder || !resolved) {
      return 1;
    }
    if (resolved.backend === "nvidia") {
      const support = getNvidiaEncoderProfile(profile.nvidiaEncoderProfile);
      if (support.value === "unknown" || support.value === "unsupported") return 1;
      if (!support.supportedCodecs.includes(codec)) return 1;
      return Math.max(1, support.maxParallelExports);
    }
    if (resolved.backend === gpuCapabilities.preferredBackend) {
      return Math.max(1, gpuCapabilities.maxParallelExports);
    }
    return 1;
  }

  const support = getNvidiaEncoderProfile(profile.nvidiaEncoderProfile);
  if (support.value === "unknown" || support.value === "unsupported") return 1;
  if (!support.supportedCodecs.includes(codec)) return 1;

  return Math.max(1, support.maxParallelExports);
}

export function getExportProfileSummary(profile: ExportProfile): string {
  if (profile.workflow === "audio_only") {
    const fmt = profile.container === "wav" ? "WAV (Lossless)" : "MP3 320k";
    return `Audio Only • ${fmt}`;
  }
  const codec = coerceExportCodec(profile.codec);
  const codecLabel = usesEncoding(profile.workflow)
    ? getExportCodecLabel(codec)
    : t("settingsExport:codec.streamCopy");
  const audioLabel = getAudioModeLabel(profile.audioMode);
  const containerLabel =
    profile.workflow === "video_remux" ? t("settingsExport:container.auto") : profile.container.toUpperCase();

  return `${codecLabel} • ${audioLabel} • ${containerLabel}`;
}

export function getActiveExportProfile(
  profiles: ExportProfile[],
  activeProfileId: string
): ExportProfile {
  return profiles.find((profile) => profile.id === activeProfileId) ?? profiles[0] ?? DEFAULT_EXPORT_PROFILE;
}

export function formatGpuBackendLabel(backend: string): string {
  switch (backend) {
    case "nvidia":
      return "NVIDIA (NVENC)";
    case "amd":
      return "AMD (AMF)";
    case "intel":
      return "Intel (Quick Sync)";
    case "videotoolbox":
      return "Apple VideoToolbox";
    case "vaapi":
      return "VA-API";
    default:
      return backend;
  }
}

export function resolveEffectiveGpuBackend(
  selectedBackend: string | undefined,
  preferredBackend: string,
  availableBackends: string[]
): string {
  if (
    selectedBackend &&
    selectedBackend !== "auto" &&
    availableBackends.includes(selectedBackend)
  ) {
    return selectedBackend;
  }
  return preferredBackend;
}

export function normalizeExportProfile(
  profile: ExportProfile,
  gpuCapabilities?: GpuEncoderCapabilities | null
): ExportProfile {
  const workflow: ExportWorkflow = coerceExportWorkflow(profile.workflow as string | undefined);
  const codec = coerceExportCodec(profile.codec);
  const icon = coerceExportProfileIcon((profile.icon as string | undefined) ?? null);
  const customIconPath =
    typeof profile.customIconPath === "string" && profile.customIconPath.trim() !== ""
      ? profile.customIconPath
      : null;
  const editorTarget: ExportEditorTarget = "none";
  let container = coerceExportContainer(profile.container);

  if (workflow === "audio_only") {
    if (container !== "mp3" && container !== "wav") {
      container = "mp3";
    }
  } else if (usesEncoding(workflow) && !isExportCodecContainerCompatible(codec, container)) {
    container = getRecommendedContainerForCodec(codec);
  } else if (container === "mp3" || container === "wav") {
    container = "mp4";
  }

  const nvidiaEncoderProfile = profile.nvidiaEncoderProfile || "unknown";

  let hardwareMode: ExportHardwareMode = usesEncoding(workflow)
    ? profile.hardwareMode || "auto"
    : "cpu";

  const hardwareModeEligible =
    getCodecFamily(codec) === "prores"
      ? gpuCapabilities
        ? isCodecGpuEligible(codec, gpuCapabilities)
        : true
      : isCodecGpuEligible(codec, gpuCapabilities);

  if (hardwareMode !== "cpu" && !hardwareModeEligible) {
    hardwareMode = "cpu";
  }

  const normalized: ExportProfile = {
    ...profile,
    icon: icon === "custom" && !customIconPath ? "video" : icon,
    customIconPath,
    workflow,
    codec,
    editorTarget,
    hardwareMode,
    nvidiaEncoderProfile,
    name: typeof profile.name === "string" ? profile.name : "Export Profile",
    audioMode: coerceExportAudioMode(profile.audioMode),
    container,
    mergeEnabled: profile.mergeEnabled ?? false,
    parallelExports: Number.isFinite(profile.parallelExports) ? profile.parallelExports : 1,
  };

  const limit = gpuCapabilities
    ? getParallelExportLimit(normalized, gpuCapabilities)
    : !usesEncoding(normalized.workflow) ||
        normalized.hardwareMode === "cpu" ||
        !isCodecGpuEligible(normalized.codec)
      ? 1
      : normalized.nvidiaEncoderProfile !== "unknown" &&
          normalized.nvidiaEncoderProfile !== "unsupported"
        ? getParallelExportLimit(normalized)
        : MAX_PARALLEL_EXPORTS;
  const parallelExports = Math.max(1, Math.min(limit, Math.round(normalized.parallelExports || 1)));

  return {
    ...normalized,
    parallelExports,
  };
}

export function createExportProfile(index: number): ExportProfile {
  return normalizeExportProfile({
    ...DEFAULT_EXPORT_PROFILE,
    id: `export-profile-${Date.now()}-${index}`,
    name: t("settingsExport:profile.newName", { index }),
  });
}
