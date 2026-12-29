import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { DEFAULT_APP_STATE, useAppPersistedStore, useAppStateStore } from "../stores/appStore";
import {
  DEFAULT_EPISODE_PANEL_METADATA_STATE,
  DEFAULT_EPISODE_PANEL_RUNTIME_STATE,
  useEpisodePanelMetadataStore,
  useEpisodePanelRuntimeStore,
} from "../stores/episodeStore";
import { useUIStateStore } from "../stores/UIStore";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { useExport } from "../hooks/useExport";
import ImportTerminal from "../components/jobs/ImportTerminal";
import type { ClipItem, EpisodeEntry } from "../types/domain";

// React 19 act environment flag for jsdom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeClip(episodeId: string, sceneIndex: number): ClipItem {
  return {
    id: `${episodeId}_clip_${sceneIndex}`,
    src: `/cache/${episodeId}/scene_${String(sceneIndex).padStart(4, "0")}.mp4`,
    thumbnail: `/cache/${episodeId}/thumb_${sceneIndex}.jpg`,
    originalName: `${episodeId}.mkv`,
    originalPath: `/videos/${episodeId}.mkv`,
    sceneIndex,
    episodeId,
  };
}

function makeEpisode(id: string, displayName: string, clipCount = 2): EpisodeEntry {
  return {
    id,
    displayName,
    videoPath: `/videos/${id}.mkv`,
    folderId: null,
    importedAt: 1700000000000,
    clips: Array.from({ length: clipCount }, (_, i) => makeClip(id, i + 1)),
  };
}

function resetStores() {
  useAppStateStore.setState({
    ...DEFAULT_APP_STATE,
    selectedClips: new Set(),
    selectedClipsByEpisode: {},
  });
  useAppPersistedStore.setState({
    exportDir: "/exports",
    dismissedNotificationIds: [],
  });
  useEpisodePanelRuntimeStore.setState({ ...DEFAULT_EPISODE_PANEL_RUNTIME_STATE });
  useEpisodePanelMetadataStore.setState({ ...DEFAULT_EPISODE_PANEL_METADATA_STATE });
  useUIStateStore.setState({ activePage: "home" });
  useGeneralSettingsStore.setState({
    postExportPassesEnabled: false,
  });
}

function mountUseExport(): {
  getHandleExport: () => (selectedClips: Set<string>, mergeEnabled: boolean, mergeFileName?: string) => Promise<void>;
  getHandleBatchExport: () => (mergeEnabled: boolean, mergeFileName?: string) => Promise<void>;
  unmount: () => void;
} {
  let latestExport: ((selectedClips: Set<string>, mergeEnabled: boolean, mergeFileName?: string) => Promise<void>) | null = null;
  let latest: ((mergeEnabled: boolean, mergeFileName?: string) => Promise<void>) | null = null;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  function Harness() {
    const { handleExport, handleBatchExport } = useExport({});
    useEffect(() => {
      latestExport = handleExport;
      latest = handleBatchExport;
    }, [handleExport, handleBatchExport]);
    return null;
  }

  act(() => {
    root.render(createElement(Harness));
  });

  return {
    getHandleExport: () => {
      if (!latestExport) throw new Error("useExport did not mount");
      return latestExport;
    },
    getHandleBatchExport: () => {
      if (!latest) throw new Error("useExport did not mount");
      return latest;
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("useAppStateStore cross-episode selection", () => {
  beforeEach(() => {
    resetStores();
  });

  it("mirrors setSelectedClips into selectedClipsByEpisode only on home", () => {
    useEpisodePanelRuntimeStore.setState({ openedEpisodeId: "ep-1" });
    useUIStateStore.setState({ activePage: "home" });

    useAppStateStore.getState().setSelectedClips(new Set(["ep-1_clip_1", "ep-1_clip_2"]));
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({
      "ep-1": ["ep-1_clip_1", "ep-1_clip_2"],
    });

    // switching away from home does not mirror into selectedClipsByEpisode
    useUIStateStore.setState({ activePage: "scenepacks" });
    useAppStateStore.getState().setSelectedClips(new Set(["sp_clip_1"]));
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({
      "ep-1": ["ep-1_clip_1", "ep-1_clip_2"],
    });
    expect([...useAppStateStore.getState().selectedClips]).toEqual(["sp_clip_1"]);
  });

  it("deletes empty keys when clearing selection via setSelectedClips or setEpisodeSelection", () => {
    useEpisodePanelRuntimeStore.setState({ openedEpisodeId: "ep-1" });
    useUIStateStore.setState({ activePage: "home" });

    useAppStateStore.getState().setSelectedClips(new Set(["ep-1_clip_1"]));
    expect("ep-1" in useAppStateStore.getState().selectedClipsByEpisode).toBe(true);

    useAppStateStore.getState().setSelectedClips(new Set());
    expect("ep-1" in useAppStateStore.getState().selectedClipsByEpisode).toBe(false);

    useAppStateStore.getState().setEpisodeSelection("ep-2", ["ep-2_clip_1"]);
    expect(useAppStateStore.getState().selectedClipsByEpisode["ep-2"]).toEqual(["ep-2_clip_1"]);

    useAppStateStore.getState().setEpisodeSelection("ep-2", []);
    expect("ep-2" in useAppStateStore.getState().selectedClipsByEpisode).toBe(false);
  });

  it("clearEpisodeSelection and clearAllEpisodeSelections clean up state properly", () => {
    useEpisodePanelRuntimeStore.setState({ openedEpisodeId: "ep-1" });
    useUIStateStore.setState({ activePage: "home" });

    useAppStateStore.getState().setSelectedClips(new Set(["ep-1_clip_1"]));
    useAppStateStore.getState().setEpisodeSelection("ep-2", ["ep-2_clip_1"]);

    // clearing non-opened episode keeps active selectedClips intact
    useAppStateStore.getState().clearEpisodeSelection("ep-2");
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({
      "ep-1": ["ep-1_clip_1"],
    });
    expect([...useAppStateStore.getState().selectedClips]).toEqual(["ep-1_clip_1"]);

    // clearing opened episode also clears selectedClips
    useAppStateStore.getState().clearEpisodeSelection("ep-1");
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({});
    expect(useAppStateStore.getState().selectedClips.size).toBe(0);

    // clearAllEpisodeSelections wipes everything
    useAppStateStore.getState().setSelectedClips(new Set(["ep-1_clip_1"]));
    useAppStateStore.getState().setEpisodeSelection("ep-2", ["ep-2_clip_2"]);
    useAppStateStore.getState().clearAllEpisodeSelections();
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({});
    expect(useAppStateStore.getState().selectedClips.size).toBe(0);
  });
});

describe("useEpisodePanelMetadataStore exported episode tracking", () => {
  beforeEach(() => {
    resetStores();
  });

  it("marks and clears exported episodes", () => {
    const store = useEpisodePanelMetadataStore.getState();
    store.markEpisodeExported("ep-1");
    expect(typeof useEpisodePanelMetadataStore.getState().exportedEpisodeIds["ep-1"]).toBe("number");

    store.clearEpisodeExported("ep-1");
    expect("ep-1" in useEpisodePanelMetadataStore.getState().exportedEpisodeIds).toBe(false);
  });

  it("cleans up exported state on removeEpisodeMetadata and resetEpisodePanelMetadata", () => {
    const store = useEpisodePanelMetadataStore.getState();
    store.setEpisodeName("ep-1", "Episode 1");
    store.setEpisodeFolderId("ep-1", "folder-1");
    store.markEpisodeExported("ep-1");
    store.markEpisodeExported("ep-2");

    store.removeEpisodeMetadata("ep-1");
    const afterRemove = useEpisodePanelMetadataStore.getState();
    expect("ep-1" in afterRemove.episodeNamesById).toBe(false);
    expect("ep-1" in afterRemove.episodeFolderById).toBe(false);
    expect("ep-1" in afterRemove.exportedEpisodeIds).toBe(false);
    expect("ep-2" in afterRemove.exportedEpisodeIds).toBe(true);

    store.resetEpisodePanelMetadata();
    expect(useEpisodePanelMetadataStore.getState().exportedEpisodeIds).toEqual({});
  });
});

describe("useExport batch export", () => {
  let unmount: (() => void) | null = null;

  beforeEach(() => {
    resetStores();
    clearMocks();
  });

  afterEach(() => {
    unmount?.();
    unmount = null;
    clearMocks();
    vi.restoreAllMocks();
  });

  it("exports multiple episodes sequentially with sanitized and deduplicated subfolders, marks exported, and clears selections", async () => {
    const ep1 = makeEpisode("ep-1", "Episode: 01/Part*A");
    const ep2 = makeEpisode("ep-2", "Episode: 01/Part*A");
    const ep3 = makeEpisode("ep-3", "Finale");

    useEpisodePanelRuntimeStore.setState({
      episodes: [ep1, ep2, ep3],
      openedEpisodeId: "ep-1",
    });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep-1_clip_1"]),
      selectedClipsByEpisode: {
        "ep-1": ["ep-1_clip_1"],
        "ep-2": ["ep-2_clip_1", "ep-2_clip_2"],
        "ep-3": ["ep-3_clip_2"],
      },
    });

    const exportCalls: Array<{ savePath: string; mergeEnabled: boolean; clipCount: number }> = [];

    mockIPC((cmd, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      if (cmd === "probe_export_source_streams") {
        return { videoCodec: "h264", audioCodecs: ["aac"] };
      }
      if (cmd === "unique_export_base_name") {
        return String(payload.base ?? "episode");
      }
      if (cmd === "export_clips") {
        const savePath = String(payload.savePath);
        const clips = (payload.clips as unknown[]) ?? [];
        exportCalls.push({
          savePath,
          mergeEnabled: Boolean(payload.mergeEnabled),
          clipCount: clips.length,
        });
        return [savePath];
      }
      return null;
    });

    const harness = mountUseExport();
    unmount = harness.unmount;

    await act(async () => {
      await harness.getHandleBatchExport()(false);
    });

    expect(exportCalls).toHaveLength(3);
    expect(exportCalls[0].savePath).toBe("/exports/Episode_ 01_Part_A/scene_####.mp4");
    expect(exportCalls[0].clipCount).toBe(1);
    expect(exportCalls[1].savePath).toBe("/exports/Episode_ 01_Part_A (2)/scene_####.mp4");
    expect(exportCalls[1].clipCount).toBe(2);
    expect(exportCalls[2].savePath).toBe("/exports/Finale/scene_####.mp4");
    expect(exportCalls[2].clipCount).toBe(1);

    // all 3 episodes marked exported and selections cleared
    const exported = useEpisodePanelMetadataStore.getState().exportedEpisodeIds;
    expect(Object.keys(exported).sort()).toEqual(["ep-1", "ep-2", "ep-3"]);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({});
    expect(useAppStateStore.getState().selectedClips.size).toBe(0);
  });

  it("stops immediately on mid-batch cancel and leaves remaining episodes unmarked and selected", async () => {
    const ep1 = makeEpisode("ep-1", "Episode 1");
    const ep2 = makeEpisode("ep-2", "Episode 2");
    const ep3 = makeEpisode("ep-3", "Episode 3");

    useEpisodePanelRuntimeStore.setState({
      episodes: [ep1, ep2, ep3],
      openedEpisodeId: "ep-1",
    });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep-1_clip_1"]),
      selectedClipsByEpisode: {
        "ep-1": ["ep-1_clip_1"],
        "ep-2": ["ep-2_clip_1"],
        "ep-3": ["ep-3_clip_1"],
      },
    });

    let callIndex = 0;
    mockIPC((cmd, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      if (cmd === "probe_export_source_streams") {
        return { videoCodec: "h264", audioCodecs: ["aac"] };
      }
      if (cmd === "unique_export_base_name") {
        return String(payload.base ?? "episode");
      }
      if (cmd === "export_clips") {
        callIndex += 1;
        if (callIndex === 2) {
          throw new Error("Export canceled.");
        }
        return [String(payload.savePath)];
      }
      return null;
    });

    const harness = mountUseExport();
    unmount = harness.unmount;

    await act(async () => {
      await harness.getHandleBatchExport()(false);
    });

    // stopped on episode 2, never attempted episode 3
    expect(callIndex).toBe(2);

    const exported = useEpisodePanelMetadataStore.getState().exportedEpisodeIds;
    expect("ep-1" in exported).toBe(true);
    expect("ep-2" in exported).toBe(false);
    expect("ep-3" in exported).toBe(false);

    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({
      "ep-2": ["ep-2_clip_1"],
      "ep-3": ["ep-3_clip_1"],
    });
  });

  it("applies mergeFileName and {episode} placeholder when batch exporting merged episodes", async () => {
    const ep1 = makeEpisode("ep-1", "Episode 1");
    const ep2 = makeEpisode("ep-2", "Episode 2");

    useEpisodePanelRuntimeStore.setState({
      episodes: [ep1, ep2],
      openedEpisodeId: "ep-1",
    });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep-1_clip_1"]),
      selectedClipsByEpisode: {
        "ep-1": ["ep-1_clip_1", "ep-1_clip_2"],
        "ep-2": ["ep-2_clip_1"],
      },
    });

    const savePaths: string[] = [];
    mockIPC((cmd, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      if (cmd === "probe_export_source_streams") {
        return { videoCodec: "h264", audioCodecs: ["aac"] };
      }
      if (cmd === "unique_export_base_name") {
        return String(payload.base ?? "merged");
      }
      if (cmd === "export_clips") {
        const savePath = String(payload.savePath);
        savePaths.push(savePath);
        return [savePath];
      }
      return null;
    });

    const harness = mountUseExport();
    unmount = harness.unmount;

    await act(async () => {
      await harness.getHandleBatchExport()(true, "{episode}_amv");
    });

    expect(savePaths).toEqual([
      "/exports/Episode 1/Episode 1_amv.mp4",
      "/exports/Episode 2/Episode 2_amv.mp4",
    ]);
  });

  it("clamps ImportTerminal overall progress bar when batchDone reaches batchTotal at 100%", () => {
    mockIPC(() => null, { shouldMockEvents: true });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    expect(() => {
      act(() => {
        root.render(
          createElement(ImportTerminal, {
            progress: 100,
            progressMsg: "Done",
            batchTotal: 2,
            batchDone: 2,
            batchCurrentFile: "Episode 2",
            operation: "export",
            onAbort: () => {},
          })
        );
      });
    }).not.toThrow();

    expect(container.textContent).toContain("100%");
    expect(container.textContent).not.toContain("150%");

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("deselects clips after export in both library and scenepacks", async () => {
    const ep1 = makeEpisode("ep-1", "Episode 1");
    useEpisodePanelRuntimeStore.setState({
      episodes: [ep1],
      openedEpisodeId: "ep-1",
    });

    mockIPC((cmd, args) => {
      const payload = (args ?? {}) as Record<string, unknown>;
      if (cmd === "probe_export_source_streams") {
        return { videoCodec: "h264", audioCodecs: ["aac"] };
      }
      if (cmd === "unique_export_base_name") {
        return String(payload.base ?? "clip");
      }
      if (cmd === "export_clips") {
        return [String(payload.savePath)];
      }
      return null;
    });

    const harness = mountUseExport();
    unmount = harness.unmount;

    // library (home)
    useUIStateStore.setState({ activePage: "home" });
    useAppStateStore.setState({ clips: ep1.clips });
    useAppStateStore.getState().setSelectedClips(new Set(["ep-1_clip_1"]));
    await act(async () => {
      await harness.getHandleExport()(new Set(["ep-1_clip_1"]), false);
    });
    expect(useAppStateStore.getState().selectedClips.size).toBe(0);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({});

    // scenepacks
    useUIStateStore.setState({ activePage: "scenepacks" });
    useAppStateStore.setState({ clips: ep1.clips });
    useAppStateStore.getState().setSelectedClips(new Set(["ep-1_clip_2"]));
    await act(async () => {
      await harness.getHandleExport()(new Set(["ep-1_clip_2"]), false);
    });
    expect(useAppStateStore.getState().selectedClips.size).toBe(0);
  });
});
