// optional ai dependency packs
// torch features install on demand into an app-managed env

import { t } from "../../i18n";

export type AiPackId = "ml" | "depth" | "upscale" | "scout" | "vocals" | "characters";
export type AiInstallTarget = AiPackId | "all";

export type TorchVariant = "cuda" | "rocm" | "xpu" | "mps" | "cpu";

export const TORCH_BACKEND_LABELS: Record<TorchVariant, string> = {
  cuda: "NVIDIA CUDA",
  rocm: "AMD ROCm",
  xpu: "Intel XPU",
  mps: "Apple MPS",
  cpu: "CPU",
};

/** the nvidia probe result; "unknown" means it couldn't run, so never claim no gpu from it */
export type GpuProbe = "detected" | "absent" | "unknown";

/** mirrors `aienvstatus` in src-tauri/src/commands/deps.rs */
export type AiEnvStatus = {
  envReady: boolean;
  uvAvailable: boolean;
  packs: Record<string, boolean>;
  torchVariant: TorchVariant | null;
  torchVersion: string | null;
  envCliVersion: string | null;
  bundledCliVersion: string | null;
  /** true only when a gpu was positively found. false covers both "none" and
   *  "could not tell", so read `gpuprobe` for anything user-facing */
  gpuAvailable: boolean;
  gpuProbe: GpuProbe;
  /** the gpu is turing or newer, so it can run the cuda 13 build nvdec decode
   *  needs. older cards are excluded by cuda 13, not by us */
  gpuDecodeSupported: boolean;
  /** nelux is installed, so the env is on the gpu-decode profile */
  gpuDecodeInstalled: boolean;
  /** `major.minor` of the env's interpreter, null when there is no env */
  envPythonVersion: string | null;
  /** set when the environment could not be inspected; pack fields are then
   *  unreliable, but the gpu fields are still good */
  statusError: string | null;
  /** apple silicon: torch's mps backend works without a special wheel, so this
   *  holds even when `gpuavailable`/`torchvariant` (both nvidia-only) don't */
  mpsAvailable: boolean;
  /** the ai venv: torch and every pack's packages */
  envSizeBytes: number;
  /** the standalone python interpreter uv downloaded for that venv */
  pythonSizeBytes: number;
  /** depth / upscale weights in the cli's config folder */
  modelsSizeBytes: number;
  /** scene scout's siglip 2 checkpoint in the shared hugging face cache */
  scoutModelSizeBytes: number;
  /// false in dev builds, where the CLI checkout's venv is used as-is
  managed: boolean;
  /// active folder where AI runtime/models/HF cache live (or will be placed on first install)
  aiRootPath: string;
  /// where AI storage defaults for this install location (e.g. `<install_dir>/ai`)
  aiDefaultPath: string;
  /// non-null when the user chose a custom AI location in Settings > Storage
  aiCustomPath: string | null;
  /// auto-recommended PyTorch backend for this machine
  recommendedBackend?: TorchVariant | null;
  /// detected GPU adapter name, when available
  gpuName?: string | null;
};

export type AiPack = {
  id: AiPackId;
  /// what the user knows the feature as
  label: string;
  /// named in the "You don't have ___ installed" prompt
  dependencyName: string;
  description: string;
  /// rough download for the pack's own wheels, torch excluded (MB)
  extraSizeMb: number;
};

export const AI_PACKS: Record<AiPackId, AiPack> = {
  ml: {
    id: "ml",
    get label() {
      return t("jobs:packs.ml.label");
    },
    dependencyName: "TransNetV2",
    get description() {
      return t("jobs:packs.ml.description");
    },
    extraSizeMb: 60,
  },
  depth: {
    id: "depth",
    get label() {
      return t("jobs:packs.depth.label");
    },
    dependencyName: "Depth-Anything-V2",
    get description() {
      return t("jobs:packs.depth.description");
    },
    extraSizeMb: 60,
  },
  scout: {
    id: "scout",
    get label() {
      return t("jobs:packs.scout.label");
    },
    dependencyName: "SigLIP 2",
    get description() {
      return t("jobs:packs.scout.description");
    },
    // transformers plus the siglip 2 weights, which are downloaded on first use
    extraSizeMb: 900,
  },
  upscale: {
    id: "upscale",
    get label() {
      return t("jobs:packs.upscale.label");
    },
    dependencyName: "Spandrel / ONNX Runtime",
    get description() {
      return t("jobs:packs.upscale.description");
    },
    extraSizeMb: 120,
  },
  vocals: {
    id: "vocals",
    get label() {
      return t("jobs:packs.vocals.label");
    },
    dependencyName: "UVR MDX-Net / ONNX Runtime",
    get description() {
      return t("jobs:packs.vocals.description");
    },
    extraSizeMb: 80,
  },
  characters: {
    id: "characters",
    label: "Character Recognition",
    dependencyName: "Anime Character Recognition",
    description: "Detect and cluster anime characters across episodes to build Scenepacks.",
    extraSizeMb: 85,
  },
};

/// packs shown in the UI
export const VISIBLE_PACK_IDS: AiPackId[] = ["ml", "depth", "upscale", "scout", "vocals", "characters"];

const TORCH_SIZE_MB: Record<TorchVariant, number> = {
  cuda: 2700,
  rocm: 3200,
  xpu: 2200,
  mps: 350,
  cpu: 250,
};

export function isPackInstalled(status: AiEnvStatus | null, id: AiPackId): boolean {
  return Boolean(status?.packs?.[id]);
}

/// what the user has forced, when they disagree with the probe
export type GpuPreference = "auto" | "cuda" | "cpu";

const GPU_PREFERENCE_KEY = "amverge.gpuPreference";

export function loadGpuPreference(): GpuPreference {
  try {
    const raw = localStorage.getItem(GPU_PREFERENCE_KEY);
    if (raw === "cuda" || raw === "cpu") return raw;
  } catch {
    // private windows and blocked site data both throw here
  }
  return "auto";
}

export function saveGpuPreference(preference: GpuPreference): void {
  try {
    if (preference === "auto") localStorage.removeItem(GPU_PREFERENCE_KEY);
    else localStorage.setItem(GPU_PREFERENCE_KEY, preference);
  } catch {
    // a preference that cannot be stored is not worth failing an install over
  }
}

/// an explicit preference always wins, since the probe can be wrong
export function wantsCudaWheel(
  status: AiEnvStatus | null,
  preference: GpuPreference = "auto",
): boolean {
  if (preference === "cuda") return true;
  if (preference === "cpu") return false;
  if (status?.recommendedBackend && status.recommendedBackend !== "cpu") return true;
  return Boolean(status?.gpuAvailable || status?.gpuProbe === "detected" || status?.mpsAvailable);
}

/// an env that already has torch keeps it, so later packs never re-download
export function plannedTorchVariant(
  status: AiEnvStatus | null,
  preference: GpuPreference = "auto",
): TorchVariant {
  if (status?.torchVariant) return status.torchVariant;
  if (preference === "cpu") return "cpu";
  if (preference === "cuda") {
    return status?.recommendedBackend && status.recommendedBackend !== "cpu"
      ? status.recommendedBackend
      : "cuda";
  }
  if (status?.recommendedBackend) return status.recommendedBackend;
  if (status?.gpuProbe === "detected" || status?.gpuAvailable) return "cuda";
  if (status?.mpsAvailable) return "mps";
  return "cpu";
}

/// estimated download for installing `id` (or all missing packs) right now, in MB
export function estimateDownloadMb(
  status: AiEnvStatus | null,
  id: AiInstallTarget,
  preference: GpuPreference = "auto",
): number {
  const variant = plannedTorchVariant(status, preference);
  const torchPresent = Boolean(status?.torchVersion) && status?.torchVariant === variant;
  const extraMb =
    id === "all"
      ? VISIBLE_PACK_IDS.filter((packId) => !isPackInstalled(status, packId)).reduce(
          (sum, packId) => sum + AI_PACKS[packId].extraSizeMb,
          0,
        )
      : AI_PACKS[id].extraSizeMb;
  return extraMb + (torchPresent ? 0 : TORCH_SIZE_MB[variant]);
}

export function formatSizeMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  return formatSizeMb(bytes / (1024 * 1024));
}
