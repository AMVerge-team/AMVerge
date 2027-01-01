import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import "./styles/index.css";
import { initConsoleCapture } from "./utils/appConsole";
import { initCrashReporter } from "./utils/crashReporter";
import { applyThemeSettings, useThemeSettingsStore } from "./stores/settingsStore";
import { importFromV1 } from "./features/migration/importV1";
import { waitForEpisodes } from "./stores/episodeStore";
import { rebaseStoragePaths } from "./features/storage/rebaseStoragePaths";
import { restoreLastOpenedEpisode } from "./hooks/useEpisodePanelState";
import { askNotice, showNotice } from "./features/notice/notice";
import { initI18n, t, waitForI18n } from "./i18n";

initConsoleCapture();
initCrashReporter();
// macos uses the native window frame and traffic lights
if (navigator.userAgent.includes("Mac OS X")) document.documentElement.dataset.platform = "mac";
initI18n();

async function maybeCheckForUpdatesOnStartup() {
  // in dev builds (`import.meta.env.DEV`) or without tauri internals, skip update checking:
  // dev mode has no packaged bundle/updater artifacts, and testing unreleased platforms
  // (like linux before its first release) would otherwise fail with target not found
  if (import.meta.env.DEV || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return;
  }

  await waitForI18n();

  try {
    const { check } = await import("@tauri-apps/plugin-updater");

    const update = await check();
    if (!update) return;

    const ok = await askNotice(
      t("app:updater.title"),
      t("app:updater.available", { version: update.version }),
      t("app:updater.install"),
    );

    if (!ok) return;

    console.log(`[updater] starting install for v${update.version}`);
    await showNotice(
      t("app:updater.title"),
      t("app:updater.starting", { version: update.version }),
    );

    await update.downloadAndInstall();
    console.log(`[updater] install finished for v${update.version}`);

    await showNotice(
      t("app:updater.installedTitle"),
      t("app:updater.installed", { version: update.version }),
    );
  } catch (error) {
    // show a visible error instead of silently dismissing the update flow
    const errorText = error instanceof Error ? `${error.name}: ${error.message}` : t("app:updater.genericError");
    console.error("[updater] update flow failed:", error);
    await showNotice(t("app:updater.failedTitle"), t("app:updater.failed", { error: errorText }));
  }
}

void maybeCheckForUpdatesOnStartup();

// applies the theme before the first paint so the splash never flashes the default accent
async function bootstrap() {
  // the logo font loads before the first paint, or the wordmark flashes in the fallback font
  const logoFont = Promise.race([
    document.fonts.load("1em 'Jersey 10'", "AMVerge").catch(() => []),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);

  // the episode list and active locale load asynchronously; the app reads both on its first render
  await Promise.all([waitForI18n(), waitForEpisodes(), logoFont]);

  // before the first render, so every store starts out already holding what came over from v1
  try {
    await importFromV1();
  } catch (err) {
    console.error("[migration] import from AMVerge 1 failed", err);
  }

  // repairs paths an earlier storage move left pointing at the wrong folder; a correct library writes nothing
  if ("__TAURI_INTERNALS__" in window) {
    try {
      await rebaseStoragePaths();
    } catch (err) {
      console.error("[storage] could not check episode paths", err);
    }
  }

  // the last session's episode is open from the first frame, on any page, so the launch reveal plays it
  try {
    restoreLastOpenedEpisode();
  } catch (err) {
    console.warn("Could not reopen the last episode", err);
  }

  try {
    applyThemeSettings(useThemeSettingsStore.getState());
  } catch (err) {
    console.warn("Could not pre-apply theme settings", err);
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void bootstrap();
