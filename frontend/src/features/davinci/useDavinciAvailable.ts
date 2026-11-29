import { useEffect, useState } from "react";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { detectDavinciResolve } from "./resolveImport";

/** whether resolve is on this machine (free and studio are indistinguishable on disk) */
export function useDavinciInstalled(): boolean {
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    let alive = true;
    void detectDavinciResolve().then((detection) => {
      if (alive) setInstalled(Boolean(detection?.installed));
    });
    return () => {
      alive = false;
    };
  }, []);

  return installed;
}

/** whether to offer resolve export: feature on and resolve installed */
export function useDavinciAvailable(): boolean {
  const enabled = useGeneralSettingsStore((s) => s.davinciResolveEnabled);
  const installed = useDavinciInstalled();
  return enabled && installed;
}
