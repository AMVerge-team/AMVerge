import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

const saveDialogMock = vi.fn<(...args: unknown[]) => Promise<string | null>>(() => Promise.resolve(null));
const openDialogMock = vi.fn<(...args: unknown[]) => Promise<string | null>>(() => Promise.resolve("/exports"));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => saveDialogMock(...args),
  open: (...args: unknown[]) => openDialogMock(...args),
}));

import { DEFAULT_APP_STATE, useAppPersistedStore, useAppStateStore } from "../stores/appStore";
import {
  DEFAULT_EPISODE_PANEL_METADATA_STATE,
  DEFAULT_EPISODE_PANEL_RUNTIME_STATE,
  useEpisodePanelMetadataStore,
  useEpisodePanelRuntimeStore,
} from "../stores/episodeStore";
import { useUIStateStore } from "../stores/UIStore";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { useStorageMoveStore } from "../stores/storageMoveStore";
import { useToolsRunState } from "../features/processes/singleProcess";
import { useAiDepsStore } from "../stores/aiDepsStore";
import { useSceneScoutStore } from "../stores/sceneScoutStore";
import { usePassTargetsStore } from "../features/export/passTargets";
import { parseManifestInitialClips } from "../features/import/manifest";
import { finishEpisodeClips, hasClipsToFinish, isResumable } from "../features/import/resumeEpisode";
import { clearReencodeQueue, queueReencode } from "../features/import/reencodeQueue";
import { coalescedPersistStorage } from "../utils/episodePersistStorage";
import { computeNaturalCropRect } from "../components/common/CropModal";
import PassTargetsModal from "../components/jobs/PassTargetsModal";
import { useExport } from "../hooks/useExport";
import type { ClipItem, EpisodeEntry } from "../types/domain";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeClip(overrides: Partial<ClipItem> = {}): ClipItem {
  return {
    id: "ep1_1",
    src: "/videos/ep1.mkv",
    thumbnail: "/cache/ep1/thumb_1.jpg",
    thumbnailReady: true,
    originalName: "ep1.mkv",
    originalPath: "/videos/ep1.mkv",
    sceneIndex: 1,
    startSec: 0,
    endSec: 5,
    episodeId: "ep1",
    ...overrides,
  };
}

function makeEpisode(id: string, clips: ClipItem[], importMethod: EpisodeEntry["importMethod"] = "video_files"): EpisodeEntry {
  return {
    id,
    displayName: `${id}.mkv`,
    videoPath: `/videos/${id}.mkv`,
    folderId: null,
    importedAt: 1700000000000,
    importMethod,
    clips,
  };
}

describe("AMV-4 core fixes", () => {
  beforeEach(() => {
    clearMocks();
    saveDialogMock.mockReset();
    saveDialogMock.mockResolvedValue(null);
    openDialogMock.mockReset();
    openDialogMock.mockResolvedValue("/exports");
    useAppStateStore.setState({
      ...DEFAULT_APP_STATE,
      selectedClips: new Set(),
      selectedClipsByEpisode: {},
      reencodeQueue: [],
    });
    useAppPersistedStore.setState({ exportDir: "/exports", dismissedNotificationIds: [] });
    useEpisodePanelRuntimeStore.setState({ ...DEFAULT_EPISODE_PANEL_RUNTIME_STATE });
    useEpisodePanelMetadataStore.setState({ ...DEFAULT_EPISODE_PANEL_METADATA_STATE });
    useUIStateStore.setState({ activePage: "home" });
    useStorageMoveStore.setState({ stage: null });
    useToolsRunState.setState({ running: false });
    useGeneralSettingsStore.setState({ postExportPassesEnabled: false });
    clearReencodeQueue();
  });

  afterEach(() => {
    clearReencodeQueue();
    clearMocks();
  });

  it("VC-P0-08: excludes split_* and merged_* / mergedClips clips from resumeEpisode", () => {
    const splitClip = makeClip({ id: "split_ep1_1_a", clipPath: undefined, splitParent: { id: "ep1_1", src: "/videos/ep1.mkv", thumbnail: "" } });
    const mergedClip = makeClip({
      id: "merged_123",
      clipPath: undefined,
      mergedClips: [makeClip({ id: "ep1_1" }), makeClip({ id: "ep1_2", sceneIndex: 2 })],
    });
    const uncutBase = makeClip({ id: "ep1_3", sceneIndex: 3, clipPath: undefined });

    expect(isResumable(splitClip)).toBe(false);
    expect(isResumable(mergedClip)).toBe(false);
    expect(isResumable(uncutBase)).toBe(true);

    useEpisodePanelRuntimeStore.setState({
      episodes: [makeEpisode("ep1", [splitClip, mergedClip])],
    });
    expect(hasClipsToFinish("ep1")).toBe(false);
  });

  it("VC-P0-09 & CORE-01 & FE-P1-08: finishEpisodeClips honors pre-spawn abort, and reencodeQueue evicts after 3 strikes & waits for storage move", async () => {
    const resumeCalls: string[] = [];
    mockIPC((cmd) => {
      if (cmd === "resume_episode_clips") {
        resumeCalls.push(cmd);
        return null;
      }
      return null;
    }, { shouldMockEvents: true });

    const uncut = makeClip({ id: "ep1_1", sceneIndex: 1, clipPath: undefined });
    useEpisodePanelRuntimeStore.setState({ episodes: [makeEpisode("ep1", [uncut])] });

    // Pre-spawn abort prevents invoke completely and leaves resumingEpisodeId null
    await finishEpisodeClips("ep1", { isAborted: () => true });
    expect(resumeCalls).toHaveLength(0);
    expect(useAppStateStore.getState().resumingEpisodeId).toBeNull();

    // While storage move is active, queueReencode must not start FFmpeg
    useStorageMoveStore.setState({ stage: "moving" });
    queueReencode("ep1");
    await new Promise((r) => setTimeout(r, 20));
    expect(resumeCalls).toHaveLength(0);

    // Once storage move completes, failing runs evict from reencodeQueue after MAX_STRIKES (3) instead of looping forever
    useStorageMoveStore.setState({ stage: null });
    for (let i = 0; i < 15 && useAppStateStore.getState().reencodeQueue.length > 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(resumeCalls.length).toBe(3);
    expect(useAppStateStore.getState().reencodeQueue).toEqual([]);
  });

  it("FE-P2-06: parseManifestInitialClips scenes fallback uses empty thumbnail & thumbnailReady=false", () => {
    const clips = parseManifestInitialClips(
      {
        source: { videoPath: "/videos/show.mkv" },
        scenes: [{ scene_index: 0, start_sec: 0, end_sec: 3.5 }],
      },
      "show_abc"
    );
    expect(clips).toHaveLength(1);
    expect(clips[0].thumbnail).toBe("");
    expect(clips[0].thumbnailReady).toBe(false);
    expect(clips[0].src).toBe("/videos/show.mkv");
  });

  it("VC-P0-11 & FE-P1-09: handleDownloadSingleClip cancel preserves active job, and canceled batch skips rpcFinished", async () => {
    let exportCalls = 0;
    mockIPC((cmd) => {
      if (cmd === "export_clips") {
        exportCalls += 1;
        if (exportCalls === 1) return ["/exports/ep1/clip_0001.mp4"];
        throw new Error("Export canceled.");
      }
      if (cmd === "unique_export_base_name") return "ep";
      if (cmd === "probe_export_source_streams") return { videoCodec: "h264", audioCodecs: ["aac"] };
      return null;
    }, { shouldMockEvents: true });

    const rpcCalls: unknown[] = [];
    let latestApi: ReturnType<typeof useExport> | null = null;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    function Harness() {
      const api = useExport({ onRPCUpdate: (d) => rpcCalls.push(d) });
      useEffect(() => {
        latestApi = api;
      }, [api]);
      return null;
    }

    act(() => {
      root.render(createElement(Harness));
    });

    try {
      // Simulate an unrelated running import while Save dialog is canceled
      useAppStateStore.setState({ loading: true, activeOperation: "import" });
      saveDialogMock.mockResolvedValueOnce(null);
      await latestApi!.handleDownloadSingleClip(makeClip({ clipPath: "/cache/ep1/scene_0001.mp4" }));
      expect(useAppStateStore.getState().loading).toBe(true);
      expect(useAppStateStore.getState().activeOperation).toBe("import");

      // Canceled batch export on episode 2 must not report RPC "Export Finished! Success"
      useAppStateStore.setState({ loading: false, activeOperation: null });
      const ep1 = makeEpisode("ep1", [makeClip({ id: "ep1_1", clipPath: "/cache/ep1/s1.mp4", clipMode: "copy" })]);
      const ep2 = makeEpisode("ep2", [makeClip({ id: "ep2_1", episodeId: "ep2", clipPath: "/cache/ep2/s1.mp4", clipMode: "copy" })]);
      useEpisodePanelRuntimeStore.setState({ episodes: [ep1, ep2], openedEpisodeId: "ep1" });
      useAppStateStore.setState({
        selectedClipsByEpisode: { ep1: ["ep1_1"], ep2: ["ep2_1"] },
      });

      await latestApi!.handleBatchExport(false);
      expect(rpcCalls).toHaveLength(0);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("VC-P0-13w & FE-P1-14: aiDepsStore minimized cancel resets stage and ensurePack does not hang on setGpuDecode", async () => {
    const releaseInstall: { fn: (() => void) | null } = { fn: null };
    mockIPC((cmd) => {
      if (cmd === "ai_env_status") {
        return { managed: true, packs: { ml: false }, gpuDecodeInstalled: false, torchVariant: "cpu" };
      }
      if (cmd === "install_ai_pack") {
        return new Promise((resolve) => {
          releaseInstall.fn = () =>
            resolve({ managed: true, packs: { ml: false }, gpuDecodeInstalled: false, torchVariant: "cpu" });
        });
      }
      if (cmd === "abort_ai_install") {
        releaseInstall.fn?.();
        return null;
      }
      return null;
    }, { shouldMockEvents: true });

    // Start a minimized install and cancel it -> stage must reset from "installing"
    useAiDepsStore.setState({
      status: { managed: true, packs: { ml: false } } as never,
      open: false,
      pack: "ml",
      stage: "confirm",
      job: null,
      conflict: null,
    });
    const installRun = useAiDepsStore.getState().startInstall();
    await Promise.resolve();
    expect(useAiDepsStore.getState().stage).toBe("installing");

    useAiDepsStore.getState().cancel();
    await installRun;
    await new Promise((r) => setTimeout(r, 10));

    expect(useAiDepsStore.getState().stage).toBe("confirm");
    expect(useAiDepsStore.getState().pack).toBeNull();

    // While setGpuDecode is active (`job !== null`), ensurePack("ml") surfaces a conflict rather than hanging forever
    const gpuRun = useAiDepsStore.getState().setGpuDecode(true);
    await Promise.resolve();
    expect(useAiDepsStore.getState().stage).toBe("installing");
    expect(useAiDepsStore.getState().job).not.toBeNull();

    const ensurePromise = useAiDepsStore.getState().ensurePack("ml");
    await Promise.resolve();
    expect(useAiDepsStore.getState().conflict?.requestedPack).toBe("ml");

    await useAiDepsStore.getState().resolveConflict("keep");
    expect(await ensurePromise).toBe(false);
    releaseInstall.fn?.();
    await gpuRun;
  });

  it("FE-P1-15: sceneScoutStore deleteVideo ignores Home grid and clearResults fences in-flight searches", async () => {
    mockIPC((cmd) => {
      if (cmd === "scout_delete_video") return null;
      if (cmd === "scout_list_databases") return [];
      return null;
    }, { shouldMockEvents: true });

    const homeClip = makeClip({ id: "home_1", src: "/videos/ep1.mkv" });
    useUIStateStore.setState({ activePage: "home" });
    useAppStateStore.setState({ clips: [homeClip] });
    useSceneScoutStore.setState({
      videosByDatabase: {
        "/db/show.scoutdb": [
          { id: 1, filepath: "/videos/ep1.mkv", name: "ep1.mkv", sceneCount: 1 } as never,
        ],
      },
      openedDatabase: "/db/show.scoutdb",
    });

    await useSceneScoutStore.getState().deleteVideo("/db/show.scoutdb", 1);
    expect(useAppStateStore.getState().clips).toHaveLength(1);

    useSceneScoutStore.setState({ searching: true, query: "test" });
    useSceneScoutStore.getState().clearResults();
    expect(useSceneScoutStore.getState().searching).toBe(false);
    expect(useSceneScoutStore.getState().results).toEqual([]);
  });

  it("FE-P1-17: computeNaturalCropRect accounts for center zoom and clamps inside image bounds", () => {
    // Full frame at zoom=1 -> full natural image
    expect(computeNaturalCropRect({ x: 0, y: 0, width: 400, height: 200 }, 400, 200, 1920, 1080, 1)).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });

    // Full frame at zoom=2 -> centered 50% of natural image (960x540 starting at 480,270)
    expect(computeNaturalCropRect({ x: 0, y: 0, width: 400, height: 200 }, 400, 200, 1920, 1080, 2)).toEqual({
      x: 480,
      y: 270,
      width: 960,
      height: 540,
    });
  });

  it("FE-P1-19 & CORE-12: coalescedPersistStorage handles corrupt JSON and removeItem during flush", async () => {
    const key = "amverge_test_episodes_v1";
    localStorage.setItem(key, "{corrupt json");
    const storage = coalescedPersistStorage<{ episodes: { id: string }[] }>();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await storage.getItem(key)).toBeNull();

      storage.setItem(key, { state: { episodes: [{ id: "ep1" }] }, version: 0 });
      await storage.removeItem(key);
      expect(localStorage.getItem(key)).toBeNull();
    } finally {
      warnSpy.mockRestore();
      localStorage.removeItem(key);
    }
  });

  it("FE-P1-10: PassTargetsModal guards double-submit while ensurePack is pending", async () => {
    let ensureCalls = 0;
    const releasePack: { fn: ((ok: boolean) => void) | null } = { fn: null };
    const ensureSpy = vi.spyOn(useAiDepsStore.getState(), "ensurePack").mockImplementation(() => {
      ensureCalls += 1;
      return new Promise<boolean>((resolve) => {
        releasePack.fn = resolve;
      });
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    let resolved: unknown = undefined;
    usePassTargetsStore.setState({
      request: {
        clips: [makeClip({ thumbnail: "" })],
        kinds: ["depth"],
        mergeEnabled: false,
        resolve: (res) => {
          resolved = res;
        },
      },
    });

    try {
      act(() => {
        root.render(createElement(PassTargetsModal));
      });

      const exportBtn = document.body.querySelector<HTMLButtonElement>(".episode-modal-btn.primary");
      const cancelBtn = document.body.querySelector<HTMLButtonElement>(".episode-modal-btn:not(.primary)");
      expect(exportBtn).not.toBeNull();
      expect(cancelBtn).not.toBeNull();

      await act(async () => {
        exportBtn!.click();
        exportBtn!.click();
        await Promise.resolve();
      });

      expect(ensureCalls).toBe(1);
      expect(exportBtn!.disabled).toBe(true);
      expect(cancelBtn!.disabled).toBe(true);

      // Clicking Cancel while confirming must not resolve null
      await act(async () => {
        cancelBtn!.click();
        await Promise.resolve();
      });
      expect(resolved).toBeUndefined();

      await act(async () => {
        releasePack.fn?.(true);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(resolved).not.toBeNull();
    } finally {
      ensureSpy.mockRestore();
      usePassTargetsStore.setState({ request: null });
      act(() => root.unmount());
      container.remove();
    }
  });
});
