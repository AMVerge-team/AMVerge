import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useUIStateStore } from "../stores/UIStore";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import { ScenepacksTour } from "../components/sidebar/scenepacks/ScenepacksTour";
import { LazyClip } from "../components/clipsGrid/LazyClip";
import useEpisodePanelDragDrop from "../components/sidebar/hooks/useEpisodePanelDragDrop";
import type { ClipItem, ScenepackClip } from "../types/domain";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = "amverge_scenepacks_v1";
const noop = () => {};
const ROW_RECT = { top: 0, bottom: 30, left: 0, right: 200, width: 200, height: 30, x: 0, y: 0, toJSON: noop } as DOMRect;
const LAZY_PROPS = {
  videoPreviewMode: true, requestProxySequential: async () => "", reportProxyDemand: noop, reportWebpDemand: noop,
  onClipClick: noop, onClipDoubleClick: noop, onToggleSelection: noop, reportStaggerDemand: noop, onDownloadClip: noop,
  appearDelayMs: null,
};

const makeClip = (i: number): ScenepackClip => ({
  episodeId: "ep-1", sceneIndex: i, input: `/c/${i}.mp4`, clipPath: `/c/${i}.mp4`,
  thumbnail: `/c/${i}.jpg`, startSec: i, endSec: i + 1, sourceKind: "video",
});

const makeTile = (overrides: Partial<ClipItem>): ClipItem => ({
  id: "pack_1", src: "/c/1.mp4", clipPath: "/c/1.mp4", thumbnail: "/c/1.jpg",
  originalName: "Scene 1", sceneIndex: 1, episodeId: "ep-1", sourceKind: "video", ...overrides,
});

describe("Scenepacks data integrity", () => {
  let container: HTMLDivElement | null = null;
  const origIO = globalThis.IntersectionObserver;
  const origElementFromPoint = document.elementFromPoint;

  const withMounted = (el: ReactElement, run: (host: HTMLDivElement) => void) => {
    const root = createRoot(container!);
    act(() => root.render(el));
    try { run(container!); } finally { act(() => root.unmount()); }
  };

  beforeEach(() => {
    clearMocks();
    mockIPC(() => null, { shouldMockEvents: true });
    mockConvertFileSrc("macos");
    window.localStorage.clear();
    useScenepacksStore.setState({ tourActive: false });
    useScenepacksStore.getState().resetScenepacks();
    useUIStateStore.setState({ activePage: "scenepacks" });
    useAppStateStore.setState({ ...DEFAULT_APP_STATE, selectedClips: new Set() });
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container?.remove();
    container = null;
    globalThis.IntersectionObserver = origIO;
    document.elementFromPoint = origElementFromPoint;
    vi.restoreAllMocks();
    clearMocks();
  });

  it("keeps localStorage untouched during ScenepacksTour and restores activeTargetScenepackId", async () => {
    const store = useScenepacksStore.getState();
    const folderId = store.addScenepackFolder("Favorites", null);
    const packId = store.addScenepack("Real Pack", folderId);
    store.addClipToScenepack(packId, makeClip(1));
    store.setSelectedScenepackId(packId);
    store.setOpenedScenepackId(packId);
    store.setActiveTargetScenepackId(packId);

    const persistedBefore = window.localStorage.getItem(STORAGE_KEY);
    expect(persistedBefore).toContain("Real Pack");
    expect(persistedBefore).toContain(packId);

    withMounted(createElement(ScenepacksTour), () => {
      const s = useScenepacksStore.getState();
      expect([s.tourActive, s.scenepacks.length, s.activeTargetScenepackId]).toEqual([true, 0, null]);
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe(persistedBefore);

      act(() => { useScenepacksStore.getState().addScenepack("Sandbox Demo", null); });
      expect(useScenepacksStore.getState().scenepacks[0].clips.length).toBeGreaterThan(0);
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe(persistedBefore);
    });

    const restored = useScenepacksStore.getState();
    expect(restored.tourActive).toBe(false);
    expect(restored.scenepacks.map((p) => p.id)).toEqual([packId]);
    expect(restored.scenepackFolders.map((f) => f.id)).toEqual([folderId]);
    expect([restored.openedScenepackId, restored.selectedScenepackId, restored.activeTargetScenepackId]).toEqual([
      packId, packId, packId,
    ]);

    // Mid-tour reload recovery via rehydrate restores real packs and clears tourActive
    useScenepacksStore.setState({ scenepacks: [], activeTargetScenepackId: null, tourActive: true });
    expect(window.localStorage.getItem(STORAGE_KEY)).toContain("Real Pack");
    await useScenepacksStore.persist.rehydrate();
    const hydrated = useScenepacksStore.getState();
    expect([hydrated.tourActive, hydrated.scenepacks.map((p) => p.id), hydrated.activeTargetScenepackId]).toEqual([
      false, [packId], packId,
    ]);
  });

  it("ignores invalid clip reorder indexes and disables pending drags or bad drop payloads", () => {
    const store = useScenepacksStore.getState();
    const packId = store.addScenepack("Order Test", null);
    store.addClipsToScenepack(packId, [makeClip(1), makeClip(2), makeClip(3)]);
    store.setOpenedScenepackId(packId);

    const clipOrder = () => useScenepacksStore.getState().scenepacks[0].clips.map((c) => c.sceneIndex);
    for (const [from, to] of [[3, 0], [0, 3], [42, 1], [-1, 0], [0, -1], [NaN, 1], [0, NaN], [1.5, 0], [Infinity, 0], [1, 1]]) {
      useScenepacksStore.getState().reorderScenepackClips(packId, from, to);
      expect(useScenepacksStore.getState().scenepacks[0].clips.every(Boolean)).toBe(true);
      expect(clipOrder()).toEqual([1, 2, 3]);
    }
    useScenepacksStore.getState().reorderScenepackClips(packId, 0, 2);
    expect(clipOrder()).toEqual([2, 3, 1]);

    globalThis.IntersectionObserver = class {
      observe = noop; disconnect = noop; unobserve = noop; takeRecords = () => [];
    } as unknown as typeof IntersectionObserver;

    withMounted(
      createElement(
        "div",
        null,
        createElement(LazyClip, { ...LAZY_PROPS, clip: makeTile({ id: "pending_k1", originalName: "Adding...", pendingProgress: 25, sceneIndex: 42 }), index: 3 }),
        createElement(LazyClip, { ...LAZY_PROPS, clip: makeTile({ id: "pending_k2", originalName: "Failed: boom", pendingProgress: null, sceneIndex: 43 }), index: 4 }),
        createElement(LazyClip, { ...LAZY_PROPS, clip: makeTile({ id: `${packId}_1`, sceneIndex: 1 }), index: 1 })
      ),
      (host) => {
        const wrappers = host.querySelectorAll<HTMLDivElement>(".clip-wrapper");
        expect([wrappers[0].draggable, wrappers[1].draggable, wrappers[2].draggable]).toEqual([false, false, true]);

        const dispatchDrop = (payload: string) => {
          const ev = new Event("drop", { bubbles: true, cancelable: true });
          Object.defineProperty(ev, "dataTransfer", { value: { getData: () => payload } });
          act(() => { wrappers[2].dispatchEvent(ev); });
        };
        for (const payload of ["", "   ", "abc", "-1", "1.5"]) {
          dispatchDrop(payload);
          expect(clipOrder()).toEqual([2, 3, 1]);
        }
        dispatchDrop("0");
        expect(clipOrder()).toEqual([3, 2, 1]);
      }
    );
  });

  it("blocks folder cycles and stale parents, guards drag-drop descendants, and cleans nested folder deletes", () => {
    const store = useScenepacksStore.getState();
    const rootFolder = store.addScenepackFolder("Root", null);
    const childFolder = store.addScenepackFolder("Child", rootFolder);
    const grandChildFolder = store.addScenepackFolder("GrandChild", childFolder);
    const siblingFolder = store.addScenepackFolder("Sibling", null);
    const rootPack = store.addScenepack("Root Pack", rootFolder);
    const nestedPack = store.addScenepack("Nested Pack", grandChildFolder);
    const siblingPack = store.addScenepack("Sibling Pack", siblingFolder);
    store.setSelectedScenepackFolderId(grandChildFolder);

    for (const badParent of [rootFolder, childFolder, grandChildFolder, "missing-folder"]) {
      useScenepacksStore.getState().moveScenepackFolder(rootFolder, badParent);
    }
    const parentOf = (id: string) => useScenepacksStore.getState().scenepackFolders.find((f) => f.id === id)?.parentId;
    expect([parentOf(rootFolder), parentOf(childFolder), parentOf(grandChildFolder)]).toEqual([null, rootFolder, childFolder]);

    const onMoveFolder = vi.fn();
    const folders = useScenepacksStore.getState().scenepackFolders;
    const folderById = new Map(folders.map((f) => [f.id, f]));
    const foldersByParentId = new Map<string | null, typeof folders>();
    for (const f of folders) foldersByParentId.set(f.parentId, [...(foldersByParentId.get(f.parentId) ?? []), f]);

    function DragHarness() {
      const { beginPointerDrag } = useEpisodePanelDragDrop({
        folderById, foldersByParentId, episodesByFolderId: new Map(), rootEpisodes: [],
        multiSelectedIds: new Set(), setMultiSelectedIds: noop, clearClickGesture: noop,
        suppressNextClick: noop, menusOpen: false, onMoveEpisode: noop, onMoveFolder,
        selectors: { folderAttr: "data-scenepack-folder-id", rootAttr: "data-scenepacks-root" },
      });
      return createElement(
        "div", { "data-scenepacks-root": "true" },
        createElement("div", { "data-scenepack-folder-id": rootFolder, onPointerDown: beginPointerDrag({ type: "folder", id: rootFolder }) }),
        createElement("div", { "data-scenepack-folder-id": grandChildFolder }),
        createElement("div", { "data-scenepack-folder-id": siblingFolder })
      );
    }

    withMounted(createElement(DragHarness), (host) => {
      const row = (id: string) => host.querySelector<HTMLElement>(`[data-scenepack-folder-id="${id}"]`)!;
      const [src, desc, sib] = [row(rootFolder), row(grandChildFolder), row(siblingFolder)];
      src.setPointerCapture = noop;
      desc.getBoundingClientRect = sib.getBoundingClientRect = () => ROW_RECT;

      const dragTo = (target: HTMLElement, y: number) => {
        document.elementFromPoint = vi.fn(() => target);
        const ptr = (type: string, init: MouseEventInit) =>
          Object.assign(new MouseEvent(type, { bubbles: true, ...init }), { pointerId: 1 });
        act(() => {
          src.dispatchEvent(ptr("pointerdown", { button: 0, clientX: 10, clientY: 10 }));
          window.dispatchEvent(ptr("pointermove", { clientX: 50, clientY: y }));
          window.dispatchEvent(ptr("pointerup", { clientX: 50, clientY: y }));
        });
      };

      dragTo(desc, 15);
      dragTo(desc, 2);
      expect(onMoveFolder).not.toHaveBeenCalled();
      dragTo(sib, 15);
      expect(onMoveFolder).toHaveBeenCalledWith(rootFolder, siblingFolder);
    });

    useScenepacksStore.getState().removeScenepackFolder(rootFolder);
    const afterDelete = useScenepacksStore.getState();
    expect(afterDelete.scenepackFolders.map((f) => f.id)).toEqual([siblingFolder]);
    expect(afterDelete.scenepacks.map((p) => [p.id, p.folderId])).toEqual([
      [rootPack, null], [nestedPack, null], [siblingPack, siblingFolder],
    ]);
    expect(afterDelete.selectedScenepackFolderId).toBeNull();

    useScenepacksStore.setState({
      scenepackFolders: [
        { id: "cyc-a", name: "A", parentId: "cyc-b", isExpanded: true },
        { id: "cyc-b", name: "B", parentId: "cyc-a", isExpanded: true },
      ],
      scenepacks: [{ id: "pack-in-cyc", name: "Trapped", folderId: "cyc-b", createdAt: 1, clips: [] }],
      selectedScenepackFolderId: "cyc-b",
    });
    expect(() => useScenepacksStore.getState().removeScenepackFolder("cyc-a")).not.toThrow();
    expect(useScenepacksStore.getState().scenepackFolders).toEqual([]);
    expect(useScenepacksStore.getState().scenepacks[0].folderId).toBeNull();
    expect(useScenepacksStore.getState().selectedScenepackFolderId).toBeNull();
  });
});
