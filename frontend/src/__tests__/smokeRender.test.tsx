import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import {
  DEFAULT_EPISODE_PANEL_METADATA_STATE,
  DEFAULT_EPISODE_PANEL_RUNTIME_STATE,
  useEpisodePanelMetadataStore,
  useEpisodePanelRuntimeStore,
} from "../stores/episodeStore";
import { useUIStateStore } from "../stores/UIStore";
import { useScenepacksStore } from "../stores/scenepackStore";
import { SelectionActionBar } from "../components/clipsGrid/SelectionActionBar";
import PreviewContainer from "../components/previewPanel/PreviewContainer";
import EpisodeRow from "../components/sidebar/episodePanel/EpisodeRow";
import type { ClipItem, EpisodeEntry } from "../types/domain";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeClip(epId: string, idx: number): ClipItem {
  return {
    id: `${epId}_clip_${idx}`,
    src: `/cache/${epId}/scene_${String(idx).padStart(4, "0")}.mp4`,
    thumbnail: `/cache/${epId}/thumb_${idx}.jpg`,
    originalName: `${epId}.mkv`,
    originalPath: `/videos/${epId}.mkv`,
    sceneIndex: idx,
    episodeId: epId,
  };
}

function makeEpisode(id: string, displayName: string): EpisodeEntry {
  return {
    id,
    displayName,
    videoPath: `/videos/${id}.mkv`,
    folderId: null,
    importedAt: 1700000000000,
    clips: [makeClip(id, 1), makeClip(id, 2)],
  };
}

describe("UI component render smoke tests", () => {
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    clearMocks();
    mockIPC(() => null, { shouldMockEvents: true });
    useAppStateStore.setState({
      ...DEFAULT_APP_STATE,
      selectedClips: new Set(),
      selectedClipsByEpisode: {},
    });
    useEpisodePanelRuntimeStore.setState({ ...DEFAULT_EPISODE_PANEL_RUNTIME_STATE });
    useEpisodePanelMetadataStore.setState({ ...DEFAULT_EPISODE_PANEL_METADATA_STATE });
    useUIStateStore.setState({ activePage: "home" });
    useScenepacksStore.setState({ activeTargetScenepackId: null, scenepacks: [] });
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container?.remove();
    container = null;
    clearMocks();
  });

  it("renders SelectionActionBar with multi-episode selection and pinned pack without TDZ or length errors", () => {
    const ep1 = makeEpisode("ep-1", "Episode 1");
    const ep2 = makeEpisode("ep-2", "Episode 2");
    useEpisodePanelRuntimeStore.setState({ episodes: [ep1, ep2], openedEpisodeId: "ep-1" });
    useScenepacksStore.setState({
      activeTargetScenepackId: "pack-1",
      scenepacks: [{ id: "pack-1", name: "Action", folderId: null, createdAt: 1, clips: [] }],
    });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep-1_clip_1", "ep-1_clip_2"]),
      selectedClipsByEpisode: {
        "ep-1": ["ep-1_clip_1", "ep-1_clip_2"],
        "ep-2": ["ep-2_clip_1"],
      },
    });

    const root = createRoot(container!);
    act(() => {
      root.render(createElement(SelectionActionBar));
    });

    expect(container!.textContent).toContain("Merge 2 clips");
    expect(container!.textContent).toContain("Add to Action");

    act(() => {
      root.unmount();
    });
  });

  it("renders PreviewContainer with empty and multi-episode export states without crashing", async () => {
    const ep1 = makeEpisode("ep-1", "Episode 1");
    const ep2 = makeEpisode("ep-2", "Episode 2");
    useEpisodePanelRuntimeStore.setState({ episodes: [ep1, ep2], openedEpisodeId: "ep-1" });
    useAppStateStore.setState({
      clips: ep1.clips,
      selectedClips: new Set(["ep-1_clip_1"]),
      selectedClipsByEpisode: {
        "ep-1": ["ep-1_clip_1"],
        "ep-2": ["ep-2_clip_1"],
      },
    });

    const root = createRoot(container!);
    await act(async () => {
      root.render(
        createElement(PreviewContainer, {
          sourceClip: null,
          sourceClipThumbnail: null,
          active: true,
        })
      );
      await Promise.resolve();
    });

    expect(container!.querySelector(".export-main-button")?.textContent).toContain("export.exportAll");

    await act(async () => {
      root.unmount();
    });
  });

  it("renders EpisodeRow with selection badge and exported state cleanly", () => {
    const ep1 = makeEpisode("ep-1", "Episode 1");
    useAppStateStore.setState({
      selectedClipsByEpisode: { "ep-1": ["ep-1_clip_1"] },
    });
    useEpisodePanelMetadataStore.getState().markEpisodeExported("ep-1");

    const root = createRoot(container!);
    act(() => {
      root.render(
        createElement(EpisodeRow, {
          episode: ep1,
          folderId: null,
          isOpen: true,
          isSelected: true,
          isMultiSelected: false,
          isDropTarget: false,
          beginPointerDrag: () => () => {},
          handleEpisodeClick: () => () => {},
          openContextMenu: () => {},
          onOpenEpisode: () => {},
          onRevealEpisode: () => {},
          onDeleteEpisode: () => {},
        })
      );
    });

    expect(container!.textContent).toContain("Episode 1");

    act(() => {
      root.unmount();
    });
  });
});
