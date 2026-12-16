import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";

import type { DropdownOption } from "../components/common/Dropdown";
import { useAiDepsStore } from "../stores/aiDepsStore";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { logScopedError } from "../utils/errorHandling";

export type AiComputeDeviceOption = {
  id: string;
  backend: string;
  index: number | null;
  name: string;
  vramGb: number;
  isIntegrated: boolean;
  label: string;
};

export type AiComputeDevicesPayload = {
  recommended: string;
  devices: AiComputeDeviceOption[];
};

const BACKEND_SHORT_LABELS: Record<string, string> = {
  cuda: "NVIDIA CUDA",
  rocm: "AMD ROCm",
  xpu: "Intel XPU",
  dml: "DirectML GPU",
  mps: "Apple Metal (MPS)",
  cpu: "CPU",
};

/** Synchronize selected compute device across store, Rust env state, and warm daemon. */
export function selectAiComputeDevice(device: string): void {
  const normalized = device.trim().toLowerCase() || "auto";
  useGeneralSettingsStore.getState().setScoutComputeDevice(normalized);
  void invoke("set_ai_compute_device", { device: normalized }).catch((err) => {
    console.warn("Failed to set AI compute device:", err);
  });
}

export type AiComputeDevicesResult = {
  options: DropdownOption<string>[];
  gpuCount: number;
  showDeviceSelector: boolean;
};

/** Enumerate detected GPUs and build user-friendly dropdown options for Settings. */
export function useAiComputeDevices(selectedDevice: string): AiComputeDevicesResult {
  const { t } = useTranslation("settings");
  const aiStatus = useAiDepsStore((s) => s.status);
  const [payload, setPayload] = useState<AiComputeDevicesPayload | null>(null);

  useEffect(() => {
    let cancelled = false;
    void invoke<AiComputeDevicesPayload>("list_ai_compute_devices")
      .then((res) => {
        if (!cancelled) setPayload(res);
      })
      .catch((err) => {
        logScopedError("useAiComputeDevices.ts:list_ai_compute_devices", err, { level: "warn" });
        if (!cancelled) setPayload(null);
      });
    return () => {
      cancelled = true;
    };
  }, [aiStatus?.envReady, aiStatus?.torchVariant]);

  return useMemo(() => {
    const devices = payload?.devices ?? [];
    const recommendedGpu = devices.find((d) => d.id === payload?.recommended && d.backend !== "cpu")
      ?? devices.find((d) => d.backend !== "cpu");
    const cpuDev = devices.find((d) => d.backend === "cpu");

    const autoLabel = recommendedGpu
      ? `Auto (${recommendedGpu.name})`
      : t("options.scoutComputeDevice.auto.label");

    const options: DropdownOption<string>[] = [
      {
        value: "auto",
        label: autoLabel,
        description: t("options.scoutComputeDevice.auto.description"),
      },
    ];

    for (const dev of devices) {
      if (dev.backend === "cpu") continue;
      const parts: string[] = [BACKEND_SHORT_LABELS[dev.backend] ?? dev.backend.toUpperCase()];
      if (dev.vramGb >= 0.5) parts.push(`${dev.vramGb.toFixed(1)} GB VRAM`);
      if (dev.isIntegrated) parts.push("Integrated GPU");
      options.push({
        value: dev.id,
        label: dev.label,
        description: parts.join(" · "),
      });
    }

    if (selectedDevice === "gpu") {
      options.push({
        value: "gpu",
        label: t("options.scoutComputeDevice.gpu.label"),
        description: t("options.scoutComputeDevice.gpu.description"),
      });
    } else if (
      selectedDevice &&
      selectedDevice !== "auto" &&
      selectedDevice !== "cpu" &&
      !options.some((o) => o.value === selectedDevice)
    ) {
      options.push({
        value: selectedDevice,
        label: selectedDevice.toUpperCase(),
        description: "Saved device (not currently detected; Auto fallback applies)",
      });
    }

    options.push({
      value: "cpu",
      label: cpuDev ? cpuDev.label : t("options.scoutComputeDevice.cpu.label"),
      description: t("options.scoutComputeDevice.cpu.description"),
    });

    const gpuCount = devices.filter((d) => d.backend !== "cpu").length;
    const showDeviceSelector =
      gpuCount > 1 || (selectedDevice !== "" && selectedDevice !== "auto");

    return { options, gpuCount, showDeviceSelector };
  }, [payload, selectedDevice, t]);
}
