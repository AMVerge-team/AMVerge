import { act, createElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
  open: vi.fn(),
}));

vi.mock("../utils/exportAudio", () => ({
  exportAudioDialog: vi.fn(async () => {}),
}));

import { save } from "@tauri-apps/plugin-dialog";
import { exportAudioDialog } from "../utils/exportAudio";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import {
  DEFAULT_EPISODE_PANEL_METADATA_STATE,
  DEFAULT_EPISODE_PANEL_RUNTIME_STATE,
  useEpisodePanelMetadataStore,
  useEpisodePanelRuntimeStore,
} from "../stores/episodeStore";
import { DEFAULT_UI_STATE, useUIStateStore } from "../stores/UIStore";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useScenePreviewStore } from "../stores/scenePreviewStore";
import { useWebpLoadingStore } from "../stores/webpLoadingStore";
import { useCharacterStore } from "../stores/characterStore";
import { useGeneralSettingsStore, useThemeSettingsStore } from "../stores/settingsStore";
import { DEFAULT_EXPORT_PROFILES, DEFAULT_EXPORT_PROFILE_ID } from "../features/export/profiles";
import { useNoticeStore, answerNotice } from "../features/notice/notice";
import { answerConflict, useProcessConflictStore } from "../features/processes/singleProcess";
import { buildMergeSegments } from "../features/clips/mergeClips";
import { useGridWindow, type GridWindow } from "../components/clipsGrid/useGridWindow";
import useViewportAwareWebpQueue from "../components/clipsGrid/webpQueue";
import { useWebpPreview } from "../components/clipsGrid/useWebpPreview";
import useViewportAwareProxyQueue from "../components/clipsGrid/proxyQueue";
import { useClipVideoSource } from "../components/clipsGrid/useClipVideoSource";
import ClipsContainer from "../components/clipsGrid/ClipsContainer";
import { LazyClip } from "../components/clipsGrid/LazyClip";
import ScenepacksPage from "../pages/ScenepacksPage";
import SceneScoutPage from "../pages/SceneScoutPage";
import { useSceneScoutStore } from "../stores/sceneScoutStore";
import { clearScoutThumbCache, useScoutThumbnailQueue } from "../features/sceneScout/useScoutThumbnailQueue";
import type { ClipItem, EpisodeEntry } from "../types/domain";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockIntersectionObserver {
  private cb: IntersectionObserverCallback;
  constructor(cb: IntersectionObserverCallback) {
    this.cb = cb;
  }
  observe(el: Element) {
    this.cb(
      [
        {
          target: el,
          isIntersecting: true,
          intersectionRatio: 1,
          boundingClientRect: { width: 200, height: 120, top: 0, left: 0, right: 200, bottom: 120, x: 0, y: 0, toJSON: () => {} },
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver
    );
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makeClip(epId: string, idx: number, overrides: Partial<ClipItem> = {}): ClipItem {
  return {
    id: `${epId}_scene_${idx}`,
    src: `/videos/${epId}.mkv`,
    originalPath: `/videos/${epId}.mkv`,
    thumbnail: `/cache/${epId}/thumb_${idx}.jpg`,
    originalName: `${epId}.mkv`,
    sceneIndex: idx,
    startSec: idx * 3,
    endSec: idx * 3 + 3,
    episodeId: epId,
    ...overrides,
  };
}

function makeEpisode(id: string, clipCount = 2, importedAt = 1700000000000): EpisodeEntry {
  return {
    id,
    displayName: `Episode ${id}`,
    videoPath: `/videos/${id}.mkv`,
    folderId: null,
    importedAt,
    clips: Array.from({ length: clipCount }, (_, i) => makeClip(id, i)),
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

describe("AMV-3 grid window, page unmount, single-clip download, and preview queues", () => {
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    clearMocks();
    vi.clearAllMocks();
    clearScoutThumbCache();
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = MockIntersectionObserver;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = MockResizeObserver;
    if (typeof Element !== "undefined" && !Element.prototype.scrollTo) {
      Element.prototype.scrollTo = function (opts?: ScrollToOptions | number, y?: number) {
        if (typeof opts === "number") {
          this.scrollTop = y ?? 0;
        } else if (opts && typeof opts.top === "number") {
          this.scrollTop = opts.top;
        }
      };
    }

    mockIPC(() => null, { shouldMockEvents: true });
    mockConvertFileSrc("macos");
    useAppStateStore.setState({
      ...DEFAULT_APP_STATE,
      selectedClips: new Set(),
      selectedClipsByEpisode: {},
      clips: [],
      importToken: "",
    });
    useEpisodePanelRuntimeStore.setState({ ...DEFAULT_EPISODE_PANEL_RUNTIME_STATE });
    useEpisodePanelMetadataStore.setState({ ...DEFAULT_EPISODE_PANEL_METADATA_STATE });
    useUIStateStore.setState({ ...DEFAULT_UI_STATE, activePage: "home", pendingEpisodeJump: null });
    useScenepacksStore.setState({ openedScenepackId: null, scenepacks: [], scenepackFolders: [] });
    useScenePreviewStore.getState().reset();
    useWebpLoadingStore.getState().reset();
    useWebpLoadingStore.setState({ pausedEpisodeId: null });
    useSceneScoutStore.setState({
      mode: "search",
      results: [],
      flowResults: [],
      heroDismissed: true,
    });
    useCharacterStore.setState({
      resultsByScope: {},
      checkedScopes: {},
      activeCharacterFilterByEpisode: {},
    });
    useNoticeStore.setState({ queue: [] });
    useProcessConflictStore.setState({ conflict: null, stopping: false });
    useGeneralSettingsStore.setState({
      exportProfiles: DEFAULT_EXPORT_PROFILES,
      activeExportProfileId: DEFAULT_EXPORT_PROFILE_ID,
      previewTranscodeQuality: "720p",
      scenepacksEnabled: true,
      vocalIsolationEnabled: true,
      characterRecognitionEnabled: true,
    });
    useThemeSettingsStore.setState({ showDownloadButton: true });

    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container?.remove();
    container = null;
    clearMocks();
  });

  describe("VC-P0-06 & MED-06: ScenepacksPage & SceneScoutPage unmount protection", () => {
    it("preserves a newly opened episode when leaving ScenepacksPage via Command Palette", () => {
      const epA = makeEpisode("epA", 2, 100);
      const epB = makeEpisode("epB", 3, 200);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA, epB], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
      });
      useUIStateStore.setState({ activePage: "scenepacks", toursSeen: { scenepacks: true } });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ScenepacksPage));
      });

      // simulate Command Palette opening Episode B while leaving ScenepacksPage
      act(() => {
        useEpisodePanelRuntimeStore.setState({ openedEpisodeId: "epB" });
        useAppStateStore.setState({
          clips: epB.clips,
          importedVideoPath: epB.videoPath,
          importToken: "epB:200",
          focusedClipId: epB.clips[0].id,
        });
        useUIStateStore.setState({ activePage: "home" });
      });

      act(() => {
        root.unmount();
      });

      const app = useAppStateStore.getState();
      expect(app.clips).toEqual(epB.clips);
      expect(app.importedVideoPath).toBe(epB.videoPath);
      expect(app.importToken).toBe("epB:200");
    });

    it("does not overwrite an active import when unmounting ScenepacksPage", () => {
      const epA = makeEpisode("epA", 2, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
      });
      useUIStateStore.setState({ activePage: "scenepacks", toursSeen: { scenepacks: true } });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ScenepacksPage));
      });

      const liveClip = makeClip("epNew", 0);
      act(() => {
        useAppStateStore.setState({
          activeOperation: "import",
          loading: true,
          liveImportEpisodeIds: ["epNew"],
          clips: [liveClip],
          importedVideoPath: "/videos/epNew.mkv",
          importToken: "live_import_token",
        });
      });

      act(() => {
        root.unmount();
      });

      const app = useAppStateStore.getState();
      expect(app.clips).toEqual([liveClip]);
      expect(app.importedVideoPath).toBe("/videos/epNew.mkv");
      expect(app.importToken).toBe("live_import_token");
    });

    it("restores live updated episode clips, stable importToken, and clears both focusedClip and focusedClipId", () => {
      const epA = makeEpisode("epA", 2, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
        selectedClipsByEpisode: { epA: [epA.clips[1].id] },
      });
      useUIStateStore.setState({ activePage: "scenepacks", toursSeen: { scenepacks: true } });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ScenepacksPage));
      });

      // background job updates epA's clips while on Scenepacks, and a pack clip is focused
      const updatedClips = [makeClip("epA", 0, { clipPath: "/cut/0.mp4" }), epA.clips[1]];
      act(() => {
        useEpisodePanelRuntimeStore.setState({
          episodes: [{ ...epA, clips: updatedClips }],
        });
        useAppStateStore.setState({
          focusedClip: "/pack/clip.mp4",
          focusedClipId: "sp1_0",
        });
      });

      act(() => {
        root.unmount();
      });

      const app = useAppStateStore.getState();
      expect(app.clips).toEqual(updatedClips);
      expect(app.importedVideoPath).toBe(epA.videoPath);
      expect(app.importToken).toBe("epA:100");
      expect(app.focusedClip).toBeNull();
      expect(app.focusedClipId).toBeNull();
      expect([...app.selectedClips]).toEqual([epA.clips[1].id]);
    });

    it("clears clips instead of resurrecting stale clips when the previously opened episode was deleted", () => {
      const epA = makeEpisode("epA", 2, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
      });
      useUIStateStore.setState({ activePage: "scenepacks", toursSeen: { scenepacks: true } });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ScenepacksPage));
      });

      // episode is deleted while on Scenepacks (same openedEpisodeId ref, gone from episodes)
      act(() => {
        useEpisodePanelRuntimeStore.setState({ episodes: [] });
      });

      act(() => {
        root.unmount();
      });

      expect(useAppStateStore.getState().clips).toEqual([]);
      expect(useAppStateStore.getState().importedVideoPath).toBeNull();
    });

    it("protects a newly opened episode when leaving SceneScoutPage", () => {
      const epA = makeEpisode("epA", 2, 100);
      const epB = makeEpisode("epB", 2, 200);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA, epB], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
      });
      useUIStateStore.setState({ activePage: "sceneScout", sceneScoutTourSeen: true });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(SceneScoutPage));
      });

      act(() => {
        useEpisodePanelRuntimeStore.setState({ openedEpisodeId: "epB" });
        useAppStateStore.setState({
          clips: epB.clips,
          importedVideoPath: epB.videoPath,
          importToken: "epB:200",
        });
      });

      act(() => {
        root.unmount();
      });

      expect(useAppStateStore.getState().clips).toEqual(epB.clips);
      expect(useAppStateStore.getState().importToken).toBe("epB:200");
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("home");
    });

    it("clears foreign Scenepacks clips when episode storage is cleared (openedEpisodeId becomes null)", () => {
      const epA = makeEpisode("epA", 2, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
        clipsOwnerPage: "home",
      });
      useScenepacksStore.setState({
        openedScenepackId: "sp1",
        scenepacks: [
          {
            id: "sp1",
            name: "Pack 1",
            folderId: null,
            createdAt: 1,
            clips: [
              {
                episodeId: "epA",
                sceneIndex: 0,
                input: "/pack/clip0.mp4",
                clipPath: "/pack/clip0.mp4",
                thumbnail: "/pack/thumb0.jpg",
              },
            ],
          },
        ],
      });
      useUIStateStore.setState({ activePage: "scenepacks", toursSeen: { scenepacks: true } });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ScenepacksPage));
      });
      expect(useAppStateStore.getState().clips.map((c) => c.id)).toEqual(["sp1_0"]);
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("scenepacks");

      // simulate Settings -> Storage -> Clear Episode Storage while on Scenepacks, then focusing/selecting a pack clip
      act(() => {
        useEpisodePanelRuntimeStore.setState({ episodes: [], openedEpisodeId: null });
        useAppStateStore.setState({
          focusedClip: "/pack/clip0.mp4",
          focusedClipId: "sp1_0",
          selectedClips: new Set(["sp1_0"]),
        });
      });

      act(() => {
        useUIStateStore.setState({ activePage: "home" });
        root.unmount();
      });

      const app = useAppStateStore.getState();
      expect(app.clips).toEqual([]);
      expect(app.importedVideoPath).toBeNull();
      expect(app.focusedClip).toBeNull();
      expect(app.focusedClipId).toBeNull();
      expect([...app.selectedClips]).toEqual([]);
      expect(app.clipsOwnerPage).toBe("home");
    });

    it("clears foreign SceneScout clips when episode storage is cleared (openedEpisodeId becomes null)", () => {
      const epA = makeEpisode("epA", 2, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
        clipsOwnerPage: "home",
      });
      useSceneScoutStore.setState({
        mode: "search",
        heroDismissed: true,
        results: [
          {
            database: "show.scoutdb",
            score: 0.9,
            videoPath: "/videos/scout.mkv",
            sceneIndex: 0,
            startMs: 1000,
            endMs: 4000,
            startSec: 1,
            endSec: 4,
            thumbnailB64: "AAAA",
          } as never,
        ],
      });
      useUIStateStore.setState({ activePage: "sceneScout", sceneScoutTourSeen: true });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(SceneScoutPage));
      });
      expect(useAppStateStore.getState().clips.length).toBe(1);
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("sceneScout");

      // clear episode storage while on Scene Scout, then return to Home
      act(() => {
        useEpisodePanelRuntimeStore.setState({ episodes: [], openedEpisodeId: null });
        useAppStateStore.setState({
          focusedClip: "/videos/scout.mkv",
          focusedClipId: useAppStateStore.getState().clips[0].id,
          selectedClips: new Set([useAppStateStore.getState().clips[0].id]),
        });
      });

      act(() => {
        useUIStateStore.setState({ activePage: "home" });
        root.unmount();
      });

      const app = useAppStateStore.getState();
      expect(app.clips).toEqual([]);
      expect(app.importedVideoPath).toBeNull();
      expect(app.focusedClip).toBeNull();
      expect(app.focusedClipId).toBeNull();
      expect([...app.selectedClips]).toEqual([]);
      expect(app.clipsOwnerPage).toBe("home");
    });
  });

  describe("VC-P0-07: useGridWindow shrink & empty clamp", () => {
    it("clamps window back into bounds when itemCount shrinks below window.start while scrolled down", () => {
      let latestWindow: GridWindow = { start: 0, end: 0, padTop: 0, padBottom: 0 };
      let setCountOuter!: (n: number) => void;
      let scrollerEl!: HTMLDivElement;

      function Harness() {
        const [count, setCount] = useState(100);
        setCountOuter = setCount;
        const scrollRef = useRef<HTMLDivElement>(null);
        const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
        const win = useGridWindow({
          scrollRef,
          gridEl,
          itemCount: count,
          columns: 4,
          overscanRows: 1,
        });
        latestWindow = win;
        return createElement(
          "div",
          {
            ref: (el: HTMLDivElement | null) => {
              (scrollRef as { current: HTMLDivElement | null }).current = el;
              if (el) {
                scrollerEl = el;
                Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
                el.getBoundingClientRect = () =>
                  ({ top: 0, height: 400, width: 800, left: 0, right: 800, bottom: 400, x: 0, y: 0, toJSON: () => {} });
              }
            },
          },
          createElement(
            "div",
            {
              ref: (el: HTMLDivElement | null) => {
                if (el) {
                  el.style.paddingTop = "0px";
                  el.style.rowGap = "0px";
                  el.getBoundingClientRect = () =>
                    ({ top: -scrollerEl.scrollTop, height: 2500, width: 800, left: 0, right: 800, bottom: 2500, x: 0, y: 0, toJSON: () => {} });
                }
                setGridEl(el);
              },
            },
            Array.from({ length: Math.max(0, win.end - win.start) }, (_, i) =>
              createElement("div", {
                key: win.start + i,
                ref: (tile: HTMLDivElement | null) => {
                  if (tile) {
                    tile.getBoundingClientRect = () =>
                      ({ top: 0, height: 100, width: 180, left: 0, right: 180, bottom: 100, x: 0, y: 0, toJSON: () => {} });
                  }
                },
              })
            )
          )
        );
      }

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(Harness));
      });

      // scroll far down to row 20 (scrollTop = 2000 -> start around row 19 = item 76)
      act(() => {
        scrollerEl.scrollTop = 2000;
        scrollerEl.dispatchEvent(new Event("scroll"));
      });
      // trigger layout re-measure via a count tick so rAF isn't required
      act(() => {
        setCountOuter(99);
      });
      expect(latestWindow.start).toBeGreaterThan(50);

      // filter shrinks itemCount to 3 while scrollTop is still 2000
      act(() => {
        setCountOuter(3);
      });
      expect(latestWindow.start).toBe(0);
      expect(latestWindow.end).toBe(3);

      // shrink to 0 -> resets cleanly to empty window, then grows back to 4
      act(() => {
        setCountOuter(0);
      });
      expect(latestWindow).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });

      act(() => {
        setCountOuter(4);
      });
      expect(latestWindow.start).toBe(0);
      expect(latestWindow.end).toBe(4);

      act(() => {
        root.unmount();
      });
    });
  });

  describe("VC-P0-11: ClipsContainer single-clip download guards", () => {
    it("does not clear another running operation when Save dialog is canceled", async () => {
      vi.mocked(save).mockResolvedValueOnce(null);
      const ep = makeEpisode("ep1", 1);
      useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "ep1" });
      useAppStateStore.setState({
        clips: ep.clips,
        importToken: "ep1:100",
        loading: true,
        activeOperation: "vocals",
      });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ClipsContainer));
      });

      // hover to mount controls and click DownloadButton
      const tile = container!.querySelector(".clip-wrapper") as HTMLElement;
      expect(tile).toBeTruthy();
      act(() => {
        tile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const dlBtn = container!.querySelector(".clip-download-btn") as HTMLButtonElement;
      expect(dlBtn).toBeTruthy();

      await act(async () => {
        dlBtn.click();
        await flushMicrotasks();
      });

      expect(save).toHaveBeenCalledTimes(1);
      expect(useAppStateStore.getState().loading).toBe(true);
      expect(useAppStateStore.getState().activeOperation).toBe("vocals");

      act(() => {
        root.unmount();
      });
    });

    it("blocks mixed-cut stream-copy merged clip single download with a notice", async () => {
      const mixedMerged: ClipItem = {
        ...makeClip("ep1", 0),
        id: "merged_mixed",
        mergedClips: [
          makeClip("ep1", 0, { clipPath: "/cut/0.mp4", clipMode: "copy" }),
          makeClip("ep1", 1, { clipPath: "/cut/1.mp4", clipMode: "reencode" }),
        ],
      };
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
      const ep = { ...makeEpisode("ep1", 0), clips: [mixedMerged] };
      useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "ep1" });
      useAppStateStore.setState({ clips: [mixedMerged], importToken: "ep1:100" });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ClipsContainer));
      });

      const tile = container!.querySelector(".clip-wrapper") as HTMLElement;
      act(() => {
        tile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const dlBtn = container!.querySelector(".clip-download-btn") as HTMLButtonElement;

      let clickPromise!: Promise<void>;
      act(() => {
        clickPromise = Promise.resolve().then(() => {
          dlBtn.click();
        });
      });
      await act(async () => {
        await clickPromise;
        await flushMicrotasks();
      });

      expect(save).not.toHaveBeenCalled();
      expect(useNoticeStore.getState().queue.length).toBe(1);
      act(() => {
        answerNotice(useNoticeStore.getState().queue[0].id, true);
      });

      act(() => {
        root.unmount();
      });
    });

    it("respects claimProcess conflict refusal without clobbering activeOperation", async () => {
      vi.mocked(save).mockResolvedValueOnce("/out/clip.mp4");
      let exportInvoked = false;
      mockIPC((cmd) => {
        if (cmd === "export_clips") exportInvoked = true;
        return null;
      });

      const ep = makeEpisode("ep1", 1);
      useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "ep1" });
      useAppStateStore.setState({
        clips: ep.clips,
        importToken: "ep1:100",
        loading: true,
        activeOperation: "export",
      });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ClipsContainer));
      });

      const tile = container!.querySelector(".clip-wrapper") as HTMLElement;
      act(() => {
        tile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const dlBtn = container!.querySelector(".clip-download-btn") as HTMLButtonElement;

      await act(async () => {
        dlBtn.click();
        await flushMicrotasks();
      });

      expect(useProcessConflictStore.getState().conflict?.running).toBe("export");
      await act(async () => {
        await answerConflict(false);
        await flushMicrotasks();
      });

      expect(exportInvoked).toBe(false);
      expect(useAppStateStore.getState().loading).toBe(true);
      expect(useAppStateStore.getState().activeOperation).toBe("export");

      act(() => {
        root.unmount();
      });
    });
  });

  describe("VC-P0-12 & FE-P1-07: webpQueue downgrade, range cache key, and prime epoch fencing", () => {
    it("downgrades pending demand without re-enqueuing closed episodes, and invalidates cache on trim range change", async () => {
      const batchCalls: Array<Array<{ sceneId: string; start: number; end: number }>> = [];
      let resolveLookup!: (v: unknown) => void;

      mockIPC((cmd, args) => {
        if (cmd === "generate_scene_webp_batch") {
          const jobs = (args as { jobs: Array<{ sceneId: string; start: number; end: number }> }).jobs;
          batchCalls.push(jobs);
          return {
            items: jobs.map((j) => ({
              sceneId: j.sceneId,
              path: `/cache/${j.sceneId}_${j.start}_${j.end}.webp`,
              cached: false,
            })),
          };
        }
        if (cmd === "lookup_scene_webp_cache_batch") {
          return new Promise((res) => {
            resolveLookup = res;
          });
        }
        return null;
      }, { shouldMockEvents: true });

      let api!: ReturnType<typeof useViewportAwareWebpQueue>;
      let setShowTile!: (v: boolean) => void;

      function Harness() {
        api = useViewportAwareWebpQueue({ episodeCacheId: null });
        const [showTile, setShow] = useState(true);
        setShowTile = setShow;
        return showTile
          ? createElement(TileProbe, {
              reportWebpDemand: api.reportWebpDemand,
              downgradeWebpDemand: api.downgradeWebpDemand,
            })
          : null;
      }

      function TileProbe({
        reportWebpDemand,
        downgradeWebpDemand,
      }: {
        reportWebpDemand: ReturnType<typeof useViewportAwareWebpQueue>["reportWebpDemand"];
        downgradeWebpDemand: ReturnType<typeof useViewportAwareWebpQueue>["downgradeWebpDemand"];
      }) {
        useWebpPreview({
          clip: makeClip("ep1", 0, { startSec: 0, endSec: 3 }),
          index: 0,
          importToken: "t1",
          isVisible: true,
          isHovered: false,
          videoPreviewMode: false,
          isVideoMode: false,
          episodeId: "ep1",
          previewWebpPath: undefined,
          reportWebpDemand,
          downgradeWebpDemand,
        });
        return null;
      }

      const root = createRoot(container!);
      await act(async () => {
        root.render(createElement(Harness));
        await flushMicrotasks();
      });

      expect(batchCalls.length).toBe(1);
      expect(useScenePreviewStore.getState().animatedByClipId["ep1_scene_0"]).toBe(
        "/cache/ep1_scene_0::animated_0_3.webp"
      );

      // reset queue (closing episode) then unmount tile — MUST NOT re-enqueue!
      await act(async () => {
        api.resetWebpQueue();
        setShowTile(false);
        await flushMicrotasks();
      });
      expect(batchCalls.length).toBe(1);

      // re-request same clipId with a TRIMMED range (1..2.5s) -> MUST miss stale cache and re-encode
      await act(async () => {
        api.reportWebpDemand("ep1_scene_0", {
          isVisible: true,
          order: 0,
          priority: false,
          job: {
            sourcePath: "/videos/ep1.mkv",
            start: 1,
            end: 2.5,
            fps: 8,
            kind: "animated",
            episodeCacheId: "ep1",
          },
        });
        await flushMicrotasks();
      });
      expect(batchCalls.length).toBe(2);
      expect(batchCalls[1][0]).toMatchObject({ start: 1, end: 2.5 });
      expect(useScenePreviewStore.getState().animatedByClipId["ep1_scene_0"]).toBe(
        "/cache/ep1_scene_0::animated_1_2.5.webp"
      );

      // Scenepack primeFromDiskCache (episodeCacheId=null) aborted by resetWebpQueue epoch bump
      api.resetWebpQueue();
      const primePromise = api.primeFromDiskCache([
        { clipId: "sp1_0", sourcePath: "/videos/ep1.mkv", start: 0, end: 3, fps: 8, episodeCacheId: "ep1" },
      ]);
      await flushMicrotasks();
      api.resetWebpQueue();
      resolveLookup({ items: [{ sceneId: "sp1_0::animated", path: "/cache/stale_pack.webp", cached: true }] });
      await act(async () => {
        await primePromise;
        await flushMicrotasks();
      });
      expect(useScenePreviewStore.getState().animatedByClipId["sp1_0"]).toBeUndefined();

      act(() => {
        root.unmount();
      });
    });
  });

  describe("FE-P1-06: proxyQueue multi-tile refcounting & quality cache key", () => {
    it("keeps shared proxy alive when 1 of 2 tiles scrolls offscreen, and re-encodes on quality change", async () => {
      const proxyCalls: Array<{ clipPath: string; previewHeight: number; previewCrf: number }> = [];
      let resolveFirst!: (v: string) => void;

      mockIPC((cmd, args) => {
        if (cmd === "ensure_preview_proxy") {
          const typed = args as { clipPath: string; previewHeight: number; previewCrf: number };
          proxyCalls.push(typed);
          if (proxyCalls.length === 1) {
            return new Promise<string>((res) => {
              resolveFirst = res;
            });
          }
          return `/proxy/${typed.clipPath.replace(/\W+/g, "_")}_${typed.previewHeight}p${typed.previewCrf}.mp4`;
        }
        return null;
      });

      let api!: ReturnType<typeof useViewportAwareProxyQueue>;
      function Harness() {
        api = useViewportAwareProxyQueue();
        return null;
      }

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(Harness));
      });

      // start a first blocking proxy so our shared episode proxy stays queued (non-in-flight)
      const blocker = api.requestProxySequential("/videos/blocker.mkv", true);
      await flushMicrotasks();
      expect(proxyCalls.length).toBe(1);

      // two tiles share "/videos/ep1.mkv"
      api.reportProxyDemand("/videos/ep1.mkv", { order: 0, priority: false }, "tile-1");
      api.reportProxyDemand("/videos/ep1.mkv", { order: 1, priority: false }, "tile-2");
      const sharedReq = api.requestProxySequential("/videos/ep1.mkv", false);

      // tile-1 scrolls offscreen -> tile-2 still needs it, so sharedReq MUST NOT reject!
      api.reportProxyDemand("/videos/ep1.mkv", null, "tile-1");

      let rejected = false;
      sharedReq.catch(() => {
        rejected = true;
      });
      await flushMicrotasks();
      expect(rejected).toBe(false);

      // finish blocker -> sharedReq resolves cleanly
      resolveFirst("/proxy/blocker.mp4");
      expect(await blocker).toBe("/proxy/blocker.mp4");
      const mediumProxy = await sharedReq;
      expect(mediumProxy).toContain("_720p28.mp4");

      // changing quality preset bypasses the 720p cache entry
      useGeneralSettingsStore.setState({ previewTranscodeQuality: "1080p" });
      const highProxy = await api.requestProxySequential("/videos/ep1.mkv", true);
      expect(highProxy).toContain("_1080p26.mp4");
      expect(proxyCalls.length).toBe(3);

      act(() => {
        root.unmount();
      });
    });
  });

  describe("FE-P1-05: buildMergeSegments legacy mergedSrcs & serialized merged preview queue", () => {
    it("supports legacy mergedSrcs-only clips and collapses contiguous same-source mergedClips", () => {
      const legacy: ClipItem = {
        ...makeClip("ep1", 0),
        mergedClips: undefined,
        mergedSrcs: ["/cut/a.mp4", "/cut/b.mp4"],
      };
      expect(buildMergeSegments(legacy)).toEqual([{ path: "/cut/a.mp4" }, { path: "/cut/b.mp4" }]);

      const contiguous: ClipItem = {
        ...makeClip("ep1", 0),
        mergedClips: [
          makeClip("ep1", 0, { startSec: 10, endSec: 14 }),
          makeClip("ep1", 1, { startSec: 14, endSec: 19 }),
        ],
      };
      expect(buildMergeSegments(contiguous)).toEqual([{ path: "/videos/ep1.mkv", startSec: 10, endSec: 19 }]);
    });

    it("serializes ensure_merged_range_preview through gridVideoPreviewQueue (one IPC at a time)", async () => {
      let inFlight = 0;
      let maxConcurrent = 0;
      const resolvers: Array<(path: string) => void> = [];

      mockIPC((cmd) => {
        if (cmd === "ensure_merged_range_preview") {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          return new Promise<string>((res) => {
            resolvers.push((p) => {
              inFlight -= 1;
              res(p);
            });
          });
        }
        return null;
      });

      const mergedA: ClipItem = {
        ...makeClip("ep1", 0),
        id: "mA",
        mergedClips: [makeClip("ep1", 0, { startSec: 0, endSec: 2 }), makeClip("ep1", 1, { startSec: 2, endSec: 4 })],
      };
      const mergedB: ClipItem = {
        ...makeClip("ep1", 2),
        id: "mB",
        mergedClips: [makeClip("ep1", 2, { startSec: 6, endSec: 8 }), makeClip("ep1", 3, { startSec: 8, endSec: 10 })],
      };

      function Probe({ clip, index }: { clip: ClipItem; index: number }) {
        const videoRef = useRef<HTMLVideoElement | null>(null);
        useClipVideoSource({
          clip,
          index,
          isVideoMode: true,
          isVisible: true,
          isHovered: false,
          gridPreview: true,
          staggerReady: true,
          showVideo: true,
          importToken: "t1",
          needsDecodeProxy: false,
          audioPlaybackHover: false,
          previewAudioStreamIndex: null,
          videoRef,
          requestProxySequential: async () => "",
          reportProxyDemand: () => {},
        });
        return null;
      }

      const root = createRoot(container!);
      await act(async () => {
        root.render(
          createElement(
            "div",
            null,
            createElement(Probe, { clip: mergedA, index: 0 }),
            createElement(Probe, { clip: mergedB, index: 1 })
          )
        );
        await flushMicrotasks(10);
      });

      // only ONE ensure_merged_range_preview should be in flight at once
      expect(maxConcurrent).toBe(1);
      expect(resolvers.length).toBe(1);

      await act(async () => {
        resolvers[0]("/preview/mA.mp4");
        await flushMicrotasks(10);
      });
      expect(maxConcurrent).toBe(1);
      expect(resolvers.length).toBe(2);

      await act(async () => {
        resolvers[1]("/preview/mB.mp4");
        await flushMicrotasks(10);
      });

      act(() => {
        root.unmount();
      });
    });
  });

  describe("FE-P1-04 & FE-P2-07: Hidden Home ClipsContainer guard & Show in episode jump", () => {
    it("unmounts hidden Home tiles and skips resetWebpQueue when activePage switches to scenepacks", () => {
      const ep = makeEpisode("ep1", 2, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "ep1" });
      useAppStateStore.setState({ clips: ep.clips, importToken: "ep1:100" });
      useUIStateStore.setState({ activePage: "home" });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ClipsContainer, { active: true }));
      });
      expect(container!.querySelectorAll(".clip-wrapper").length).toBe(2);

      // simulate Home staying mounted behind display:none while ScenepacksPage runs and populates scenePreviewStore
      act(() => {
        useUIStateStore.setState({ activePage: "scenepacks" });
        useScenePreviewStore.getState().setAnimated("sp1_0", "/cache/sp1_0.webp");
        useAppStateStore.setState({ importToken: "scenepack_tok_999" });
      });

      // hidden Home grid unmounts its tiles and does NOT wipe ScenepacksPage's scenePreviewStore
      expect(container!.querySelectorAll(".clip-wrapper").length).toBe(0);
      expect(useScenePreviewStore.getState().animatedByClipId["sp1_0"]).toBe("/cache/sp1_0.webp");

      act(() => {
        root.unmount();
      });
    });

    it("stops Home's local webpQueue when hiding or clearing openedEpisodeId without wiping another page's stores", async () => {
      const batchCalls: Array<Array<{ sceneId: string }>> = [];
      let resolveBatch1!: (value: unknown) => void;

      mockIPC((cmd, args) => {
        if (cmd === "generate_scene_webp_batch") {
          const jobs = (args as { jobs: Array<{ sceneId: string }> }).jobs;
          batchCalls.push(jobs);
          if (batchCalls.length === 1) {
            return new Promise((res) => {
              resolveBatch1 = res;
            });
          }
          return {
            items: jobs.map((j) => ({ sceneId: j.sceneId, path: `/cache/${j.sceneId}.webp`, cached: false })),
          };
        }
        if (cmd === "lookup_scene_webp_cache_batch") {
          return { items: [] };
        }
        return null;
      }, { shouldMockEvents: true });

      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
        window.setTimeout(() => cb(0), 0)) as typeof requestAnimationFrame;

      try {
        // 24 clips guarantees multiple batches (visible batch size is 16)
        const ep = { ...makeEpisode("epWebp", 24, 100), importMethod: "webp_files" as const };
        useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "epWebp" });
        useAppStateStore.setState({ clips: ep.clips, importToken: "epWebp:100", clipsOwnerPage: "home" });
        useUIStateStore.setState({ activePage: "home" });

        const root = createRoot(container!);
        await act(async () => {
          root.render(createElement(ClipsContainer, { active: true }));
          await flushMicrotasks(10);
        });

        expect(batchCalls.length).toBe(1);

        // leave Home for Scenepacks while batch 1 is still in flight; Scenepacks writes its own stores
        await act(async () => {
          useUIStateStore.setState({ activePage: "scenepacks" });
          useScenePreviewStore.getState().setAnimated("sp1_0", "/cache/sp1_0.webp");
          useWebpLoadingStore.getState().setProgress(3, 1);
          await flushMicrotasks(6);
        });

        // clear openedEpisodeId while hidden: must stop locally without wiping Scenepacks's stores
        await act(async () => {
          useEpisodePanelRuntimeStore.setState({ episodes: [], openedEpisodeId: null });
          await flushMicrotasks(6);
        });

        // late resolution of Home's in-flight batch 1 must NOT dispatch batch 2 or touch shared stores
        await act(async () => {
          resolveBatch1({
            items: batchCalls[0].map((j) => ({
              sceneId: j.sceneId,
              path: `/cache/${j.sceneId}.webp`,
              cached: false,
            })),
          });
          await new Promise((r) => setTimeout(r, 30));
          await flushMicrotasks(10);
        });

        expect(batchCalls.length).toBe(1);
        expect(useScenePreviewStore.getState().animatedByClipId).toEqual({
          sp1_0: "/cache/sp1_0.webp",
        });
        expect(useWebpLoadingStore.getState().total).toBe(3);
        expect(useWebpLoadingStore.getState().done).toBe(1);

        act(() => {
          root.unmount();
        });
      } finally {
        globalThis.requestAnimationFrame = origRaf;
      }
    });

    it("clears Home's own webp loading progress when switching to a page without ClipsContainer and does not stick on return", async () => {
      const batchCalls: Array<Array<{ sceneId: string }>> = [];
      let resolveBatch1!: (value: unknown) => void;

      mockIPC((cmd, args) => {
        if (cmd === "generate_scene_webp_batch") {
          const jobs = (args as { jobs: Array<{ sceneId: string }> }).jobs;
          batchCalls.push(jobs);
          return new Promise((res) => {
            resolveBatch1 = res;
          });
        }
        if (cmd === "lookup_scene_webp_cache_batch") {
          return { items: [] };
        }
        return null;
      }, { shouldMockEvents: true });

      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
        window.setTimeout(() => cb(0), 0)) as typeof requestAnimationFrame;

      try {
        // 1 clip -> single in-flight batch covers the whole episode
        const ep = { ...makeEpisode("epEvents", 1, 100), importMethod: "webp_files" as const };
        useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "epEvents" });
        useAppStateStore.setState({ clips: ep.clips, importToken: "epEvents:100", clipsOwnerPage: "home" });
        useUIStateStore.setState({ activePage: "home" });

        const root = createRoot(container!);
        await act(async () => {
          root.render(createElement(ClipsContainer, { active: true }));
          await new Promise((r) => setTimeout(r, 20));
        });

        expect(batchCalls.length).toBe(1);
        expect(useWebpLoadingStore.getState().total).toBe(1);
        expect(useWebpLoadingStore.getState().done).toBe(0);

        // switch to Events (no ClipsContainer mounts) -> Home's own progress must clear instead of freezing
        await act(async () => {
          useUIStateStore.setState({ activePage: "events" });
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(useWebpLoadingStore.getState().total).toBe(0);
        expect(useWebpLoadingStore.getState().done).toBe(0);

        // batch finishes while hidden -> cached locally in cacheRef, still doesn't touch loading store
        await act(async () => {
          resolveBatch1({
            items: batchCalls[0].map((j) => ({
              sceneId: j.sceneId,
              path: `/cache/${j.sceneId}.webp`,
              cached: false,
            })),
          });
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(useWebpLoadingStore.getState().total).toBe(0);

        // return to Home -> cached clip republishes from cacheRef without re-dispatching or sticking progress
        await act(async () => {
          useUIStateStore.setState({ activePage: "home" });
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(batchCalls.length).toBe(1);
        expect(useWebpLoadingStore.getState().total).toBe(0);
        expect(useWebpLoadingStore.getState().done).toBe(0);
        expect(useScenePreviewStore.getState().animatedByClipId["epEvents_scene_0"]).toBe(
          "/cache/epEvents_scene_0::animated.webp"
        );

        act(() => {
          root.unmount();
        });
      } finally {
        globalThis.requestAnimationFrame = origRaf;
      }
    });

    it("publishes re-demanded clips and settles loading progress when returning to Home before a pre-hide batch resolves", async () => {
      const batchCalls: Array<Array<{ sceneId: string }>> = [];
      let resolveBatch2!: (value: unknown) => void;

      mockIPC((cmd, args) => {
        if (cmd === "generate_scene_webp_batch") {
          const jobs = (args as { jobs: Array<{ sceneId: string }> }).jobs;
          batchCalls.push(jobs);
          // Batch 1 is the first synchronous clip; Batch 2 holds the remaining visible batch (16 clips)
          if (batchCalls.length === 2) {
            return new Promise((res) => {
              resolveBatch2 = res;
            });
          }
          return {
            items: jobs.map((j) => ({ sceneId: j.sceneId, path: `/cache/${j.sceneId}.webp`, cached: false })),
          };
        }
        if (cmd === "lookup_scene_webp_cache_batch") {
          return { items: [] };
        }
        return null;
      }, { shouldMockEvents: true });

      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
        window.setTimeout(() => cb(0), 0)) as typeof requestAnimationFrame;

      try {
        // 20 clips -> Batch 1 (1 clip), Batch 2 (16 clips, held deferred), Batch 3 (remaining 3 clips)
        const ep = { ...makeEpisode("epReentry", 20, 100), importMethod: "webp_files" as const };
        useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "epReentry" });
        useAppStateStore.setState({ clips: ep.clips, importToken: "epReentry:100", clipsOwnerPage: "home" });
        useUIStateStore.setState({ activePage: "home" });

        const root = createRoot(container!);
        await act(async () => {
          root.render(createElement(ClipsContainer, { active: true }));
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(batchCalls.length).toBe(2);
        expect(batchCalls[1].length).toBe(16);

        // leave Home while Batch 2 is in flight (stopWebpQueue bumps epoch & clears demandRef; Scenepacks resets scenePreviewStore)
        await act(async () => {
          useUIStateStore.setState({ activePage: "scenepacks" });
          useScenePreviewStore.getState().reset();
          await flushMicrotasks(6);
        });

        // return to Home BEFORE Batch 2 resolves (re-demands uncached clips while processingRef is still true)
        await act(async () => {
          useUIStateStore.setState({ activePage: "home" });
          await new Promise((r) => setTimeout(r, 20));
        });

        // now Batch 2 resolves -> all 16 re-demanded clips must publish & settle, then Batch 3 finishes the rest
        await act(async () => {
          resolveBatch2({
            items: batchCalls[1].map((j) => ({
              sceneId: j.sceneId,
              path: `/cache/${j.sceneId}.webp`,
              cached: false,
            })),
          });
          await new Promise((r) => setTimeout(r, 60));
        });

        const animated = useScenePreviewStore.getState().animatedByClipId;
        for (let i = 0; i < 20; i++) {
          expect(animated[`epReentry_scene_${i}`]).toBe(`/cache/epReentry_scene_${i}::animated.webp`);
        }
        expect(useWebpLoadingStore.getState().total).toBe(0);
        expect(useWebpLoadingStore.getState().done).toBe(0);

        act(() => {
          root.unmount();
        });
      } finally {
        globalThis.requestAnimationFrame = origRaf;
      }
    });

    it("avoids 1-frame foreign clips/importToken commit, grid remount, scroll reset, and foreign WebP batches on return to Home", async () => {
      const batchCalls: Array<Array<{ sceneId: string }>> = [];
      mockIPC((cmd, args) => {
        if (cmd === "generate_scene_webp_batch") {
          const jobs = (args as { jobs: Array<{ sceneId: string }> }).jobs;
          batchCalls.push(jobs);
          return {
            items: jobs.map((j) => ({ sceneId: j.sceneId, path: `/cache/${j.sceneId}.webp`, cached: false })),
          };
        }
        if (cmd === "lookup_scene_webp_cache_batch") {
          return { items: [] };
        }
        return null;
      }, { shouldMockEvents: true });

      const epA = { ...makeEpisode("epA", 3, 100), importMethod: "webp_files" as const };
      useEpisodePanelRuntimeStore.setState({ episodes: [epA], openedEpisodeId: "epA" });
      useAppStateStore.setState({
        clips: epA.clips,
        importedVideoPath: epA.videoPath,
        importToken: "epA:100",
        clipsOwnerPage: "home",
      });
      useScenepacksStore.setState({
        openedScenepackId: "sp1",
        scenepacks: [
          {
            id: "sp1",
            name: "Pack 1",
            folderId: null,
            createdAt: 1,
            clips: [
              {
                episodeId: "epOther",
                sceneIndex: 0,
                input: "/videos/other.mkv",
                originalPath: "/videos/other.mkv",
                startSec: 0,
                endSec: 3,
                thumbnail: "/cache/sp1_0.jpg",
              },
            ],
          },
        ],
      });
      useSceneScoutStore.setState({
        mode: "search",
        heroDismissed: true,
        results: [
          {
            database: "show.scoutdb",
            score: 0.95,
            videoPath: "/videos/scout.mkv",
            sceneIndex: 0,
            startMs: 5000,
            endMs: 8000,
            startSec: 5,
            endSec: 8,
            thumbnailB64: "AAAA",
          } as never,
        ],
      });
      useUIStateStore.setState({
        activePage: "home",
        toursSeen: { scenepacks: true },
        sceneScoutTourSeen: true,
      });

      function AppShellHarness() {
        const activePage = useUIStateStore((s) => s.activePage);
        return createElement(
          "div",
          null,
          createElement(
            "div",
            { "data-testid": "home-shell", style: { display: activePage === "home" ? "contents" : "none" } },
            createElement(ClipsContainer, { active: activePage === "home" })
          ),
          activePage === "scenepacks" ? createElement(ScenepacksPage) : null,
          activePage === "sceneScout" ? createElement(SceneScoutPage) : null
        );
      }

      const root = createRoot(container!);
      await act(async () => {
        root.render(createElement(AppShellHarness));
        await flushMicrotasks(10);
      });

      const homeShell = container!.querySelector('[data-testid="home-shell"]') as HTMLElement;
      const homeScroller = homeShell.querySelector(".clips-container") as HTMLElement;
      const homeGridBefore = homeShell.querySelector(".clips-grid") as HTMLElement;
      expect(homeGridBefore).toBeTruthy();

      const scrollToSpy = vi.spyOn(homeScroller, "scrollTo");
      act(() => {
        homeScroller.scrollTop = 420;
        homeScroller.dispatchEvent(new Event("scroll"));
      });

      // Home -> Scenepacks
      await act(async () => {
        useUIStateStore.setState({ activePage: "scenepacks" });
        await flushMicrotasks(10);
      });
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("scenepacks");

      batchCalls.length = 0;
      scrollToSpy.mockClear();

      // Scenepacks -> Home (Home renders before ScenepacksPage passive cleanup runs)
      await act(async () => {
        useUIStateStore.setState({ activePage: "home" });
        await flushMicrotasks(10);
      });

      const allRequestedSceneIdsFromSp = batchCalls.flatMap((b) => b.map((j) => j.sceneId));
      expect(allRequestedSceneIdsFromSp.some((id) => id.startsWith("sp1_"))).toBe(false);
      expect(homeShell.querySelector(".clips-grid")).toBe(homeGridBefore);
      expect(scrollToSpy).not.toHaveBeenCalledWith({ top: 0 });
      expect(homeScroller.scrollTop).toBe(420);
      expect(useAppStateStore.getState().importToken).toBe("epA:100");
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("home");

      // Home -> SceneScout -> Home
      await act(async () => {
        useUIStateStore.setState({ activePage: "sceneScout" });
        await flushMicrotasks(10);
      });
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("sceneScout");

      batchCalls.length = 0;
      scrollToSpy.mockClear();

      await act(async () => {
        useUIStateStore.setState({ activePage: "home" });
        await flushMicrotasks(10);
      });

      const allRequestedSceneIdsFromScout = batchCalls.flatMap((b) => b.map((j) => j.sceneId));
      expect(allRequestedSceneIdsFromScout.every((id) => id.startsWith("epA_"))).toBe(true);
      expect(homeShell.querySelector(".clips-grid")).toBe(homeGridBefore);
      expect(scrollToSpy).not.toHaveBeenCalledWith({ top: 0 });
      expect(homeScroller.scrollTop).toBe(420);
      expect(useAppStateStore.getState().importToken).toBe("epA:100");
      expect(useAppStateStore.getState().clipsOwnerPage).toBe("home");

      act(() => {
        root.unmount();
      });
    });

    it("clears blocking character filter and stale pendingEpisodeJump targets cleanly", () => {
      const ep = makeEpisode("ep1", 3, 100);
      useEpisodePanelRuntimeStore.setState({ episodes: [ep], openedEpisodeId: "ep1" });
      useAppStateStore.setState({ clips: ep.clips, importToken: "ep1:100" });
      useCharacterStore.setState({
        checkedScopes: { ep1: true },
        resultsByScope: {
          ep1: {
            dbPath: "/cache/characters.db",
            characters: [
              {
                id: "char-a",
                name: "Alice",
                sceneCount: 1,
                totalDurationSec: 3,
                avgQuality: 0.9,
                thumbnailPath: "",
                scenes: [
                  {
                    episodeId: "ep1",
                    episodeName: "Episode ep1",
                    sourcePath: "/videos/ep1.mkv",
                    clipId: ep.clips[0].id,
                    startSec: 0,
                    endSec: 3,
                    durationSec: 3,
                    quality: 0.9,
                    faceScale: 0.2,
                    solo: true,
                    score: 0.9,
                  },
                ],
              },
            ],
          },
        },
        activeCharacterFilterByEpisode: { ep1: "char-a" },
      });

      // jump to clip 2 which is hidden by char-a filter
      useUIStateStore.setState({
        activePage: "home",
        pendingEpisodeJump: { episodeId: "ep1", clipId: ep.clips[2].id },
      });

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(ClipsContainer, { active: true }));
      });

      // character filter was cleared so clip 2 is now visible
      expect(useCharacterStore.getState().activeCharacterFilterByEpisode["ep1"]).toBeNull();

      // jump to a non-existent clip id -> pendingEpisodeJump clears instead of sticking forever
      act(() => {
        useUIStateStore.setState({
          pendingEpisodeJump: { episodeId: "ep1", clipId: "deleted_clip_999" },
        });
      });
      expect(useUIStateStore.getState().pendingEpisodeJump).toBeNull();

      act(() => {
        root.unmount();
      });
    });
  });

  describe("FE-P1-20: LazyClip merged audio export & Reset Trim preview cache clear", () => {
    it("exports full contiguous range for contiguous merged clips and hides audio export for non-contiguous merges", () => {
      const contiguousMerged: ClipItem = {
        ...makeClip("ep1", 0),
        id: "merged_contig",
        mergedClips: [
          makeClip("ep1", 0, { startSec: 10, endSec: 15 }),
          makeClip("ep1", 1, { startSec: 15, endSec: 22 }),
        ],
      };
      const disjointMerged: ClipItem = {
        ...makeClip("ep1", 0),
        id: "merged_disjoint",
        mergedClips: [
          makeClip("ep1", 0, { startSec: 10, endSec: 15 }),
          makeClip("ep1", 5, { startSec: 50, endSec: 55 }),
        ],
      };
      useEpisodePanelRuntimeStore.setState({
        episodes: [{ ...makeEpisode("ep1", 0), clips: [contiguousMerged, disjointMerged] }],
        openedEpisodeId: "ep1",
      });
      useAppStateStore.setState({ clips: [contiguousMerged, disjointMerged], importToken: "ep1:100" });

      const baseProps = {
        index: 0,
        videoPreviewMode: true,
        requestProxySequential: async () => "",
        reportProxyDemand: () => {},
        reportWebpDemand: () => {},
        downgradeWebpDemand: () => {},
        onClipClick: () => {},
        onClipDoubleClick: () => {},
        onToggleSelection: () => {},
        reportStaggerDemand: () => {},
        onDownloadClip: () => {},
        appearDelayMs: null,
        active: true,
      };

      const root = createRoot(container!);
      act(() => {
        root.render(createElement(LazyClip, { ...baseProps, clip: contiguousMerged }));
      });

      const tile = container!.querySelector(".clip-wrapper") as HTMLElement;
      act(() => {
        tile.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
      });

      const exportAudioBtn = Array.from(document.body.querySelectorAll(".scenepack-picker-menu button")).find((b) =>
        b.textContent?.includes("Export Audio")
      ) as HTMLButtonElement | undefined;
      expect(exportAudioBtn).toBeTruthy();

      act(() => {
        exportAudioBtn!.click();
      });
      expect(exportAudioDialog).toHaveBeenCalledWith("/videos/ep1.mkv", 10, 22, false, "ep1");

      // disjoint merged clip omits Export Audio / Export Voicelines rather than silently truncating leaves 2..N
      act(() => {
        root.render(createElement(LazyClip, { ...baseProps, clip: disjointMerged }));
      });
      const tile2 = container!.querySelector(".clip-wrapper") as HTMLElement;
      act(() => {
        tile2.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
      });
      const menuButtons = Array.from(document.body.querySelectorAll(".scenepack-picker-menu button")).map(
        (b) => b.textContent ?? ""
      );
      expect(menuButtons.some((t) => t.includes("Export Audio"))).toBe(false);
      expect(menuButtons.some((t) => t.includes("Export Voicelines"))).toBe(false);

      act(() => {
        root.unmount();
      });
    });

    it("clears useScenePreviewStore entry on Reset Trim", () => {
      const trimmedClip: ClipItem = makeClip("ep1", 0, {
        startSec: 1.5,
        endSec: 2.5,
        originalRange: { startSec: 0, endSec: 3 },
      });
      useEpisodePanelRuntimeStore.setState({
        episodes: [{ ...makeEpisode("ep1", 0), clips: [trimmedClip] }],
        openedEpisodeId: "ep1",
      });
      useAppStateStore.setState({ clips: [trimmedClip], importToken: "ep1:100" });
      useScenePreviewStore.getState().setAnimated(trimmedClip.id, "/cache/old_trimmed.webp");

      const root = createRoot(container!);
      act(() => {
        root.render(
          createElement(LazyClip, {
            clip: trimmedClip,
            index: 0,
            videoPreviewMode: false,
            requestProxySequential: async () => "",
            reportProxyDemand: () => {},
            reportWebpDemand: () => {},
            downgradeWebpDemand: () => {},
            onClipClick: () => {},
            onClipDoubleClick: () => {},
            onToggleSelection: () => {},
            reportStaggerDemand: () => {},
            onDownloadClip: () => {},
            appearDelayMs: null,
            active: true,
          })
        );
      });

      const tile = container!.querySelector(".clip-wrapper") as HTMLElement;
      act(() => {
        tile.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
      });
      const resetBtn = Array.from(document.body.querySelectorAll(".scenepack-picker-menu button")).find((b) =>
        b.textContent?.includes("Reset Trim")
      ) as HTMLButtonElement | undefined;
      expect(resetBtn).toBeTruthy();

      act(() => {
        resetBtn!.click();
      });

      expect(useScenePreviewStore.getState().animatedByClipId[trimmedClip.id]).toBeUndefined();

      act(() => {
        root.unmount();
      });
    });
  });

  describe("PERF-07 & MED-08: useScoutThumbnailQueue single-pass queue & composite cache key", () => {
    it("extracts each clip once without queue rebuild thrash and keys cache by src|startSec", async () => {
      const extracted: Array<{ videoPath: string; timestampSec: number }> = [];
      mockIPC((cmd, args) => {
        if (cmd === "extract_scout_thumbnail_memory") {
          const typed = args as { videoPath: string; timestampSec: number };
          extracted.push(typed);
          return `data:image/jpeg;base64,thumb_${typed.timestampSec}`;
        }
        return null;
      });

      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        return window.setTimeout(() => cb(0), 0);
      }) as typeof requestAnimationFrame;

      try {
        useUIStateStore.setState({ activePage: "sceneScout" });
        useAppStateStore.setState({
          importToken: "scout_1",
          clips: [
            makeClip("ep1", 0, { id: "hit_0", startSec: 10, scoutNeedsThumb: true, thumbnail: "" }),
            makeClip("ep1", 1, { id: "hit_1", startSec: 20, scoutNeedsThumb: true, thumbnail: "" }),
            makeClip("ep1", 2, { id: "hit_2", startSec: 30, scoutNeedsThumb: true, thumbnail: "" }),
          ],
        });

        function Harness() {
          useScoutThumbnailQueue();
          return null;
        }

        const root = createRoot(container!);
        await act(async () => {
          root.render(createElement(Harness));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 40));
        });

        expect(extracted.length).toBe(3);
        const clipsAfter = useAppStateStore.getState().clips;
        expect(clipsAfter.map((c) => c.thumbnail)).toEqual([
          "data:image/jpeg;base64,thumb_10",
          "data:image/jpeg;base64,thumb_20",
          "data:image/jpeg;base64,thumb_30",
        ]);
        expect(clipsAfter.every((c) => c.scoutNeedsThumb === false)).toBe(true);

        // same clip id ("hit_0") at a DIFFERENT timestamp (99s) MUST NOT hit the 10s cache entry!
        await act(async () => {
          useAppStateStore.setState({
            importToken: "scout_2",
            clips: [makeClip("ep1", 0, { id: "hit_0", startSec: 99, scoutNeedsThumb: true, thumbnail: "" })],
          });
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 40));
        });

        expect(extracted.length).toBe(4);
        expect(useAppStateStore.getState().clips[0].thumbnail).toBe("data:image/jpeg;base64,thumb_99");

        act(() => {
          root.unmount();
        });
      } finally {
        globalThis.requestAnimationFrame = origRaf;
      }
    });

    it("does not re-enqueue a failed null thumbnail while its pending rAF update awaits flush", async () => {
      let extractCount = 0;
      mockIPC((cmd) => {
        if (cmd === "extract_scout_thumbnail_memory") {
          extractCount += 1;
          return null;
        }
        return null;
      });

      const queuedRafs: FrameRequestCallback[] = [];
      const origRaf = globalThis.requestAnimationFrame;
      const origCancelRaf = globalThis.cancelAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        queuedRafs.push(cb);
        return queuedRafs.length;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      try {
        useUIStateStore.setState({ activePage: "sceneScout" });
        const initialClips = [
          makeClip("ep1", 0, { id: "hit_fail", startSec: 12, scoutNeedsThumb: true, thumbnail: "" }),
        ];
        useAppStateStore.setState({
          importToken: "scout_fail_1",
          clips: initialClips,
        });

        function Harness() {
          useScoutThumbnailQueue();
          return null;
        }

        const root = createRoot(container!);
        await act(async () => {
          root.render(createElement(Harness));
          await flushMicrotasks(10);
        });

        // extraction returned null -> scheduled in pendingUpdatesRef waiting for rAF, removed from inFlightRef
        expect(extractCount).toBe(1);
        expect(queuedRafs.length).toBe(1);

        // clips array updates before rAF flushes (e.g. sibling linkLibraryClips patch)
        await act(async () => {
          useAppStateStore.setState({
            clips: [{ ...initialClips[0] }],
          });
          await flushMicrotasks(10);
        });

        // must NOT have re-enqueued hit_fail while its null settlement is pending in pendingUpdatesRef
        expect(extractCount).toBe(1);

        // flushing rAF settles scoutNeedsThumb to false
        await act(async () => {
          queuedRafs.shift()?.(0);
          await flushMicrotasks(6);
        });
        expect(useAppStateStore.getState().clips[0].scoutNeedsThumb).toBe(false);
        expect(extractCount).toBe(1);

        act(() => {
          root.unmount();
        });
      } finally {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancelRaf;
      }
    });
  });
});
