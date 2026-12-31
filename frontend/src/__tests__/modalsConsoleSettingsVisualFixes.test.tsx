import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(() => Promise.resolve(null)),
}));

import Console from "../components/menu/Console";
import { ConfirmModal } from "../components/settings/general/ConfirmModal";
import EventCard from "../components/events/EventCard";
import { resolveEventGridColumns } from "../components/events/EventsBrowser";
import AiInstallModal from "../components/jobs/AiInstallModal";
import StorageMoveModal from "../components/jobs/StorageMoveModal";
import { addConsoleLog, clearConsoleLogs } from "../utils/appConsole";
import { useAiDepsStore } from "../stores/aiDepsStore";
import { useStorageMoveStore } from "../stores/storageMoveStore";
import { useEventsStore } from "../stores/eventsStore";
import type { CommunityEvent } from "../components/events/types";

function mount(element: ReactElement): { container: HTMLDivElement; rerender: (next: ReactElement) => void; unmount: () => void } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    rerender(next: ReactElement) {
      act(() => {
        root.render(next);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function readZIndex(css: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{[^}]*z-index:\\s*(\\d+)`));
  return match ? Number(match[1]) : -1;
}

describe("VIS-4 modals, console, settings, and events visual fixes", () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    clearConsoleLogs();
    useAiDepsStore.setState({
      open: false,
      pack: null,
      stage: "confirm",
      percent: 0,
      indeterminate: false,
      message: "",
      logs: [],
      error: null,
      conflict: null,
    });
    useStorageMoveStore.setState({
      open: false,
      stage: null,
      title: "",
      percent: 0,
      indeterminate: false,
      message: "",
      logs: [],
      error: null,
    });
    useEventsStore.setState({ savedEventIds: [] });
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it("Console INFO filter matches log-level entries and renders level-log badge", () => {
    addConsoleLog("frontend", "log", ["App initialized cleanly"]);
    addConsoleLog("rust", "warn", ["Fallback decoder used"]);
    addConsoleLog("python", "error", ["Model hash mismatch"]);

    const view = mount(<Console />);
    cleanups.push(view.unmount);

    expect(view.container.querySelectorAll(".console-line")).toHaveLength(3);
    expect(view.container.querySelector(".console-level-badge.level-log")).not.toBeNull();

    const infoBtn = view.container.querySelector(".console-filter-btn.info") as HTMLButtonElement;
    expect(infoBtn).not.toBeNull();
    act(() => {
      infoBtn.click();
    });

    expect(view.container.querySelectorAll(".console-line")).toHaveLength(1);
    expect(view.container.textContent).toContain("App initialized cleanly");

    const warnBtn = view.container.querySelector(".console-filter-btn.warn") as HTMLButtonElement;
    act(() => {
      warnBtn.click();
    });
    expect(view.container.querySelectorAll(".console-line")).toHaveLength(1);
    expect(view.container.textContent).toContain("Fallback decoder used");
  });

  it("ConfirmModal uses .danger class when danger prop is true and .primary otherwise", () => {
    const view = mount(
      <ConfirmModal
        title="Factory Reset"
        message="Reset all settings?"
        confirmLabel="Reset"
        danger
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    cleanups.push(view.unmount);

    const buttons = Array.from(document.body.querySelectorAll(".episode-modal-actions button"));
    const dangerBtn = buttons.find((b) => b.textContent === "Reset");
    expect(dangerBtn?.className).toContain("danger");
    expect(dangerBtn?.className).not.toContain("primary");

    view.rerender(
      <ConfirmModal
        title="Confirm Action"
        message="Proceed?"
        confirmLabel="Proceed"
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    const updatedButtons = Array.from(document.body.querySelectorAll(".episode-modal-actions button"));
    const primaryBtn = updatedButtons.find((b) => b.textContent === "Proceed");
    expect(primaryBtn?.className).toContain("primary");
    expect(primaryBtn?.className).not.toContain("danger");
  });

  it("EventCard renders zero nested buttons and separates actions from badges", () => {
    const now = Date.now();
    const sampleEvent: CommunityEvent = {
      id: "ev-1",
      title: "Summer AMV Showdown",
      description: "Test description",
      discordInviteUrl: "https://discord.gg/test",
      startsAt: new Date(now - 3600_000).toISOString(),
      endsAt: new Date(now + 86400_000).toISOString(),
      durationHours: 24,
      eventType: "contest",
      status: "approved",
      hostName: "AMVerge Team",
      hostDiscordId: "u-1",
      prizePool: "$500",
      hasThumbnail: false,
      thumbnailUrl: null,
      createdAt: new Date(now - 7200_000).toISOString(),
      updatedAt: new Date(now - 3600_000).toISOString(),
    };

    const view = mount(
      <EventCard
        event={sampleEvent}
        onOpen={() => {}}
        onDelete={() => {}}
        isNew
        isOwn
      />
    );
    cleanups.push(view.unmount);

    expect(view.container.querySelectorAll("button button")).toHaveLength(0);
    const actions = view.container.querySelector(".event-card-actions");
    expect(actions?.querySelector(".event-card-save-btn")).not.toBeNull();
    expect(actions?.querySelector(".event-card-delete")).not.toBeNull();
    const badges = view.container.querySelector(".event-card-badges");
    expect(badges?.querySelector(".event-card-new")).not.toBeNull();
    expect(badges?.querySelector(".event-card-approved")).not.toBeNull();
  });

  it("resolveEventGridColumns clamps columns to keep cards readable in split view", () => {
    expect(resolveEventGridColumns(4, 570)).toBe(2);
    expect(resolveEventGridColumns(4, 1050)).toBe(4);
    expect(resolveEventGridColumns(4, 260)).toBe(1);
    expect(resolveEventGridColumns(1, 1050)).toBe(1);
    expect(resolveEventGridColumns(4, 0)).toBe(4);
  });

  it("AiInstallModal and StorageMoveModal keep progress bars uncollapsed and avoid tofu glyph", () => {
    useAiDepsStore.setState({
      open: true,
      pack: "depth",
      stage: "installing",
      percent: 52,
      indeterminate: false,
      message: "Downloading weights 24.5 MB/s (1.2 GB / 2.3 GB)",
      logs: ["Resolving packages..."],
    });

    const aiView = mount(<AiInstallModal />);
    expect(aiView.container.textContent).not.toContain("🗕");
    expect(aiView.container.querySelector(".pxm-progress-head")).not.toBeNull();
    const aiProgress = aiView.container.querySelector(".pxm-progress");
    expect(aiProgress?.children).toHaveLength(2);
    expect(aiProgress?.children[0].className).toContain("pxm-bar");
    expect(aiProgress?.children[1].className).toContain("pxm-pct");
    aiView.unmount();

    useStorageMoveStore.setState({
      open: true,
      stage: "moving",
      title: "Moving AI Storage",
      percent: 64,
      indeterminate: false,
      message: "Copying 48.2 MB/s (1.8 GB / 2.8 GB)",
      logs: ["Copying venv..."],
    });

    const smView = mount(<StorageMoveModal />);
    cleanups.push(smView.unmount);
    expect(smView.container.textContent).not.toContain("🗕");
    expect(smView.container.querySelector(".pxm-progress-head")).not.toBeNull();
    const smProgress = smView.container.querySelector(".pxm-progress");
    expect(smProgress?.children).toHaveLength(2);
    expect(smProgress?.children[0].className).toContain("pxm-bar");
    expect(smProgress?.children[1].className).toContain("pxm-pct");
  });

  it("maintains overlay z-index ladder, scoped crop disabled rule, console .level-log, settings link styling, and deduplicated shortcuts media query", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const { readFileSync } = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (path: string, encoding: "utf8") => string;
    };
    const { resolve } = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const readCss = (relPath: string) =>
      readFileSync(resolve(cwd, "src/styles", relPath), "utf8");

    const postExportCss = readCss("common/overlays/postExportModal.css");
    const importTerminalCss = readCss("common/overlays/importTerminal.css");
    const sidebarCss = readCss("sidebar.css");
    const baseCss = readCss("base.css");
    const eventsBrowserCss = readCss("events/browser.css");
    const aiInstallCss = readCss("common/overlays/aiInstall.css");
    const sceneScoutCss = readCss("sceneScout.css");
    const scenepacksCss = readCss("scenepacks.css");
    const spotlightTourCss = readCss("common/overlays/spotlightTour.css");
    const consoleCss = readCss("menu/console.css");
    const exportProfilesCss = readCss("settings/settings/exportProfiles.css");
    const cropModalCss = readCss("settings/cropModal.css");
    const settingsPanelCss = readCss("settings/settings/panel.css");
    const shortcutsModalCss = readCss("shortcutsModal.css");
    const generalSettingsTsx = readFileSync(
      resolve(cwd, "src/components/settings/GeneralSettings.tsx"),
      "utf8"
    );
    const appearanceSectionTsx = readFileSync(
      resolve(cwd, "src/components/settings/AppearanceSection.tsx"),
      "utf8"
    );
    const storageSectionTsx = readFileSync(
      resolve(cwd, "src/components/settings/StorageSection.tsx"),
      "utf8"
    );

    const episodeModalZ = readZIndex(sidebarCss, ".episode-modal-overlay");
    const pxmZ = readZIndex(postExportCss, ".pxm-overlay");
    const loadingZ = readZIndex(importTerminalCss, ".loading-overlay");
    const scoutCtxZ = readZIndex(sceneScoutCss, ".scout-queue-ctx-menu");
    const spAddZ = readZIndex(scenepacksCss, ".sp-add-overlay");
    const spotlightTourZ = readZIndex(spotlightTourCss, ".spotlight-tour");

    expect(episodeModalZ).toBe(10800);
    expect(pxmZ).toBe(10000);
    expect(spAddZ).toBe(10500);
    expect(spotlightTourZ).toBe(11000);
    expect(episodeModalZ).toBeGreaterThan(pxmZ);
    expect(episodeModalZ).toBeGreaterThan(scoutCtxZ);
    expect(episodeModalZ).toBeGreaterThan(spAddZ);
    expect(episodeModalZ).toBeLessThan(spotlightTourZ);
    expect(loadingZ).toBeGreaterThanOrEqual(10000);
    expect(consoleCss).toContain(".level-log");
    expect(exportProfilesCss).toContain(".setting-description a");
    expect(cropModalCss).toContain(".crop-modal-overlay button:disabled");
    expect(cropModalCss).not.toMatch(/^button:disabled\s*\{/m);
    expect(shortcutsModalCss.match(/\.shortcuts-modal-tabs\s*\{/g)).toHaveLength(1);

    const disabledTargets: Array<[string, string]> = [
      [sidebarCss, ".episode-panel-action"],
      [baseCss, ".buttons"],
      [eventsBrowserCss, ".event-secondary-btn"],
      [aiInstallCss, ".aid-link-btn"],
      [sceneScoutCss, ".flow-db-prompt-option"],
    ];

    for (const [css, selector] of disabledTargets) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(css).toMatch(new RegExp(`${escaped}:hover:not\\(:disabled\\)\\s*\\{`));
      expect(css).not.toMatch(new RegExp(`${escaped}:hover\\s*\\{`));
      const disabledMatch = css.match(new RegExp(`${escaped}:disabled\\s*\\{([^}]*)\\}`));
      expect(disabledMatch).not.toBeNull();
      expect(disabledMatch![1]).toMatch(/opacity:\s*0\.45;/);
      expect(disabledMatch![1]).toMatch(/cursor:\s*not-allowed;/);
    }

    const zoomRangeMatch = cropModalCss.match(/\.zoom-section input\[type="range"\]\s*\{([^}]*)\}/);
    expect(zoomRangeMatch).not.toBeNull();
    expect(zoomRangeMatch![1]).not.toContain("accent-color");
    expect(zoomRangeMatch![1]).not.toContain("outline: none");
    expect(cropModalCss).toMatch(/\.zoom-section input\[type="range"\]::-webkit-slider-runnable-track\s*\{[^}]*height:\s*6px;/);
    expect(cropModalCss).toMatch(/\.zoom-section input\[type="range"\]::-webkit-slider-thumb\s*\{[^}]*height:\s*16px;[^}]*width:\s*16px;/);
    expect(cropModalCss).toMatch(/\.zoom-section input\[type="range"\]::-moz-range-thumb\s*\{[^}]*height:\s*16px;[^}]*width:\s*16px;[^}]*box-shadow:\s*0 0 10px var\(--accent\);/);

    expect(generalSettingsTsx).not.toContain("borderColor:");
    for (const src of [generalSettingsTsx, appearanceSectionTsx, storageSectionTsx]) {
      expect(src).not.toMatch(/color:\s*["']red["']/);
    }
    expect(settingsPanelCss).toMatch(/\.buttons\.emergency\s*\{[^}]*border-color:\s*rgba\(220,\s*53,\s*69,\s*0\.65\);/);
    expect(settingsPanelCss).toMatch(/\.buttons\.emergency:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*rgba\(220,\s*53,\s*69,\s*0\.85\);/);

    expect(eventsBrowserCss).toMatch(/\.events-grid\.is-list\s+\.event-card-badges\s*\{[^}]*top:\s*6px;[^}]*bottom:\s*auto;/);
  });
});
