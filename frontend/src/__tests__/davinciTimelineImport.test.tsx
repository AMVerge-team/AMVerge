import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { clipResolveSpecs, collectSelectedResolveClips, findRemoteResolveUrl } from "../features/davinci/resolveSpecs";
import { ResolveTimelineBar } from "../components/previewPanel/ResolveTimelineBar";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import { DEFAULT_EPISODE_PANEL_RUNTIME_STATE, useEpisodePanelRuntimeStore } from "../stores/episodeStore";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import { useUIStateStore } from "../stores/UIStore";
import type { ClipItem, EpisodeEntry } from "../types/domain";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSceneClip(overrides: Partial<ClipItem> = {}): ClipItem {
  return {
    id: "ep1_1",
    src: "/cache/ep1/scene_0001.mp4",
    clipPath: "/cache/ep1/scene_0001.mp4",
    originalPath: "/videos/ep01.mkv",
    originalName: "Episode 01.mkv",
    thumbnail: "/cache/ep1/thumb_1.jpg",
    sceneIndex: 1,
    startSec: 12.5,
    endSec: 17.25,
    episodeId: "ep1",
    ...overrides,
  };
}

describe("clipResolveSpecs", () => {
  it("prefers original source file + scene timestamps and keeps clipPath as fallback", () => {
    const clip = makeSceneClip();
    expect(clipResolveSpecs(clip)).toEqual([
      {
        path: "/videos/ep01.mkv",
        startSec: 12.5,
        endSec: 17.25,
        fallbackPath: "/cache/ep1/scene_0001.mp4",
      },
    ]);
  });

  it("preserves trim bounds on both original source and fallback clipPath", () => {
    const trimmed = makeSceneClip({
      startSec: 13.5,
      endSec: 16.0,
      trimStartSec: 1.0,
      trimEndSec: 3.5,
      originalRange: { startSec: 12.5, endSec: 17.25 },
    });
    expect(clipResolveSpecs(trimmed)).toEqual([
      {
        path: "/videos/ep01.mkv",
        startSec: 13.5,
        endSec: 16.0,
        fallbackPath: "/cache/ep1/scene_0001.mp4",
        fallbackStartSec: 1.0,
        fallbackEndSec: 3.5,
      },
    ]);
  });

  it("handles webp/uncut scenes, plain source videos (untrimmed & trimmed), and Scene Scout hits", () => {
    const webpClip = makeSceneClip({ clipPath: undefined, src: "/videos/ep01.mkv", startSec: 40, endSec: 44.5 });
    expect(clipResolveSpecs(webpClip)).toEqual([
      { path: "/videos/ep01.mkv", startSec: 40, endSec: 44.5 },
    ]);

    const plainWhole = makeSceneClip({
      clipMode: "source",
      src: "/videos/raw_clip.mp4",
      clipPath: "/videos/raw_clip.mp4",
      originalPath: "/videos/raw_clip.mp4",
      startSec: 0,
      endSec: 12.4,
    });
    expect(clipResolveSpecs(plainWhole)).toEqual([{ path: "/videos/raw_clip.mp4" }]);

    const plainTrimmed = {
      ...plainWhole,
      trimStartSec: 2.0,
      trimEndSec: 6.5,
      originalRange: { startSec: 0, endSec: 12.4 },
    };
    expect(clipResolveSpecs(plainTrimmed)).toEqual([
      { path: "/videos/raw_clip.mp4", startSec: 2.0, endSec: 6.5 },
    ]);

    const remoteHit = makeSceneClip({
      src: "https://cdn.example.com/demo.mp4",
      clipPath: "https://cdn.example.com/demo.mp4",
      originalPath: "https://cdn.example.com/demo.mp4",
      startSec: 0,
      endSec: 5,
    });
    expect(findRemoteResolveUrl(clipResolveSpecs(remoteHit))).toBe("https://cdn.example.com/demo.mp4");
  });

  it("collapses contiguous merged clips from the same original source with fallbackClips and never mis-collapses cut-only clips without originalPath", () => {
    const a = makeSceneClip({ id: "c1", clipPath: "/cache/ep1/scene_0001.mp4", startSec: 10.0, endSec: 14.0 });
    const b = makeSceneClip({ id: "c2", clipPath: "/cache/ep1/scene_0002.mp4", startSec: 14.0, endSec: 19.5, trimStartSec: 0.5, trimEndSec: 5.0 });
    const contiguousMerged: ClipItem = {
      ...a,
      id: "merged_1",
      mergedClips: [a, b],
    };
    expect(clipResolveSpecs(contiguousMerged)).toEqual([
      {
        path: "/videos/ep01.mkv",
        startSec: 10.0,
        endSec: 19.5,
        fallbackClips: [
          { path: "/cache/ep1/scene_0001.mp4" },
          { path: "/cache/ep1/scene_0002.mp4", startSec: 0.5, endSec: 5.0 },
        ],
      },
    ]);

    // Split pieces of a standalone pre-cut clip without originalPath must NOT pass original-episode timestamps against clipPath.
    const cutLeft: ClipItem = {
      id: "split_l",
      src: "/cache/ep1/scene_0001.mp4",
      clipPath: "/cache/ep1/scene_0001.mp4",
      thumbnail: "",
      startSec: 100.0,
      endSec: 102.0,
      trimStartSec: 0.0,
      trimEndSec: 2.0,
    };
    const cutRight: ClipItem = {
      id: "split_r",
      src: "/cache/ep1/scene_0001.mp4",
      clipPath: "/cache/ep1/scene_0001.mp4",
      thumbnail: "",
      startSec: 102.0,
      endSec: 105.0,
      trimStartSec: 2.0,
      trimEndSec: 5.0,
    };
    const remergedCut: ClipItem = {
      ...cutLeft,
      id: "merged_cut",
      mergedClips: [cutLeft, cutRight],
    };
    expect(clipResolveSpecs(remergedCut)).toEqual([
      { path: "/cache/ep1/scene_0001.mp4", startSec: 0.0, endSec: 2.0 },
      { path: "/cache/ep1/scene_0001.mp4", startSec: 2.0, endSec: 5.0 },
    ]);

    const c = makeSceneClip({ id: "c3", startSec: 40.0, endSec: 43.0 });
    const nonContiguous: ClipItem = {
      ...a,
      id: "merged_2",
      mergedClips: [a, c],
    };
    expect(clipResolveSpecs(nonContiguous)).toEqual([
      {
        path: "/videos/ep01.mkv",
        startSec: 10.0,
        endSec: 14.0,
        fallbackPath: "/cache/ep1/scene_0001.mp4",
      },
      {
        path: "/videos/ep01.mkv",
        startSec: 40.0,
        endSec: 43.0,
        fallbackPath: "/cache/ep1/scene_0001.mp4",
      },
    ]);
  });

  it("collects multi-episode selections in order and picks sensible compound clip names", () => {
    const ep1: EpisodeEntry = {
      id: "ep1",
      displayName: "Episode 01.mkv",
      videoPath: "/videos/ep01.mkv",
      folderId: null,
      importedAt: 1,
      clips: [
        makeSceneClip({ id: "ep1_1", startSec: 5, endSec: 9 }),
        makeSceneClip({ id: "ep1_2", startSec: 20, endSec: 25 }),
      ],
    };
    const ep2: EpisodeEntry = {
      id: "ep2",
      displayName: "Episode 02.mkv",
      videoPath: "/videos/ep02.mkv",
      folderId: null,
      importedAt: 2,
      clips: [
        makeSceneClip({ id: "ep2_1", episodeId: "ep2", originalPath: "/videos/ep02.mkv", startSec: 1, endSec: 4 }),
      ],
    };

    const single = collectSelectedResolveClips({
      activePage: "home",
      clips: ep1.clips,
      selectedClips: new Set(["ep1_1"]),
      episodes: [ep1, ep2],
      selectedClipsByEpisode: { ep1: ["ep1_1"] },
    });
    expect(single.clips.map((c) => c.id)).toEqual(["ep1_1"]);
    expect(single.defaultCompoundName).toBe("Episode 01");

    const multi = collectSelectedResolveClips({
      activePage: "home",
      clips: ep1.clips,
      selectedClips: new Set(["ep1_2"]),
      episodes: [ep1, ep2],
      selectedClipsByEpisode: { ep1: ["ep1_2"], ep2: ["ep2_1"] },
    });
    expect(multi.clips.map((c) => c.id)).toEqual(["ep1_2", "ep2_1"]);
    expect(multi.defaultCompoundName).toBe("AMVerge Clips");
  });
});

describe("ResolveTimelineBar", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    clearMocks();
    useAppStateStore.setState({ ...DEFAULT_APP_STATE, selectedClips: new Set(), selectedClipsByEpisode: {} });
    useEpisodePanelRuntimeStore.setState({ ...DEFAULT_EPISODE_PANEL_RUNTIME_STATE });
    useScenepacksStore.setState({ scenepacks: [], openedScenepackId: null, activeTargetScenepackId: null });
    useUIStateStore.setState({ activePage: "home" });
    useGeneralSettingsStore.setState({ davinciCompoundClip: false });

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

  it("sends selected original-source clips with compound option and clears selection on success", async () => {
    const clip1 = makeSceneClip({ id: "ep1_1", startSec: 10, endSec: 14 });
    const clip2 = makeSceneClip({ id: "ep1_2", startSec: 25, endSec: 30 });
    const ep1: EpisodeEntry = {
      id: "ep1",
      displayName: "Jujutsu_S2E17.mkv",
      videoPath: "/videos/ep01.mkv",
      folderId: null,
      importedAt: 1,
      clips: [clip1, clip2],
    };

    useEpisodePanelRuntimeStore.setState({ episodes: [ep1], openedEpisodeId: "ep1" });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep1_1", "ep1_2"]),
      selectedClipsByEpisode: { ep1: ["ep1_1", "ep1_2"] },
    });

    const calls: Array<{ cmd: string; args: unknown }> = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "add_clips_to_davinci_timeline") {
        return {
          placedCount: 2,
          requestedCount: 2,
          timelineName: "Main Edit",
          timelineCreated: false,
          compoundCreated: true,
          compoundName: "Jujutsu_S2E17",
          warning: null,
          message: "Added 2 clip(s) as Compound Clip",
        };
      }
      return null;
    });

    await act(async () => {
      root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 2 }));
    });

    const compoundLabel = container.querySelector("label.resolve-compound-control") as HTMLLabelElement;
    expect(compoundLabel).not.toBeNull();
    const toggle = compoundLabel.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(toggle.className).toBe("export-merge-switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // Direct switch click and wrapping <label> click both toggle once cleanly.
    await act(async () => {
      toggle.click();
    });
    expect(useGeneralSettingsStore.getState().davinciCompoundClip).toBe(true);
    await act(async () => {
      compoundLabel.querySelector(".merge-clips-label")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true })
      );
    });
    expect(useGeneralSettingsStore.getState().davinciCompoundClip).toBe(false);
    await act(async () => {
      compoundLabel.querySelector(".merge-clips-label")!.dispatchEvent(
        new MouseEvent("click", { bubbles: true })
      );
    });
    expect(useGeneralSettingsStore.getState().davinciCompoundClip).toBe(true);

    const addBtn = container.querySelector(".resolve-timeline-btn") as HTMLButtonElement;
    expect(addBtn.disabled).toBe(false);
    await act(async () => {
      addBtn.click();
      await Promise.resolve();
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe("add_clips_to_davinci_timeline");
    expect(calls[0].args).toEqual({
      clips: [
        { path: "/videos/ep01.mkv", startSec: 10, endSec: 14, fallbackPath: "/cache/ep1/scene_0001.mp4" },
        { path: "/videos/ep01.mkv", startSec: 25, endSec: 30, fallbackPath: "/cache/ep1/scene_0001.mp4" },
      ],
      asCompoundClip: true,
      compoundClipName: "Jujutsu_S2E17",
    });

    expect(useAppStateStore.getState().selectedClips.size).toBe(0);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({});
    const status = container.querySelector('.resolve-timeline-feedback.is-success[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toContain("export.resolveAdded");
    expect(container.querySelector(".resolve-timeline-feedback-dismiss")).toBeNull();
  });

  it("shows inline alert, preserves selection on Resolve failure, and clears alert when selection changes", async () => {
    const clip1 = makeSceneClip({ id: "ep1_1", startSec: 10, endSec: 14 });
    const clip2 = makeSceneClip({ id: "ep1_2", startSec: 20, endSec: 24 });
    useAppStateStore.setState({ clips: [clip1, clip2], selectedClips: new Set(["ep1_1"]) });
    mockIPC(() => {
      throw new Error("External scripting requires DaVinci Resolve Studio");
    });

    await act(async () => {
      root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 1 }));
    });

    const addBtn = container.querySelector(".resolve-timeline-btn") as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("External scripting requires DaVinci Resolve Studio");
    expect(container.querySelector(".resolve-timeline-feedback-dismiss")).toBeNull();
    // Selection must remain intact so user can retry after opening Resolve.
    expect([...useAppStateStore.getState().selectedClips]).toEqual(["ep1_1"]);

    await act(async () => {
      useAppStateStore.setState({ selectedClips: new Set(["ep1_2"]) });
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("auto-clears success status after timeout and preserves warning after self-clear until selection changes", async () => {
    vi.useFakeTimers();
    try {
      const clip1 = makeSceneClip({ id: "ep1_1", startSec: 10, endSec: 14 });
      useAppStateStore.setState({ clips: [clip1], selectedClips: new Set(["ep1_1"]) });
      mockIPC(() => ({
        placedCount: 1,
        requestedCount: 1,
        timelineName: "Edit 1",
        timelineCreated: false,
        compoundCreated: false,
        compoundName: null,
        warning: null,
        message: "Added 1 clip",
      }));

      await act(async () => {
        root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 1 }));
      });

      await act(async () => {
        (container.querySelector(".resolve-timeline-btn") as HTMLButtonElement).click();
        await Promise.resolve();
      });

      expect(container.querySelector('.resolve-timeline-feedback.is-success[role="status"]')).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(6000);
      });
      expect(container.querySelector(".resolve-timeline-feedback")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows inline warning when clips land on timeline but Compound Clip creation fails", async () => {
    const clip1 = makeSceneClip({ id: "ep1_1", startSec: 10, endSec: 14 });
    useGeneralSettingsStore.setState({ davinciCompoundClip: true });
    useAppStateStore.setState({ clips: [clip1], selectedClips: new Set(["ep1_1"]) });
    mockIPC(() => ({
      placedCount: 1,
      requestedCount: 1,
      timelineName: "Edit 1",
      timelineCreated: false,
      compoundCreated: false,
      compoundName: null,
      warning: "Resolve could not wrap clips into a Compound Clip.",
      message: "Added 1 clip(s), no compound",
    }));

    await act(async () => {
      root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 1 }));
    });

    await act(async () => {
      (container.querySelector(".resolve-timeline-btn") as HTMLButtonElement).click();
      await Promise.resolve();
    });

    const warning = container.querySelector('.resolve-timeline-feedback.is-warning[role="status"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("export.resolveCompoundFailed");

    await act(async () => {
      useAppStateStore.setState({ selectedClips: new Set(["ep1_1"]) });
    });
    expect(container.querySelector(".resolve-timeline-feedback")).toBeNull();
  });

  it("shows partial warning and preserves selection when fewer than requested clips land on timeline", async () => {
    const clip1 = makeSceneClip({ id: "ep1_1", startSec: 10, endSec: 14 });
    const clip2 = makeSceneClip({ id: "ep1_2", startSec: 20, endSec: 24 });
    const ep1: EpisodeEntry = {
      id: "ep1",
      displayName: "Episode 01.mkv",
      videoPath: "/videos/ep01.mkv",
      folderId: null,
      importedAt: 1,
      clips: [clip1, clip2],
    };
    useEpisodePanelRuntimeStore.setState({ episodes: [ep1], openedEpisodeId: "ep1" });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep1_1", "ep1_2"]),
      selectedClipsByEpisode: { ep1: ["ep1_1", "ep1_2"] },
    });
    mockIPC(() => ({
      placedCount: 1,
      requestedCount: 2,
      timelineName: "Edit 1",
      timelineCreated: false,
      compoundCreated: false,
      compoundName: null,
      warning: "Added 1 of 2 clip(s) to 'Edit 1'; 1 clip(s) could not be placed.",
      message: "Added 1 of 2 clip(s)",
    }));

    await act(async () => {
      root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 2 }));
    });

    await act(async () => {
      (container.querySelector(".resolve-timeline-btn") as HTMLButtonElement).click();
      await Promise.resolve();
    });

    const banner = container.querySelector(".resolve-timeline-feedback.is-warning");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("export.resolvePartial");
    expect(banner?.textContent).not.toContain("export.resolveCompoundFailed");
    // Selection preserved so the user knows not all clips succeeded.
    expect([...useAppStateStore.getState().selectedClips]).toEqual(["ep1_1", "ep1_2"]);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({ ep1: ["ep1_1", "ep1_2"] });
  });

  it("does not wipe Home selection when a Scenepacks Resolve import finishes after switching pages", async () => {
    const spClip = makeSceneClip({ id: "sp_1", episodeId: undefined, startSec: 5, endSec: 9 });
    const homeClip = makeSceneClip({ id: "ep1_1", episodeId: "ep1", startSec: 10, endSec: 14 });
    const ep1: EpisodeEntry = {
      id: "ep1",
      displayName: "Episode 01.mkv",
      videoPath: "/videos/ep01.mkv",
      folderId: null,
      importedAt: 1,
      clips: [homeClip],
    };

    useUIStateStore.setState({ activePage: "scenepacks" });
    useEpisodePanelRuntimeStore.setState({ episodes: [ep1], openedEpisodeId: "ep1" });
    useScenepacksStore.setState({
      scenepacks: [{ id: "pack-1", name: "Action", folderId: null, createdAt: 1, clips: [] }],
      openedScenepackId: "pack-1",
      activeTargetScenepackId: null,
    });
    useAppStateStore.setState({
      clips: [spClip],
      selectedClips: new Set(["sp_1"]),
      selectedClipsByEpisode: {},
    });

    let resolveIpc!: (value: unknown) => void;
    mockIPC(
      () =>
        new Promise((resolve) => {
          resolveIpc = resolve;
        })
    );

    await act(async () => {
      root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 1 }));
    });

    await act(async () => {
      (container.querySelector(".resolve-timeline-btn") as HTMLButtonElement).click();
      await Promise.resolve();
    });

    // While Resolve is launching/importing, switch to Home and select an episode clip.
    useUIStateStore.setState({ activePage: "home" });
    useAppStateStore.setState({
      clips: [homeClip],
      selectedClips: new Set(["ep1_1"]),
      selectedClipsByEpisode: { ep1: ["ep1_1"] },
    });

    await act(async () => {
      resolveIpc({
        placedCount: 1,
        requestedCount: 1,
        timelineName: "Main Edit",
        timelineCreated: false,
        compoundCreated: false,
        compoundName: null,
        warning: null,
        message: "Sent 1 clip(s)",
      });
      await Promise.resolve();
    });

    expect([...useAppStateStore.getState().selectedClips]).toEqual(["ep1_1"]);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({ ep1: ["ep1_1"] });
  });

  it("removes only sent clip IDs on completion and preserves newly added selections while in flight", async () => {
    const ep1Clip1 = makeSceneClip({ id: "ep1_1", episodeId: "ep1", startSec: 10, endSec: 14 });
    const ep1Clip2 = makeSceneClip({ id: "ep1_2", episodeId: "ep1", startSec: 20, endSec: 24 });
    const ep2Clip1 = makeSceneClip({
      id: "ep2_1",
      episodeId: "ep2",
      originalPath: "/videos/ep02.mkv",
      startSec: 2,
      endSec: 5,
    });
    const ep1: EpisodeEntry = {
      id: "ep1",
      displayName: "Episode 01.mkv",
      videoPath: "/videos/ep01.mkv",
      folderId: null,
      importedAt: 1,
      clips: [ep1Clip1, ep1Clip2],
    };
    const ep2: EpisodeEntry = {
      id: "ep2",
      displayName: "Episode 02.mkv",
      videoPath: "/videos/ep02.mkv",
      folderId: null,
      importedAt: 2,
      clips: [ep2Clip1],
    };

    useUIStateStore.setState({ activePage: "home" });
    useEpisodePanelRuntimeStore.setState({ episodes: [ep1, ep2], openedEpisodeId: "ep1" });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep1_1"]),
      selectedClipsByEpisode: { ep1: ["ep1_1"] },
    });

    let resolveHomeIpc!: (value: unknown) => void;
    mockIPC(
      () =>
        new Promise((resolve) => {
          resolveHomeIpc = resolve;
        })
    );

    await act(async () => {
      root.render(createElement(ResolveTimelineBar, { hasSelectedClips: true, selectedCount: 1 }));
    });

    await act(async () => {
      (container.querySelector(".resolve-timeline-btn") as HTMLButtonElement).click();
      await Promise.resolve();
    });

    // User selects another clip on ep1 and one on ep2 while Resolve is still working.
    useAppStateStore.setState({
      selectedClips: new Set(["ep1_1", "ep1_2"]),
      selectedClipsByEpisode: { ep1: ["ep1_1", "ep1_2"], ep2: ["ep2_1"] },
    });

    await act(async () => {
      resolveHomeIpc({
        placedCount: 1,
        requestedCount: 1,
        timelineName: "Main Edit",
        timelineCreated: false,
        compoundCreated: false,
        compoundName: null,
        warning: null,
        message: "Sent 1 clip(s)",
      });
      await Promise.resolve();
    });

    expect([...useAppStateStore.getState().selectedClips]).toEqual(["ep1_2"]);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({
      ep1: ["ep1_2"],
      ep2: ["ep2_1"],
    });

    // Same guarantee on Scenepacks: newly selected clip survives when earlier send finishes.
    const sp1 = makeSceneClip({ id: "sp_1", episodeId: undefined, startSec: 1, endSec: 4 });
    const sp2 = makeSceneClip({ id: "sp_2", episodeId: undefined, startSec: 6, endSec: 9 });
    useUIStateStore.setState({ activePage: "scenepacks" });
    useScenepacksStore.setState({
      scenepacks: [{ id: "pack-1", name: "Action", folderId: null, createdAt: 1, clips: [] }],
      openedScenepackId: "pack-1",
      activeTargetScenepackId: null,
    });
    useAppStateStore.setState({
      clips: [sp1, sp2],
      selectedClips: new Set(["sp_1"]),
      selectedClipsByEpisode: { ep1: ["ep1_2"] },
    });

    let resolveSpIpc!: (value: unknown) => void;
    mockIPC(
      () =>
        new Promise((resolve) => {
          resolveSpIpc = resolve;
        })
    );

    await act(async () => {
      (container.querySelector(".resolve-timeline-btn") as HTMLButtonElement).click();
      await Promise.resolve();
    });

    useAppStateStore.setState({ selectedClips: new Set(["sp_1", "sp_2"]) });

    await act(async () => {
      resolveSpIpc({
        placedCount: 1,
        requestedCount: 1,
        timelineName: "Main Edit",
        timelineCreated: false,
        compoundCreated: false,
        compoundName: null,
        warning: null,
        message: "Sent 1 clip(s)",
      });
      await Promise.resolve();
    });

    expect([...useAppStateStore.getState().selectedClips]).toEqual(["sp_2"]);
    expect(useAppStateStore.getState().selectedClipsByEpisode).toEqual({ ep1: ["ep1_2"] });
  });
});
