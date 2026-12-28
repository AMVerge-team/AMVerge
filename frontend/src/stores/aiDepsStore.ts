import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { logScopedError } from "../utils/errorHandling";

import { t } from "../i18n";
import {
  AI_PACKS,
  VISIBLE_PACK_IDS,
  isPackInstalled,
  loadGpuPreference,
  plannedTorchVariant,
  saveGpuPreference,
  wantsCudaWheel,
  type AiEnvStatus,
  type AiInstallTarget,
  type AiPackId,
  type GpuPreference,
} from "../features/aiDeps/packs";

const MAX_LOGS = 200;

type Stage = "confirm" | "installing" | "done" | "error";

type ActiveInstallRun = {
  promise: Promise<void>;
  canceledMinimized: boolean;
};

/// resolver for the promise `ensurePack` handed out; control flow, not state
let pendingResolve: ((installed: boolean) => void) | null = null;
let conflictResolve: ((installed: boolean) => void) | null = null;
let activeInstallRun: ActiveInstallRun | null = null;

function settle(installed: boolean) {
  const resolve = pendingResolve;
  pendingResolve = null;
  resolve?.(installed);
}

function settleConflict(installed: boolean) {
  const resolve = conflictResolve;
  conflictResolve = null;
  resolve?.(installed);
}

function targetLabel(target: AiInstallTarget | null): string {
  if (!target) return t("release202:aiDependency");
  return target === "all" ? t("release202:allAi") : AI_PACKS[target].label;
}

function isTargetSatisfied(status: AiEnvStatus | null, target: AiInstallTarget): boolean {
  if (!status) return false;
  if (target === "all") return VISIBLE_PACK_IDS.every((id) => isPackInstalled(status, id));
  return Boolean(status.packs?.[target]);
}

export type InstallConflict = {
  requestedPack: AiInstallTarget;
  activeLabel: string;
  requestedLabel: string;
};

export type AiDepsStore = {
  status: AiEnvStatus | null;
  /// a status refresh is in flight (first load shows nothing rather than a lie)
  loading: boolean;

  open: boolean;
  pack: AiInstallTarget | null;
  stage: Stage;
  percent: number;
  indeterminate: boolean;
  message: string;
  logs: string[];
  error: string | null;

  /// names a non-install job (GPU decode) for the dialog; null uses the pack's wording
  job: { title: string; done: string } | null;

  /// shown when the user asks to install another pack while one is already running
  conflict: InstallConflict | null;
  conflictCanceling: boolean;

  /// the user's CUDA/CPU override for when the GPU probe is wrong, persisted for later installs
  gpuPreference: GpuPreference;
  setGpuPreference: (preference: GpuPreference) => void;

  refresh: () => Promise<AiEnvStatus | null>;
  /// true when `id` is installed; otherwise opens the confirm dialog, false if declined
  ensurePack: (id: AiInstallTarget) => Promise<boolean>;
  /// true when all visible AI packs are installed; otherwise prompts to install all missing packs
  ensureAllPacks: () => Promise<boolean>;
  resolveConflict: (action: "keep" | "cancel-current") => Promise<void>;
  startInstall: () => Promise<void>;
  /// re-resolves installed packs against the CUDA index, for a CPU torch on an NVIDIA machine
  repairGpu: () => Promise<void>;
  /// adds or removes Nelux (NVDEC decode) in the AI env, which AI Scene Detection then uses
  setGpuDecode: (enabled: boolean) => Promise<void>;
  cancel: () => void;
  close: () => void;
  minimize: () => void;
  openModal: () => void;

  // driven by the tauri event listeners in aiinstallmodal
  applyProgress: (percent: number, indeterminate: boolean, message: string) => void;
  pushLog: (line: string) => void;
};

export const useAiDepsStore = create<AiDepsStore>((set, get) => ({
  status: null,
  loading: false,

  gpuPreference: loadGpuPreference(),
  setGpuPreference: (preference) => {
    saveGpuPreference(preference);
    set({ gpuPreference: preference });
  },

  open: false,
  pack: null,
  stage: "confirm",
  percent: 0,
  indeterminate: false,
  message: "",
  logs: [],
  error: null,
  job: null,
  conflict: null,
  conflictCanceling: false,

  refresh: async () => {
    set({ loading: true });
    try {
      const status = await invoke<AiEnvStatus>("ai_env_status");
      set({ status, loading: false });
      return status;
    } catch (err) {
      console.error("[aiDeps] status failed", err);
      set({ loading: false });
      return get().status;
    }
  },

  ensureAllPacks: () => get().ensurePack("all"),

  ensurePack: async (id) => {
    const status = get().status ?? (await get().refresh());
    if (isTargetSatisfied(status, id)) return true;
    // dev builds run against the cli checkout's venv; nothing to provision
    if (status && !status.managed) return true;

    // if this same target is already open/installing as a normal pack install (not repairGpu/setGpuDecode),
    // surface it and join its completion without resetting anything
    if ((get().open || get().stage === "installing") && get().pack === id && get().job === null) {
      if (!get().open) set({ open: true });
      return new Promise<boolean>((resolve) => {
        const previous = pendingResolve;
        pendingResolve = (installed) => {
          previous?.(installed);
          resolve(installed);
        };
      });
    }

    // another dependency install is actively running
    if (get().stage === "installing") {
      settleConflict(false);
      set({
        conflict: {
          requestedPack: id,
          activeLabel: get().job?.title ?? targetLabel(get().pack),
          requestedLabel: targetLabel(id),
        },
        conflictCanceling: false,
      });
      return new Promise<boolean>((resolve) => {
        conflictResolve = resolve;
      });
    }

    settle(false);
    set({
      open: true,
      pack: id,
      stage: "confirm",
      percent: 0,
      indeterminate: false,
      message: "",
      logs: [],
      error: null,
      job: null,
    });

    return new Promise<boolean>((resolve) => {
      pendingResolve = resolve;
    });
  },

  resolveConflict: async (action) => {
    const conflict = get().conflict;
    if (!conflict) return;

    if (action === "keep") {
      set({ conflict: null, conflictCanceling: false });
      settleConflict(false);
      return;
    }

    set({ conflictCanceling: true, message: t("jobs:aiDeps.canceling"), indeterminate: true });
    const inFlight = activeInstallRun;
    await invoke("abort_ai_install").catch((err) =>
      logScopedError("aiDepsStore.ts:abort_ai_install", err, { level: "warn" })
    );
    if (inFlight) {
      await inFlight.promise.catch((err) =>
        logScopedError("aiDepsStore.ts:activeInstallPromise", err, { level: "warn" })
      );
    }
    await get().refresh();

    settle(false);
    const nextResolve = conflictResolve;
    conflictResolve = null;
    pendingResolve = nextResolve;

    set({
      conflict: null,
      conflictCanceling: false,
      open: true,
      pack: conflict.requestedPack,
      stage: "confirm",
      percent: 0,
      indeterminate: false,
      message: "",
      logs: [],
      error: null,
      job: null,
    });
  },

  startInstall: async () => {
    const { pack, status, gpuPreference } = get();
    if (!pack || get().stage === "installing") return;

    // driven by hardware, not the installed variant, which made a cpu torch sticky
    const gpu = wantsCudaWheel(status, gpuPreference);
    const backend = gpu ? plannedTorchVariant(status, gpuPreference) : "cpu";
    set({
      stage: "installing",
      percent: 0,
      indeterminate: true,
      message: t("jobs:aiDeps.starting"),
      logs: [],
      error: null,
    });

    const run: ActiveInstallRun = { promise: Promise.resolve(), canceledMinimized: false };
    activeInstallRun = run;
    const promise = (async () => {
      try {
        // gpudecode left out: gpu decoding is its own setting, and the env keeps whatever it has
        const next = await invoke<AiEnvStatus>("install_ai_pack", {
          pack,
          gpu,
          gpuDecode: undefined,
          backend,
        });
        if (activeInstallRun !== run) return;
        const installed = isTargetSatisfied(next, pack);
        if (run.canceledMinimized) {
          activeInstallRun = null;
          settle(false);
          set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null, status: next });
          return;
        }
        set({
          status: next,
          stage: installed ? "done" : "error",
          percent: 100,
          indeterminate: false,
          message: installed ? t("jobs:aiDeps.installed") : t("jobs:aiDeps.packagesMissing"),
          error: installed ? null : t("jobs:aiDeps.packagesMissingError"),
        });
        if (installed) settle(true);
      } catch (err) {
        if (activeInstallRun !== run) return;
        if (run.canceledMinimized) {
          activeInstallRun = null;
          settle(false);
          set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null });
          await get().refresh();
          return;
        }
        const message = String(err);
        activeInstallRun = null;
        set({
          stage: "error",
          indeterminate: false,
          error: message,
          message: t("jobs:aiDeps.installFailed"),
        });
        await get().refresh();
      } finally {
        if (activeInstallRun === run) activeInstallRun = null;
      }
    })();

    run.promise = promise;
    await promise;
  },

  repairGpu: async () => {
    if (get().stage === "installing") {
      set({ open: true });
      return;
    }
    const status = get().status ?? (await get().refresh());
    if (get().stage === "installing") {
      set({ open: true });
      return;
    }
    const installed = (Object.keys(status?.packs ?? {}) as AiPackId[]).filter(
      (id) => status?.packs?.[id],
    );
    // not gated on the gpu probe: an undetected gpu is exactly why this exists
    if (installed.length === 0) return;

    // one call: the backend re-resolves every installed pack onto the cuda wheels
    settle(false);
    set({
      open: true,
      pack: installed[0],
      stage: "installing",
      percent: 0,
      indeterminate: true,
      message: t("jobs:aiDeps.reinstallingGpu"),
      logs: [],
      error: null,
      job: { title: t("jobs:aiDeps.gpuSupport"), done: t("jobs:aiDeps.gpuSupportInstalled") },
    });

    const run: ActiveInstallRun = { promise: Promise.resolve(), canceledMinimized: false };
    activeInstallRun = run;
    const promise = (async () => {
      try {
        const targetBackend =
          status?.recommendedBackend && status.recommendedBackend !== "cpu"
            ? status.recommendedBackend
            : "cuda";
        const next = await invoke<AiEnvStatus>("install_ai_pack", {
          pack: installed[0],
          gpu: true,
          // a torch repair leaves the gpu decode profile as it is
          gpuDecode: undefined,
          backend: targetBackend,
        });
        if (activeInstallRun !== run) return;
        if (run.canceledMinimized) {
          activeInstallRun = null;
          settle(false);
          set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null, status: next });
          return;
        }
        const gpuActive = Boolean(next.torchVariant && next.torchVariant !== "cpu");
        set({
          status: next,
          stage: gpuActive ? "done" : "error",
          percent: 100,
          indeterminate: false,
          message: gpuActive ? t("jobs:aiDeps.gpuSupportInstalledMsg") : t("jobs:aiDeps.stillCpu"),
          error:
            gpuActive
              ? null
              : t("jobs:aiDeps.stillCpuError"),
        });
        settle(isTargetSatisfied(next, installed[0]));
      } catch (err) {
        if (activeInstallRun !== run) return;
        if (run.canceledMinimized) {
          activeInstallRun = null;
          settle(false);
          set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null });
          await get().refresh();
          return;
        }
        activeInstallRun = null;
        set({
          stage: "error",
          indeterminate: false,
          error: String(err),
          message: t("jobs:aiDeps.reinstallFailed"),
        });
        settle(false);
        await get().refresh();
      } finally {
        if (activeInstallRun === run) activeInstallRun = null;
      }
    })();

    run.promise = promise;
    await promise;
  },

  setGpuDecode: async (enabled) => {
    if (get().stage === "installing") {
      set({ open: true });
      return;
    }
    settle(false);
    set({
      open: true,
      pack: "ml",
      stage: "installing",
      percent: 0,
      indeterminate: true,
      message: enabled ? t("jobs:aiDeps.installingGpuDecode") : t("jobs:aiDeps.removingGpuDecode"),
      logs: [],
      error: null,
      job: enabled
        ? { title: t("jobs:aiDeps.gpuDecode"), done: t("jobs:aiDeps.gpuDecodeInstalled") }
        : { title: t("jobs:aiDeps.removingGpuDecodeTitle"), done: t("jobs:aiDeps.gpuDecodeRemoved") },
    });

    const run: ActiveInstallRun = { promise: Promise.resolve(), canceledMinimized: false };
    activeInstallRun = run;
    const promise = (async () => {
      try {
        // nelux needs the cuda build, so turning it on always asks for it
        const next = await invoke<AiEnvStatus>("install_ai_pack", {
          pack: "ml",
          gpu: true,
          gpuDecode: enabled,
          backend: "cuda",
        });
        if (activeInstallRun !== run) return;
        if (run.canceledMinimized) {
          activeInstallRun = null;
          settle(false);
          set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null, status: next });
          return;
        }
        const ok = next.gpuDecodeInstalled === enabled;
        set({
          status: next,
          stage: ok ? "done" : "error",
          percent: 100,
          indeterminate: false,
          message: ok ? (enabled ? t("jobs:aiDeps.gpuDecodeInstalledMsg") : t("jobs:aiDeps.gpuDecodeRemovedMsg")) : t("jobs:aiDeps.nothingChanged"),
          error: ok ? null : enabled ? t("jobs:aiDeps.neluxMissing") : t("jobs:aiDeps.neluxStillInstalled"),
        });
        settle(isTargetSatisfied(next, "ml"));
      } catch (err) {
        if (activeInstallRun !== run) return;
        if (run.canceledMinimized) {
          activeInstallRun = null;
          settle(false);
          set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null });
          await get().refresh();
          return;
        }
        activeInstallRun = null;
        set({
          stage: "error",
          indeterminate: false,
          error: String(err),
          message: enabled ? t("jobs:aiDeps.installFailed") : t("jobs:aiDeps.removalFailed"),
        });
        settle(false);
        await get().refresh();
      } finally {
        if (activeInstallRun === run) activeInstallRun = null;
      }
    })();

    run.promise = promise;
    await promise;
  },

  cancel: () => {
    const targetRun = activeInstallRun;
    const wasMinimized = !get().open;
    if (wasMinimized && targetRun) targetRun.canceledMinimized = true;
    set({ message: t("jobs:aiDeps.canceling"), indeterminate: true });
    invoke("abort_ai_install")
      .catch((err) => logScopedError("aiDepsStore.ts:cancelInstall:abort_ai_install", err, { level: "warn" }))
      .finally(() => {
        if (wasMinimized) {
          if (targetRun && activeInstallRun === targetRun) {
            // detach the unwinding run so its late completion/error can never clobber a newly opened install
            activeInstallRun = null;
            settle(false);
            set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null });
          } else if (!targetRun && !activeInstallRun && get().stage === "installing" && !get().open) {
            settle(false);
            set({ open: false, pack: null, stage: "confirm", indeterminate: false, job: null });
          }
        }
        void get().refresh();
      });
  },

  close: () => {
    settle(get().stage === "done");
    set({ open: false, pack: null });
  },

  minimize: () => {
    set({ open: false });
  },

  openModal: () => {
    set({ open: true });
  },

  applyProgress: (percent, indeterminate, message) =>
    set((s) => (s.stage === "installing" ? { percent, indeterminate, message } : {})),

  pushLog: (line) =>
    set((s) => {
      const logs = [...s.logs, line];
      return { logs: logs.length > MAX_LOGS ? logs.slice(logs.length - MAX_LOGS) : logs };
    }),
}));
