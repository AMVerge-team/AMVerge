import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, expect, it, vi } from "vitest";
import PreviewContainer from "../components/previewPanel/PreviewContainer";
import {
  SendToAfterEffects,
  isAfterEffectsSupportedPlatform,
  resolveAfterEffectsScene,
} from "../components/previewPanel/SendToAfterEffects";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import { DEFAULT_UI_STATE, useUIStateStore } from "../stores/UIStore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalUA = navigator.userAgent;
const originalPlatform = navigator.platform;

function setNavigator(userAgent: string, platform = "") {
  Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });
  Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
}

afterEach(() => {
  setNavigator(originalUA, originalPlatform);
  delete document.documentElement.dataset.platform;
  useUIStateStore.setState({ ...DEFAULT_UI_STATE });
  useAppStateStore.setState({ ...DEFAULT_APP_STATE, selectedClips: new Set(), selectedClipsByEpisode: {} });
  clearMocks();
});

it("sends the latest preview range without rounding, and ignores an empty preview", async () => {
  const ipc = vi.fn(() => null);
  mockIPC(ipc);
  const container = document.createElement("div");
  const root = createRoot(container);
  const scene = { videoPath: "D:\\映像\\episode.mkv", startSec: 8102.219, endSec: 8107.683 };
  const shortcut = () => window.dispatchEvent(new KeyboardEvent("keydown", {
    ctrlKey: true, altKey: true, code: "KeyJ",
  }));
  try {
    await act(async () => root.render(createElement(SendToAfterEffects, { scene: null })));
    expect(container.querySelector("button")?.disabled).toBe(true);
    shortcut();
    expect(ipc).not.toHaveBeenCalled();
    await act(async () => root.render(createElement(SendToAfterEffects, { scene })));
    await act(async () => { container.querySelector("button")!.click(); });
    expect(ipc).toHaveBeenCalledWith("send_scene_to_after_effects", scene);
    const next = { ...scene, videoPath: "D:\\other.mkv", startSec: 0, endSec: 3.2 };
    await act(async () => root.render(createElement(SendToAfterEffects, { scene: next })));
    await act(async () => { shortcut(); });
    expect(ipc).toHaveBeenLastCalledWith("send_scene_to_after_effects", next);
    expect(ipc).toHaveBeenCalledTimes(2);
    await act(async () => root.render(createElement(SendToAfterEffects, { scene: next, active: false })));
    await act(async () => { shortcut(); });
    expect(ipc).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("resolves Scene Scout source ranges even when clipPath is set, while skipping remote or merged clips", () => {
  expect(
    resolveAfterEffectsScene({
      database: "frieren.scoutdb",
      src: "/Users/editor/ep01.mkv",
      originalPath: "/Users/editor/ep01.mkv",
      startSec: 12.25,
      endSec: 18.75,
    }),
  ).toEqual({ videoPath: "/Users/editor/ep01.mkv", startSec: 12.25, endSec: 18.75 });

  expect(
    resolveAfterEffectsScene({
      database: "frieren.scoutdb",
      src: "/Users/editor/cut_scene.mp4",
      originalPath: "/Users/editor/ep01.mkv",
      startSec: 12.25,
      endSec: 18.75,
    }),
  ).toEqual({ videoPath: "/Users/editor/ep01.mkv", startSec: 12.25, endSec: 18.75 });

  expect(
    resolveAfterEffectsScene({
      database: "Demo Anime",
      src: "https://amverge.tsukyio.com/tutorial/sword-fight.mp4",
      originalPath: "https://amverge.tsukyio.com/tutorial/sword-fight.mp4",
      startSec: 0,
      endSec: 4.5,
    }),
  ).toBeNull();

  expect(
    resolveAfterEffectsScene({
      database: "frieren.scoutdb",
      src: "/Users/editor/ep01.mkv",
      startSec: 0,
      endSec: 5,
      mergedSrcs: ["/a.mp4", "/b.mp4"],
    }),
  ).toBeNull();

  expect(
    resolveAfterEffectsScene({
      src: "/Users/editor/ep01.mkv",
      startSec: 0,
      endSec: 5,
    }),
  ).toBeNull();
});

it("enables After Effects support on Windows and macOS only", () => {
  setNavigator("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32");
  expect(isAfterEffectsSupportedPlatform()).toBe(true);

  setNavigator("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel");
  expect(isAfterEffectsSupportedPlatform()).toBe(true);

  setNavigator("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15", "Linux x86_64");
  expect(isAfterEffectsSupportedPlatform()).toBe(false);
});

it("uses Cmd+Option+J on macOS, avoids double firing from inactive mounts, and ignores shortcuts behind modals", async () => {
  setNavigator("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel");
  const ipc = vi.fn(() => null);
  mockIPC(ipc);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const scene = { videoPath: "/Users/editor/episode.mkv", startSec: 1.5, endSec: 4.25 };
  try {
    await act(async () =>
      root.render(
        createElement(
          "div",
          null,
          createElement(SendToAfterEffects, { scene, active: false }),
          createElement(SendToAfterEffects, { scene, active: true }),
        ),
      ),
    );
    expect(container.querySelector("button")?.getAttribute("aria-keyshortcuts")).toBe("Meta+Alt+J");

    // Ctrl+Alt+J does not fire on macOS
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, altKey: true, code: "KeyJ" }));
    });
    expect(ipc).not.toHaveBeenCalled();

    // Cmd+Option+J fires exactly once despite the hidden inactive mount
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { metaKey: true, altKey: true, code: "KeyJ" }));
    });
    expect(ipc).toHaveBeenCalledTimes(1);
    expect(ipc).toHaveBeenCalledWith("send_scene_to_after_effects", scene);

    // Blocked when a UI overlay store flag is open
    useUIStateStore.setState({ settingsOpen: true });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { metaKey: true, altKey: true, code: "KeyJ" }));
    });
    expect(ipc).toHaveBeenCalledTimes(1);
    useUIStateStore.setState({ settingsOpen: false });

    // Blocked when a modal or ImportTerminal overlay is in the DOM
    for (const className of ["episode-modal-overlay", "loading-overlay"]) {
      const modal = document.createElement("div");
      modal.className = className;
      document.body.appendChild(modal);
      try {
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { metaKey: true, altKey: true, code: "KeyJ" }));
        });
        expect(ipc).toHaveBeenCalledTimes(1);
      } finally {
        modal.remove();
      }
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("enables Send to AE in PreviewContainer for a clipPath-linked Scene Scout hit on macOS without double-firing from hidden HomePage", async () => {
  setNavigator("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel");
  const ipc = vi.fn((_cmd: string, _args?: unknown) => null);
  mockIPC(ipc, { shouldMockEvents: true });
  mockConvertFileSrc("macos");

  const clip = {
    id: "scout_db_1",
    src: "/Users/editor/ep01.mkv",
    originalPath: "/Users/editor/ep01.mkv",
    clipPath: "/Users/editor/Library/Application Support/app.amverge/episodes/ep01/scene_0001.mp4",
    thumbnail: "/tmp/thumb.jpg",
    database: "frieren.scoutdb",
    startSec: 42.125,
    endSec: 46.5,
  };
  useUIStateStore.setState({ ...DEFAULT_UI_STATE, activePage: "sceneScout" });
  useAppStateStore.setState({
    ...DEFAULT_APP_STATE,
    clips: [clip],
    focusedClip: clip.src,
    focusedClipId: clip.id,
    selectedClips: new Set(),
    selectedClipsByEpisode: {},
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          // Mirrors hidden HomePage mounted behind display:none while on Scene Scout
          createElement(PreviewContainer, {
            sourceClip: clip.src,
            sourceClipThumbnail: clip.thumbnail,
            active: false,
          }),
          // Mirrors active SceneScoutPage PreviewContainer
          createElement(PreviewContainer, {
            sourceClip: clip.src,
            sourceClipThumbnail: clip.thumbnail,
            active: true,
          }),
        ),
      );
      await Promise.resolve();
    });

    const buttons = container.querySelectorAll<HTMLButtonElement>(".export-after-effects button");
    expect(buttons.length).toBe(2);
    expect(buttons[1].disabled).toBe(false);

    ipc.mockClear();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { metaKey: true, altKey: true, code: "KeyJ" }));
    });
    const aeCalls = ipc.mock.calls.filter(([cmd]) => cmd === "send_scene_to_after_effects");
    expect(aeCalls).toEqual([
      [
        "send_scene_to_after_effects",
        { videoPath: "/Users/editor/ep01.mkv", startSec: 42.125, endSec: 46.5 },
      ],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("enables Send to AE in PreviewContainer on home and scenepacks pages on macOS", async () => {
  setNavigator("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel");
  const ipc = vi.fn((_cmd: string, _args?: unknown) => null);
  mockIPC(ipc, { shouldMockEvents: true });
  mockConvertFileSrc("macos");

  const clip = {
    id: "home_clip_1",
    src: "/Users/editor/ep02.mkv",
    originalPath: "/Users/editor/ep02.mkv",
    thumbnail: "/tmp/thumb.jpg",
    startSec: 10.5,
    endSec: 14.25,
  };
  useAppStateStore.setState({
    ...DEFAULT_APP_STATE,
    clips: [clip],
    focusedClip: clip.src,
    focusedClipId: clip.id,
    selectedClips: new Set(),
    selectedClipsByEpisode: {},
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    for (const activePage of ["home", "scenepacks"] as const) {
      useUIStateStore.setState({ ...DEFAULT_UI_STATE, activePage });
      await act(async () => {
        root.render(
          createElement(PreviewContainer, {
            sourceClip: clip.src,
            sourceClipThumbnail: clip.thumbnail,
            active: true,
          }),
        );
        await Promise.resolve();
      });

      const button = container.querySelector<HTMLButtonElement>(".export-after-effects button");
      expect(button).not.toBeNull();
      expect(button?.disabled).toBe(false);

      ipc.mockClear();
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { metaKey: true, altKey: true, code: "KeyJ" }));
      });
      const aeCalls = ipc.mock.calls.filter(([cmd]) => cmd === "send_scene_to_after_effects");
      expect(aeCalls).toEqual([
        [
          "send_scene_to_after_effects",
          { videoPath: "/Users/editor/ep02.mkv", startSec: 10.5, endSec: 14.25 },
        ],
      ]);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
