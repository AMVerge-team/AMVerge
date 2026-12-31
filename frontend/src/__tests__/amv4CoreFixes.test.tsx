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
import { answerNotice, useNoticeStore } from "../features/notice/notice";
import { parseManifestInitialClips } from "../features/import/manifest";
import { finishEpisodeClips, hasClipsToFinish, isResumable } from "../features/import/resumeEpisode";
import {
  clearReencodeQueue,
  dropFromReencodeQueue,
  queueBackgroundReencode,
  queueReencode,
} from "../features/import/reencodeQueue";
import { coalescedPersistStorage, episodePersistStorage } from "../utils/episodePersistStorage";
import { computeNaturalCropRect } from "../components/common/CropModal";
import PassTargetsModal from "../components/jobs/PassTargetsModal";
import { selectionNeedsReencodeProfile, useExport } from "../hooks/useExport";
import { DEFAULT_EXPORT_PROFILES, DEFAULT_EXPORT_PROFILE_ID } from "../features/export/profiles";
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
    useNoticeStore.setState({ queue: [] });
    useGeneralSettingsStore.setState({
      postExportPassesEnabled: false,
      exportProfiles: DEFAULT_EXPORT_PROFILES,
      activeExportProfileId: DEFAULT_EXPORT_PROFILE_ID,
    });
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

  it("FE-P2-06: parseManifestInitialClips scenes fallback uses empty thumbnail with thumbnailReady=true", () => {
    const clips = parseManifestInitialClips(
      {
        source: { videoPath: "/videos/show.mkv" },
        scenes: [{ scene_index: 0, start_sec: 0, end_sec: 3.5 }],
      },
      "show_abc"
    );
    expect(clips).toHaveLength(1);
    expect(clips[0].thumbnail).toBe("");
    expect(clips[0].thumbnailReady).toBe(true);
    expect(clips[0].src).toBe("/videos/show.mkv");
  });

  it("P1-2: selectionNeedsReencodeProfile flattens mergedClips for mixed copy/reencode detection across export paths", async () => {
    const copyLeaf = makeClip({ id: "ep1_1", clipPath: "/cache/ep1/s1.mp4", clipMode: "copy" });
    const reencodeLeaf = makeClip({ id: "ep1_2", sceneIndex: 2, clipPath: "/cache/ep1/s2.mp4", clipMode: "reencode" });
    const copyLeaf2 = makeClip({ id: "ep1_3", sceneIndex: 3, clipPath: "/cache/ep1/s3.mp4", clipMode: "copy" });
    const reencodeLeaf2 = makeClip({ id: "ep1_4", sceneIndex: 4, clipPath: "/cache/ep1/s4.mp4", clipMode: "reencode" });

    const mixedMerged = makeClip({
      id: "merged_mixed",
      clipPath: undefined,
      clipMode: "merged",
      mergedClips: [copyLeaf, reencodeLeaf],
    });
    const pureCopyMerged = makeClip({
      id: "merged_copy",
      clipPath: undefined,
      clipMode: "merged",
      mergedClips: [copyLeaf, copyLeaf2],
    });
    const pureReencodeMerged = makeClip({
      id: "merged_reencode",
      clipPath: undefined,
      clipMode: "merged",
      mergedClips: [reencodeLeaf, reencodeLeaf2],
    });

    const remuxProfile = { workflow: "video_remux", codec: "copy" };
    const reencodeProfile = { workflow: "video_reencode", codec: "h264_main" };

    expect(selectionNeedsReencodeProfile([mixedMerged], remuxProfile, false)).toBe(true);
    expect(selectionNeedsReencodeProfile([mixedMerged], remuxProfile, true)).toBe(true);
    expect(selectionNeedsReencodeProfile([copyLeaf, pureReencodeMerged], remuxProfile, true)).toBe(true);
    expect(selectionNeedsReencodeProfile([copyLeaf, pureReencodeMerged], remuxProfile, false)).toBe(false);
    expect(selectionNeedsReencodeProfile([pureCopyMerged], remuxProfile, false)).toBe(false);
    expect(selectionNeedsReencodeProfile([mixedMerged], reencodeProfile, false)).toBe(false);

    // End-to-end through handleExport (global merge OFF) with video_remux profile: blocks export and shows notice
    let exportInvoked = false;
    mockIPC((cmd) => {
      if (cmd === "export_clips") exportInvoked = true;
      return null;
    }, { shouldMockEvents: true });

    useGeneralSettingsStore.setState({
      activeExportProfileId: "remux-test",
      exportProfiles: [
        {
          id: "remux-test",
          name: "Remux",
          icon: "remux",
          workflow: "video_remux",
          editorTarget: "none",
          container: "mp4",
          codec: "h264_main",
          audioMode: "copy",
          mergeEnabled: false,
          hardwareMode: "auto",
          nvidiaEncoderProfile: "unknown",
          parallelExports: 1,
        },
      ],
    });
    const ep1 = makeEpisode("ep1", [mixedMerged]);
    useEpisodePanelRuntimeStore.setState({ episodes: [ep1], openedEpisodeId: "ep1" });
    useAppStateStore.setState({ clips: [mixedMerged] });

    let latestApi: ReturnType<typeof useExport> | null = null;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    function Harness() {
      const api = useExport({});
      useEffect(() => {
        latestApi = api;
      }, [api]);
      return null;
    }
    act(() => {
      root.render(createElement(Harness));
    });

    try {
      const exportPromise = latestApi!.handleExport(new Set(["merged_mixed"]), false);
      await Promise.resolve();
      expect(useNoticeStore.getState().queue).toHaveLength(1);
      answerNotice(useNoticeStore.getState().queue[0].id, true);
      await exportPromise;
      expect(exportInvoked).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("P1-3: post-export selection clearing preserves another page's selection and clears Home episode selection cleanly", async () => {
    let resolveExport!: (files: string[]) => void;
    mockIPC((cmd) => {
      if (cmd === "export_clips") {
        return new Promise<string[]>((resolve) => {
          resolveExport = resolve;
        });
      }
      if (cmd === "unique_export_base_name") return "ep";
      if (cmd === "probe_export_source_streams") return { videoCodec: "h264", audioCodecs: ["aac"] };
      return null;
    }, { shouldMockEvents: true });

    let latestApi: ReturnType<typeof useExport> | null = null;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    function Harness() {
      const api = useExport({});
      useEffect(() => {
        latestApi = api;
      }, [api]);
      return null;
    }
    act(() => {
      root.render(createElement(Harness));
    });

    try {
      // (a) Start export on Home (epA), switch to Scenepacks (openedEpisodeId stays "epA") and select pack clips
      const epA = makeEpisode("epA", [makeClip({ id: "epA_1", episodeId: "epA", clipPath: "/cache/epA/s1.mp4", clipMode: "copy" })]);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useUIStateStore.setState({ activePage: "home" });
      useAppStateStore.setState({
        clips: epA.clips,
        selectedClips: new Set(["epA_1"]),
        selectedClipsByEpisode: { epA: ["epA_1"] },
      });

      const homeExportPromise = latestApi!.handleExport(new Set(["epA_1"]), false);
      await new Promise((r) => setTimeout(r, 15));

      // Switch to Scenepacks and select a pack clip before export completes
      useUIStateStore.setState({ activePage: "scenepacks" });
      useAppStateStore.setState({ selectedClips: new Set(["sp1_0"]) });

      resolveExport(["/exports/epA_0001.mp4"]);
      await homeExportPromise;

      // Scenepacks selection is preserved AND epA's saved episode selection was cleared
      expect([...useAppStateStore.getState().selectedClips]).toEqual(["sp1_0"]);
      expect(useAppStateStore.getState().selectedClipsByEpisode.epA).toBeUndefined();

      // (b) Start export on Scenepacks (openedEpisodeAtStart = null), switch to Home and select Home clips
      const packClip = makeClip({ id: "sp1_0", clipPath: "/pack/s0.mp4", clipMode: "copy" });
      useUIStateStore.setState({ activePage: "scenepacks" });
      useAppStateStore.setState({
        clips: [packClip],
        selectedClips: new Set(["sp1_0"]),
        selectedClipsByEpisode: {},
      });

      const packExportPromise = latestApi!.handleExport(new Set(["sp1_0"]), false);
      await new Promise((r) => setTimeout(r, 15));

      // Switch to Home and select Home clip while pack export runs
      useUIStateStore.setState({ activePage: "home" });
      useAppStateStore.setState({
        clips: epA.clips,
        selectedClips: new Set(["epA_1"]),
        selectedClipsByEpisode: { epA: ["epA_1"] },
      });

      resolveExport(["/exports/pack_0001.mp4"]);
      await packExportPromise;

      // Home selection must NOT be wiped by the finishing Scenepacks export
      expect([...useAppStateStore.getState().selectedClips]).toEqual(["epA_1"]);
      expect(useAppStateStore.getState().selectedClipsByEpisode.epA).toEqual(["epA_1"]);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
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

  it("P1-4: unwinding canceled minimized install cannot close or error a newly opened/started install", async () => {
    const installCalls: Array<{
      pack: string;
      resolve: (status: unknown) => void;
      reject: (err: Error) => void;
    }> = [];

    mockIPC((cmd, args) => {
      if (cmd === "ai_env_status") {
        return { managed: true, packs: { ml: false, depth: false }, gpuDecodeInstalled: false, torchVariant: "cpu" };
      }
      if (cmd === "install_ai_pack") {
        const pack = (args as { pack: string }).pack;
        return new Promise((resolve, reject) => {
          installCalls.push({ pack, resolve, reject });
        });
      }
      if (cmd === "abort_ai_install") {
        // Rust returns immediately after killing PID, before install_ai_pack finishes unwinding
        return null;
      }
      return null;
    }, { shouldMockEvents: true });

    // Start minimized "ml" install and cancel it while install_ai_pack #1 is still unwinding
    useAiDepsStore.setState({
      status: { managed: true, packs: { ml: false, depth: false } } as never,
      open: false,
      pack: "ml",
      stage: "confirm",
      job: null,
      conflict: null,
      error: null,
    });
    const mlRun = useAiDepsStore.getState().startInstall();
    await Promise.resolve();
    expect(installCalls).toHaveLength(1);

    useAiDepsStore.getState().cancel();
    await new Promise((r) => setTimeout(r, 15));
    expect(useAiDepsStore.getState().stage).toBe("confirm");
    expect(useAiDepsStore.getState().pack).toBeNull();

    // Case A: Open confirm dialog for "depth" BEFORE stale "ml" install unwinds
    let depthSettled: boolean | null = null;
    const depthEnsure = useAiDepsStore.getState().ensurePack("depth").then((ok) => {
      depthSettled = ok;
      return ok;
    });
    await Promise.resolve();
    expect(useAiDepsStore.getState().open).toBe(true);
    expect(useAiDepsStore.getState().pack).toBe("depth");
    expect(useAiDepsStore.getState().stage).toBe("confirm");

    // Stale "ml" install now unwinds (resolving) -> must NOT close or reject "depth" dialog!
    installCalls[0].resolve({ managed: true, packs: { ml: false, depth: false }, gpuDecodeInstalled: false, torchVariant: "cpu" });
    await mlRun;
    await new Promise((r) => setTimeout(r, 10));

    expect(useAiDepsStore.getState().open).toBe(true);
    expect(useAiDepsStore.getState().pack).toBe("depth");
    expect(useAiDepsStore.getState().stage).toBe("confirm");
    expect(depthSettled).toBeNull();

    // Case B: Start "depth" install, minimize + cancel it, immediately open & start "upscale", then reject stale "depth"
    const depthInstallRun = useAiDepsStore.getState().startInstall();
    await Promise.resolve();
    expect(installCalls).toHaveLength(2);
    useAiDepsStore.getState().minimize();
    useAiDepsStore.getState().cancel();
    await new Promise((r) => setTimeout(r, 15));
    expect(await depthEnsure).toBe(false);

    const upscaleEnsure = useAiDepsStore.getState().ensurePack("upscale");
    await Promise.resolve();
    const upscaleInstallRun = useAiDepsStore.getState().startInstall();
    await Promise.resolve();
    expect(installCalls).toHaveLength(3);
    expect(useAiDepsStore.getState().stage).toBe("installing");
    expect(useAiDepsStore.getState().pack).toBe("upscale");

    // Stale "depth" install rejects -> must NOT overwrite live "upscale" install with stage="error"
    installCalls[1].reject(new Error("aborted"));
    await depthInstallRun;
    await new Promise((r) => setTimeout(r, 10));

    expect(useAiDepsStore.getState().stage).toBe("installing");
    expect(useAiDepsStore.getState().pack).toBe("upscale");
    expect(useAiDepsStore.getState().error).toBeNull();

    // Resolve live "upscale" install cleanly
    installCalls[2].resolve({
      managed: true,
      packs: { ml: false, depth: false, upscale: true },
      gpuDecodeInstalled: false,
      torchVariant: "cpu",
    });
    await upscaleInstallRun;
    expect(await upscaleEnsure).toBe(true);
    expect(useAiDepsStore.getState().stage).toBe("done");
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

  it("FE-P1-19 & CORE-12 & P1-5: coalescedPersistStorage handles corrupt JSON and preserves concurrent setItem during removeItem", async () => {
    const key = "amverge_test_episodes_v1";
    localStorage.setItem(key, "{corrupt json");
    const storage = coalescedPersistStorage<{ episodes: { id: string }[] }>();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await storage.getItem(key)).toBeNull();

      storage.setItem(key, { state: { episodes: [{ id: "ep1" }] }, version: 0 });
      await storage.removeItem(key);
      expect(localStorage.getItem(key)).toBeNull();

      // (a) setItem arriving while removeItem is awaiting an in-flight flush must NOT be orphaned
      let releaseWrite1!: () => void;
      let markWrite1Started!: () => void;
      const write1Started = new Promise<void>((res) => {
        markWrite1Started = res;
      });
      const origSetItem = episodePersistStorage.setItem;
      const origRemoveItem = episodePersistStorage.removeItem;
      let setCall = 0;
      const setSpy = vi.spyOn(episodePersistStorage, "setItem").mockImplementation(async (k, v) => {
        setCall += 1;
        if (setCall === 1) {
          markWrite1Started();
          await new Promise<void>((res) => {
            releaseWrite1 = res;
          });
        }
        await origSetItem(k, v);
      });

      const storageA = coalescedPersistStorage<{ episodes: { id: string }[] }>();
      storageA.setItem(key, { state: { episodes: [{ id: "ep_old" }] }, version: 0 });
      await write1Started;
      expect(setCall).toBe(1);

      const removePromiseA = storageA.removeItem(key);
      // New write arrives while Write #1 is still finishing
      storageA.setItem(key, { state: { episodes: [{ id: "ep_new_during_flush" }] }, version: 0 });

      releaseWrite1();
      await removePromiseA;
      await new Promise((r) => setTimeout(r, 20));

      const storedAfterA = localStorage.getItem(key);
      expect(storedAfterA).not.toBeNull();
      expect(JSON.parse(storedAfterA!).state.episodes).toEqual([{ id: "ep_new_during_flush" }]);
      setSpy.mockRestore();

      // (b) setItem arriving while removeSplit/removeItem is awaiting must wait and write AFTER delete
      let releaseRemove!: () => void;
      let markRemoveStarted!: () => void;
      const removeStarted = new Promise<void>((res) => {
        markRemoveStarted = res;
      });
      const removeSpy = vi.spyOn(episodePersistStorage, "removeItem").mockImplementation(async (k) => {
        markRemoveStarted();
        await new Promise<void>((res) => {
          releaseRemove = res;
        });
        await origRemoveItem(k);
      });

      const storageB = coalescedPersistStorage<{ episodes: { id: string }[] }>();
      const removePromiseB = storageB.removeItem(key);
      await removeStarted;

      storageB.setItem(key, { state: { episodes: [{ id: "ep_new_during_remove" }] }, version: 0 });
      await Promise.resolve();
      // Must NOT have written concurrently before remove completed
      expect(localStorage.getItem(key)).not.toContain("ep_new_during_remove");

      releaseRemove();
      await removePromiseB;
      await new Promise((r) => setTimeout(r, 20));

      const storedAfterB = localStorage.getItem(key);
      expect(storedAfterB).not.toBeNull();
      expect(JSON.parse(storedAfterB!).state.episodes).toEqual([{ id: "ep_new_during_remove" }]);
      removeSpy.mockRestore();
    } finally {
      warnSpy.mockRestore();
      localStorage.removeItem(key);
    }
  });

  it("P1-6: reencodeQueue resumes background cuts when bgImportProgress clears after activeOperation", async () => {
    const resumedIds: string[] = [];
    mockIPC((cmd, args) => {
      if (cmd === "resume_episode_clips") {
        resumedIds.push((args as { episodeCacheId: string }).episodeCacheId);
        return null;
      }
      return null;
    }, { shouldMockEvents: true });

    const uncut = makeClip({ id: "epBg_1", episodeId: "epBg", sceneIndex: 1, clipPath: undefined });
    useEpisodePanelRuntimeStore.setState({
      episodes: [makeEpisode("epBg", [uncut])],
      openedEpisodeId: null,
    });
    useAppStateStore.setState({
      activeOperation: "import",
      bgProgress: null,
      bgImportProgress: { done: 1, total: 2 },
    });

    try {
      queueBackgroundReencode("epBg");
      await new Promise((r) => setTimeout(r, 15));
      expect(resumedIds).toEqual([]);

      // Batch import cleanup clears activeOperation first while bgImportProgress is still non-null
      useAppStateStore.getState().setActiveOperation(null);
      await new Promise((r) => setTimeout(r, 15));
      expect(resumedIds).toEqual([]);

      // Clearing bgImportProgress (with bgProgress already null) must wake pump() and start background cuts
      useAppStateStore.getState().setBgImportProgress(null);
      await new Promise((r) => setTimeout(r, 30));
      expect(resumedIds).toEqual(["epBg"]);
    } finally {
      await dropFromReencodeQueue("epBg");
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
