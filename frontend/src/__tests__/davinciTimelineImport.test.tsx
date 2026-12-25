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

  it("collapses contiguous merged clips from the same source into one continuous range and flattens non-contiguous merges", () => {
    const a = makeSceneClip({ id: "c1", startSec: 10.0, endSec: 14.0 });
    const b = makeSceneClip({ id: "c2", startSec: 14.0, endSec: 19.5 });
    const contiguousMerged: ClipItem = {
      ...a,
      id: "merged_1",
      mergedClips: [a, b],
    };
    expect(clipResolveSpecs(contiguousMerged)).toEqual([
      { path: "/videos/ep01.mkv", startSec: 10.0, endSec: 19.5 },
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

    const toggle = container.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      toggle.click();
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
    expect(container.querySelector(".resolve-timeline-feedback.is-success")).not.toBeNull();
  });

  it("shows inline alert and preserves selection on Resolve failure", async () => {
    const clip1 = makeSceneClip({ id: "ep1_1", startSec: 10, endSec: 14 });
    useAppStateStore.setState({ clips: [clip1], selectedClips: new Set(["ep1_1"]) });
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
    // Selection must remain intact so user can retry after opening Resolve.
    expect([...useAppStateStore.getState().selectedClips]).toEqual(["ep1_1"]);

    const dismiss = container.querySelector(".resolve-timeline-feedback-dismiss") as HTMLButtonElement;
    await act(async () => {
      dismiss.click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows warning banner when clips land on timeline but Compound Clip creation fails", async () => {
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

    expect(container.querySelector(".resolve-timeline-feedback.is-warning")).not.toBeNull();
  });
});
