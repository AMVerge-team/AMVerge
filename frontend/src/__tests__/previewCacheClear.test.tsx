import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import StorageSection from "../components/settings/StorageSection";
import useViewportAwareWebpQueue from "../components/clipsGrid/webpQueue";
import { useScenePreviewStore } from "../stores/scenePreviewStore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("clear_preview_cache invalidates scene preview store and webpQueue", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    clearMocks();
    useScenePreviewStore.setState({ animatedByClipId: {}, cacheGeneration: 0 });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearMocks();
    vi.restoreAllMocks();
  });

  it("clears useScenePreviewStore and drops webpQueue memoized paths after clear_preview_cache succeeds", async () => {
    let generateCalls = 0;
    let clearCalls = 0;

    mockIPC(
      (cmd) => {
        if (cmd === "get_ai_env_status") {
          return {
            managed: true,
            envSizeBytes: 0,
            pythonSizeBytes: 0,
            packs: [],
          };
        }
        if (cmd === "get_storage_breakdown") {
          return {
            episodesRoot: "/tmp/episodes",
            episodesBytes: 0,
            episodesCount: 0,
            scenepacksBytes: 0,
            scenepacksCount: 0,
            sceneScoutBytes: 0,
            sceneScoutCount: 0,
            previewCacheBytes: clearCalls > 0 ? 0 : 1024 * 1024,
            toolsCacheBytes: 0,
            exportCacheBytes: 0,
          };
        }
        if (cmd === "generate_scene_webp_batch") {
          generateCalls += 1;
          return {
            items: [
              {
                sceneId: "clip_1::animated",
                path: `/data/preview_webp_cache/scene_${generateCalls}.webp`,
              },
            ],
          };
        }
        if (cmd === "clear_preview_cache") {
          clearCalls += 1;
          return 0;
        }
        return null;
      },
      { shouldMockEvents: true }
    );

    let queueApi!: ReturnType<typeof useViewportAwareWebpQueue>;
    function Harness() {
      queueApi = useViewportAwareWebpQueue({});
      return createElement(StorageSection);
    }

    await act(async () => {
      root.render(createElement(Harness));
      await Promise.resolve();
      await Promise.resolve();
    });

    const demand = {
      isVisible: true,
      order: 0,
      priority: false,
      job: {
        sourcePath: "/videos/ep01.mkv",
        start: 1,
        end: 3,
        fps: 8,
        kind: "animated" as const,
        episodeCacheId: null,
      },
    };

    await act(async () => {
      queueApi.reportWebpDemand("clip_1", demand);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(generateCalls).toBe(1);
    expect(useScenePreviewStore.getState().animatedByClipId["clip_1"]).toBe(
      "/data/preview_webp_cache/scene_1.webp"
    );

    const clearBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "storage:clear" || b.textContent === "clear"
    ) as HTMLButtonElement | undefined;
    expect(clearBtn).toBeDefined();
    expect(clearBtn!.disabled).toBe(false);

    await act(async () => {
      clearBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(clearCalls).toBe(1);
    expect(useScenePreviewStore.getState().animatedByClipId).toEqual({});
    expect(useScenePreviewStore.getState().cacheGeneration).toBe(1);

    // Re-demanding clip_1 must NOT republish the deleted scene_1.webp from cacheRef;
    // it must invoke generate_scene_webp_batch again.
    await act(async () => {
      queueApi.reportWebpDemand("clip_1", demand);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(generateCalls).toBe(2);
    expect(useScenePreviewStore.getState().animatedByClipId["clip_1"]).toBe(
      "/data/preview_webp_cache/scene_2.webp"
    );
  });

  it("keeps useScenePreviewStore intact if clear_preview_cache fails", async () => {
    useScenePreviewStore.getState().setAnimated("clip_1", "/data/preview_webp_cache/scene_1.webp");

    mockIPC(
      (cmd) => {
        if (cmd === "get_ai_env_status") {
          return { managed: true, envSizeBytes: 0, pythonSizeBytes: 0, packs: [] };
        }
        if (cmd === "get_storage_breakdown") {
          return {
            episodesRoot: "/tmp/episodes",
            episodesBytes: 0,
            episodesCount: 0,
            scenepacksBytes: 0,
            scenepacksCount: 0,
            sceneScoutBytes: 0,
            sceneScoutCount: 0,
            previewCacheBytes: 2048,
            toolsCacheBytes: 0,
            exportCacheBytes: 0,
          };
        }
        if (cmd === "clear_preview_cache") {
          throw new Error("disk locked");
        }
        return null;
      },
      { shouldMockEvents: true }
    );

    await act(async () => {
      root.render(createElement(StorageSection));
      await Promise.resolve();
      await Promise.resolve();
    });

    const clearBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "storage:clear" || b.textContent === "clear"
    ) as HTMLButtonElement | undefined;
    expect(clearBtn).toBeDefined();

    await act(async () => {
      clearBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useScenePreviewStore.getState().animatedByClipId["clip_1"]).toBe(
      "/data/preview_webp_cache/scene_1.webp"
    );
    expect(useScenePreviewStore.getState().cacheGeneration).toBe(0);
  });
});
