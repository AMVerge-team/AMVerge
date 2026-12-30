import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import { useUIStateStore } from "../stores/UIStore";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useSceneScoutStore } from "../stores/sceneScoutStore";
import { useCharacterStore } from "../stores/characterStore";
import { useEpisodePanelRuntimeStore } from "../stores/episodeStore";
import { TUTORIAL_DB_PATH } from "../features/sceneScout/tutorialDemo";
import { ScenepacksPanel } from "../components/sidebar/scenepacks/ScenepacksPanel";
import { ScenepackHeader } from "../components/sidebar/scenepacks/ScenepackHeader";
import ScenepackThumbnailModal from "../components/sidebar/scenepacks/ScenepackThumbnailModal";
import { SceneScoutPanel } from "../components/sceneScout/SceneScoutPanel";
import { UpgradeDatabaseModal } from "../components/sceneScout/UpgradeDatabaseModal";
import { SceneScoutHero } from "../components/sceneScout/SceneScoutHero";
import { SceneScoutToolbar } from "../components/sceneScout/SceneScoutToolbar";
import { SceneScoutSearchView } from "../components/sceneScout/SceneScoutSearchView";
import { SceneScoutFlowToolbar } from "../components/sceneScout/flow/SceneScoutFlowToolbar";
import { SceneScoutFlowView } from "../components/sceneScout/flow/SceneScoutFlowView";
import { ScoutSettingsButton } from "../components/sceneScout/ScoutSettingsButton";
import CharacterBuildModal from "../components/scenepacks/CharacterBuildModal";
import QuickMenu from "../components/menu/QuickMenu";
import { SceneScoutTour } from "../components/sceneScout/SceneScoutTour";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("VIS-3 Scenepacks & Scene Scout visual/UX regressions", () => {
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    clearMocks();
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!HTMLElement.prototype.scrollTo) {
      HTMLElement.prototype.scrollTo = () => {};
    }
    mockIPC((cmd) => {
      if (cmd === "scout_list_databases") return useSceneScoutStore.getState().databases;
      if (cmd === "scout_list_videos") return [];
      if (cmd === "scout_status") {
        return {
          modelAvailable: true,
          modelVersion: "siglip2-base",
          device: "cpu",
          root: "/mock/scout",
          databaseCount: 0,
        };
      }
      if (cmd === "ai_env_status") {
        return { managed: true, installed: true, packs: { ml: true, scout: true, characters: true } };
      }
      return null;
    }, { shouldMockEvents: true });

    const internals = (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__;
    internals.convertFileSrc = (p: string, proto = "asset") => `${proto}://localhost/${encodeURIComponent(p)}`;
    internals.metadata = {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    };

    useAppStateStore.setState({ ...DEFAULT_APP_STATE });
    useUIStateStore.setState({
      activePage: "scenepacks",
      quickMenuOpen: false,
      settingsOpen: false,
      menuOpen: false,
      toolsOpen: false,
      commandPaletteOpen: false,
    });
    useScenepacksStore.getState().resetScenepacks();
    useSceneScoutStore.setState({
      databases: [],
      selectedDatabases: [],
      highlightedDatabases: [],
      openedDatabase: null,
      videos: [],
      videosByDatabase: {},
      expandedDatabases: {},
      upgradingPaths: [],
      pendingUpgradePrompt: null,
      error: null,
      flowError: null,
      results: [],
      flowResults: [],
      tutorialStep: null,
      heroDismissed: false,
      mode: "search",
    });
    useCharacterStore.setState({
      modalOpen: false,
      scanning: false,
      resultsByScope: {},
      lastCompletedScanScopeKey: null,
      scanEpisodeIds: [],
    });

    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container?.remove();
    container = null;
    clearMocks();
  });

  it("VIS-SP-03: preserves remote https cover URLs via mediaSrc and falls back to icon on load error", () => {
    const remoteThumb = "https://amverge.tsukyio.com/tutorial/sword-fight.jpg";
    useScenepacksStore.setState({
      scenepacks: [
        {
          id: "sp-remote",
          name: "Tutorial Pack",
          folderId: null,
          createdAt: 1,
          thumbnail: remoteThumb,
          clips: [],
        },
      ],
    });

    const root = createRoot(container!);
    act(() => {
      root.render(createElement(ScenepacksPanel));
    });

    const img = container!.querySelector<HTMLImageElement>("img.scenepack-thumbnail");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe(remoteThumb);

    act(() => {
      img!.dispatchEvent(new Event("error"));
    });

    expect(container!.querySelector("img.scenepack-thumbnail")).toBeNull();
    expect(container!.querySelector(".scenepack-row-icon")).not.toBeNull();

    act(() => {
      root.render(
        createElement(ScenepackThumbnailModal, {
          scenepackId: "sp-remote",
          currentThumbnail: remoteThumb,
          onClose: () => {},
          onSaved: () => {},
        })
      );
    });

    const preview = container!.querySelector<HTMLImageElement>("img.scenepack-thumb-preview");
    expect(preview?.getAttribute("src")).toBe(remoteThumb);

    act(() => {
      root.unmount();
    });
  });

  it("VIS-SS-01 & VIS-SS-03: renders Search and Flow errors in full-width view banners instead of single-line toolbars", () => {
    useSceneScoutStore.setState({
      error: "Search error message that would crush in toolbar",
      flowError: "Flow error message that previously overflowed VideoPlayer",
    });

    const root = createRoot(container!);
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(SceneScoutToolbar),
          createElement(SceneScoutSearchView),
          createElement(SceneScoutFlowToolbar),
          createElement(SceneScoutFlowView)
        )
      );
    });

    expect(container!.querySelector(".scene-scout-toolbar-error")).toBeNull();
    const viewErrors = container!.querySelectorAll(".scene-scout-view-error .scout-error");
    expect(viewErrors.length).toBe(2);
    expect(viewErrors[0].textContent).toContain("Search error message");
    expect(viewErrors[1].textContent).toContain("Flow error message");

    act(() => {
      root.unmount();
    });
  });

  it("VIS-SS-04: preserves v4 upgrade prompt flow for legacy DBs while surfacing unsupported_newer and upgrading states", async () => {
    useSceneScoutStore.setState({
      databases: [
        {
          name: "Legacy v3",
          path: "/mock/legacy.scoutdb",
          videoCount: 4,
          sceneCount: 120,
          sizeBytes: 1024,
          modelVersion: "siglip-v1",
          createdAt: null,
          schemaVersion: 3,
          schemaStatus: "needs_upgrade",
        },
        {
          name: "Newer v9",
          path: "/mock/newer.scoutdb",
          videoCount: 2,
          sceneCount: 50,
          sizeBytes: 1024,
          modelVersion: "siglip3",
          createdAt: null,
          schemaVersion: 9,
          schemaStatus: "unsupported_newer",
        },
      ],
    });

    const root = createRoot(container!);
    await act(async () => {
      root.render(
        createElement("div", null, createElement(SceneScoutPanel), createElement(UpgradeDatabaseModal))
      );
      await Promise.resolve();
    });

    // Legacy v3 uses #275's upgrade badge + clickable toggle to open UpgradeDatabaseModal
    const upgradeBadge = container!.querySelector<HTMLButtonElement>(".scout-upgrade-badge");
    const unsupportedBadge = container!.querySelector(".scout-schema-badge.is-unsupported");
    expect(upgradeBadge?.textContent).toBe("v3");
    expect(unsupportedBadge?.textContent).toBe("v9");

    // Only unsupported_newer disables the search toggle and dims the row
    const disabledToggles = container!.querySelectorAll(".scout-active-toggle:disabled");
    expect(disabledToggles.length).toBe(1);
    expect(container!.querySelectorAll(".scene-scout-db-row.is-unsupported").length).toBe(1);

    await act(async () => {
      upgradeBadge!.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(useSceneScoutStore.getState().pendingUpgradePrompt?.databases.map((d) => d.path)).toEqual([
      "/mock/legacy.scoutdb",
    ]);
    expect(document.body.querySelector(".scene-scout-upgrade-modal")).not.toBeNull();

    // Background auto-upgrade swaps the clickable badge for a status pill and disables the toggle
    await act(async () => {
      useSceneScoutStore.setState({
        pendingUpgradePrompt: null,
        upgradingPaths: ["/mock/legacy.scoutdb"],
      });
      await Promise.resolve();
    });
    expect(container!.querySelector(".scout-upgrade-badge")).toBeNull();
    expect(container!.querySelector(".scout-schema-badge.is-upgrade")?.textContent).toBe("Upgrading…");
    expect(container!.querySelectorAll(".scout-active-toggle:disabled").length).toBe(2);

    await act(async () => {
      root.unmount();
    });

    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const { readFileSync } = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (path: string, encoding: "utf8") => string;
    };
    const { resolve } = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const sceneScoutCss = readFileSync(resolve(cwd, "src/styles/sceneScout.css"), "utf8");
    expect(sceneScoutCss).toMatch(/\.scout-schema-badge\s*\{[^}]*cursor:\s*default;/);
    expect(sceneScoutCss).toMatch(/button\.scout-schema-badge\s*\{[^}]*cursor:\s*pointer;/);
  });

  it("VIS-SS-05: sets highlightedDatabases in tutorialCreateCollection, falls back in SceneScoutHero, and focuses clip src in Tour Step 5", () => {
    useSceneScoutStore.getState().tutorialCreateCollection("Demo Anime");
    expect(useSceneScoutStore.getState().highlightedDatabases).toEqual([TUTORIAL_DB_PATH]);

    // Even if highlightedDatabases is cleared, Hero still targets the ready opened/selected collection
    useSceneScoutStore.setState({ highlightedDatabases: [] });
    const root = createRoot(container!);
    act(() => {
      root.render(createElement(SceneScoutHero));
    });
    expect(container!.textContent).toContain("2. Add videos to Demo Anime");
    expect(container!.textContent).not.toContain("2. Create a collection, then add videos to it");

    // Verify SceneScoutTour Step 4 Next sets BOTH focusedClip and focusedClipId
    act(() => {
      root.render(createElement(SceneScoutTour));
    });
    // Advance welcome -> step1 -> step2 -> step3 -> step4 -> step5
    for (let i = 0; i < 5; i++) {
      const nextBtn = document.querySelector<HTMLButtonElement>(".spotlight-tour-btn.is-primary");
      expect(nextBtn).not.toBeNull();
      act(() => {
        nextBtn!.click();
      });
    }
    expect(useAppStateStore.getState().focusedClipId).not.toBeNull();
    expect(useAppStateStore.getState().focusedClip).not.toBeNull();

    act(() => {
      root.unmount();
    });
  });

  it("VIS-SP-04: Escape cancels ScenepackHeader inline rename without opening QuickMenu and peels nested popovers cleanly", () => {
    const pack = { id: "p1", name: "Action Pack", folderId: null, createdAt: 1, clips: [] };
    const root = createRoot(container!);

    // 1. ScenepackHeader inline rename Escape must NOT open QuickMenu
    act(() => {
      root.render(
        createElement("div", null, createElement(ScenepackHeader, { pack }), createElement(QuickMenu))
      );
    });
    const titleBtn = container!.querySelector<HTMLButtonElement>(".sp-open-title-btn");
    act(() => {
      titleBtn!.click();
    });
    expect(container!.querySelector(".sp-open-rename-input")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container!.querySelector(".sp-open-rename-input")).toBeNull();
    expect(useUIStateStore.getState().quickMenuOpen).toBe(false);

    // 2. ScoutSettingsButton Custom Top-K Escape exits input without closing popover
    act(() => {
      root.render(createElement(ScoutSettingsButton, { rerun: () => {} }));
    });
    act(() => {
      container!.querySelector<HTMLButtonElement>(".scene-scout-settings-toggle")!.click();
    });
    expect(document.querySelector(".scene-scout-options-pop")).not.toBeNull();
    act(() => {
      document.querySelector<HTMLElement>(".scene-scout-options-pop .dropdown-trigger")!.click();
    });
    const customOpt = Array.from(document.querySelectorAll<HTMLElement>(".dropdown-item")).find((el) =>
      /custom/i.test(el.textContent || "")
    );
    act(() => {
      customOpt!.click();
    });
    expect(document.querySelector(".scene-scout-topk-input")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector(".scene-scout-topk-input")).toBeNull();
    expect(document.querySelector(".scene-scout-options-pop")).not.toBeNull();

    // 3. CharacterBuildModal Escape peels AniList popover and Cover Picker before closing modal
    useEpisodePanelRuntimeStore.setState({
      episodes: [
        {
          id: "ep1",
          displayName: "Ep 1",
          videoPath: "/v/ep1.mp4",
          folderId: null,
          importedAt: 1,
          clips: [
            {
              id: "c1",
              src: "/v/ep1.mp4",
              clipPath: "/v/ep1.mp4",
              thumbnail: "/v/ep1.jpg",
              originalPath: "/v/ep1.mp4",
              sceneIndex: 0,
              startSec: 0,
              endSec: 4,
            },
          ],
        },
      ],
      openedEpisodeId: "ep1",
    });
    useCharacterStore.setState({
      modalOpen: true,
      lastCompletedScanScopeKey: "ep1",
      scanEpisodeIds: ["ep1"],
      resultsByScope: {
        ep1: {
          dbPath: "/mock/c.db",
          characters: [
            {
              id: "ch1",
              name: "Gojo",
              thumbnailPath: "/v/ep1.jpg",
              sceneCount: 1,
              totalDurationSec: 4,
              avgQuality: 0.9,
              scenes: [
                {
                  episodeId: "ep1",
                  episodeName: "Ep 1",
                  sourcePath: "/v/ep1.mp4",
                  clipId: "c1",
                  clipPath: "/v/ep1.mp4",
                  thumbPath: "/v/ep1.jpg",
                  startSec: 0,
                  endSec: 4,
                  durationSec: 4,
                  quality: 0.9,
                  faceScale: 0.25,
                  solo: true,
                  score: 0.9,
                },
              ],
            },
          ],
        },
      },
    });
    act(() => {
      root.render(createElement(CharacterBuildModal));
    });
    act(() => {
      document.querySelector<HTMLButtonElement>(".char-autoname-caret")!.click();
    });
    expect(document.querySelector(".char-anilist-popover")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector(".char-anilist-popover")).toBeNull();
    expect(useCharacterStore.getState().modalOpen).toBe(true);

    act(() => {
      document.querySelector<HTMLButtonElement>(".char-card-cover-btn")!.click();
    });
    expect(document.querySelector(".char-cover-picker")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector(".char-cover-picker")).toBeNull();
    expect(useCharacterStore.getState().modalOpen).toBe(true);

    act(() => {
      root.unmount();
    });
  });
});
