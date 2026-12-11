import { invoke } from "@tauri-apps/api/core";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { getConsoleLogsSnapshot, serializeConsoleLogs } from "./appConsole";

export type CrashErrorReportInput = {
  category: string;
  message: string;
  stack?: string;
  videoPath?: string;
};

type PendingRustPanic = {
  category: string;
  errorMessage: string;
  stackTrace?: string | null;
};

export function errorStack(err: unknown): string | undefined {
  return err instanceof Error && err.stack ? err.stack : undefined;
}

const MAX_REPORTS_PER_SESSION = 3;
const COOLDOWN_MS = 60_000;
const CONSOLE_TAIL_LINES = 80;

const sentFingerprints = new Set<string>();
let reportsSentThisSession = 0;
let lastReportTimestamp = 0;
let initialized = false;

function buildSessionKey(category: string, message: string): string {
  return `${category.trim().toLowerCase()}::${message.trim().replace(/\s+/g, " ").toLowerCase()}`;
}

export async function reportCrashError(input: CrashErrorReportInput): Promise<void> {
  if (!useGeneralSettingsStore.getState().autoCrashReporting) {
    return;
  }
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return;
  }

  const message = input.message.trim();
  if (!message) {
    return;
  }

  const category = input.category.trim() || "runtime_error";
  const key = buildSessionKey(category, message);
  if (sentFingerprints.has(key)) {
    return;
  }

  const now = Date.now();
  if (reportsSentThisSession >= MAX_REPORTS_PER_SESSION) {
    return;
  }
  if (lastReportTimestamp > 0 && now - lastReportTimestamp < COOLDOWN_MS) {
    return;
  }

  sentFingerprints.add(key);
  reportsSentThisSession += 1;
  lastReportTimestamp = now;

  const recentLogs = getConsoleLogsSnapshot().slice(-CONSOLE_TAIL_LINES);
  const consoleLogs = recentLogs.length > 0 ? serializeConsoleLogs(recentLogs) : undefined;

  try {
    await invoke("submit_crash_report", {
      request: {
        category,
        errorMessage: message,
        stackTrace: input.stack?.trim() || undefined,
        consoleLogs,
        videoPath: input.videoPath?.trim() || undefined,
      },
    });
  } catch {
    // Crash reporting must never cause secondary errors or interrupt the user.
  }
}

export function initCrashReporter(): void {
  if (initialized || typeof window === "undefined") {
    return;
  }
  initialized = true;

  if ("__TAURI_INTERNALS__" in window) {
    window.setTimeout(() => {
      void (async () => {
        try {
          const pending = await invoke<PendingRustPanic | null>("take_pending_rust_panic");
          if (pending && useGeneralSettingsStore.getState().autoCrashReporting) {
            await reportCrashError({
              category: pending.category || "rust_panic",
              message: pending.errorMessage,
              stack: pending.stackTrace ?? undefined,
            });
          }
        } catch {
          // Ignore startup panic flush failures.
        }
      })();
    }, 1500);
  }

  window.addEventListener("error", (event: ErrorEvent) => {
    const err = event.error instanceof Error ? event.error : undefined;
    const message = err?.message || event.message || "Unhandled window error";
    const stack = err?.stack || (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined);

    void reportCrashError({
      category: "frontend_error",
      message,
      stack,
    });
  });

  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : "Unhandled promise rejection";
    const stack = reason instanceof Error ? reason.stack : undefined;

    void reportCrashError({
      category: "unhandled_rejection",
      message,
      stack,
    });
  });
}
