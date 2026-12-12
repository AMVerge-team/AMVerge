import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { StartupNotification } from "../components/dialogs/StartupNotificationModal";
import { logScopedError } from "../utils/errorHandling";

const DISMISSED_NOTIFICATIONS_KEY = "amverge.dismissedStartupNotifications";

export function readDismissedStartupNotifications(): Set<string> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_NOTIFICATIONS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch (err) {
    logScopedError("useRemoteStartupNotification.ts:readDismissed", err, { level: "warn" });
    return new Set();
  }
}

export function persistDismissedStartupNotification(id: string): void {
  try {
    const next = readDismissedStartupNotifications();
    next.add(id);
    // keep only the latest 50 dismissed IDs
    const trimmed = [...next].slice(-50);
    window.localStorage.setItem(DISMISSED_NOTIFICATIONS_KEY, JSON.stringify(trimmed));
  } catch (err) {
    logScopedError("useRemoteStartupNotification.ts:persistDismissed", err, {
      level: "warn",
      context: { id },
    });
  }
}

export default function useRemoteStartupNotification(): StartupNotification | null {
  const [notification, setNotification] = useState<StartupNotification | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }

    let cancelled = false;

    const load = async () => {
      try {
        const fetched = await invoke<StartupNotification | null>("fetch_startup_notification");
        if (cancelled || !fetched) {
          return;
        }

        const dismissed = readDismissedStartupNotifications();
        if (dismissed.has(fetched.id)) {
          return;
        }

        setNotification({
          ...fetched,
          mode: "default",
        });
      } catch (err) {
        logScopedError("useRemoteStartupNotification.ts:fetch_startup_notification", err, {
          level: "warn",
        });
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, []);

  return notification;
}
