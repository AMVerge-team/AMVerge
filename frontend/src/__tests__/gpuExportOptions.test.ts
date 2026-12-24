import { describe, expect, it } from "vitest";
import { buildExportOptionsPayload } from "../features/export/exportOptions";
import {
  DEFAULT_EXPORT_PROFILE,
  getParallelExportLimit,
  normalizeExportProfile,
  resolveGpuEncoderForCodec,
  type ExportProfile,
  type GpuEncoderCapabilities,
} from "../features/export/profiles";

const VIDEOTOOLBOX_CAPS: GpuEncoderCapabilities = {
  hasGpuEncoder: true,
  preferredBackend: "videotoolbox",
  availableBackends: ["videotoolbox"],
  availableVideoEncoders: ["h264_videotoolbox", "hevc_videotoolbox"],
  h264Encoder: "h264_videotoolbox",
  h265Encoder: "hevc_videotoolbox",
  av1Encoder: null,
  maxParallelExports: 4,
};

const NVIDIA_AMPERE_CAPS: GpuEncoderCapabilities = {
  hasGpuEncoder: true,
  preferredBackend: "nvidia",
  availableBackends: ["nvidia", "intel"],
  availableVideoEncoders: ["h264_nvenc", "hevc_nvenc", "h264_qsv"],
  h264Encoder: "h264_nvenc",
  h265Encoder: "hevc_nvenc",
  av1Encoder: null,
  maxParallelExports: 12,
};

const CPU_ONLY_CAPS: GpuEncoderCapabilities = {
  hasGpuEncoder: false,
  preferredBackend: "none",
  availableBackends: [],
  availableVideoEncoders: ["libx264", "libx265"],
  h264Encoder: null,
  h265Encoder: null,
  av1Encoder: null,
  maxParallelExports: 1,
};

function makeProfile(overrides: Partial<ExportProfile> = {}): ExportProfile {
  return { ...DEFAULT_EXPORT_PROFILE, ...overrides };
}

describe("buildExportOptionsPayload gpuBackend forwarding", () => {
  it("omits gpuBackend when unset or auto", () => {
    const unset = buildExportOptionsPayload([makeProfile()], DEFAULT_EXPORT_PROFILE.id);
    expect(unset).toBeDefined();
    expect("gpuBackend" in unset!).toBe(false);

    const auto = buildExportOptionsPayload(
      [makeProfile({ gpuBackend: "auto" })],
      DEFAULT_EXPORT_PROFILE.id
    );
    expect(auto).toBeDefined();
    expect("gpuBackend" in auto!).toBe(false);
  });

  it("includes normalized gpuBackend when explicitly selected", () => {
    const payload = buildExportOptionsPayload(
      [makeProfile({ gpuBackend: " VideoToolbox " })],
      DEFAULT_EXPORT_PROFILE.id
    );
    expect(payload?.gpuBackend).toBe("videotoolbox");
  });
});

describe("getParallelExportLimit with gpuCapabilities", () => {
  it("respects videotoolbox maxParallelExports on macos without nvidia", () => {
    const profile = makeProfile({
      nvidiaEncoderProfile: "unsupported",
      codec: "h264_high",
      hardwareMode: "auto",
    });

    expect(getParallelExportLimit(profile, VIDEOTOOLBOX_CAPS)).toBe(4);
    expect(getParallelExportLimit({ ...profile, codec: "h265_main10" }, VIDEOTOOLBOX_CAPS)).toBe(4);
    expect(
      getParallelExportLimit(
        { ...profile, codec: "h265_main10" },
        { ...VIDEOTOOLBOX_CAPS, h265Encoder: null }
      )
    ).toBe(1);
    expect(getParallelExportLimit({ ...profile, hardwareMode: "cpu" }, VIDEOTOOLBOX_CAPS)).toBe(1);
    expect(getParallelExportLimit({ ...profile, codec: "prores_422_hq" }, VIDEOTOOLBOX_CAPS)).toBe(1);
    expect(getParallelExportLimit({ ...profile, codec: "h264_high10" }, VIDEOTOOLBOX_CAPS)).toBe(1);
    expect(getParallelExportLimit({ ...profile, codec: "h264_high422" }, VIDEOTOOLBOX_CAPS)).toBe(1);
    expect(getParallelExportLimit({ ...profile, codec: "h265_main12" }, VIDEOTOOLBOX_CAPS)).toBe(1);
    expect(getParallelExportLimit({ ...profile, codec: "h265_main422_10" }, VIDEOTOOLBOX_CAPS)).toBe(1);
    expect(resolveGpuEncoderForCodec("h264_high10", VIDEOTOOLBOX_CAPS, "videotoolbox")).toBeNull();
    expect(resolveGpuEncoderForCodec("h265_main12", VIDEOTOOLBOX_CAPS, "videotoolbox")).toBeNull();
    expect(resolveGpuEncoderForCodec("av1_main", VIDEOTOOLBOX_CAPS, "videotoolbox")).toBeNull();
  });

  it("matches resolved encoder to effective backend on dual-gpu setups", () => {
    expect(resolveGpuEncoderForCodec("h264_high", NVIDIA_AMPERE_CAPS, "nvidia")).toBe("h264_nvenc");
    expect(resolveGpuEncoderForCodec("h264_high", NVIDIA_AMPERE_CAPS, "intel")).toBe("h264_qsv");
    expect(resolveGpuEncoderForCodec("h265_main", NVIDIA_AMPERE_CAPS, "nvidia")).toBe("hevc_nvenc");
    expect(resolveGpuEncoderForCodec("h265_main", NVIDIA_AMPERE_CAPS, "intel")).toBeNull();
  });

  it("keeps nvidia profile limits and drops to 1 for cpu-only or non-preferred secondary backend", () => {
    const ampere = makeProfile({ nvidiaEncoderProfile: "ampere", codec: "h264_high" });

    expect(getParallelExportLimit(ampere, NVIDIA_AMPERE_CAPS)).toBe(12);
    expect(getParallelExportLimit({ ...ampere, gpuBackend: "intel" }, NVIDIA_AMPERE_CAPS)).toBe(1);
    expect(getParallelExportLimit({ ...ampere, codec: "h264_high10" }, NVIDIA_AMPERE_CAPS)).toBe(1);
    expect(
      getParallelExportLimit(
        { ...ampere, codec: "h265_main" },
        { ...NVIDIA_AMPERE_CAPS, h265Encoder: null }
      )
    ).toBe(1);
    expect(getParallelExportLimit(ampere, CPU_ONLY_CAPS)).toBe(1);
  });

  it("preserves videotoolbox parallelExports across normalizeExportProfile before and after probe", () => {
    const macProfile = makeProfile({
      nvidiaEncoderProfile: "unsupported",
      parallelExports: 4,
    });

    expect(normalizeExportProfile(macProfile).parallelExports).toBe(4);
    expect(normalizeExportProfile(macProfile, VIDEOTOOLBOX_CAPS).parallelExports).toBe(4);
    expect(normalizeExportProfile(macProfile, CPU_ONLY_CAPS).parallelExports).toBe(1);
    expect(normalizeExportProfile({ ...macProfile, hardwareMode: "cpu" }).parallelExports).toBe(1);
  });
});
